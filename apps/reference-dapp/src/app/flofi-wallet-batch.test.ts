// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01): the real server actions behind FloFi Wallet's batches. Broadcast: the run records the transaction before it is sent, a batch that
 * could not be recorded is never sent, and one that was recorded is answered as sent or unknown, never as "nothing was sent". Capabilities and
 * receipts: only for the account's own addresses, only what the chain answered. The account host, the gate, the store and the network are doubles.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { erc4337, erc7710 } from '@defi-workflow-engine/reference-compiler';
import { evmWallet } from '../delegation/delegation.test-harness';
import { delegatedCode } from '../user-funded/own-batch';

const f = vi.hoisted(() => ({ order: [] as string[], recorded: true as boolean | Error, sent: { kind: 'HASH' } as unknown, closed: null as string | null, claims: new Set<string>(), owner: '',
  match: {} as Record<string, unknown>, recordedWith: [] as unknown[], code: (() => '0x') as (chainId: number) => string | Error, rpc: vi.fn(), off: new Set<number>() }));
vi.mock('../server/session-principal', () => ({ requestOrigin: vi.fn(), currentSolanaSession: vi.fn(), currentWalletSession: vi.fn() }));
vi.mock('../accounts/account-host', () => ({ currentAccountSession: async () => ({ accountId: 'account', sessionId: 'session' }),
  accountHost: async () => ({ privy: {}, store: { wallets: async () => [{ id: 'evm', ecosystem: 'evm', address: f.owner, origin: 'generated', provider: 'privy' }] } }) }));
vi.mock('../server/managed-signing', async original => ({ ...await original<typeof import('../server/managed-signing')>(), resolveManagedSigning: async () => ({ ok: true, value: f.match }) }));
vi.mock('./flofi-wallet-signing', async original => ({ ...await original<typeof import('./flofi-wallet-signing')>(),
  managedOwnerDeliveryRefusal: async () => null, managedEvmBroadcastRefusal: async () => { f.order.push('open'); return f.closed; },
  claimAttempt: async (_store: unknown, kind: string, attempt: string) => { f.order.push('claim'); return !f.claims.has(kind + attempt) && Boolean(f.claims.add(kind + attempt)); },
  recordManagedBatch: async (...input: unknown[]) => { f.order.push('record'); f.recordedWith = input; if (f.recorded instanceof Error) throw f.recorded; return f.recorded; },
  managedEvmBroadcast: async () => { f.order.push('send'); if (f.sent instanceof Error) throw f.sent; return f.sent; },
  managedEvmAccountCode: async (chainId: number) => { const code = f.code(chainId); if (code instanceof Error) throw code; return code; },
  groupTransport: async (chainId: number) => f.off.has(chainId) ? null : { rpc: f.rpc } }));
const { floFiEvmAtomic, floFiEvmBatchReceipt, floFiEvmBroadcast } = await import('./flofi-wallet-action');

const RUN = 'wfr_' + 'a'.repeat(26), SIGNING = { flow: 'base-wallet-batch', runId: RUN }, wallet = await evmWallet(), OWNER = wallet.address.toLowerCase(), BATCH = { groupIndex: 0, preparationId: 'a'.repeat(32) };
const signed = await wallet.signTransaction({ chainId: 8453n, nonce: 7n, maxPriorityFeePerGas: 1n, maxFeePerGas: 2n, gasLimit: 200_000n, to: OWNER, value: 0n, data: '0x34fcd5be' } satisfies erc7710.Eip1559);
beforeEach(() => {
  vi.stubEnv('FLOFI_EXECUTION_PAUSED', 'false');
  Object.assign(f, { order: [], recorded: true, sent: { kind: 'HASH', hash: signed.hash }, closed: null, owner: OWNER, recordedWith: [], code: () => '0x' });
  f.claims.clear(); f.off.clear(); f.rpc.mockReset();
  f.match = { owner: OWNER, attempt: `base-wallet-batch:${RUN}:g0:${BATCH.preparationId}`, expiresAtMs: Date.parse('2999-01-01T00:00:00Z'), evm: { chainId: 8453 }, batch: BATCH, summary: {} };
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('MASTER-002 P01: FloFi records a batch, then sends it once', () => {
  it('in that order, with the transaction\'s own hash; a second broadcast of it is refused', async () => {
    expect(await floFiEvmBroadcast(SIGNING, signed.raw)).toEqual({ ok: true, value: { kind: 'HASH', hash: signed.hash } });
    expect(f.order).toEqual(['open', 'claim', 'record', 'send']);
    expect(f.recordedWith).toEqual([RUN, BATCH, signed.hash]);
    expect(await floFiEvmBroadcast(SIGNING, signed.raw)).toEqual({ ok: false, code: 'FLOFI_WALLET_ALREADY_SIGNED' });
    expect(f.order.filter(x => x === 'send')).toHaveLength(1);
  });
  it('not recorded, or the record failed: nothing is sent', async () => {
    f.recorded = false;
    expect(await floFiEvmBroadcast(SIGNING, signed.raw)).toEqual({ ok: false, code: 'FLOFI_WALLET_BATCH_NOT_RECORDED' });
    f.claims.clear(); f.recorded = new Error('connection terminated');
    expect((await floFiEvmBroadcast(SIGNING, signed.raw)).ok).toBe(false);
    expect(f.order).not.toContain('send');
  });
  it('a network closed for sending is found before anything is claimed or recorded', async () => {
    f.closed = 'EXECUTION_NOT_ENABLED';
    expect(await floFiEvmBroadcast(SIGNING, signed.raw)).toEqual({ ok: false, code: 'EXECUTION_NOT_ENABLED' });
    expect(f.order).toEqual(['open']);
  });
  it('recorded, then the network did not answer: unknown, never "nothing was sent", and never sent again', async () => {
    f.sent = new Error('socket hang up');
    expect(await floFiEvmBroadcast(SIGNING, signed.raw)).toEqual({ ok: true, value: { kind: 'UNKNOWN', code: 'FLOFI_WALLET_BROADCAST_UNCONFIRMED' } });
    expect(f.order).toEqual(['open', 'claim', 'record', 'send']);
  });
  it('any other transaction is sent as before: no record', async () => {
    delete f.match.batch;
    expect(await floFiEvmBroadcast({ flow: 'robinhood-swap', runId: 'rhs-' + 'a'.repeat(24) }, signed.raw)).toMatchObject({ ok: true });
    expect(f.order).not.toContain('record');
  });
});

describe('MASTER-002 P01: what FloFi Wallet may say it can do', () => {
  it('supported only where this address is a reviewed smart account; unreadable chains are left out; testnets are never answered', async () => {
    f.code = chainId => chainId === 8453 ? delegatedCode(erc4337.SIMPLE_7702_ACCOUNT_V0_8) : chainId === 42161 ? delegatedCode(erc4337.DELEGATOR_IMPLEMENTATION) : chainId === 1 ? '0xef0100' + '12'.repeat(20) : new Error('RPC');
    expect(await floFiEvmAtomic(wallet.address, ['0x2105', '0xa4b1', '0x1', '0x1237', '0x14a34'])).toEqual({ ok: true, value: { '0x2105': 'supported', '0xa4b1': 'supported', '0x1': 'unsupported' } });
  });
  it('another account\'s address is refused', async () => {
    expect(await floFiEvmAtomic('0x' + '9'.repeat(40), ['0x2105'])).toEqual({ ok: false, code: 'FLOFI_WALLET_ACCOUNT_MISMATCH' });
  });
  it('a receipt is the chain\'s own answer, or null; a disabled network or a malformed hash is refused', async () => {
    const receipt = { status: '0x1', blockNumber: '0x5', blockHash: '0x' + 'b'.repeat(64), gasUsed: '0x5208' };
    f.rpc.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...receipt, logs: ['x'] });
    expect(await floFiEvmBatchReceipt('0x2105', signed.hash)).toEqual({ ok: true, value: null });
    expect(await floFiEvmBatchReceipt('0x2105', signed.hash)).toEqual({ ok: true, value: { transactionHash: signed.hash, ...receipt } });
    expect(await floFiEvmBatchReceipt('0x2105', '0x12')).toEqual({ ok: false, code: 'FLOFI_WALLET_REQUEST_INVALID' });
    f.off.add(8453);
    expect(await floFiEvmBatchReceipt('0x2105', signed.hash)).toEqual({ ok: false, code: 'FLOFI_WALLET_NETWORK_UNSUPPORTED' });
  });
});
