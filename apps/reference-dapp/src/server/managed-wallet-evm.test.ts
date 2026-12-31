// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AUTH-WALLETS-001: FloFi Wallet's EVM network side serves the four catalog mainnets only, broadcasts exactly the re-resolved
// attempt's owner-signed transaction once, and decides an unclear send by reading the network, never by sending again.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { erc4337, erc7710 } from '@defi-workflow-engine/reference-compiler';
import { evmWallet } from '../delegation/delegation.test-harness.ts';
import { memorySignerProvider } from '@defi-workflow-engine/reference-executor';
import { CATALOG_NETWORKS, type CatalogNetworkRuntime } from './catalog-networks';
import { createManagedWalletEvm, expectedBroadcast, managedEvmNetwork, MANAGED_EVM_READ_METHODS, rawTransactionSender } from './managed-wallet-evm';
import { decodeSignedEip1559 } from './managed-signing';
import { FLOWS, flowMode } from '../../backend/flows';

const keys = memorySignerProvider();
async function signed(patch: Partial<erc7710.Eip1559> = {}) {
  const key = await keys.create('eip155');
  const tx: erc7710.Eip1559 = { chainId: 8453n, nonce: 7n, maxPriorityFeePerGas: 1_000_000n, maxFeePerGas: 2_000_000_000n, gasLimit: 21_000n,
    to: '0x' + '2'.repeat(40), value: 10n ** 15n, data: '0x', ...patch };
  const sig = await keys.signEvmDigest(key.ref, erc7710.bytesOf(erc7710.eip1559SigningHash(tx)));
  const { raw, hash } = erc7710.signedEip1559(tx, sig.yParity, sig.r, sig.s);
  return { raw, hash, owner: key.address.toLowerCase(), decoded: decodeSignedEip1559(raw)! };
}
type Mode = 'live' | 'harness' | 'off';
function chain(overrides: Record<string, (params: readonly unknown[]) => unknown> = {}) {
  const calls: string[] = [];
  const read = vi.fn((network: CatalogNetworkRuntime) => async (method: string, params: readonly unknown[]) => {
    if (network.chainId !== 8453) throw new Error('only Base in this test');
    calls.push(method);
    if (overrides[method]) return overrides[method]!(params);
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'eth_getTransactionCount') return '0x7';
    if (method === 'eth_getBlockByNumber') return { baseFeePerGas: '0x3b9aca00' };
    if (method === 'eth_maxPriorityFeePerGas') return '0xf4240';
    if (method === 'eth_getTransactionByHash') return null;
    throw new Error('unexpected ' + method);
  });
  return { calls, read };
}
const service = (options: { mode?: Mode; env?: Record<string, string>; read: ReturnType<typeof chain>['read']; send?: (raw: string) => Promise<{ ok: true; result: unknown } | { ok: false; definite: boolean }> }) =>
  createManagedWalletEvm({ env: options.env ?? { GRYLOO_BASE_OWNER_EXECUTION: 'MAINNET_OWNER_APPROVED' }, mode: () => options.mode ?? 'live', read: options.read,
    ...options.send ? { send: () => options.send! } : {} });

describe('managed EVM reads', () => {
  it('serves only the four catalog mainnets', () => {
    expect(['0x2105', '0xa4b1', '0x1', '0x1237', 8453].map(id => managedEvmNetwork(id)?.id)).toEqual(['base', 'arbitrum-one', 'ethereum', 'robinhood', 'base']);
    for (const id of ['0x14a34', '0xaa36a7', '0xb626', '0x7a69', 'base', '0x']) expect(managedEvmNetwork(id)).toBeNull();
  });
  it('reads the pending nonce and builds EIP-1559 fees from the latest base fee', async () => {
    const { read, calls } = chain(), s = service({ read });
    expect(await s.pendingNonce('0x2105', '0x' + 'A'.repeat(40))).toBe('0x7');
    // 2 × base fee (1 gwei) + priority fee (0.001 gwei).
    expect(await s.fees('0x2105')).toEqual({ maxFeePerGas: `0x${(2_001_000_000n).toString(16)}`, maxPriorityFeePerGas: '0xf4240' });
    expect(calls.filter(method => method === 'eth_chainId').length).toBe(2);
  });
  it('fails closed on an unsupported or disabled network and on unreadable answers', async () => {
    const { read } = chain({ eth_getBlockByNumber: () => ({}) });
    await expect(service({ read }).pendingNonce('0x14a34', '0x' + '1'.repeat(40))).rejects.toThrow('FLOFI_WALLET_NETWORK_UNSUPPORTED');
    await expect(service({ read, mode: 'off' }).fees('0x2105')).rejects.toThrow('BASE_MAINNET_NOT_ENABLED');
    await expect(service({ read }).fees('0x2105')).rejects.toThrow('FLOFI_WALLET_NETWORK_READ_FAILED');
    await expect(service({ read }).pendingNonce('0x2105', 'not-an-address')).rejects.toThrow('FLOFI_WALLET_REQUEST_INVALID');
  });
  it('builds each network’s read client with exactly its read methods (never a send method)', () => {
    expect(MANAGED_EVM_READ_METHODS).not.toContain('eth_sendRawTransaction');
    expect(() => CATALOG_NETWORKS.base.rpc('live', {}, MANAGED_EVM_READ_METHODS)).not.toThrow();
  });
});

describe('attempt-bound broadcast', () => {
  it('sends the exact attempt once and returns its hash', async () => {
    const tx = await signed(), send = vi.fn(async () => ({ ok: true as const, result: tx.hash }));
    const result = await service({ read: chain().read, send }).broadcast('0x2105', tx.raw, expectedBroadcast(tx.decoded.tx, tx.decoded.hash));
    expect(result).toEqual({ kind: 'HASH', hash: tx.hash });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(tx.raw);
  });
  it('refuses before sending anything: another field, another sender, another chain, or no owner-execution opt-in', async () => {
    const tx = await signed(), send = vi.fn(async () => ({ ok: true as const, result: tx.hash })), s = service({ read: chain().read, send });
    const expected = expectedBroadcast(tx.decoded.tx, tx.decoded.hash);
    for (const patch of [{ nonce: '0x8' }, { to: '0x' + '3'.repeat(40) }, { value: '0x1' }, { from: '0x' + '9'.repeat(40) }, { hash: '0x' + '0'.repeat(64) }, { maxFeePerGas: '0x1' }])
      await expect(s.broadcast('0x2105', tx.raw, { ...expected, ...patch })).rejects.toThrow('FLOFI_WALLET_SIGNER_MISMATCH');
    await expect(s.broadcast('0xa4b1', tx.raw, expected)).rejects.toThrow('OWNER_EXECUTION_NOT_ENABLED');
    await expect(service({ read: chain().read, send, env: {} }).broadcast('0x2105', tx.raw, expected)).rejects.toThrow('OWNER_EXECUTION_NOT_ENABLED');
    await expect(s.broadcast('0x2105', tx.raw.slice(0, -2), expected)).rejects.toThrow('FLOFI_WALLET_SIGNED_TRANSACTION_INVALID');
    expect(send).not.toHaveBeenCalled();
  });
  it('answers before a signature whether it may send on a network, by the same gates, and sends or reads nothing', async () => {
    const send = vi.fn(async () => ({ ok: true as const, result: '0x' })), read = vi.fn(chain().read);
    await expect(service({ read, send }).broadcastReady('0x2105')).resolves.toBe(true);
    await expect(service({ read, send }).broadcastReady('0xa4b1')).rejects.toThrow('OWNER_EXECUTION_NOT_ENABLED');
    await expect(service({ read, send, env: {} }).broadcastReady('0x2105')).rejects.toThrow('OWNER_EXECUTION_NOT_ENABLED');
    await expect(service({ read, send, mode: 'off' }).broadcastReady('0x2105')).rejects.toThrow('BASE_MAINNET_NOT_ENABLED');
    await expect(service({ read, send, env: { GRYLOO_BASE_OWNER_EXECUTION: 'MAINNET_OWNER_APPROVED', FLOFI_EXECUTION_PAUSED: 'true' } }).broadcastReady('0x2105')).rejects.toThrow('EXECUTION_PAUSED');
    await expect(service({ read, send }).broadcastReady('0x1')).rejects.toThrow('OWNER_EXECUTION_NOT_ENABLED');
    await expect(service({ read, send }).broadcastReady('0x89')).rejects.toThrow('FLOFI_WALLET_NETWORK_UNSUPPORTED');
    expect(send).not.toHaveBeenCalled(); expect(read).not.toHaveBeenCalled();
  });
  it('decides an unclear send by the network, never by a second send', async () => {
    const tx = await signed(), expected = expectedBroadcast(tx.decoded.tx, tx.decoded.hash);
    const lost = vi.fn(async () => ({ ok: false as const, definite: false }));
    const known = chain({ eth_getTransactionByHash: () => ({ hash: tx.hash }) });
    expect(await service({ read: known.read, send: lost }).broadcast('0x2105', tx.raw, expected)).toEqual({ kind: 'HASH', hash: tx.hash });
    const refused = vi.fn(async () => ({ ok: false as const, definite: true }));
    expect(await service({ read: chain().read, send: refused }).broadcast('0x2105', tx.raw, expected)).toEqual({ kind: 'UNKNOWN', code: 'FLOFI_WALLET_BROADCAST_REFUSED' });
    const silent = vi.fn(async () => ({ ok: false as const, definite: false }));
    expect(await service({ read: chain().read, send: silent }).broadcast('0x2105', tx.raw, expected)).toEqual({ kind: 'UNKNOWN', code: 'FLOFI_WALLET_BROADCAST_UNCONFIRMED' });
    const odd = vi.fn(async () => ({ ok: true as const, result: '0x' + '0'.repeat(64) }));
    expect(await service({ read: chain().read, send: odd }).broadcast('0x2105', tx.raw, expected)).toEqual({ kind: 'UNKNOWN', code: 'FLOFI_WALLET_BROADCAST_RESULT_INVALID' });
    for (const sender of [lost, refused, silent, odd]) expect(sender).toHaveBeenCalledTimes(1);
  });
  it('sends through a transport that carries eth_sendRawTransaction only', async () => {
    const transport = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0xabc' })));
    expect(await rawTransactionSender('https://rpc.example', transport as unknown as typeof fetch)('0x02aa')).toEqual({ ok: true, result: '0xabc' });
    expect(JSON.parse(String(transport.mock.calls[0]![1]!.body))).toEqual({ jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: ['0x02aa'] });
    expect(transport.mock.calls[0]![1]!.redirect).toBe('error');
    const failing = vi.fn(async () => { throw new Error('reset'); });
    expect(await rawTransactionSender('https://rpc.example', failing as unknown as typeof fetch)('0x02aa')).toEqual({ ok: false, definite: false });
    const error = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'nonce too low' } })));
    expect(await rawTransactionSender('https://rpc.example', error as unknown as typeof fetch)('0x02aa')).toEqual({ ok: false, definite: true });
  });
});

describe('the managed-wallet-evm cloud flow', () => {
  const flow = FLOWS['managed-wallet-evm'];
  it('validates its arguments strictly and keeps no runs', async () => {
    const tx = await signed(), expected = expectedBroadcast(tx.decoded.tx, tx.decoded.hash);
    expect(flow.methods.pendingNonce!.validate(['0x2105', '0x' + '1'.repeat(40)])).toBe(true);
    expect(flow.methods.pendingNonce!.validate(['8453', '0x' + '1'.repeat(40)])).toBe(false);
    expect(flow.methods.fees!.validate(['0x2105'])).toBe(true);
    expect(flow.methods.broadcastReady).toMatchObject({ mutates: false });
    expect(flow.methods.broadcastReady!.validate(['0x2105'])).toBe(true);
    expect(flow.methods.broadcastReady!.validate(['0x2105', 'extra'])).toBe(false);
    expect(flow.methods.broadcast!.validate(['0x2105', tx.raw, expected])).toBe(true);
    expect(flow.methods.broadcast!.validate(['0x2105', tx.raw, { ...expected, extra: '1' }])).toBe(false);
    expect(flow.methods.broadcast!.validate(['0x2105', '0x01aa', expected])).toBe(false);
    expect(flow.needsObservation({})).toBe(false);
    expect(flow.projector('x.jsonl', new Uint8Array())).toBeNull();
    expect(flow.ownership).toBeUndefined();
  });
  it('is on wherever a catalog mainnet is, and never on a hosted loopback harness', () => {
    expect(flowMode('managed-wallet-evm', {})).toBe('off');
    expect(flowMode('managed-wallet-evm', { GRYLOO_BASE_MAINNET: 'live' })).toBe('live');
    expect(flowMode('managed-wallet-evm', { GRYLOO_BASE_MAINNET_HARNESS: 'MOCKED_LOOPBACK_ONLY' })).toBe('harness');
    expect(flowMode('managed-wallet-evm', { GRYLOO_BASE_MAINNET_HARNESS: 'MOCKED_LOOPBACK_ONLY', VERCEL: '1' })).toBe('off');
  });
});

describe('MASTER-003 P02: the broadcast of a transaction that also upgrades the address', () => {
  it('is sent only with the very authorization the gate resolved, and an ordinary one never with any', async () => {
    const owner = await evmWallet(), from = owner.address.toLowerCase(), tuple = { chainId: 8453, address: erc4337.SIMPLE_7702_ACCOUNT_V0_8, nonce: 8n };
    const authorization = erc4337.signedEip7702Authorization(tuple, await owner.signDigest(erc4337.eip7702AuthorizationHash(tuple)), from), base = { chainId: 8453n, nonce: 7n, maxPriorityFeePerGas: 1_000_000n, maxFeePerGas: 2_000_000_000n, gasLimit: 90_000n, to: from, value: 0n, data: '0x34fcd5be' };
    const upgrade = await owner.signTransaction({ ...base, authorization }), plain = await owner.signTransaction(base), sent: string[] = [];
    const s = service({ read: chain().read, send: async raw => { sent.push(raw); return { ok: true, result: raw === upgrade.raw ? upgrade.hash : plain.hash }; } });
    const expected = expectedBroadcast(decodeSignedEip1559(upgrade.raw)!.tx, upgrade.hash), ordinary = expectedBroadcast(decodeSignedEip1559(plain.raw)!.tx, plain.hash);
    expect(ordinary).not.toHaveProperty('authorization'); expect(JSON.parse(JSON.stringify(expected))).toEqual(expected);
    for (const patch of [undefined, { ...expected.authorization!, nonce: '9' }, { ...expected.authorization!, address: '0x' + '9'.repeat(40) }, { ...expected.authorization!, chainId: 1 }, { ...expected.authorization!, s: '0x01' }])
      await expect(s.broadcast('0x2105', upgrade.raw, { ...expected, authorization: patch } as never)).rejects.toThrow('FLOFI_WALLET_SIGNER_MISMATCH');
    await expect(s.broadcast('0x2105', plain.raw, { ...ordinary, authorization: expected.authorization! })).rejects.toThrow('FLOFI_WALLET_SIGNER_MISMATCH');
    expect(sent).toEqual([]);
    expect(await s.broadcast('0x2105', upgrade.raw, expected)).toEqual({ kind: 'HASH', hash: upgrade.hash }); expect(sent).toEqual([upgrade.raw]);
  });
});

describe('BUILD-FLOFI-PRODUCT-RELIABILITY-003 P02: the first batch of a FloFi Wallet on a hosted deployment', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const flow = FLOWS['managed-wallet-evm'], ENV = { VERCEL: '1', GRYLOO_BASE_MAINNET: 'live', GRYLOO_BASE_OWNER_EXECUTION: 'MAINNET_OWNER_APPROVED', GRYLOO_BASE_RPC_URL: 'https://base.rpc.invalid/' };
  /** What the web sends the API and the API reads back. */
  const wire = (args: readonly unknown[]) => JSON.parse(JSON.stringify(args)) as readonly unknown[];
  type Broadcast = ReturnType<typeof expectedBroadcast>;
  async function firstBatch(patch: Partial<erc7710.Eip1559> = {}, delegate = erc4337.SIMPLE_7702_ACCOUNT_V0_8) {
    const owner = await evmWallet(), from = owner.address.toLowerCase(), base = { chainId: 8453n, nonce: 7n, maxPriorityFeePerGas: 1_000_000n, maxFeePerGas: 2_000_000_000n, gasLimit: 90_000n, to: from, value: 0n, data: '0x34fcd5be', ...patch };
    const tuple = { chainId: 8453, address: delegate, nonce: base.nonce + 1n }, authorization = erc4337.signedEip7702Authorization(tuple, await owner.signDigest(erc4337.eip7702AuthorizationHash(tuple)), from);
    const upgrade = await owner.signTransaction({ ...base, authorization }), plain = await owner.signTransaction(base), of = (tx: typeof upgrade): Broadcast => expectedBroadcast(decodeSignedEip1559(tx.raw)!.tx, tx.hash);
    return { from, upgrade, plain, expected: of(upgrade), ordinary: of(plain) };
  }
  /** The network, answering only what a broadcast asks it; `sent` is what reached `eth_sendRawTransaction`. */
  function network(hashes: Readonly<Record<string, string>>) {
    const sent: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: { body: string }) => {
      const { id, method, params } = JSON.parse(init.body) as { id: number; method: string; params: string[] };
      if (method === 'eth_sendRawTransaction') sent.push(params[0]!);
      const result = method === 'eth_chainId' ? '0x2105' : method === 'eth_sendRawTransaction' ? hashes[params[0]!] : null;
      return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { headers: { 'content-type': 'application/json' } });
    }));
    return sent;
  }
  const call = (args: readonly unknown[]) => flow.create(undefined as never, { env: ENV } as never).call('broadcast', args);

  it('passes the endpoint with the authorization its Review expects, and is sent once', async () => {
    const { upgrade, expected } = await firstBatch(), args = wire(['0x2105', upgrade.raw, expected]), sent = network({ [upgrade.raw]: upgrade.hash });
    expect(upgrade.raw.startsWith('0x04')).toBe(true); expect(expected.authorization).toMatchObject({ chainId: 8453, address: erc4337.SIMPLE_7702_ACCOUNT_V0_8.toLowerCase(), nonce: '8' });
    expect(flow.methods.broadcast!.validate(args)).toBe(true);
    expect(await call(args)).toEqual({ kind: 'HASH', hash: upgrade.hash }); expect(sent).toEqual([upgrade.raw]);
  });
  it('still takes an ordinary transaction, and neither type passes for the other', async () => {
    const { upgrade, plain, expected, ordinary } = await firstBatch(), valid = flow.methods.broadcast!.validate, sent = network({ [plain.raw]: plain.hash });
    expect(valid(wire(['0x2105', plain.raw, ordinary]))).toBe(true); expect(await call(wire(['0x2105', plain.raw, ordinary]))).toEqual({ kind: 'HASH', hash: plain.hash }); expect(sent).toEqual([plain.raw]);
    expect(valid(wire(['0x2105', plain.raw, { ...ordinary, authorization: expected.authorization }]))).toBe(false);
    expect(valid(wire(['0x2105', upgrade.raw, ordinary]))).toBe(false);
    for (const type of ['0x00', '0x01', '0x03', '0x05']) expect(valid(wire(['0x2105', type + upgrade.raw.slice(4), expected]))).toBe(false);
  });
  it('refuses an authorization that is not exactly the six fields for the chain it is sent on', async () => {
    const { upgrade, expected } = await firstBatch(), authorization = expected.authorization!, valid = (value: unknown, chain = '0x2105') => flow.methods.broadcast!.validate(wire([chain, upgrade.raw, { ...expected, authorization: value }]));
    expect(valid(authorization)).toBe(true); expect(valid(authorization, '0x1')).toBe(false);
    for (const wrong of [null, [], [authorization], 'x', {}, { ...authorization, extra: 1 }, { ...authorization, chainId: 0 }, { ...authorization, chainId: 1 }, { ...authorization, chainId: '8453' }, { ...authorization, address: '0x12' },
      { ...authorization, nonce: 8 }, { ...authorization, nonce: '-1' }, { ...authorization, nonce: '08' }, { ...authorization, yParity: 2 }, { ...authorization, yParity: '0' }, { ...authorization, r: '0x01' }, { ...authorization, s: undefined }]) expect(valid(wrong)).toBe(false);
  });
  it('sends nothing when the signed bytes differ from the Review in any field', async () => {
    const { upgrade, expected } = await firstBatch(), a = expected.authorization!, other = '0x' + '9'.repeat(40), sent = network({ [upgrade.raw]: upgrade.hash });
    const differs: readonly Partial<Broadcast>[] = [{ hash: '0x' + '1'.repeat(64) }, { from: other }, { to: other }, { value: '0x1' }, { data: '0x34fcd5bf' }, { nonce: '0x8' }, { gas: '0x1' }, { maxFeePerGas: '0x1' }, { maxPriorityFeePerGas: '0x1' },
      { authorization: { ...a, address: other } }, { authorization: { ...a, nonce: '9' } }, { authorization: { ...a, yParity: a.yParity ? 0 : 1 } }, { authorization: { ...a, r: '0x' + '1'.repeat(64) } }, { authorization: { ...a, s: '0x' + '1'.repeat(64) } }];
    for (const patch of differs) {
      const args = wire(['0x2105', upgrade.raw, { ...expected, ...patch }]);
      expect(flow.methods.broadcast!.validate(args)).toBe(true); await expect(call(args)).rejects.toThrow('FLOFI_WALLET_SIGNER_MISMATCH');
    }
    // The same bytes with one of them changed are not that owner's transaction, or no transaction at all.
    const at = upgrade.raw.length - 20, changed = upgrade.raw.slice(0, at) + (upgrade.raw[at] === '0' ? '1' : '0') + upgrade.raw.slice(at + 1);
    await expect(call(wire(['0x2105', changed, expected]))).rejects.toThrow(/^FLOFI_WALLET_(?:SIGNER_MISMATCH|SIGNED_TRANSACTION_INVALID)$/);
    expect(sent).toEqual([]);
  });
  it('never sends an upgrade that is not the address\'s own batch, even when Review and bytes agree', async () => {
    for (const tx of [await firstBatch({ to: '0x' + '2'.repeat(40) }), await firstBatch({ value: 1n }), await firstBatch({}, '0x' + '7'.repeat(40))]) {
      const sent = network({ [tx.upgrade.raw]: tx.upgrade.hash });
      await expect(call(wire(['0x2105', tx.upgrade.raw, tx.expected]))).rejects.toThrow('FLOFI_WALLET_SIGNER_MISMATCH'); expect(sent).toEqual([]);
    }
  });
});
