// SPDX-License-Identifier: AGPL-3.0-only
import { eip5792, erc4337 } from '@defi-workflow-engine/reference-compiler';
import { describe, expect, it, vi } from 'vitest';
import type { ChainTransport } from '../delegation/chains.ts';
import { configuredEvmReadRpc } from '../server/bridge-read-rpc.ts';
import { evmCallsOf, type EvmGroupCalls } from './evm-calls.ts';
import { inspectWalletBatch } from './wallet-batch-investigation.ts';

const address = (byte: string) => '0x' + byte.repeat(20);
const hashOf = (byte: string) => '0x' + byte.repeat(32);
const owner = address('11'), router = address('22'), recipient = address('33');
const batchId = hashOf('ab'), hash = hashOf('aa'), anchor = hashOf('bb'), blockHash = hashOf('cc');
const chain = 'eip155:8453';
const word = (n: bigint) => n.toString(16).padStart(64, '0');

function fixture(amount = '3000000000000000') {
  const group: EvmGroupCalls = { chain, chainId: 8453, owner, steps: [], calls: [
    { kind: 'DEADLINE_GUARD', deadline: '300', router }, { kind: 'NATIVE_TRANSFER', to: recipient, amount },
  ] };
  const calls = evmCallsOf(group), request = eip5792.sendCallsRequest(8453, owner, calls, batchId);
  return { kind: 'EVM_WALLET_BATCH', group, request, owner, fromBlock: '10', fromBlockHash: anchor, ownerNonce: '34' };
}

function mock(prepared = fixture(), options: { status?: string; omitTrace?: boolean; nonce?: string; finalized?: string;
  otherTransfer?: boolean; bundled?: boolean; opReverted?: boolean; conflictingOp?: boolean; noReceipt?: boolean; archiveError?: boolean;
  inconsistentFinalized?: boolean; outerReverted?: boolean; wrongEntryPointCall?: boolean } = {}) {
  const ownerInput = erc4337.batchCallData(evmCallsOf(prepared.group)), entryPoint = erc4337.ENTRY_POINT_V0_7;
  const from = options.bundled ? address('44') : owner, to = options.bundled ? entryPoint : owner, input = options.bundled ? '0xabcd' : ownerInput;
  const status = options.status ?? '0x1';
  const event = { address: entryPoint, topics: [erc4337.USER_OPERATION_EVENT_TOPIC, hashOf('dd'), '0x' + owner.slice(2).padStart(64, '0'), '0x' + word(0n)],
    data: '0x' + word(0n) + word(options.opReverted || options.outerReverted ? 0n : 1n) + word(1n) + word(1n) };
  const calls = prepared.request.calls.map((c, i) => ({ type: 'CALL', from: owner, to: c.to, input: c.data ?? '0x',
    value: options.otherTransfer && i === 1 ? '0x1' : c.value }));
  const rpc = vi.fn(async (method: string, params: readonly unknown[]) => {
    switch (method) {
      case 'eth_getBlockByNumber':
        if (params[0] === 'finalized') return { number: options.finalized ?? '0x20', hash: hashOf('ef'), timestamp: '0x200' };
        if (params[0] === '0x20') return { number: '0x20', hash: hashOf(options.inconsistentFinalized ? 'ed' : 'ef'), timestamp: '0x200' };
        if (params[0] === '0xa') return { number: '0xa', hash: anchor, timestamp: '0x100' };
        if (params[0] === '0xb') return { number: '0xb', hash: blockHash, timestamp: '0x101', transactions: [hash] };
        break;
      case 'eth_getTransactionCount':
        if (options.archiveError) throw new Error('archive state missing');
        return options.nonce ?? '0x22';
      case 'eth_getTransactionByHash': return { hash, from, to, input, value: '0x0', nonce: '0x22', blockHash, blockNumber: '0xb' };
      case 'eth_getTransactionReceipt': return options.noReceipt ? null : { transactionHash: hash, from, to, status, blockHash, blockNumber: '0xb',
        logs: options.bundled ? options.conflictingOp ? [event, event] : [event] : [] };
      case 'debug_traceTransaction':
        if (options.omitTrace) throw new Error('unsupported trace');
        return { type: 'CALL', from, to, input, value: '0x0', calls: options.bundled
          ? [{ type: 'CALL', from: entryPoint, to: entryPoint, input: options.wrongEntryPointCall ? '0x12345678' : '0x0042dc53',
            value: '0x0', ...options.outerReverted ? { error: 'execution reverted' } : {}, calls: [
            { type: 'CALL', from: entryPoint, to: owner, input: ownerInput, value: '0x0',
              ...(options.opReverted ? { error: 'execution reverted' } : { calls }) },
          ] }] : calls };
    }
    throw new Error('unexpected RPC call ' + method);
  });
  const transport: ChainTransport = { chain, provenance: 'MOCKED', rpc };
  return { transport, rpc };
}
const now = new Date('2026-12-01T10:00:00Z'), settledAt = new Date('2026-11-28T10:00:00Z');
const check = (transport: ChainTransport, overrides: Partial<Parameters<typeof inspectWalletBatch>[1]> = {}) => inspectWalletBatch(transport,
  { prepared: fixture(), owner, batchId, walletStatus: { batchId, hash }, now, settledAt, declined: false, ...overrides });

describe('unanswered native Wallet Batch investigation', () => {
  it('requires a finalized receipt and a trace of the exact native value, recipient and deadline guard', async () => {
    const { transport, rpc } = mock();
    expect(await check(transport)).toEqual({ outcome: 'UNRESOLVED', candidate: 'CONFIRMED_EXECUTION', code: 'WALLET_BATCH_CALLS_VERIFIED', block: '11', blockHash });
    expect(rpc.mock.calls.every(([method]) => ['eth_getBlockByNumber', 'eth_getTransactionByHash', 'eth_getTransactionReceipt', 'debug_traceTransaction'].includes(method))).toBe(true);
    expect(await check(mock(fixture(), { otherTransfer: true }).transport)).toMatchObject({ outcome: 'UNRESOLVED', code: 'WALLET_BATCH_CALLS_UNBOUND' });
    expect(await check(mock(fixture(), { finalized: '0xa' }).transport)).toMatchObject({ outcome: 'UNRESOLVED', code: 'WALLET_BATCH_RECEIPT_NOT_FINAL' });
    expect(await check(mock(fixture(), { inconsistentFinalized: true }).transport)).toMatchObject({ outcome: 'UNRESOLVED', code: 'WALLET_BATCH_RECEIPT_UNBOUND' });
    expect(await check(mock(fixture(), { omitTrace: true }).transport)).toMatchObject({ outcome: 'UNRESOLVED', code: 'WALLET_BATCH_TRACE_UNAVAILABLE' });
  });

  it.each(['eth_getBlockByNumber', 'debug_traceTransaction'])('checks the fallback when the primary returns a malformed %s result', async badMethod => {
    const { rpc } = mock();
    const primary = 'https://primary.test/rpc', fallback = 'https://archive.test/rpc';
    const read = configuredEvmReadRpc(8453, [primary, fallback],
      ['eth_chainId', 'eth_getBlockByNumber', 'eth_getTransactionByHash', 'eth_getTransactionReceipt', 'debug_traceTransaction'],
      { GRYLOO_RPC_READ_PROFILE: 'dedicated' }, async (url, init) => {
        const { method, params } = JSON.parse(String(init?.body)) as { method: string; params: readonly unknown[] };
        const result = method === 'eth_chainId' ? '0x2105' : url === primary && method === badMethod ? {} : await rpc(method, params);
        return Response.json({ jsonrpc: '2.0', id: 1, result });
      });
    expect(await check({ chain, provenance: 'MOCKED', rpc: read.read, withReadProvider: read.within })).toMatchObject({
      outcome: 'UNRESOLVED', candidate: 'CONFIRMED_EXECUTION', block: '11',
    });
  });

  it('keeps an identical owner nonce on a different native payment from attributing its transaction to this batch', async () => {
    expect(await check(mock(fixture('1000000000000000')).transport)).toMatchObject({ outcome: 'UNRESOLVED', code: 'WALLET_BATCH_CALLS_UNBOUND' });
    expect(await check(mock().transport, { walletStatus: { batchId: hashOf('99'), hash } })).toMatchObject({ outcome: 'UNRESOLVED', code: 'WALLET_BATCH_STATUS_ID_MISMATCH' });
  });

  it('says why the batch\'s window decided nothing, never only that the owner\'s number advanced; an artifact it cannot prove still falls to that number', async () => {
    // Production, 2026-12-27: both incidents answered "nonce advanced" while the reason was a provider that refused the reads.
    for (const options of [{}, { nonce: '0x23' }, { archiveError: true }])
      expect(await check(mock(fixture(), options).transport, { walletStatus: null })).toMatchObject({ outcome: 'UNRESOLVED', code: 'BATCH_WINDOW_RPC_UNAVAILABLE' });
    const p = fixture(), group = { ...p.group, calls: p.group.calls.slice(1) }, undated = { ...p, group, request: eip5792.sendCallsRequest(8453, owner, evmCallsOf(group), batchId) };
    expect(await check(mock(undated).transport, { prepared: undated, walletStatus: null })).toMatchObject({ outcome: 'UNRESOLVED', code: 'WALLET_BATCH_ORIGINAL_STATUS_NEEDED' });
    expect(await check(mock(undated, { nonce: '0x23' }).transport, { prepared: undated, walletStatus: null })).toMatchObject({ outcome: 'UNRESOLVED', code: 'WALLET_BATCH_OWNER_NONCE_ADVANCED' });
  });

  it('distinguishes a finalized exact revert from missing evidence and leaves native decline-proof intact', async () => {
    expect(await check(mock(fixture(), { status: '0x0' }).transport)).toMatchObject({ outcome: 'UNRESOLVED', candidate: 'CONFIRMED_FAILURE', code: 'WALLET_BATCH_REVERT_VERIFIED' });
    expect(await check(mock().transport, { prepared: { ...fixture(), fromBlockHash: undefined } })).toMatchObject({ outcome: 'UNRESOLVED', candidate: 'CONFIRMED_EXECUTION' });
    expect(await check(mock(fixture(), { noReceipt: true }).transport)).toMatchObject({ outcome: 'UNRESOLVED', code: 'WALLET_BATCH_RECEIPT_UNAVAILABLE' });
    expect(await check(mock().transport, { walletStatus: null, declined: true })).toMatchObject({ outcome: 'UNRESOLVED', code: 'DECLINE_PROOF_NATIVE_VALUE' });
  });

  it('ties an ERC-4337 outcome to a unique matching sender execution and event', async () => {
    expect(await check(mock(fixture(), { bundled: true }).transport)).toMatchObject({ outcome: 'UNRESOLVED', candidate: 'CONFIRMED_EXECUTION' });
    expect(await check(mock(fixture(), { bundled: true, opReverted: true }).transport)).toMatchObject({ outcome: 'UNRESOLVED', candidate: 'CONFIRMED_FAILURE' });
    expect(await check(mock(fixture(), { bundled: true, outerReverted: true }).transport)).toMatchObject({ outcome: 'UNRESOLVED', candidate: 'CONFIRMED_FAILURE' });
    expect(await check(mock(fixture(), { bundled: true, wrongEntryPointCall: true }).transport)).toMatchObject({ outcome: 'UNRESOLVED', code: 'WALLET_BATCH_USER_OPERATION_UNBOUND' });
    expect(await check(mock(fixture(), { bundled: true, conflictingOp: true }).transport)).toMatchObject({ outcome: 'UNRESOLVED', code: 'WALLET_BATCH_USER_OPERATION_UNBOUND' });
  });

  it('accepts a distinct provider batch id as the operator’s report for the stored request', async () => {
    const walletStatus = { batchId: 'ProviderBatch_7', requestId: batchId, hash };
    expect(await check(mock().transport, { walletStatus })).toMatchObject({ outcome: 'UNRESOLVED', candidate: 'CONFIRMED_EXECUTION' });
    expect(await check(mock().transport, { walletStatus: { ...walletStatus, requestId: hashOf('99') } }))
      .toMatchObject({ outcome: 'UNRESOLVED', code: 'WALLET_BATCH_STATUS_ID_MISMATCH' });
  });

});
