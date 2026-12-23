// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003 review UX1/UX4 (ADR-0010 §2, §3): the Editor's whole-workflow run of a group whose network fee is paid
 * from the owner's USDC through Circle.
 *
 *   UX1  the USDC cap is recomputed from live gas and ETH/USD prices on every preparation, so the one prepared at Authorize may be above the
 *        reviewed one by any amount: it is shown beside it and confirmed (CIRCLE_FEE_CAP_ROSE_CONFIRM), never refused as a mechanism change and
 *        never applied silently; a real mechanism change (the owner's ETH now covers the fee, or no longer does) keeps
 *        GAS_MECHANISM_CHANGED_REVIEW_REQUIRED, says so, and has a way forward: end the run and review again
 *   UX4  while the wallet is asked, the page says which of the two signatures it shows (the USDC permit and its cap, then the operation)
 *
 * The hook runs under the same minimal in-process hook emulator as the batch tests; every server action and the wallet are doubles (no network,
 * no signature).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { erc4337 } from '@defi-workflow-engine/reference-compiler';

const hooks = vi.hoisted(() => ({ slots: [] as unknown[], at: 0, effects: [] as (() => unknown)[] }));
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();
  const slot = <T>(init: () => T): T => { const k = hooks.at++; if (!(k in hooks.slots)) hooks.slots[k] = init(); return hooks.slots[k] as T; };
  return { ...actual,
    useState: (v: unknown) => { const k = hooks.at; const value = slot(() => typeof v === 'function' ? (v as () => unknown)() : v);
      return [value, (next: unknown) => { hooks.slots[k] = typeof next === 'function' ? (next as (p: unknown) => unknown)(hooks.slots[k]) : next; }]; },
    useRef: (v: unknown) => slot(() => ({ current: v })), useCallback: (f: unknown) => { hooks.at++; return f; },
    useEffect: (f: () => unknown) => { hooks.effects[hooks.at++] = f; } };
});
const server = vi.hoisted(() => ({ review: vi.fn(), authorize: vi.fn(), status: vi.fn(), prepare: vi.fn(), permit: vi.fn(), authorizeGroup: vi.fn(), cancel: vi.fn(),
  consent: vi.fn(), upgrade: vi.fn(), decline: vi.fn() }));
vi.mock('../app/editor-workflow-execution-action', () => ({ editorWorkflowExecutionAvailability: async () => ({ enabled: true, code: null }),
  reviewEditorWorkflow: server.review, authorizeEditorWorkflow: server.authorize }));
vi.mock('../app/approve-action', () => ({ workflowRunStatusHandoff: server.status, prepareUserFundedGroup: server.prepare, permitUserFundedGroup: server.permit,
  authorizeUserFundedGroup: server.authorizeGroup, reportUserFundedBatch: vi.fn(), cancelWorkflowRunHandoff: server.cancel, resumeWorkflowRunHandoff: vi.fn(),
  consentUserFundedGroupUpgrade: server.consent, upgradeUserFundedGroup: server.upgrade, declineUserFundedGroupCircle: server.decline }));
const browser = vi.hoisted(() => ({ send: vi.fn(), own: vi.fn(), circle: vi.fn(), seen: [] as unknown[] }));
vi.mock('./user-funded-browser', async () => {
  const { circleFactsOf } = await import('../user-funded/circle-facts');
  return { evmWalletKind: () => 'INJECTED', batchHandout: () => undefined, batchSponsorshipOf: () => null, keepBatchHandout: () => undefined, sendOwnBatch: browser.own, sendWalletBatch: browser.send,
    walletBatchHashes: async () => { throw new Error('EIP5792_UNKNOWN_BUNDLE_ID'); }, walletProfile: async () => ({}), signSolanaGroup: vi.fn(), signUserOperation: vi.fn(),
    isCirclePaid: (p: Readonly<Record<string, unknown>>) => p.kind === 'EVM_USER_OPERATION' && circleFactsOf(p) !== null, signCirclePaidGroup: browser.circle };
});
vi.mock('./wallet-proof', () => ({ useWalletProof: () => ({ proveEvm: vi.fn() }) }));
const { useEditorWorkflowRun, EXECUTION_REFUSAL } = await import('./editor-workflow-run');
const { CIRCLE_FEE_CAP_ROSE_CONFIRM } = await import('../domain/token-fee');
const { translate } = await import('../i18n/locale');

const OWNER = '0x' + 'ab'.repeat(20), APPROVAL = 'apr_' + 'd'.repeat(26), SIGNATURE = '0x' + '5c'.repeat(64) + '1b', HASH = '0x' + '1'.repeat(64);
const PAYMASTER = '0x' + '4'.repeat(40), USDC = '0x' + '6'.repeat(40);
const workflow = { workflowId: 'wf-circle', revision: 1, nodes: [{ chainId: 'eip155:8453' }] };
const facts = (permitCap: string, stage: 'PERMIT' | 'OPERATION' = 'PERMIT') => ({ stage, accountKind: 'METAMASK_DELEGATOR_V1_3', entryPoint: erc4337.ENTRY_POINT_V0_7,
  paymaster: PAYMASTER, usdc: USDC, permitCap, permitNonce: '0', price: { ethUsd: '300000000000', usdcUsd: null, observedAt: '2026-11-13T12:00:00.000Z' },
  surchargeBps: '1000', marginBps: '2000', nonce: '0', callData: '0x', gas: {}, nativeRequired: '1', usdcSpend: '0', plannedStrategy: 'EVM_WALLET_BATCH',
  ...stage === 'OPERATION' ? { permitSignature: SIGNATURE } : {} });
const circlePrepared = (permitCap: string, stage: 'PERMIT' | 'OPERATION' = 'PERMIT') => ({ feePayer: OWNER,
  prepared: { kind: 'EVM_USER_OPERATION', chainId: 8453, owner: OWNER, circle: facts(permitCap, stage) } });
const nativePrepared = { feePayer: OWNER, prepared: { kind: 'EVM_WALLET_BATCH', request: { version: '2.0.0', id: '0x' + '12'.repeat(32), chainId: '0x2105', from: OWNER,
  atomicRequired: true, calls: [] } } };
const gasPayment = (permitCap: string) => ({ mechanism: 'CIRCLE_USDC_PAYMASTER', maxFee: { token: USDC, symbol: 'USDC', decimals: 6, amount: permitCap }, signatures: 2,
  paymaster: PAYMASTER, entryPoint: erc4337.ENTRY_POINT_V0_7, permitCap });
/** A Review whose first (only) group's fee is paid from the owner's USDC through Circle, at most `cap` — or native (no `cap`). */
const reviewOf = (cap: string | null) => ({ owner: OWNER, workflowHash: HASH, validUntil: '2999-01-01T00:00:00.000Z', mode: 'GROUPED', refusal: null,
  steps: [{ index: 0 }, { index: 1 }], groups: [{ index: 0, strategy: 'EVM_WALLET_BATCH', steps: [0, 1], chain: 'eip155:8453', ...cap ? { gasPayment: gasPayment(cap) } : {} }] });
const runOf = (strategy: string, extra: Record<string, unknown> = {}) => ({ workflowRunId: 'wfr_' + 'd'.repeat(26), approvalId: APPROVAL, state: 'RUNNING', mode: 'USER_FUNDED',
  stepCount: 2, currentStep: 0, code: null, workflowHash: HASH, expiresAt: '2999-01-01T00:00:00.000Z', nextAction: 'OWNER_SIGNS_GROUP', steps: [], authority: 'NONE', note: null,
  groups: [{ index: 0, chain: 'eip155:8453', strategy, signing: 'UPFRONT', steps: [0, 1], state: 'PREPARED', batchId: null, signed: false, validUntil: '2999-01-01T00:00:00.000Z',
    feePayer: OWNER, planned: { steps: [{ index: 0 }, { index: 1 }], calls: 2, approvals: 0, healthFactorAfter: null }, ...extra }] });
const proposalOf = (run: unknown) => ({ view: { workflowRun: { run } } });

const render = () => { hooks.at = 0; return useEditorWorkflowRun({ workflow, evmAccount: OWNER, enabled: true }); };
async function authorizeOnce() {
  await render().startReview();
  expect(render().phase).toBe('reviewed');
  await render().authorize();
  return render();
}
/** Authorize starts the run and prepares its first group with `prepared` (the server's fresh preparation, which may differ from the Review). */
function authorizeAnswers(prepared: { feePayer: string; prepared: Record<string, unknown> }) {
  const run = runOf(String(prepared.prepared.kind));
  server.authorize.mockResolvedValue({ ok: true, value: { approvalId: APPROVAL, proposal: proposalOf(run), prepared } });
  server.status.mockResolvedValue({ ok: true, value: proposalOf(run) });
  server.prepare.mockResolvedValue({ ok: true, value: prepared });
}

beforeEach(() => {
  hooks.slots = []; hooks.effects = []; browser.seen.length = 0;
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v) });
  for (const f of [...Object.values(server), browser.send, browser.circle]) f.mockReset();
  server.review.mockResolvedValue({ ok: true, value: reviewOf('210000') });
  server.permit.mockImplementation(async () => ({ ok: true, value: circlePrepared('210413', 'OPERATION') }));
  server.authorizeGroup.mockResolvedValue({ ok: true, value: proposalOf(runOf('EVM_USER_OPERATION', { state: 'AUTHORIZED', signed: true })) });
  server.cancel.mockResolvedValue({ ok: true, value: proposalOf({ ...runOf('EVM_USER_OPERATION'), state: 'CANCELLED', nextAction: 'NONE' }) });
  // The wallet double: notes what the page says it asks for (the signature stage) at each prompt, then answers the permit step and the operation.
  browser.circle.mockImplementation(async (_address: string, _prepared: unknown, permit: (signature: string) => Promise<{ ok: boolean }>) => {
    browser.seen.push(render().signing);
    const answered = await permit(SIGNATURE);
    if (!answered.ok) throw new Error('CIRCLE_PERMIT_INVALID');
    browser.seen.push(render().signing);
    return SIGNATURE;
  });
});

describe('review UX1: a USDC cap above the reviewed one is confirmed, never refused as a mechanism change', () => {
  it('the cap rose by any amount between Review and Authorize: shown beside the reviewed one (CIRCLE_FEE_CAP_ROSE_CONFIRM), the wallet not asked yet', async () => {
    authorizeAnswers(circlePrepared('210413'));
    const asked = await authorizeOnce();
    expect(asked.error).toBeNull();
    expect(asked.phase).toBe('confirm-update');
    expect(asked.updated).toEqual([{ index: 0, kind: 'fee', reviewed: '0.21 USDC', now: '0.210413 USDC', code: CIRCLE_FEE_CAP_ROSE_CONFIRM }]);
    expect(browser.circle).not.toHaveBeenCalled();
    // Confirmed: the same preparation is handed to the wallet (the permit, then the operation) and the run authorizes the group.
    server.prepare.mockResolvedValue({ ok: true, value: circlePrepared('210413') });
    await asked.confirmUpdate();
    const done = render();
    expect(done.error).toBeNull();
    expect(done.updated).toEqual([]);
    expect(browser.circle).toHaveBeenCalledTimes(1);
    expect(server.authorizeGroup).toHaveBeenCalledWith(APPROVAL, 0, { kind: 'EVM_USER_OPERATION', signature: SIGNATURE });
  });
  it('a cap at or below the reviewed one is the owner\'s accepted ceiling: no question, straight to the wallet', async () => {
    for (const cap of ['210000', '199999']) {
      hooks.slots = []; browser.circle.mockClear(); server.authorizeGroup.mockClear();
      authorizeAnswers(circlePrepared(cap));
      const done = await authorizeOnce();
      expect(done.error, cap).toBeNull();
      expect(done.updated, cap).toEqual([]);
      expect(browser.circle, cap).toHaveBeenCalledTimes(1);
      expect(server.authorizeGroup, cap).toHaveBeenCalledTimes(1);
    }
  });
  it('a cap that rose again after the owner confirmed one is shown again (the accepted cap is the confirmed one, never the latest)', async () => {
    authorizeAnswers(circlePrepared('210413'));
    const asked = await authorizeOnce();
    server.prepare.mockResolvedValue({ ok: true, value: circlePrepared('220000') });
    await asked.confirmUpdate();
    const again = render();
    expect(again.phase).toBe('confirm-update');
    expect(again.updated).toEqual([{ index: 0, kind: 'fee', reviewed: '0.210413 USDC', now: '0.22 USDC', code: CIRCLE_FEE_CAP_ROSE_CONFIRM }]);
    expect(browser.circle).not.toHaveBeenCalled();
  });
});

describe('review UX1: a real mechanism change keeps GAS_MECHANISM_CHANGED_REVIEW_REQUIRED, in true words, with a way forward', () => {
  it('reviewed Circle, prepared native (the owner\'s ETH now covers the fee): refused before the wallet is asked', async () => {
    authorizeAnswers(nativePrepared);
    const refused = await authorizeOnce();
    expect(refused.error).toBe('GAS_MECHANISM_CHANGED_REVIEW_REQUIRED');
    expect(browser.send).not.toHaveBeenCalled();
    expect(browser.circle).not.toHaveBeenCalled();
  });
  it('reviewed native, prepared Circle (the owner\'s ETH no longer covers it): refused, then ended and reviewed again in one action', async () => {
    server.review.mockResolvedValue({ ok: true, value: reviewOf(null) });
    authorizeAnswers(circlePrepared('210000'));
    const refused = await authorizeOnce();
    expect(refused.error).toBe('GAS_MECHANISM_CHANGED_REVIEW_REQUIRED');
    expect(refused.started).toBe(true);
    expect(browser.circle).not.toHaveBeenCalled();
    // The way forward: the run (nothing of it signed) is ended and the workflow reviewed again, showing how the fee is paid now.
    server.review.mockResolvedValue({ ok: true, value: reviewOf('210000') });
    await refused.endAndReview!();
    const reviewed = render();
    expect(server.cancel).toHaveBeenCalledWith(APPROVAL);
    expect(server.review).toHaveBeenCalledTimes(2);
    expect(reviewed.error).toBeNull();
    expect(reviewed.run).toBeNull();
    expect(reviewed.phase).toBe('reviewed');
    expect(reviewed.review?.groups[0]).toMatchObject({ gasPayment: { permitCap: '210000' } });
    expect(reviewed.started).toBe(false);
  });
  it('a refusal to end (something of the run may still execute) is shown and nothing is reviewed over it', async () => {
    authorizeAnswers(nativePrepared);
    const refused = await authorizeOnce();
    server.cancel.mockResolvedValue({ ok: false, code: 'WORKFLOW_RUN_GROUP_IN_FLIGHT' });
    await refused.endAndReview!();
    expect(render().error).toBe('WORKFLOW_RUN_GROUP_IN_FLIGHT');
    expect(server.review).toHaveBeenCalledTimes(1);
  });
  it('the words say what changed and what to do, never that ETH moved when only the cap rose (EN/PT)', () => {
    const editor = EXECUTION_REFUSAL.GAS_MECHANISM_CHANGED_REVIEW_REQUIRED!;
    expect(editor).toMatch(/your ETH on this network now covers it, or no longer does/);
    expect(editor).toMatch(/End this workflow and review it again/);
    expect(translate('PT', editor)).toMatch(/^A forma de pagar a taxa de rede mudou desde a sua revisão/);
    expect(translate('PT', 'End and review again')).toBe('Encerrar e revisar de novo');
  });
});

describe('review UX4: the page says which Circle signature the wallet shows, advancing with the permit step', () => {
  it('signature 1 (the USDC permit and its cap), then signature 2 (the operation) once FloFi answered with the operation stage; cleared after', async () => {
    authorizeAnswers(circlePrepared('210000'));
    const done = await authorizeOnce();
    expect(browser.seen).toEqual([{ stage: 1, cap: '210000' }, { stage: 2, cap: '210000' }]);
    expect(done.signing).toBeNull();
  });
  it('a request whose permit is already signed starts at signature 2', async () => {
    authorizeAnswers(circlePrepared('210000', 'OPERATION'));
    browser.circle.mockImplementation(async () => { browser.seen.push(render().signing); return SIGNATURE; });
    await authorizeOnce();
    expect(browser.seen).toEqual([{ stage: 2, cap: '210000' }]);
  });
  it('a permit step that does not answer with the operation stage never advances it; a failure clears it', async () => {
    authorizeAnswers(circlePrepared('210000'));
    server.permit.mockResolvedValue({ ok: false, code: 'CIRCLE_PERMIT_INVALID' });
    const failed = await authorizeOnce();
    expect(browser.seen).toEqual([{ stage: 1, cap: '210000' }]);
    expect(failed.error).toBe('CIRCLE_PERMIT_INVALID');
    expect(failed.signing).toBeNull();
  });
});

describe('P05: a Batch Payment authorized in the Editor with FloFi Wallet', () => {
  const RUN = 'wfr_' + 'd'.repeat(26);
  type Stage = 'AUTHORIZATION' | 'PERMIT' | 'OPERATION';
  /** The payment's preparation (one operation planned as such), upgrading the address inside it unless `upgraded`. */
  const payment = (stage: Stage, upgraded = false) => ({ feePayer: OWNER, prepared: { kind: 'EVM_USER_OPERATION', chainId: 8453, owner: OWNER, circle: { ...facts('210000', stage === 'OPERATION' ? 'OPERATION' : 'PERMIT'),
    stage, accountKind: 'SIMPLE_7702_V0_8', entryPoint: erc4337.ENTRY_POINT_V0_8, plannedStrategy: 'EVM_USER_OPERATION', atomicOnly: true, preparationId: 'c'.repeat(32),
    ...upgraded ? {} : { upgrade: { delegate: erc4337.SIMPLE_7702_ACCOUNT_V0_8, chainId: 8453, nonce: '4', ...stage === 'AUTHORIZATION' ? {} : { signature: SIGNATURE } } } } } });
  const planned = { ...runOf('EVM_USER_OPERATION', { state: 'PLANNED', validUntil: null, planned: null, signing: 'WHEN_DUE' }) };
  const paymentReview = { ...reviewOf('210000'), groups: [{ ...reviewOf('210000').groups[0]!, strategy: 'EVM_USER_OPERATION', signing: 'WHEN_DUE' }] };
  beforeEach(() => {
    server.review.mockResolvedValue({ ok: true, value: paymentReview });
    server.consent.mockResolvedValue({ ok: true, value: payment('AUTHORIZATION') });
    server.upgrade.mockResolvedValue({ ok: true, value: payment('PERMIT') });
    server.permit.mockResolvedValue({ ok: true, value: payment('OPERATION') });
    server.decline.mockResolvedValue({ ok: true, value: proposalOf(planned) });
    authorizeAnswers(payment('AUTHORIZATION'));
    type First = { runId: string; consent: () => Promise<boolean>; recordConsent: () => Promise<{ ok: boolean }>; upgrade: (signature: string, preparationId: string | null) => Promise<{ ok: boolean }> };
    // The wallet double follows the page's real order: consent recorded, the upgrade, the permit, the operation.
    browser.circle.mockImplementation(async (_owner: string, _prepared: unknown, permit: (signature: string, preparationId: string | null) => Promise<{ ok: boolean }>, first: First) => {
      expect(await first.consent()).toBe(true);
      await first.recordConsent();
      browser.seen.push(render().signing); await first.upgrade(SIGNATURE, 'c'.repeat(32));
      browser.seen.push(render().signing); await permit(SIGNATURE, 'c'.repeat(32));
      browser.seen.push(render().signing);
      return SIGNATURE;
    });
  });
  /** Authorize up to FloFi's own card (the action waits for the owner's answer there). */
  async function toCard() {
    await render().startReview();
    const authorizing = render().authorize();
    await vi.waitFor(() => expect(render().consent).not.toBeNull());
    return { authorizing, card: render().consent! };
  }
  it('FloFi\'s card first; agreed: the upgrade, the permit and the operation are asked for this run, counted 1, 2, 3 of 3, then authorized once', async () => {
    const { authorizing, card } = await toCard();
    expect(card.offer).toEqual({ chainId: 8453, upgrade: true, maxFee: '210000', payment: true, preparationId: 'c'.repeat(32) });
    expect(browser.circle).not.toHaveBeenCalled();
    expect(server.consent).not.toHaveBeenCalled();
    card.answer(true);
    await authorizing;
    expect(browser.circle).toHaveBeenCalledTimes(1);
    expect(browser.circle.mock.calls[0]!.at(-1)).toEqual({ runId: RUN });
    expect(browser.seen).toEqual([{ stage: 1, cap: '210000', of: 3 }, { stage: 2, cap: '210000', of: 3 }, { stage: 3, cap: '210000', of: 3 }]);
    expect(server.consent).toHaveBeenCalledExactlyOnceWith(APPROVAL, 0, 'c'.repeat(32));
    expect(server.upgrade).toHaveBeenCalledExactlyOnceWith(APPROVAL, 0, SIGNATURE, 'c'.repeat(32));
    expect(server.permit).toHaveBeenCalledExactlyOnceWith(APPROVAL, 0, SIGNATURE, 'c'.repeat(32));
    expect(server.authorizeGroup).toHaveBeenCalledExactlyOnceWith(APPROVAL, 0, { kind: 'EVM_USER_OPERATION', signature: SIGNATURE });
    expect(server.decline).not.toHaveBeenCalled();
    expect(render()).toMatchObject({ error: null, consent: null, declined: false, signing: null });
  });
  it('"Not now": the unsigned preparation is withdrawn, the wallet never asked, nothing authorized; the owner is told and may authorize again', async () => {
    const { authorizing, card } = await toCard();
    card.answer(false);
    await authorizing;
    expect(server.decline).toHaveBeenCalledExactlyOnceWith(APPROVAL, 0, 'c'.repeat(32));
    expect(browser.circle).not.toHaveBeenCalled();
    expect(server.authorizeGroup).not.toHaveBeenCalled();
    expect(render()).toMatchObject({ phase: 'running', error: null, consent: null, declined: true });
    server.prepare.mockResolvedValue({ ok: true, value: payment('AUTHORIZATION') });
    const again = render().authorizeDue();
    await vi.waitFor(() => expect(render().consent).not.toBeNull());
    render().consent!.answer(true);
    await again;
    expect(server.authorizeGroup).toHaveBeenCalledTimes(1);
    expect(render().declined).toBe(false);
  });
  it('"Not now" after the unsigned preparation expired: already withdrawn, said as such and never as an error', async () => {
    server.decline.mockResolvedValue({ ok: false, code: 'WORKFLOW_RUN_GROUP_PLANNED' });
    const { authorizing, card } = await toCard();
    card.answer(false);
    await authorizing;
    expect(render()).toMatchObject({ phase: 'running', error: null, declined: true });
    expect(browser.circle).not.toHaveBeenCalled();
  });
  it('a withdrawal the server refuses is said, never shown as withdrawn', async () => {
    server.decline.mockResolvedValue({ ok: false, code: 'CIRCLE_DECLINE_ALREADY_SIGNED' });
    const { authorizing, card } = await toCard();
    card.answer(false);
    await authorizing;
    expect(render()).toMatchObject({ error: 'CIRCLE_DECLINE_ALREADY_SIGNED', declined: false });
    expect(browser.circle).not.toHaveBeenCalled();
  });
  it('MASTER-003 (P02): an address that upgrades itself in its own first batch: the same card, the answer recorded, then exactly the recorded preparation is sent; "Not now" sends nothing', async () => {
    const self = { accountKind: 'SIMPLE_7702_V0_8', delegate: erc4337.SIMPLE_7702_ACCOUNT_V0_8, nonce: '7', gas: '200000', maxFeePerGas: '2', maxPriorityFeePerGas: '1', preparationId: 'e'.repeat(32), upgrade: { chainId: 8453, nonce: '8' } };
    const batch = { kind: 'EVM_WALLET_BATCH', chainId: 8453, owner: OWNER, request: { id: '0x' + '1'.repeat(64) }, self, fee: { unit: 'wei', maxCost: '400000', estimated: false } }, agreed = { ...batch, self: { ...self, upgrade: { ...self.upgrade, consentedAt: '2026-12-23T12:00:00.000Z' } } };
    const group = paymentReview.groups[0]!, native = { ...paymentReview, groups: [{ ...group, gasPayment: undefined, firstBatch: true, fee: { estimatedWei: '300000', maxWei: '400000', payer: OWNER } }] };
    server.review.mockResolvedValue({ ok: true, value: native }); authorizeAnswers({ feePayer: OWNER, prepared: batch } as never); server.consent.mockResolvedValue({ ok: true, value: { feePayer: OWNER, prepared: agreed } });
    browser.own.mockResolvedValue('SENT'); server.status.mockResolvedValue({ ok: true, value: proposalOf(runOf('EVM_WALLET_BATCH', { state: 'SUBMITTED' })) });
    const first = await toCard(); expect(first.card.offer).toEqual({ chainId: 8453, upgrade: true, maxFee: '400000', payment: true, eth: true, transaction: true, preparationId: self.preparationId });
    expect(browser.own).not.toHaveBeenCalled(); first.card.answer(false); await first.authorizing;
    expect(server.decline).toHaveBeenCalledExactlyOnceWith(APPROVAL, 0, self.preparationId); expect(server.consent).not.toHaveBeenCalled(); expect(browser.own).not.toHaveBeenCalled(); expect(render()).toMatchObject({ error: null, declined: true });
    server.prepare.mockResolvedValue({ ok: true, value: { feePayer: OWNER, prepared: batch } });
    const again = render().authorizeDue(); await vi.waitFor(() => expect(render().consent).not.toBeNull()); render().consent!.answer(true); await again;
    expect(server.consent).toHaveBeenCalledExactlyOnceWith(APPROVAL, 0, self.preparationId); expect(browser.own).toHaveBeenCalledExactlyOnceWith(agreed, { runId: RUN });
    expect(browser.circle).not.toHaveBeenCalled(); expect(server.authorizeGroup).not.toHaveBeenCalled(); expect(render()).toMatchObject({ error: null, consent: null, declined: false });
  });
});
