// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The /approve panel's owner-funded EIP-5792 batch path, driven through the panel's own buttons (no DOM: React's hooks are stubbed and each
 * click handler is taken from the rendered element tree). Every server action and the wallet are in-process doubles; nothing leaves the process.
 *
 *   B1  the "may have been sent" attempt marker is written only when the wallet is asked to send (`onSending`), so a failure before that
 *       request never makes the group unsendable; a request whose answer was lost is never sent again. Every send double checks, when it is
 *       entered and before it calls `onSending`, that no marker is stored yet (the timing itself is under test)
 *   B2  the wallet's capabilities are read for its selected account (the send-time account check is the safety guarantee)
 *   B3  a batch the wallet already holds is recorded BEFORE the group is prepared again (a refused re-preparation never hides it), and a lost
 *       answer for a group whose (fixed) batch id the wallet does not know is refused without preparing again
 *   B4  another tab of this browser: its attempt found the moment the wallet would be asked stops this tab's request, and a failure that proves
 *       this tab sent nothing never deletes it
 *   B5  the Editor (same origin) handing the same run's group to the wallet: its record counts as this page's own attempt
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';

vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, useState: (v: unknown) => [typeof v === 'function' ? (v as () => unknown)() : v, () => undefined],
    useRef: (v: unknown) => ({ current: v }), useEffect: () => undefined };
});
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ t: (key: string, ...args: string[]) => key.replace(/\{(\d+)\}/g, (_, i: string) => args[Number(i)] ?? '') }) }));
const server = vi.hoisted(() => ({ status: vi.fn(async (): Promise<unknown> => { throw new Error('NOT_CALLED_HERE'); }), prepare: vi.fn(), authorize: vi.fn(), report: vi.fn(), start: vi.fn(), decline: vi.fn() }));
vi.mock('../app/approve-action', () => {
  const never = async () => { throw new Error('NOT_CALLED_HERE'); };
  return { authorizeWorkflowRunHandoff: never, cancelWorkflowRunHandoff: never, continueWorkflowRunHandoff: never, resumeWorkflowRunHandoff: never,
    reviewWorkflowRunAuthorization: never, startWorkflowRunHandoff: never, workflowRunStatusHandoff: server.status,
    prepareUserFundedGroup: server.prepare, authorizeUserFundedGroup: server.authorize, reportUserFundedBatch: server.report, reportUserFundedRejection: server.decline,
    startUserFundedWorkflowRun: server.start };
});
const browser = vi.hoisted(() => ({ own: vi.fn(), send: vi.fn(), hashes: vi.fn(), profile: vi.fn(), accounts: vi.fn(), signSolana: vi.fn() }));
vi.mock('./user-funded-browser', () => ({ evmWalletKind: () => 'INJECTED', batchHandout: () => undefined, batchSponsorshipOf: () => null, keepBatchHandout: () => undefined, sendOwnBatch: browser.own, sendWalletBatch: browser.send, walletBatchHashes: browser.hashes, walletProfile: browser.profile,
  revokeUserOperation: vi.fn(), signSolanaGroup: browser.signSolana, signUserOperation: vi.fn(), isCirclePaid: () => false }));
vi.mock('../wallet/evm-discovery', () => {
  const provider = { request: async ({ method }: { method: string }) => method === 'eth_accounts' ? browser.accounts() : null };
  return { chosenEvmProvider: () => provider, injected: () => provider };
});
vi.mock('./delegation-browser', () => ({ signWorkflowGrant: vi.fn() }));
/** BUILD-FLOFI-WALLET-PARITY-MASTER-001: the connected Solana session, and why FloFi Wallet cannot sign here (null: it can, or another wallet signs). */
const signer = vi.hoisted(() => ({ session: null as unknown, issue: vi.fn((): string | null => null) }));
vi.mock('../state/jupiter-store', () => ({ useOptionalJupiter: () => signer.session ? { session: signer.session } : null }));
vi.mock('../accounts/privy-context', async original => ({ ...await original<object>(), floFiSignerIssue: signer.issue }));
const { WorkflowRunPanel } = await import('./workflow-run-panel');
import type { WorkflowRunClaim } from '../platform/workflow-run-approvals';

const APPROVAL = 'apr_' + 'a'.repeat(26), OWNER = '0x' + 'aB'.repeat(20), GROUP_ID = '0x' + '12'.repeat(32), ANSWERED = '0x' + '34'.repeat(32);
const HASH = '0x' + 'ef'.repeat(32), ATTEMPTS = 'flofi.approve-batch-attempts.v1', KEY = `${APPROVAL}:0`;
const PROPOSAL = { reported: true };
type Group = WorkflowRunClaim['run']['groups'][number];
const group = (patch: Partial<Group> = {}): Group => ({ index: 0, chain: 'eip155:8453', strategy: 'EVM_WALLET_BATCH', signing: 'UPFRONT', steps: [0, 1], state: 'PREPARED',
  awaitsDelivery: null, code: null, validUntil: null, feePayer: OWNER, maxFee: null, gasPaid: null, submissions: [], batchId: GROUP_ID, signed: false, planned: null, ...patch });
function claim(run: Partial<WorkflowRunClaim['run']>): WorkflowRunClaim {
  const step = (index: number) => ({ index, action: 'swap', state: 'PENDING', flow: 'base-swap', stepWorkflowHash: null, code: null, bound: null, outcome: null });
  return { step: null, stepWallet: null,
    run: { workflowRunId: 'wfr_' + 'a'.repeat(26), approvalId: APPROVAL, state: 'RUNNING', mode: 'USER_FUNDED', stepCount: 2, currentStep: 0, code: null,
      workflowHash: '0x' + '1'.repeat(64), expiresAt: '2026-11-10T00:00:00.000Z', completedAt: null, createdAt: '2026-11-09T00:00:00.000Z', updatedAt: '2026-11-09T00:00:00.000Z',
      stepsVisible: true, steps: [step(0), step(1)], nextAction: 'OWNER_SIGNS_GROUP', groups: [group()], authority: 'NONE', note: null, ...run },
    plan: { stepCount: 2, confirmEachStep: { available: true, reason: null, walletConfirmationsAtLeast: 2, walletNamespaces: ['eip155'] },
      delegatedSingleAuthorization: { available: false, reason: 'EXECUTOR_FUNDED_GAS_RETIRED', walletSignatures: 0, passkeyAssertions: 0, enrollments: [], ownerKnown: true },
      userFunded: { available: true, reason: null, groups: [{ index: 0, namespace: 'eip155', chain: 'eip155:8453', steps: [], stepFrom: 0, stepTo: 1, strategy: 'EVM_WALLET_BATCH',
        signing: 'UPFRONT', awaitsDelivery: null, interactions: 1, setup: [], downgrades: [], feePayer: 'OWNER_WALLET' }], interactions: null, feePayer: 'OWNER_WALLET', wallets: 'REPORTED' },
      recommended: 'USER_FUNDED', steps: [], bindings: [], notes: [] } } as unknown as WorkflowRunClaim;
}

/** Renders the panel once and clicks the button whose text starts with `label`; resolves once the action reported to the page. */
async function click(c: WorkflowRunClaim, label: string) {
  const onProposal = vi.fn(), onError = vi.fn();
  const tree = WorkflowRunPanel({ claim: c, approvalId: APPROVAL, secret: null, onProposal, onError }) as ReactElement;
  const text = (node: ReactNode): string => typeof node === 'string' ? node : Array.isArray(node) ? node.map(text).join('') : '';
  const buttons: { label: string; onClick: () => void }[] = [];
  const walk = (node: ReactNode): void => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== 'object' || !('props' in node)) return;
    const props = (node as ReactElement<{ children?: ReactNode; onClick?: () => void }>).props;
    if ((node as ReactElement).type === 'button' && props.onClick) buttons.push({ label: text(props.children), onClick: props.onClick });
    walk(props.children);
  };
  walk(tree);
  const button = buttons.find(b => b.label.startsWith(label));
  if (!button) throw new Error(`no button "${label}" among ${JSON.stringify(buttons.map(b => b.label))}`);
  button.onClick();
  await vi.waitFor(() => expect(onProposal.mock.calls.length + onError.mock.calls.length).toBe(1));
  return { proposal: onProposal.mock.calls[0]?.[0] ?? null, error: onError.mock.calls[0]?.[0] ?? null };
}
const attempts = () => JSON.parse(storage.get(ATTEMPTS) ?? '{}') as Record<string, { at: string; batchId?: string; nonce?: string }>;
const storage = new Map<string, string>();
const PREPARED = { ok: true, value: { feePayer: OWNER, prepared: { kind: 'EVM_WALLET_BATCH', request: { version: '2.0.0', id: GROUP_ID, chainId: '0x2105', from: OWNER,
  atomicRequired: true, calls: [{ to: '0x' + '56'.repeat(20), value: '0x0', data: '0x095ea7b3' }] } } } };
const AUTHORIZE = 'Authorize Steps 1–2 now';
/** The attempt each send found stored for the group WHEN IT WAS ENTERED, before calling `onSending`: always none (checked after each test). */
const onEntry: unknown[] = [];
/** How many requests reached the wallet (a send double counts one only after `onSending` returned, as `sendWalletBatch` does). */
let walletSent = 0;
/** The wallet's send double: notes the stored attempt on entry, then `then` decides (call `onSending` or not, answer or throw). */
const sendThen = (then: (onSending?: () => void) => Promise<string>) => async (_request: unknown, onSending?: () => void) => {
  onEntry.push(attempts()[KEY] ?? null);
  return then(onSending);
};
const asked = (onSending?: () => void) => { onSending?.(); walletSent++; };
/** Another tab of this browser handed the group to the wallet (its own attempt, its own nonce). */
const OTHER_TAB = { at: '2026-11-09T00:00:01.000Z', nonce: 'other-tab' };
const fromOtherTab = () => storage.set(ATTEMPTS, JSON.stringify({ [KEY]: OTHER_TAB }));

afterEach(() => { expect(onEntry.filter(m => m !== null), 'an attempt was stored before the wallet was asked to send').toEqual([]); });
beforeEach(() => {
  onEntry.length = 0; walletSent = 0;
  storage.clear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v) });
  for (const f of [...Object.values(server), ...Object.values(browser)]) f.mockReset();
  signer.session = null; signer.issue.mockReset().mockReturnValue(null);
  server.prepare.mockResolvedValue(PREPARED);
  server.authorize.mockResolvedValue({ ok: true, value: { authorized: true } });
  server.report.mockResolvedValue({ ok: true, value: PROPOSAL });
  server.start.mockResolvedValue({ ok: true, value: PROPOSAL });
  // The wallet knows only the batch it answered with; its receipts are final at once.
  browser.hashes.mockImplementation(async (id: string) => { if (id !== ANSWERED) throw new Error('EIP5792_UNKNOWN_BUNDLE_ID'); return { hashes: [HASH], failed: false }; });
  browser.send.mockImplementation(sendThen(async onSending => { asked(onSending); return ANSWERED; }));
  browser.profile.mockResolvedValue({});
  browser.accounts.mockResolvedValue(['0x' + '99'.repeat(20)]);
});

/** BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01): FloFi Wallet's own batch: FloFi's run records it before it is sent, so the run is what the page reads next. */
describe('FloFi Wallet\'s own batch on /approve', () => {
  const self = { accountKind: 'SIMPLE_7702_V0_8', delegate: '0xe6cae83bde06e4c305530e199d7217f42808555b', nonce: '7', gas: '200000', maxFeePerGas: '2', maxPriorityFeePerGas: '1', preparationId: 'a'.repeat(32) };
  const at = (state: string) => ({ ok: true, value: { state, view: { workflowRun: { run: { groups: [{ state }] } } } } });
  beforeEach(() => { server.prepare.mockResolvedValue({ ok: true, value: { ...PREPARED.value, prepared: { ...PREPARED.value.prepared, self } } }); server.status.mockResolvedValue(at('SUBMITTED')); });
  it('sent: the run\'s own record is shown; nothing is reported by the page and no attempt is kept', async () => {
    browser.own.mockResolvedValue('SENT');
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: at('SUBMITTED').value, error: null });
    expect(browser.own).toHaveBeenCalledWith(expect.objectContaining({ self }), { runId: 'wfr_' + 'a'.repeat(26) });
    for (const f of [browser.send, server.authorize, server.report, server.decline]) expect(f).not.toHaveBeenCalled();
    expect(attempts()).toEqual({});
  });
  it('no answer: the run says whether it was sent; still waiting there, it was not, and it may be asked again', async () => {
    browser.own.mockResolvedValue('CHECK');
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: at('SUBMITTED').value, error: null });
    server.status.mockResolvedValue({ ok: false, code: 'APPROVAL_UNAVAILABLE' });
    expect((await click(claim({}), AUTHORIZE)).error).toBe('FLOFI_WALLET_SUBMISSION_UNKNOWN');
    expect(attempts()).toEqual({});
  });
  it('a cancel in FloFi Wallet keeps its words, and the next click prepares and asks again', async () => {
    browser.own.mockRejectedValueOnce(new Error('FLOFI_WALLET_REJECTED')).mockResolvedValueOnce('SENT');
    expect((await click(claim({}), AUTHORIZE)).error).toBe('FLOFI_WALLET_REJECTED');
    expect((await click(claim({}), AUTHORIZE)).error).toBeNull();
    expect(server.prepare).toHaveBeenCalledTimes(2); expect(browser.own).toHaveBeenCalledTimes(2);
  });
});

describe('Arbitrum Batch Payment on /approve', () => {
  const c = claim({ groups: [group({ chain: 'eip155:42161' })] });
  const payment = { ...c, plan: { ...c.plan, confirmEachStep: { ...c.plan.confirmEachStep, available: false, reason: 'BATCH_PAYMENT_REQUIRES_ATOMIC_EXECUTION' } } };
  beforeEach(() => {
    const p = PREPARED.value.prepared;
    server.prepare.mockResolvedValue({ ok: true, value: { ...PREPARED.value, prepared: { ...p, request: { ...p.request, chainId: '0xa4b1' } } } });
  });
  it('keeps the answer while another tab is still looking up the prepared id', async () => {
    const pending = Promise.withResolvers<never>();
    browser.hashes.mockRejectedValueOnce(new Error('unknown')).mockReturnValueOnce(pending.promise);
    const first = click(payment, AUTHORIZE);
    await vi.waitFor(() => expect(browser.hashes).toHaveBeenCalledTimes(2));
    expect(await click(payment, AUTHORIZE)).toEqual({ proposal: PROPOSAL, error: null });
    expect(attempts()[KEY]?.batchId).toBe(ANSWERED);
    pending.reject(new Error('unknown'));
    await first;
    expect(walletSent).toBe(1);
    expect(browser.hashes).toHaveBeenCalledWith(ANSWERED, 'eip155:42161');
  });
  it('never sends or records an answer for another batch', async () => {
    browser.hashes.mockRejectedValueOnce(new Error('WALLET_BATCH_STATUS_MISMATCH'));
    expect((await click(payment, AUTHORIZE)).error).toBe('WALLET_BATCH_STATUS_MISMATCH');
    expect(browser.send).not.toHaveBeenCalled();
    expect(server.authorize).not.toHaveBeenCalled();
  });
  it('reports only a rejected send, clears that attempt and permits an explicit retry', async () => {
    for (const sent of [false, true]) {
      browser.send.mockImplementationOnce(sendThen(async f => { if (sent) asked(f); throw new Error('WALLET_REQUEST_REJECTED'); }));
      expect((await click(payment, AUTHORIZE)).error).toBe('WALLET_REQUEST_REJECTED');
      expect(server.decline).toHaveBeenCalledTimes(Number(sent));
      expect(attempts()).toEqual({});
    }
    expect(server.decline).toHaveBeenCalledWith(APPROVAL, 0, GROUP_ID);
    expect((await click(payment, AUTHORIZE)).error).toBeNull();
    expect(walletSent).toBe(2);
  });
});

describe('B3: a batch the wallet already holds is recorded before the group is prepared again', () => {
  it('the batch id the wallet answered with (kept by this browser) is recorded as is; nothing is prepared or sent', async () => {
    storage.set(ATTEMPTS, JSON.stringify({ [KEY]: { at: '2026-11-09T00:00:00.000Z', batchId: ANSWERED } }));
    server.prepare.mockResolvedValue({ ok: false, code: 'SIMULATION_REVERTED' });
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: PROPOSAL, error: null });
    expect(server.prepare).not.toHaveBeenCalled();
    expect(browser.send).not.toHaveBeenCalled();
    expect(server.authorize).toHaveBeenCalledWith(APPROVAL, 0, { kind: 'EVM_WALLET_BATCH', batchId: ANSWERED });
    expect(server.report).toHaveBeenCalledWith(APPROVAL, 0, [HASH]);
    expect(attempts()).toEqual({});
  });
  it('the group\'s own batch id the run shows is recorded when the wallet knows it, even though preparing again would be refused', async () => {
    browser.hashes.mockResolvedValue({ hashes: [HASH], failed: false });
    server.prepare.mockResolvedValue({ ok: false, code: 'SIMULATION_REVERTED' });
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: PROPOSAL, error: null });
    expect(browser.hashes).toHaveBeenCalledWith(GROUP_ID);
    expect(server.prepare).not.toHaveBeenCalled();
    expect(browser.send).not.toHaveBeenCalled();
    expect(server.authorize).toHaveBeenCalledWith(APPROVAL, 0, { kind: 'EVM_WALLET_BATCH', batchId: GROUP_ID });
  });
  it('a batch id the wallet does not know: the group is prepared, then sent once and recorded', async () => {
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: PROPOSAL, error: null });
    expect(server.prepare.mock.invocationCallOrder[0]).toBeGreaterThan(browser.hashes.mock.invocationCallOrder[0]!);
    expect(browser.send).toHaveBeenCalledTimes(1);
    expect(walletSent).toBe(1);
    expect(server.authorize).toHaveBeenCalledWith(APPROVAL, 0, { kind: 'EVM_WALLET_BATCH', batchId: ANSWERED });
    expect(attempts()).toEqual({});
  });
  it('a group the run shows no batch id for (not prepared yet) is prepared first', async () => {
    expect(await click(claim({ groups: [group({ state: 'PLANNED', batchId: null })] }), AUTHORIZE)).toEqual({ proposal: PROPOSAL, error: null });
    expect(server.prepare).toHaveBeenCalledTimes(1);
    expect(browser.send).toHaveBeenCalledTimes(1);
  });
  it('a lost answer (attempt without a batch id) for a group whose batch id the wallet does not know is refused WITHOUT preparing again', async () => {
    // The id is fixed per run and group: a fresh preparation could not change the answer, only fail (here: the sent batch made it revert).
    storage.set(ATTEMPTS, JSON.stringify({ [KEY]: OTHER_TAB }));
    server.prepare.mockResolvedValue({ ok: false, code: 'SIMULATION_REVERTED' });
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: null, error: 'WALLET_BATCH_SEND_UNCONFIRMED' });
    expect(browser.hashes).toHaveBeenCalledWith(GROUP_ID);
    expect(server.prepare).not.toHaveBeenCalled();
    expect(browser.send).not.toHaveBeenCalled();
    expect(server.authorize).not.toHaveBeenCalled();
    expect(attempts()).toEqual({ [KEY]: OTHER_TAB });
  });
  it('a lost answer for a group the run shows no batch id for: prepared, its id asked of the wallet, and refused unless the wallet knows it', async () => {
    const planned = claim({ groups: [group({ state: 'PLANNED', batchId: null })] });
    storage.set(ATTEMPTS, JSON.stringify({ [KEY]: OTHER_TAB }));
    expect(await click(planned, AUTHORIZE)).toEqual({ proposal: null, error: 'WALLET_BATCH_SEND_UNCONFIRMED' });
    expect(server.prepare).toHaveBeenCalledTimes(1);
    expect(browser.hashes).toHaveBeenCalledWith(GROUP_ID);
    expect(browser.send).not.toHaveBeenCalled();
    // The wallet knows the prepared id after all: its batch is recorded, never sent again.
    browser.hashes.mockResolvedValue({ hashes: [HASH], failed: false });
    expect(await click(planned, AUTHORIZE)).toEqual({ proposal: PROPOSAL, error: null });
    expect(server.authorize).toHaveBeenCalledWith(APPROVAL, 0, { kind: 'EVM_WALLET_BATCH', batchId: GROUP_ID });
    expect(browser.send).not.toHaveBeenCalled();
  });
});

describe('B1: the attempt marker is written only when the wallet is asked to send', () => {
  it('a failure before wallet_sendCalls (network switch, account check) leaves no marker: the owner can simply try again', async () => {
    for (const code of ['WALLET_WRONG_NETWORK', 'WALLET_ACCOUNT_MISMATCH', 'WALLET_REQUEST_REJECTED']) {
      browser.send.mockImplementationOnce(sendThen(async () => { throw new Error(code); }));
      expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: null, error: code });
      expect(attempts()).toEqual({});
    }
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: PROPOSAL, error: null });
    expect(browser.send).toHaveBeenCalledTimes(4);
    expect(walletSent).toBe(1);
  });
  it('the wallet’s rejection is reported for every workflow, as the Canvas does: the next step of a rebalance waits for that fact', async () => {
    browser.send.mockImplementationOnce(sendThen(async f => { asked(f); throw new Error('WALLET_REQUEST_REJECTED'); }));
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: null, error: 'WALLET_REQUEST_REJECTED' });
    expect(server.decline).toHaveBeenCalledTimes(1); expect(server.decline).toHaveBeenCalledWith(APPROVAL, 0, GROUP_ID); expect(attempts()).toEqual({});
    // Any other failure says nothing of what the owner decided.
    browser.send.mockImplementationOnce(sendThen(async () => { throw new Error('WALLET_ACCOUNT_MISMATCH'); })); await click(claim({}), AUTHORIZE); expect(server.decline).toHaveBeenCalledTimes(1);
  });
  it('any other failure before the wallet was asked (onSending never ran) leaves no marker either: a retry sends', async () => {
    browser.send.mockImplementationOnce(sendThen(async () => { throw Object.assign(new Error('provider crashed'), { code: -32603 }); }));
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: null, error: 'APPROVAL_UNAVAILABLE' });
    expect(attempts()).toEqual({});
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: PROPOSAL, error: null });
    expect(walletSent).toBe(1);
    expect(server.authorize).toHaveBeenCalledWith(APPROVAL, 0, { kind: 'EVM_WALLET_BATCH', batchId: ANSWERED });
  });
  it('a request whose answer was lost after the wallet was asked is never sent again, nor prepared again', async () => {
    browser.send.mockImplementationOnce(sendThen(async onSending => { asked(onSending); throw Object.assign(new Error('timeout'), { code: -32603 }); }));
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: null, error: 'APPROVAL_UNAVAILABLE' });
    expect(attempts()[KEY]).toEqual({ at: expect.any(String), nonce: expect.any(String) });
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: null, error: 'WALLET_BATCH_SEND_UNCONFIRMED' });
    expect(browser.send).toHaveBeenCalledTimes(1);
    expect(server.prepare).toHaveBeenCalledTimes(1);
  });
  it('a pre-send refusal the wallet returns after being asked (WALLET_BATCH_NOT_SENT) clears this call\'s own marker', async () => {
    browser.send.mockImplementationOnce(sendThen(async onSending => { asked(onSending); throw new Error('WALLET_BATCH_NOT_SENT'); }));
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: null, error: 'WALLET_BATCH_NOT_SENT' });
    expect(attempts()).toEqual({});
  });
});

describe('review fix U4: the attempt marker is written and read back before the wallet is asked (fail closed)', () => {
  /** A browser whose storage refuses writes (blocked, full or failing): reads still answer. */
  const refusingWrites = (how: 'throw' | 'drop') => vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null,
    setItem: () => { if (how === 'throw') throw new DOMException('QuotaExceededError'); } });
  it('storage that cannot keep the marker: WALLET_ATTEMPT_UNRECORDABLE, the wallet is never asked; once it can, the group is sent once', async () => {
    for (const how of ['throw', 'drop'] as const) {
      refusingWrites(how);
      expect(await click(claim({}), AUTHORIZE), how).toEqual({ proposal: null, error: 'WALLET_ATTEMPT_UNRECORDABLE' });
      expect(server.authorize, how).not.toHaveBeenCalled();
      expect(attempts(), how).toEqual({});
    }
    expect(browser.send).toHaveBeenCalledTimes(2);
    expect(walletSent).toBe(0);
    vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v) });
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: PROPOSAL, error: null });
    expect(walletSent).toBe(1);
    expect(server.authorize).toHaveBeenCalledWith(APPROVAL, 0, { kind: 'EVM_WALLET_BATCH', batchId: ANSWERED });
  });
  it('the marker kept at the moment the wallet is asked is this call\'s own (its nonce), read back from storage', async () => {
    let atSend: unknown = null;
    browser.send.mockImplementationOnce(sendThen(async onSending => { onSending?.(); atSend = attempts()[KEY]; walletSent++; return ANSWERED; }));
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: PROPOSAL, error: null });
    expect(atSend).toEqual({ at: expect.any(String), nonce: expect.any(String) });
  });
});

describe('B4: another tab of this browser handing the same group to the wallet', () => {
  it('its attempt, found the moment the wallet would be asked, stops this request: the wallet is never asked', async () => {
    browser.send.mockImplementationOnce(sendThen(async onSending => { fromOtherTab(); asked(onSending); return ANSWERED; }));
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: null, error: 'WALLET_BATCH_SEND_UNCONFIRMED' });
    expect(walletSent).toBe(0);
    expect(server.authorize).not.toHaveBeenCalled();
    expect(attempts()).toEqual({ [KEY]: OTHER_TAB });
  });
  it('a failure proving this call sent nothing never deletes the other tab\'s attempt', async () => {
    for (const code of ['WALLET_ACCOUNT_MISMATCH', 'WALLET_WRONG_NETWORK', 'WALLET_BATCH_NOT_SENT']) {
      storage.clear();
      browser.send.mockImplementationOnce(sendThen(async () => { fromOtherTab(); throw new Error(code); }));
      expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: null, error: code });
      expect(attempts()).toEqual({ [KEY]: OTHER_TAB });
    }
    expect(walletSent).toBe(0);
  });
});

describe('B5: the Editor handing the same run\'s group to the wallet (its own record, same origin)', () => {
  const EDITOR_RUNS = 'flofi.editor-workflow-runs.v2';
  const editorRun = (sent: unknown, approvalId = APPROVAL) => ({ workflowId: 'wf-1', approvalId, workflowHash: '0x' + '1'.repeat(64), owner: OWNER.toLowerCase(),
    revision: 1, at: '2026-11-09T00:00:00.000Z', sent });
  const fromEditor = (...runs: unknown[]) => storage.set(EDITOR_RUNS, JSON.stringify(runs));
  it('the batch id the wallet answered the Editor with is recorded as is; nothing is prepared or sent', async () => {
    fromEditor(editorRun({ group: 0, batchId: ANSWERED, nonce: 'editor' }));
    server.prepare.mockResolvedValue({ ok: false, code: 'SIMULATION_REVERTED' });
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: PROPOSAL, error: null });
    expect(server.prepare).not.toHaveBeenCalled();
    expect(browser.send).not.toHaveBeenCalled();
    expect(server.authorize).toHaveBeenCalledWith(APPROVAL, 0, { kind: 'EVM_WALLET_BATCH', batchId: ANSWERED });
  });
  it('an Editor request the wallet never answered, for a group whose batch id the wallet does not know: refused, never prepared or sent', async () => {
    const record = editorRun({ group: 0, batchId: GROUP_ID, attempt: true, nonce: 'editor' });
    fromEditor(record);
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: null, error: 'WALLET_BATCH_SEND_UNCONFIRMED' });
    expect(browser.hashes).toHaveBeenCalledWith(GROUP_ID);
    expect(server.prepare).not.toHaveBeenCalled();
    expect(browser.send).not.toHaveBeenCalled();
    // The Editor's record stays exactly as the Editor wrote it (only the Editor clears it).
    expect(JSON.parse(storage.get(EDITOR_RUNS)!)).toEqual([record]);
  });
  it('the same for a group the run shows no batch id for: prepared, its id asked of the wallet, and refused unless the wallet knows it', async () => {
    fromEditor(editorRun({ group: 0, batchId: GROUP_ID, attempt: true, nonce: 'editor' }));
    const planned = claim({ groups: [group({ state: 'PLANNED', batchId: null })] });
    expect(await click(planned, AUTHORIZE)).toEqual({ proposal: null, error: 'WALLET_BATCH_SEND_UNCONFIRMED' });
    expect(server.prepare).toHaveBeenCalledTimes(1);
    expect(browser.send).not.toHaveBeenCalled();
    browser.hashes.mockResolvedValue({ hashes: [HASH], failed: false });
    expect(await click(planned, AUTHORIZE)).toEqual({ proposal: PROPOSAL, error: null });
    expect(server.authorize).toHaveBeenCalledWith(APPROVAL, 0, { kind: 'EVM_WALLET_BATCH', batchId: GROUP_ID });
    expect(browser.send).not.toHaveBeenCalled();
  });
  it('an Editor record written the moment the wallet would be asked stops this request: the wallet is never asked', async () => {
    browser.send.mockImplementationOnce(sendThen(async onSending => {
      fromEditor(editorRun({ group: 0, batchId: GROUP_ID, attempt: true, nonce: 'editor' })); asked(onSending); return ANSWERED;
    }));
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: null, error: 'WALLET_BATCH_SEND_UNCONFIRMED' });
    expect(walletSent).toBe(0);
    expect(server.authorize).not.toHaveBeenCalled();
  });
  it('another run\'s or another group\'s Editor record never holds this group back', async () => {
    fromEditor(editorRun({ group: 1, batchId: GROUP_ID, attempt: true, nonce: 'editor' }), editorRun({ group: 0, batchId: GROUP_ID, attempt: true }, 'apr_' + 'z'.repeat(26)));
    expect(await click(claim({}), AUTHORIZE)).toEqual({ proposal: PROPOSAL, error: null });
    expect(walletSent).toBe(1);
  });
  it('reads the Editor\'s own store key', () => {
    const constant = (file: string, name: string) => new RegExp(`const ${name} = '([^']+)';`).exec(readFileSync(new URL(file, import.meta.url), 'utf8'))?.[1];
    expect(constant('./workflow-run-panel.tsx', 'EDITOR_RUNS_KEY')).toBe(EDITOR_RUNS);
    expect(constant('./editor-workflow-run.tsx', 'STORAGE_KEY')).toBe(EDITOR_RUNS);
  });
});

describe('B2: capabilities are read for the wallet\'s selected account', () => {
  // What the server sends while the owner chooses the mode: no groups yet and no step loaded (so no step wallet).
  const choosing = { state: 'PENDING', mode: null, nextAction: 'OWNER_CHOOSES_MODE' as const, groups: [] };
  it('eth_accounts[0], lower-cased (the batch send checks it is the run\'s account before the wallet is asked)', async () => {
    browser.accounts.mockResolvedValue([OWNER, '0x' + '99'.repeat(20)]);
    expect(await click(claim(choosing), 'Authorize in groups')).toEqual({ proposal: PROPOSAL, error: null });
    expect(browser.profile).toHaveBeenCalledWith(OWNER.toLowerCase(), ['eip155:8453'], false, undefined);
    expect(server.start).toHaveBeenCalledWith(APPROVAL, {});
  });
});

// KAN-20 (WS02 evaluation A.7, T5): /approve signs a Solana Batch Payment group as ONE transaction (the fallback channels use; native signing stays
// single-flow only). No EVM batch is sent, nothing else is asked of the wallet, and the group says it is one atomic transaction.
describe('T5: a Solana Batch Payment group on /approve is ONE transaction, signed once', () => {
  const SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', SOL_OWNER = '2CERLkG39Jq8zc8FaVkmHjkpsptwQVFMwzvWQgdtmCzb', UNSIGNED = 'AQIDBA', SIGNED = 'BQYHCA';
  const solanaBatch = { atomic: true as const, asset: { symbol: 'SOL', decimals: 9 }, total: '30000000', estimatedFeeLamports: '5000', accountCreationLamports: '0',
    maximumAccountCreationLamports: '0', maximumNetworkCostLamports: '5000', requiredLamports: '30895880', transactionBytes: 318 };
  const solanaGroup = (patch: Partial<Group> = {}) => group({ chain: SOLANA, strategy: 'SOLANA_SIGN_ALL', batchId: null, feePayer: SOL_OWNER, ...patch });
  it('signSolanaGroup is called once with exactly [unsignedTransaction], then the group is authorized as SOLANA_SIGN_ALL with that one signed transaction', async () => {
    server.prepare.mockResolvedValue({ ok: true, value: { feePayer: SOL_OWNER, prepared: { kind: 'SOLANA_SIGN_ALL', owner: SOL_OWNER, atomic: true,
      transactions: [{ kind: 'BATCH_PAYMENT', stepIndex: 0, unsignedTransaction: UNSIGNED, legs: [{ stepIndex: 0 }, { stepIndex: 1 }] }] } } });
    browser.signSolana.mockResolvedValue([SIGNED]);
    expect(await click(claim({ groups: [solanaGroup({ state: 'PLANNED' })] }), AUTHORIZE)).toEqual({ proposal: { authorized: true }, error: null });
    expect(browser.signSolana).toHaveBeenCalledExactlyOnceWith(SOL_OWNER, [UNSIGNED], 'wfr_' + 'a'.repeat(26), undefined);
    expect(server.authorize).toHaveBeenCalledExactlyOnceWith(APPROVAL, 0, { kind: 'SOLANA_SIGN_ALL', transactions: [SIGNED] });
    expect(browser.send).not.toHaveBeenCalled();
    expect(attempts()).toEqual({});
  });
  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P09): the connected wallet itself is asked, whether or not this browser remembers a choice; and one that cannot sign yet is said before anything is prepared', async () => {
    signer.session = { account: { address: SOL_OWNER }, wallet: { name: 'FloFi Wallet' } };
    server.prepare.mockResolvedValue({ ok: true, value: { feePayer: SOL_OWNER, prepared: { kind: 'SOLANA_SIGN_ALL', transactions: [{ unsignedTransaction: UNSIGNED }] } } });
    browser.signSolana.mockResolvedValue([SIGNED]);
    await click(claim({ groups: [solanaGroup({ state: 'PLANNED' })] }), AUTHORIZE);
    expect(browser.signSolana).toHaveBeenCalledExactlyOnceWith(SOL_OWNER, [UNSIGNED], 'wfr_' + 'a'.repeat(26), 'FloFi Wallet');
    server.prepare.mockClear(); signer.issue.mockReturnValue('FLOFI_WALLET_NOT_READY');
    expect(await click(claim({ groups: [solanaGroup({ state: 'PLANNED' })] }), AUTHORIZE)).toEqual({ proposal: null, error: 'FLOFI_WALLET_NOT_READY' });
    expect(signer.issue).toHaveBeenLastCalledWith('solana', SOL_OWNER); expect(server.prepare).not.toHaveBeenCalled();
  });
  it('a prepared batch group reads "One Solana signing request for one atomic transaction" with its fee in SOL; any other group keeps its words', () => {
    const text = (node: ReactNode): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(text).join('')
      : node && typeof node === 'object' && 'props' in node ? text((node as ReactElement<{ children?: ReactNode }>).props.children) : '';
    const shown = (g: Group) => text(WorkflowRunPanel({ claim: claim({ groups: [g] }), approvalId: APPROVAL, secret: null, onProposal: vi.fn(), onError: vi.fn() }) as ReactElement);
    const batch = shown(solanaGroup({ solanaBatch, maxFee: { amount: '5000', unit: 'lamports', estimated: true } as Group['maxFee'] }));
    expect(batch).toContain('One Solana signing request for one atomic transaction');
    expect(batch).toContain('about 0.000005 SOL in network fees; your wallet pays it in SOL');
    expect(batch).not.toContain('One Solana signing request for every transaction');
    expect(shown(solanaGroup())).toContain('One Solana signing request for every transaction');
    expect(shown(group())).not.toContain('atomic transaction');
  });
  // BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P04): FloFi Wallet signs each Solana step as a group of its own.
  describe('several Solana steps with FloFi Wallet: one confirmation per transaction, one after another', () => {
    const RUN = 'wfr_' + 'a'.repeat(26), stepPrepared = { kind: 'SOLANA_SIGN_ALL', transactions: [{ kind: 'TRANSFER', step: { kind: 'TRANSFER' }, unsignedTransaction: UNSIGNED }] };
    const text = (node: ReactNode): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(text).join('')
      : node && typeof node === 'object' && 'props' in node ? text((node as ReactElement<{ children?: ReactNode }>).props.children) : '';
    const two = claim({ groups: [solanaGroup({ index: 0, steps: [0, 0], state: 'RECONCILED' }), solanaGroup({ index: 1, steps: [1, 1], state: 'PLANNED', signing: 'WHEN_DUE' })], currentStep: 1 });
    const shown = () => text(WorkflowRunPanel({ claim: two, approvalId: APPROVAL, secret: null, onProposal: vi.fn(), onError: vi.fn() }) as ReactElement);
    beforeEach(() => {
      signer.session = { account: { address: SOL_OWNER }, wallet: { name: 'FloFi Wallet' } };
      server.prepare.mockResolvedValue({ ok: true, value: { feePayer: SOL_OWNER, validUntil: '2026-11-09T00:01:00.000Z', prepared: stepPrepared } });
    });
    it('the due step is prepared for FloFi Wallet, signed bound to its own flow, and authorized with that one transaction', async () => {
      browser.signSolana.mockResolvedValue([SIGNED]);
      expect(await click(two, 'Authorize Step 2 now')).toEqual({ proposal: { authorized: true }, error: null });
      expect(server.prepare).toHaveBeenCalledExactlyOnceWith(APPROVAL, 1, undefined, 'FLOFI_WALLET');
      expect(browser.signSolana).toHaveBeenCalledExactlyOnceWith(SOL_OWNER, [UNSIGNED], RUN, 'FloFi Wallet', true);
      expect(server.authorize).toHaveBeenCalledExactlyOnceWith(APPROVAL, 1, { kind: 'SOLANA_SIGN_ALL', transactions: [SIGNED] });
    });
    it('cancelled, or no answer: said as that, nothing authorized; a Solana group of an external wallet is prepared for that wallet', async () => {
      for (const code of ['FLOFI_WALLET_REJECTED', 'SOLANA_STEP_EARLIER_REQUEST_LIVE']) {
        browser.signSolana.mockRejectedValueOnce(new Error(code));
        expect(await click(two, 'Authorize Step 2 now')).toEqual({ proposal: null, error: code });
      }
      expect(server.authorize).not.toHaveBeenCalled();
      signer.session = { account: { address: SOL_OWNER }, wallet: { name: 'Phantom' } };
      server.prepare.mockClear(); browser.signSolana.mockClear().mockResolvedValue([SIGNED]);
      await click(two, 'Authorize Step 2 now');
      expect(server.prepare).toHaveBeenCalledExactlyOnceWith(APPROVAL, 1, undefined, 'INJECTED');
      expect(browser.signSolana).toHaveBeenCalledExactlyOnceWith(SOL_OWNER, [UNSIGNED], RUN, 'Phantom');
    });
    it('says one confirmation per transaction, one after another, with FloFi Wallet only; never atomic, never one request for all', () => {
      const words = 'FloFi Wallet confirms each Solana transaction separately, one after another. Steps already confirmed stay done.';
      const flofi = shown();
      expect([flofi.includes(words), flofi.includes('One FloFi Wallet confirmation per transaction')]).toEqual([true, true]);
      expect(flofi).not.toMatch(/One Solana signing request for every transaction|atomic/);
      signer.session = { account: { address: SOL_OWNER }, wallet: { name: 'Phantom' } };
      expect(shown()).toContain('One Solana signing request for every transaction');
      expect(shown()).not.toContain('FloFi Wallet confirms');
    });
  });
});
