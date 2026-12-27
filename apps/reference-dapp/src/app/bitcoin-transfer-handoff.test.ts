// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-005: a native BTC run bound to an approval pays exactly what the approval names: every recipient, every amount, nobody else. The
 * comparison is made before a run is created and again before the wallet is asked to sign. Every service is a double; nothing is signed or sent.
 */
import { BITCOIN_MAINNET } from '@defi-workflow-engine/workflow-contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthoredBatchPayment } from '../domain/batch-payment-authoring';
import { createBitcoinTransferNodeFrom } from '../domain/bitcoin-transfer-authoring';
import { initialWorkflow } from '../domain/initial-workflow';

const f = vi.hoisted(() => ({ workflow: null as unknown, status: null as unknown, runIds: [] as string[], bindRuns: vi.fn(), calls: [] as { method: string; args: readonly unknown[] }[], refuse: null as string | null }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('../server/approval-surface', () => ({ approvalSurface: async () => ({ handoffs: { bindRuns: f.bindRuns, forClaimant: async () => ({ runIds: f.runIds }) } }) }));
vi.mock('../server/session-principal', () => ({ currentWalletPrincipals: async () => [{ namespace: 'eip155', address: '0x1' }] }));
vi.mock('../server/automation-operation', () => ({ remoteApproval: vi.fn(), remoteAutomationRecovery: () => false }));
vi.mock('../platform/approve', () => ({ resumeApproval: async () => ({ workflow: f.workflow, view: {} }) }));
vi.mock('../server/bitcoin-wallet/ownership', () => ({ provenBitcoinWallet: async (_token: string | null, owner: string) => ({ accountId: 'acct_1', address: owner, wallet: 'XVERSE', publicKey: 'aa' }),
  signedInAccount: async () => ({ session: { accountId: 'acct_1' } }) }));
vi.mock('./cloud-flow', () => ({ cloudFlow: async (_flow: string, method: string, args: readonly unknown[]) => { f.calls.push({ method, args }); if (method === 'begin' && f.refuse) return { ok: false, code: f.refuse }; return { ok: true, value: method === 'status' ? f.status : { id: `btctx-${'1'.repeat(32)}`, review: {} } }; } }));

const { bitcoinTransferBegin, bitcoinTransferBump, bitcoinTransferSimulate } = await import('./bitcoin-transfer-action');
const OWNER = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', R = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', X = '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', HANDOFF = 'apr_' + 'a'.repeat(26), RUN = `btctx-${'1'.repeat(32)}`;
const pays = (...payments: (readonly [string, string])[]) => ({ recipient: payments[0]![0], amount: { kind: 'SATS' as const, sats: payments.reduce((sum, [, sats]) => sum + Number(sats), 0).toString() },
  ...payments.length > 1 ? { payments: payments.map(([recipient, amountSats]) => ({ recipient, amountSats })) } : {} });
const workflowOf = (node: unknown) => ({ ...initialWorkflow, nodes: [node], resourceEdges: [] });
const SINGLE = workflowOf(createBitcoinTransferNodeFrom('send', { asset: 'BTC', amount: '0.001', recipient: R }));
const BATCH = workflowOf(createAuthoredBatchPayment('batch', { network: 'Bitcoin', asset: 'BTC', payments: [{ recipient: R, amount: '0.0004' }, { recipient: X, amount: '0.0006' }] }));
const made = (method: string) => f.calls.some(call => call.method === method);
beforeEach(() => { f.calls = []; f.runIds = [RUN]; f.bindRuns.mockReset(); f.bindRuns.mockResolvedValue(undefined); });

const CASES: readonly [string, unknown, ReturnType<typeof pays>, boolean][] = [
  ['the one payment it names', SINGLE, pays([R, '100000']), true],
  ['the same total split with someone else', SINGLE, pays([R, '50000'], [X, '50000']), false],
  ['every payment of its batch', BATCH, pays([R, '40000'], [X, '60000']), true],
  ['its batch with two amounts exchanged', BATCH, pays([R, '60000'], [X, '40000']), false],
  ['its batch in one payment', BATCH, pays([R, '100000']), false],
];
describe.each(CASES)('an approval and %s', (_name, workflow, request, allowed) => {
  it('simulates only when they are the same payments, and an estimate is not yet the approval’s run', async () => {
    f.workflow = workflow;
    const result = await bitcoinTransferSimulate(null, { owner: OWNER, ...request }, HANDOFF);
    expect(result).toMatchObject(allowed ? { ok: true } : { ok: false, code: 'HANDOFF_WORKFLOW_MISMATCH' });
    expect(made('simulate')).toBe(allowed); expect(f.bindRuns).not.toHaveBeenCalled();
  });
  it('asks the wallet only when they are the same payments and the run is the approval’s own', async () => {
    f.workflow = workflow;
    const { recipient, amount, payments } = request;
    f.status = { review: { network: BITCOIN_MAINNET, wallet: 'XVERSE', owner: OWNER, handoffId: HANDOFF, recipient, amountSats: amount.sats, ...payments ? { payments } : {} } };
    expect(await bitcoinTransferBegin(null, RUN, OWNER)).toMatchObject({ ok: allowed }); expect(made('begin')).toBe(allowed); expect(f.bindRuns).toHaveBeenCalledTimes(allowed ? 1 : 0); if (allowed) expect(f.bindRuns).toHaveBeenCalledWith(HANDOFF, [RUN]);
    // An approval that can hold no more runs takes none in, and nothing is signed for it.
    f.calls = []; f.runIds = [];
    expect(await bitcoinTransferBegin(null, RUN, OWNER)).toMatchObject({ ok: false, code: 'HANDOFF_WORKFLOW_MISMATCH' }); expect(made('begin')).toBe(false);
  });
});

it('a fee raise binds its run when it is signed, not when it is previewed, and a full approval never stops it', async () => {
  f.status = { review: { owner: OWNER, handoffId: HANDOFF } };
  expect(await bitcoinTransferBump(null, { id: RUN, kind: 'RBF', fee: { kind: 'CUSTOM', satPerVbyte: 20 } })).toMatchObject({ ok: true }); expect(f.bindRuns).not.toHaveBeenCalled();
  f.status = { review: { network: BITCOIN_MAINNET, wallet: 'XVERSE', owner: OWNER, handoffId: HANDOFF, recovery: { kind: 'RBF', of: RUN }, recipient: R, amountSats: '1' } }; f.runIds = []; f.bindRuns.mockRejectedValue(new Error('full'));
  expect(await bitcoinTransferBegin(null, RUN, OWNER)).toMatchObject({ ok: true }); expect(f.bindRuns).toHaveBeenCalledWith(HANDOFF, [RUN]); expect(made('begin')).toBe(true);
  // One that is refused (the first version confirmed meanwhile) is never one of the approval's runs.
  f.bindRuns.mockClear(); f.refuse = 'BITCOIN_FEE_BUMP_CONFIRMED';
  try { expect(await bitcoinTransferBegin(null, RUN, OWNER)).toMatchObject({ ok: false, code: 'BITCOIN_FEE_BUMP_CONFIRMED' }); expect(f.bindRuns).not.toHaveBeenCalled(); } finally { f.refuse = null; }
});

it('refuses another proven Bitcoin connector for the same address before binding or reserving', async () => {
  f.status = { review: { network: BITCOIN_MAINNET, wallet: 'UNISAT', owner: OWNER, handoffId: HANDOFF } };
  expect(await bitcoinTransferBegin(null, RUN, OWNER)).toMatchObject({ ok: false, code: 'BITCOIN_TRANSFER_WALLET_CHANGED' });
  expect(made('begin')).toBe(false);
  expect(f.bindRuns).not.toHaveBeenCalled();
});
