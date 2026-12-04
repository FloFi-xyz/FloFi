// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { erc4337 } from '@defi-workflow-engine/reference-compiler';
import { bundlerRefusal, bundlerRpc, createBundlerClient } from './bundler.ts';
import { readUserFundedConfig } from './config.ts';
import { assertUserFundedSubmission } from './gas-payer.ts';
import { userFundedRuntime } from './runtime.ts';

const OWNER = '0x' + '11'.repeat(20), EXECUTOR = '0x' + 'ee'.repeat(20);
const gas = { verificationGasLimit: 100_000n, callGasLimit: 300_000n, preVerificationGas: 50_000n, maxPriorityFeePerGas: 1n, maxFeePerGas: 2n };
const calls = [{ target: '0x' + '22'.repeat(20), value: 0n, data: '0xa9059cbb' + '00'.repeat(64) }];
const op = erc4337.packedUserOperation({ sender: OWNER, nonce: 0n, callData: erc4337.batchCallData(calls), gas, signature: '0x' + 'ab'.repeat(65) });
const fetchDouble = (answers: Record<string, (params: unknown[]) => unknown>) => (async (_url: string | URL | Request, init?: RequestInit) => {
  const { method, params, id } = JSON.parse(String(init?.body)) as { method: string; params: unknown[]; id: number };
  const answer = answers[method];
  if (!answer) return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { message: 'method not found' } }));
  try { return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: answer(params) })); }
  catch (cause) { return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { message: (cause as Error).message } })); }
}) as unknown as typeof fetch;

describe('bundler client', () => {
  const good = { eth_chainId: () => '0x2105', eth_supportedEntryPoints: () => [erc4337.ENTRY_POINT_V0_7], eth_estimateUserOperationGas: () => ({ verificationGasLimit: '0x1', callGasLimit: '0x2', preVerificationGas: '0x3' }),
    eth_sendUserOperation: () => erc4337.userOpHash(op, 8453), eth_getUserOperationReceipt: () => null, eth_getUserOperationByHash: () => null };
  it('verifies the chain and EntryPoint v0.7 before anything, then sends and checks the hash', async () => {
    const client = createBundlerClient(8453, bundlerRpc('https://bundler.example/v1', fetchDouble(good)));
    expect(await client.estimate(op)).toEqual({ verificationGasLimit: 1n, callGasLimit: 2n, preVerificationGas: 3n });
    expect(await client.send(op)).toBe(erc4337.userOpHash(op, 8453));
    expect(await client.receipt('0x' + '00'.repeat(32))).toBeNull();
    expect(await client.known('0x' + '00'.repeat(32))).toBe(false);
  });
  it('refuses another chain, another EntryPoint, a foreign hash, a sponsored operation and forbidden methods', async () => {
    await expect(createBundlerClient(1, bundlerRpc('https://b', fetchDouble(good))).estimate(op)).rejects.toThrow('USER_OPERATION_BUNDLER_CHAIN_MISMATCH');
    await expect(createBundlerClient(8453, bundlerRpc('https://b', fetchDouble({ ...good, eth_supportedEntryPoints: () => ['0x' + '01'.repeat(20)] }))).estimate(op)).rejects.toThrow('USER_OPERATION_ENTRY_POINT_UNSUPPORTED');
    await expect(createBundlerClient(8453, bundlerRpc('https://b', fetchDouble({ ...good, eth_sendUserOperation: () => '0x' + 'ff'.repeat(32) }))).send(op)).rejects.toThrow('USER_OPERATION_HASH_MISMATCH');
    await expect(createBundlerClient(8453, bundlerRpc('https://b', fetchDouble(good))).send({ ...op, paymasterAndData: '0x01' })).rejects.toThrow('ERC4337_SPONSORED_REFUSED');
    await expect(createBundlerClient(8453, bundlerRpc('https://b', fetchDouble(good))).send({ ...op, signature: '0x' })).rejects.toThrow('USER_OPERATION_SIGNATURE_INVALID');
    await expect(bundlerRpc('https://b', fetchDouble(good))('eth_sendRawTransaction', [])).rejects.toThrow('USER_OPERATION_RPC_METHOD_FORBIDDEN');
    await expect(bundlerRpc('https://b', (async () => { throw new Error('down'); }) as unknown as typeof fetch)('eth_chainId', [])).rejects.toThrow('USER_OPERATION_BUNDLER_UNAVAILABLE');
  });
  it('maps EntryPoint validation codes to what the owner can act on', () => {
    expect(bundlerRefusal('AA21 didn\'t pay prefund').message).toBe('USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE');
    expect(bundlerRefusal('AA25 invalid account nonce').message).toBe('USER_OPERATION_NONCE_INVALID');
    expect(bundlerRefusal('AA24 signature error').message).toBe('USER_OPERATION_SIGNATURE_INVALID');
    expect(bundlerRefusal('AA20 account not deployed').message).toBe('EVM_ACCOUNT_NOT_UPGRADED');
    expect(bundlerRefusal('AA31 paymaster deposit too low').message).toBe('ERC4337_SPONSORED_REFUSED');
    expect(bundlerRefusal('replacement underpriced').message).toBe('USER_OPERATION_FEE_TOO_LOW');
    expect(bundlerRefusal('x'.repeat(500)).detail).toHaveLength(200);
    const rejected = createBundlerClient(8453, bundlerRpc('https://b', fetchDouble({ ...good, eth_sendUserOperation: () => { throw new Error('AA21 didn\'t pay prefund'); } })));
    return expect(rejected.send(op)).rejects.toThrow('USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE');
  });
});

describe('configuration', () => {
  const base = { FLOFI_USER_FUNDED_EXECUTION: 'enabled', FLOFI_USER_FUNDED_CHAINS: 'eip155:8453,solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', FLOFI_BUNDLER_RPC_8453: 'https://bundler.example/base',
    FLOFI_DELEGATION_RPC_8453: 'https://rpc.example/base' };
  it('reads a complete configuration, with the delegation RPC as the read fallback', () => {
    expect(readUserFundedConfig(base)).toMatchObject({ enabled: true, chains: ['eip155:8453', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'], bundlers: { 'eip155:8453': 'https://bundler.example/base' },
      rpc: { 'eip155:8453': ['https://rpc.example/base'] }, solanaNonceAccounts: false });
    expect(readUserFundedConfig({})).toEqual({ enabled: false, code: 'USER_FUNDED_NOT_ENABLED' });
  });
  it('fails closed on every malformed value', () => {
    const bad = (patch: Record<string, string | undefined>) => (readUserFundedConfig({ ...base, ...patch }) as { reason?: string }).reason;
    expect(bad({ FLOFI_USER_FUNDED_EXECUTION: 'yes' })).toBe('FLOFI_USER_FUNDED_EXECUTION');
    expect(bad({ FLOFI_USER_FUNDED_CHAINS: 'eip155:11155111' })).toBe('FLOFI_USER_FUNDED_CHAINS');
    expect(bad({ FLOFI_USER_FUNDED_CHAINS: 'eip155:1,eip155:1' })).toBe('FLOFI_USER_FUNDED_CHAINS');
    expect(bad({ FLOFI_BUNDLER_RPC_8453: 'http://bundler.example' })).toBe('FLOFI_BUNDLER_RPC_8453');
    expect(bad({ FLOFI_BUNDLER_RPC_8453: 'https://user:pw@bundler.example' })).toBe('FLOFI_BUNDLER_RPC_8453');
    expect(bad({ FLOFI_DELEGATION_RPC_8453: undefined })).toBe('FLOFI_USER_FUNDED_RPC_8453');
    expect(bad({ FLOFI_SOLANA_NONCE_ACCOUNTS: 'maybe' })).toBe('FLOFI_SOLANA_NONCE_ACCOUNTS');
  });
});

describe('User-Funded EVM read failover', () => {
  const enabled = { FLOFI_USER_FUNDED_EXECUTION: 'enabled', GRYLOO_RPC_READ_PROFILE: 'dedicated' };
  const primary = 'https://primary.test/rpc', fallback = 'https://archive.test/rpc';
  const chainConfig = (id: number, name: string) => ({
    ...enabled, FLOFI_USER_FUNDED_CHAINS: `eip155:${id}`, [`FLOFI_USER_FUNDED_RPC_${id}`]: primary,
    [`FLOFI_DELEGATION_RPC_${id}`]: 'https://delegation.test/rpc', [`GRYLOO_${name}_FALLBACK_RPC_URLS`]: fallback,
  });
  type Request = { method: string; params: readonly unknown[]; id: number };
  function transport(answer: (url: string, method: string, params: readonly unknown[]) => object | Response) {
    return vi.fn<typeof fetch>(async (url, init) => {
      const { method, params, id } = JSON.parse(String(init?.body)) as Request;
      expect(init?.redirect).toBe('error');
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      const value = answer(String(url), method, params);
      return value instanceof Response ? value : Response.json({ jsonrpc: '2.0', id, ...value });
    });
  }
  const rateLimit = { error: { code: -32011, message: 'request limit reached' } };
  const notOffered = { error: { code: -32601, message: 'Method not found' } };

  it('keeps the explicit primary and ordered backups when a bridge list already has four paths', () => {
    const extra = ['bridge', 'a', 'b', 'c'].map(name => `https://${name}.test/rpc`);
    const config = readUserFundedConfig({ ...chainConfig(8453, 'BASE'), GRYLOO_BASE_FALLBACK_RPC_URLS: extra.join(','),
      GRYLOO_ALCHEMY_API_KEY: 'test-key' });
    expect(config).toMatchObject({ enabled: true, rpc: { 'eip155:8453': [primary, ...extra, 'https://base-mainnet.g.alchemy.com/v2/test-key'] } });
  });

  it.each([{ result: null }, { error: { code: -32000, message: 'transaction not found' } }])(
    'only seeks a missing receipt on other providers for a transaction already observed (%j)', async missing => {
    const calls: string[] = [];
    const fetcher = transport((url, method) => {
      if (method === 'eth_chainId') return { result: '0x1' };
      calls.push(url);
      return url === primary ? missing : { result: { status: '0x1' } };
    });
    const rpc = userFundedRuntime(chainConfig(1, 'ETHEREUM'), fetcher).deps!.evm('eip155:1')!.rpc;
    const pending = rpc('eth_getTransactionReceipt', ['0x1234']);
    if ('error' in missing) await expect(pending).rejects.toThrow('PUBLIC_RPC_RESPONSE_INVALID');
    else await expect(pending).resolves.toBeNull();
    expect(calls).toEqual([primary]);
    await expect(rpc('eth_getTransactionReceipt', ['0x1234'], { historicalTransaction: true })).resolves.toEqual({ status: '0x1' });
    expect(calls).toEqual([primary, primary, fallback]);
  });

  it.each([{ code: -32004, message: 'Unavailable' }, { code: -32000, message: 'eth_simulateV1 is not enabled for this endpoint' }])(
    'fails over when the provider refuses simulation (%j)', async error => {
      const fetcher = transport((url, method) => {
        if (method === 'eth_chainId') return { result: '0x1' };
        return url === primary ? { error } : { result: [{ calls: [] }] };
      });
      const rpc = userFundedRuntime(chainConfig(1, 'ETHEREUM'), fetcher).deps!.evm('eip155:1')!.rpc;
      await expect(rpc('eth_simulateV1', [])).resolves.toEqual([{ calls: [] }]);
    });

  it.each([200, 503])('tries the next provider after an upstream timeout (HTTP %d)', async status => {
    const fetcher = transport((url, method) => {
      if (method === 'eth_chainId') return { result: '0x1' };
      return url === primary ? Response.json({ error: { code: -32000, message: 'upstream request timed out' } }, { status })
        : { result: '0x23' };
    });
    const rpc = userFundedRuntime(chainConfig(1, 'ETHEREUM'), fetcher).deps!.evm('eip155:1')!.rpc;
    await expect(rpc('eth_getBalance', [OWNER, 'latest'])).resolves.toBe('0x23');
  });

  it('tries another read provider after an HTTP 500 or an unindexed historical trace', async () => {
    const fetcher = transport((url, method) => {
      if (method === 'eth_chainId') return { result: '0x1' };
      if (url === primary) {
        return method === 'debug_traceTransaction' ? { error: { code: -32000, message: 'transaction not found' } }
          : Response.json({ error: { code: -32000, message: 'Internal error' } }, { status: 500 });
      }
      return { result: method === 'debug_traceTransaction' ? { type: 'CALL', from: OWNER, calls: [] } : '0x23' };
    });
    const rpc = userFundedRuntime(chainConfig(1, 'ETHEREUM'), fetcher).deps!.evm('eip155:1')!.rpc;
    await expect(rpc('eth_getBalance', [OWNER, 'latest'])).resolves.toBe('0x23');
    await expect(rpc('debug_traceTransaction', ['0x1234', { tracer: 'callTracer' }])).resolves.toMatchObject({ type: 'CALL' });
  });

  it('keeps a safe head and its canonical block on one read provider even after a method-specific fallback', async () => {
    const seen: [string, string][] = [];
    const fetcher = transport((url, method, params) => {
      if (method === 'eth_chainId') return { result: '0x1' };
      seen.push([url, String(params[0])]);
      if (params[0] === 'safe') return url === primary ? notOffered : { result: { number: '0x11' } };
      return { result: { hash: url === primary ? 'orphan' : 'canonical' } };
    });
    const t = userFundedRuntime(chainConfig(1, 'ETHEREUM'), fetcher).deps!.evm('eip155:1')!;
    await expect(t.rpc('eth_getBlockByNumber', ['0x10', false])).resolves.toEqual({ hash: 'orphan' });
    await expect(t.withReadProvider!('bridge:source-finality', async rpc => {
      const { number } = await rpc('eth_getBlockByNumber', ['safe', false]) as { number: string };
      expect(BigInt(number)).toBeGreaterThan(0x10n);
      return rpc('eth_getBlockByNumber', ['0x10', false]);
    })).resolves.toEqual({ hash: 'canonical' });
    expect(seen).toEqual([[primary, '0x10'], [primary, 'safe'], [fallback, 'safe'], [fallback, '0x10']]);
  });

  const chains = [[1, 'ETHEREUM'], [8453, 'BASE'], [42161, 'ARBITRUM'], [4663, 'ROBINHOOD']] as const;
  it.each(chains)('binds the configured alternatives to eip155:%d and preserves the User-Funded primary', async (id, name) => {
    const seen: [string, string][] = [], chainId = '0x' + id.toString(16);
    const fetcher = transport((url, method) => {
      seen.push([url, method]);
      if (method === 'eth_chainId') return { result: chainId };
      if (url === primary) return rateLimit;
      return { result: '0x11' };
    });
    const rpc = userFundedRuntime(chainConfig(id, name), fetcher).deps!.evm(`eip155:${id}`)!.rpc;
    await expect(rpc('eth_getBalance', [OWNER, 'latest'])).resolves.toBe('0x11');
    await expect(rpc('eth_getBalance', [OWNER, 'latest'])).resolves.toBe('0x11');
    expect(seen).toEqual([[primary, 'eth_chainId'], [primary, 'eth_getBalance'], [fallback, 'eth_chainId'],
      [fallback, 'eth_getBalance'], [fallback, 'eth_getBalance']]);
  });

  it('keeps archive, simulation and finality errors separate from definitive results and ordinary reads', async () => {
    const calls: [string, string, readonly unknown[]][] = [];
    const fetcher = transport((url, method, params) => {
      calls.push([url, method, params]);
      if (method === 'eth_chainId') return { result: '0x2105' };
      if (url === fallback) {
        if (method === 'eth_getLogs') return { result: [{ fixture: true }] };
        if (method === 'eth_simulateV1') return { result: [{ calls: [] }] };
        if (method === 'debug_traceTransaction') return { result: { type: 'CALL', from: OWNER, calls: [] } };
        return { result: '0x20' };
      }
      if (method === 'eth_getBlockByNumber' && params[0] === 'safe') return { result: null };
      if (method === 'eth_getBlockByNumber' && params[0] === 'finalized') return { error: { code: -32602, message: 'invalid block tag finalized' } };
      if (method === 'eth_getCode' && params[1] !== 'latest') return { error: { code: -32000, message: 'missing trie node' } };
      if (method === 'eth_getLogs') return rateLimit;
      if (method === 'eth_simulateV1' || method === 'debug_traceTransaction') return notOffered;
      if (method === 'eth_call') return Response.json({ error: { code: 3, message: 'execution reverted: private provider detail' } }, { status: 400 });
      if (method === 'eth_estimateGas') return Response.json({ error: { code: -32603, message: 'insufficient funds for gas' } }, { status: 500 });
      return { result: method === 'eth_getTransactionReceipt' ? null : '0x10' };
    });
    const rpc = userFundedRuntime(chainConfig(8453, 'BASE'), fetcher).deps!.evm('eip155:8453')!.rpc;
    await expect(rpc('eth_getCode', [OWNER, '0x82'])).resolves.toBe('0x20');
    await expect(rpc('eth_getCode', [OWNER, 'latest'])).resolves.toBe('0x10');
    await expect(rpc('eth_getLogs', [{ fromBlock: '0x80', toBlock: '0x82' }])).resolves.toEqual([{ fixture: true }]);
    await expect(rpc('eth_getBlockByNumber', ['safe', false])).resolves.toBe('0x20');
    await expect(rpc('eth_getBlockByNumber', ['finalized', false])).resolves.toBe('0x20');
    const simulation = [{ blockStateCalls: [{ calls: [] }] }, 'latest'];
    await expect(rpc('eth_simulateV1', simulation)).resolves.toEqual([{ calls: [] }]);
    await expect(rpc('debug_traceTransaction', ['0x1234', { tracer: 'callTracer' }])).resolves.toMatchObject({ type: 'CALL' });
    await expect(rpc('eth_getTransactionReceipt', ['0x1234'])).resolves.toBeNull();
    await expect(rpc('eth_call', [{ to: OWNER, data: '0x' }, 'latest'])).rejects.toMatchObject({
      message: 'PUBLIC_RPC_RESPONSE_INVALID', rpcErrorCode: 3, rpcReverted: true,
    });
    await expect(rpc('eth_estimateGas', [{ to: OWNER, data: '0x' }])).rejects.toMatchObject({
      message: 'PUBLIC_RPC_RESPONSE_INVALID', rpcErrorCode: -32603,
    });
    expect(calls).toContainEqual([fallback, 'eth_simulateV1', simulation]);
    expect(calls).toContainEqual([fallback, 'eth_getCode', [OWNER, '0x82']]);
    expect(calls.filter(([url, method]) => url === fallback && ['eth_call', 'eth_estimateGas', 'eth_getTransactionReceipt'].includes(method))).toEqual([]);
    await expect(rpc('eth_sendUserOperation', [])).rejects.toThrow('DELEGATION_RPC_METHOD_FORBIDDEN');
    await expect(rpc('wallet_sendCalls', [])).rejects.toThrow('DELEGATION_RPC_METHOD_FORBIDDEN');
    expect(calls.every(([, method]) => !/send|sign/i.test(method))).toBe(true);
  });

  it('refuses a wrong-chain candidate before any financial read and keeps bundler methods outside failover', async () => {
    const calls: [string, string][] = [];
    const bundler = 'https://bundler.test/rpc';
    const fetcher = transport((url, method) => {
      calls.push([url, method]);
      if (url === primary) throw Error('unreachable');
      if (method === 'eth_chainId') return { result: url === bundler ? '0x2105' : '0x1' };
      if (method === 'eth_supportedEntryPoints') return { result: [erc4337.ENTRY_POINT_V0_7] };
      return { result: null };
    });
    const deps = userFundedRuntime({ ...chainConfig(8453, 'BASE'), FLOFI_BUNDLER_RPC_8453: bundler }, fetcher).deps!;
    await expect(deps.evm('eip155:8453')!.rpc('eth_getTransactionReceipt', ['0x1234'])).rejects.toThrow('WRONG_PROVIDER_CHAIN');
    expect(calls).toEqual([[primary, 'eth_chainId'], [fallback, 'eth_chainId']]);
    // The existing bundler client still validates the configured EntryPoint without inheriting the EVM provider list.
    await expect(deps.bundler('eip155:8453')!.receipt('0x' + '00'.repeat(32))).resolves.toBeNull();
    expect(calls.slice(2).every(([url]) => url === bundler)).toBe(true);
  });

  it('skips a wrong-chain fallback without using it for a financial read', async () => {
    const next = 'https://other.test/rpc', calls: [string, string][] = [];
    const fetcher = transport((url, method) => {
      calls.push([url, method]);
      if (url === primary) return rateLimit;
      if (method === 'eth_chainId') return { result: url === fallback ? '0x1' : '0x2105' };
      return { result: '0x23' };
    });
    const rpc = userFundedRuntime({ ...chainConfig(8453, 'BASE'), GRYLOO_BASE_FALLBACK_RPC_URLS: `${fallback},${next}` }, fetcher).deps!.evm('eip155:8453')!.rpc;
    await expect(rpc('eth_getBalance', [OWNER, 'latest'])).resolves.toBe('0x23');
    expect(calls).toEqual([[primary, 'eth_chainId'], [fallback, 'eth_chainId'], [next, 'eth_chainId'], [next, 'eth_getBalance']]);
  });
});

describe('gas payer invariant', () => {
  it('accepts only the owner wallet as fee payer, with no sponsorship and no FloFi-controlled address', () => {
    expect(() => assertUserFundedSubmission({ kind: 'EVM_USER_OPERATION', feePayer: OWNER, ownerWallet: OWNER.toUpperCase().replace('0X', '0x'), sponsorship: '0x', flofiControlled: [EXECUTOR] })).not.toThrow();
    expect(() => assertUserFundedSubmission({ kind: 'EVM_TRANSACTION', feePayer: EXECUTOR, ownerWallet: OWNER, flofiControlled: [EXECUTOR] })).toThrow('EXECUTOR_GAS_PAYER_REFUSED');
    expect(() => assertUserFundedSubmission({ kind: 'EVM_TRANSACTION', feePayer: '0x' + '33'.repeat(20), ownerWallet: OWNER })).toThrow('GAS_PAYER_NOT_OWNER');
    expect(() => assertUserFundedSubmission({ kind: 'EVM_USER_OPERATION', feePayer: OWNER, ownerWallet: OWNER, sponsorship: '0x' + 'ab'.repeat(52) })).toThrow('GAS_SPONSORSHIP_REFUSED');
    expect(() => assertUserFundedSubmission({ kind: 'SOLANA_TRANSACTION', feePayer: 'So11111111111111111111111111111111111111112', ownerWallet: 'so11111111111111111111111111111111111111112' })).toThrow('GAS_PAYER_NOT_OWNER');
    expect(() => assertUserFundedSubmission({ kind: 'SOLANA_TRANSACTION', feePayer: '', ownerWallet: OWNER })).toThrow('GAS_PAYER_UNKNOWN');
  });
});
