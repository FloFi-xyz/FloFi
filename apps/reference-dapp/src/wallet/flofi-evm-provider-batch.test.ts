// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01): EIP-5792 on FloFi Wallet's own provider. It says it can batch only when FloFi's server read so, takes only a bound workflow run's
 * reviewed batch, asks Privy for exactly one transaction of the address to itself, and says "nothing was sent" only when that is known.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { erc4337 } from '@defi-workflow-engine/reference-compiler';
import { OWN_BATCH_CAPABILITY, ownBatchTransaction, type OwnBatchFacts } from '../user-funded/own-batch';
import { bindFloFiSigning } from './flofi-wallet-channel';
import { createFloFiEvmProvider, type FloFiEvmDeps } from './flofi-evm-provider';

const OWNER = '0x' + 'ab'.repeat(20), TO = '0x' + '2'.repeat(40), HASH = '0x' + 'c'.repeat(64), RAW = '02' + 'f8'.repeat(40), ID = '0x' + 'd'.repeat(64), RUN = 'wfr_' + 'a'.repeat(26);
const SIGNING = { flow: 'base-wallet-batch', runId: RUN };
const FACTS: OwnBatchFacts = { accountKind: 'SIMPLE_7702_V0_8', delegate: erc4337.SIMPLE_7702_ACCOUNT_V0_8.toLowerCase(), nonce: '7', gas: '200000', maxFeePerGas: '2000000000', maxPriorityFeePerGas: '1000000', preparationId: 'a'.repeat(32) };
const REQUEST = { version: '2.0.0' as const, id: ID, chainId: '0x2105', from: OWNER, atomicRequired: true as const, calls: [{ to: TO, value: '0x0', data: '0xa9059cbb' }, { to: TO, value: '0x5', data: '0x' }] };
async function setup() {
  const deps = { request: vi.fn(async (): Promise<unknown> => ({ signedTransaction: RAW })), pendingNonce: vi.fn(), fees: vi.fn(), connected: vi.fn(),
    broadcast: vi.fn(async (): Promise<unknown> => ({ ok: true, value: { kind: 'HASH', hash: HASH } })),
    atomic: vi.fn(async (): Promise<unknown> => ({ ok: true, value: { '0x2105': 'supported', '0x1': 'unsupported' } })), receipt: vi.fn(async (): Promise<unknown> => ({ ok: true, value: null })) };
  const provider = createFloFiEvmProvider(OWNER, deps as unknown as FloFiEvmDeps);
  await provider.request({ method: 'eth_requestAccounts' });
  const send = (over: Record<string, unknown> = {}, bind: unknown = SIGNING) => {
    if (bind) bindFloFiSigning(provider, bind as typeof SIGNING);
    return provider.request({ method: 'wallet_sendCalls', params: [{ ...REQUEST, capabilities: { [OWN_BATCH_CAPABILITY]: FACTS }, ...over }] });
  };
  return { provider, deps, send };
}
const failure = async (promise: Promise<unknown>) => { try { await promise; } catch (error) { const e = error as { code?: unknown; message: string }; return [e.code, e.message]; } throw new Error('expected a failure'); };
afterEach(() => vi.restoreAllMocks());

describe('wallet_getCapabilities', () => {
  it('answers only what the server read, for its own address and FloFi\'s networks; never `ready`, never another capability', async () => {
    const { provider, deps } = await setup();
    expect(await provider.request({ method: 'wallet_getCapabilities', params: [OWNER, ['0x2105', '0x1', '0xa4b1', '0x14a34']] })).toEqual({ '0x2105': { atomic: { status: 'supported' } }, '0x1': { atomic: { status: 'unsupported' } } });
    expect(deps.atomic).toHaveBeenCalledWith(OWNER, ['0x2105', '0x1', '0xa4b1']);
    expect(await provider.request({ method: 'wallet_getCapabilities', params: [OWNER, ['0x14a34']] })).toEqual({});
    expect((await failure(provider.request({ method: 'wallet_getCapabilities', params: [TO, ['0x2105']] })))[0]).toBe(4100);
    deps.atomic.mockRejectedValueOnce(new Error('offline'));
    expect((await failure(provider.request({ method: 'wallet_getCapabilities', params: [OWNER] })))[0]).toBe(4100);
  });
});

describe('wallet_sendCalls', () => {
  it('one confirmation of one transaction of the address to itself, bound to the run; the same id comes back, and is known afterwards', async () => {
    const { provider, deps, send } = await setup(), tx = ownBatchTransaction(FACTS, REQUEST);
    expect(await send()).toEqual({ id: ID });
    expect(deps.request).toHaveBeenCalledTimes(1);
    expect((deps.request.mock.calls as unknown[][])[0]![0]).toMatchObject({ op: 'evm_sign_transaction', address: OWNER, signing: SIGNING,
      tx: { from: OWNER, to: OWNER, value: '0x0', data: tx.data, chainId: '0x2105', nonce: '0x7', gas: '0x30d40', maxFeePerGas: '0x77359400', maxPriorityFeePerGas: '0xf4240' } });
    expect(deps.broadcast).toHaveBeenCalledTimes(1);
    expect(await provider.request({ method: 'wallet_getCallsStatus', params: [ID] })).toMatchObject({ id: ID, status: 100, atomic: true, chainId: '0x2105' });
    for (const [status, code] of [['0x1', 200], ['0x0', 500]] as const) {
      deps.receipt.mockResolvedValueOnce({ ok: true, value: { transactionHash: HASH, status, blockNumber: '0x5', blockHash: HASH, gasUsed: '0x1' } });
      expect(await provider.request({ method: 'wallet_getCallsStatus', params: [ID] })).toMatchObject({ status: code, receipts: [{ transactionHash: HASH, status }] });
    }
    expect(await failure(send())).toEqual([5720, 'FLOFI_WALLET_ALREADY_SIGNED']);
    expect((await failure(provider.request({ method: 'wallet_getCallsStatus', params: ['0x' + 'e'.repeat(64)] })))[0]).toBe(5730);
    expect(deps.request).toHaveBeenCalledTimes(1);
  });
  it('anything but a bound, atomic, own batch asks Privy nothing', async () => {
    const { provider, deps, send } = await setup();
    for (const [over, bind, code] of [[{}, null, 4100], [{}, { flow: 'base-swap', runId: 'x' }, 4100], [{ version: '1.0' }, SIGNING, 4100], [{ from: TO }, SIGNING, 4100], [{ chainId: '0x1' }, SIGNING, 5710],
      [{ atomicRequired: false }, SIGNING, 5760], [{ capabilities: {} }, SIGNING, 4100], [{ capabilities: { [OWN_BATCH_CAPABILITY]: { ...FACTS, delegate: TO } } }, SIGNING, 4100],
      [{ capabilities: { [OWN_BATCH_CAPABILITY]: FACTS, paymasterService: { url: 'https://paymaster.invalid' } } }, SIGNING, 5700], [{ calls: [{ to: OWNER, value: '0x0', data: '0x' }] }, SIGNING, 4100],
      [{ calls: [] }, SIGNING, 4100], [{ id: 'short' }, SIGNING, 4100]] as const) expect((await failure(send(over, bind)))[0], JSON.stringify(over)).toBe(code);
    expect(deps.request).not.toHaveBeenCalled();
    // The batch's binding is not a permission to send it as a plain transaction whose parts nobody named.
    bindFloFiSigning(provider, SIGNING);
    expect(await failure(provider.request({ method: 'eth_sendTransaction', params: [{ from: OWNER, to: OWNER, value: '0x0', data: '0x', chainId: '0x2105', gas: '0x1' }] }))).toEqual([4100, 'FLOFI_WALLET_FLOW_NOT_SUPPORTED']);
    expect(deps.request).not.toHaveBeenCalled();
  });
  it('an optional capability it does not know is left unanswered, as EIP-5792 asks', async () => {
    const { send } = await setup();
    expect(await send({ capabilities: { [OWN_BATCH_CAPABILITY]: FACTS, other: { optional: true } } })).toEqual({ id: ID });
  });
  it('after the signature: FloFi\'s own refusal means nothing was sent; no answer means unknown; neither is a known batch', async () => {
    const { provider, deps, send } = await setup();
    deps.broadcast.mockResolvedValueOnce({ ok: false, code: 'FLOFI_WALLET_BATCH_NOT_RECORDED' });
    expect(await failure(send())).toEqual([4100, 'FLOFI_WALLET_BATCH_NOT_RECORDED']);
    for (const answer of [() => Promise.reject(new Error('socket')), () => Promise.resolve({ ok: true, value: { kind: 'UNKNOWN', code: 'FLOFI_WALLET_BROADCAST_UNCONFIRMED' } })]) {
      deps.broadcast.mockImplementationOnce(answer);
      expect((await failure(send()))[0]).not.toBe(4100);
    }
    expect((await failure(provider.request({ method: 'wallet_getCallsStatus', params: [ID] })))[0]).toBe(5730);
    expect(deps.broadcast).toHaveBeenCalledTimes(3);
  });
});
