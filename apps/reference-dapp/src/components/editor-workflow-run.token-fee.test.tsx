// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003 review UX1–UX4, UX7 (ADR-0010): what the Editor's whole-workflow panel says about a network fee the
 * owner pays in a token, rendered from a given hook state (EN/PT). Rendering calls no server action and no wallet.
 *
 *   UX1  a USDC cap that rose since the Review is shown beside the reviewed one and confirmed; a mechanism change offers "End and review again"
 *        and never "Authorize" again for the group the Review bound
 *   UX2  a Kora fee (Solana) names Pimlico and its own token, never Circle and USDC
 *   UX3  a Circle-paid request's USDC permit is a visible token permission, never "No new token permission"
 *   UX4  the two Circle signatures, one at a time, never the batch calls
 *   UX7  Technical details never say "one wallet confirmation" or "one per group" for a Circle-paid group
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../app/editor-workflow-execution-action', () => {
  const never = async () => { throw new Error('NOT_CALLED_BY_RENDER'); };
  return { authorizeEditorWorkflow: never, editorWorkflowExecutionAvailability: never, reviewEditorWorkflow: never };
});
vi.mock('../app/approve-action', () => {
  const never = async () => { throw new Error('NOT_CALLED_BY_RENDER'); };
  return { authorizeUserFundedGroup: never, cancelWorkflowRunHandoff: never, prepareUserFundedGroup: never, reportUserFundedBatch: never, resumeWorkflowRunHandoff: never,
    workflowRunStatusHandoff: never, permitUserFundedGroup: never };
});
vi.mock('./user-funded-browser', () => ({ evmWalletKind: () => 'INJECTED', batchHandout: () => undefined, batchSponsorshipOf: () => null, keepBatchHandout: () => undefined,
  sendWalletBatch: vi.fn(), signSolanaGroup: vi.fn(), signUserOperation: vi.fn(), walletBatchHashes: vi.fn(), walletProfile: vi.fn(), isCirclePaid: vi.fn(), signCirclePaidGroup: vi.fn() }));
vi.mock('./wallet-proof', () => ({ useWalletProof: () => ({ proveEvm: vi.fn() }) }));
const { EditorWorkflowRunPanel } = await import('./editor-workflow-run');
const { LocaleProvider } = await import('../i18n/locale');
const { CIRCLE_FEE_CAP_ROSE_CONFIRM } = await import('../domain/token-fee');
import type { EditorWorkflowRunState } from './editor-workflow-run';
import type { EditorExecutionReview } from '../editor/workflow-execution';
import type { RunView } from '../workflow-runs/service';
import type { Language } from '../i18n/locale';
import { swapBridgeReview } from '../domain/review-block-test-harness';

const OWNER = '0x' + 'ab'.repeat(20), USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', PAYMASTER = '0x' + '4'.repeat(40), ENTRY_POINT = '0x' + '5'.repeat(40);
const SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', FUTURE = '2999-01-01T00:00:00.000Z', PAST = '2020-01-01T00:00:00.000Z';
const gasPayment = { mechanism: 'CIRCLE_USDC_PAYMASTER' as const, maxFee: { token: USDC, symbol: 'USDC', decimals: 6, amount: '210000' }, signatures: 2 as const,
  paymaster: PAYMASTER, entryPoint: ENTRY_POINT, permitCap: '210000' };
/** The board 06 Review, its one group's fee paid from the owner's USDC through Circle (two signatures, no native fee). */
const circleReview = (patch: Partial<EditorExecutionReview> = {}): EditorExecutionReview => {
  const base = swapBridgeReview();
  return { ...base, mode: 'GROUPED', groups: [{ ...base.groups[0]!, fee: null, interactions: 2, gasPayment }],
    counts: { ...base.counts, walletPrompts: 2, signatures: 2 }, ...patch };
};
type Group = RunView['groups'][number];
const group = (index: number, patch: Partial<Group> = {}): Group => ({ index, chain: 'eip155:8453', strategy: 'EVM_WALLET_BATCH', signing: 'UPFRONT', steps: [index, index],
  state: 'PLANNED', awaitsDelivery: null, code: null, validUntil: null, feePayer: OWNER, maxFee: null, gasPaid: null, submissions: [], batchId: null, signed: false,
  planned: null, ...patch });
const runOf = (patch: Partial<RunView>): RunView => ({ workflowRunId: 'wfr_' + 'e'.repeat(26), approvalId: 'apr_' + 'e'.repeat(26), state: 'RUNNING', mode: 'USER_FUNDED',
  stepCount: 2, currentStep: 0, code: null, workflowHash: '0x' + '1'.repeat(64), expiresAt: FUTURE, completedAt: null, createdAt: PAST, updatedAt: PAST, stepsVisible: true,
  steps: [], nextAction: 'OWNER_SIGNS_GROUP', groups: [group(0)], halted: null, resumable: false, authority: 'NONE', note: null, ...patch });
const state = (patch: Partial<EditorWorkflowRunState>): EditorWorkflowRunState => ({ available: true, phase: 'reviewed', review: circleReview(), error: null, run: null,
  updated: [], started: false, grouped: true, unrecorded: false, visible: true, stepByStep: false, unloaded: false, canReview: true,
  resume: vi.fn(), startReview: vi.fn(), authorize: vi.fn(), confirmUpdate: vi.fn(), authorizeDue: vi.fn(), checkWallet: vi.fn(),
  end: vi.fn(), dismiss: vi.fn(), endAndReview: vi.fn(), ...patch });
const render = (s: EditorWorkflowRunState, language: Language = 'EN') =>
  renderToStaticMarkup(<LocaleProvider initialLanguage={language}><EditorWorkflowRunPanel state={s} actionsOutside/></LocaleProvider>);
// V2 UX cleanup 001: the Review before a run has no Technical details (everything it renders is visible); the group's mechanism facts it held are
// stated once the request is under way (`started`), which is where these tests read them.
const visible = (html: string) => html.includes('<details') ? html.slice(0, html.indexOf('<details')) : html;
const technicalOf = (html: string) => html;

describe('review UX3: a Circle-paid request\'s USDC permit is a visible token permission', () => {
  it('names Circle\'s paymaster, the cap and what stays approved (EN/PT); never "No new token permission"', () => {
    const shown = visible(render(state({})));
    // UX-03: the swap's approval reads "Access to USDC" (limit and spender); the Circle permit keeps its own sentence beside it, never hidden.
    expect(shown).toMatch(/<dt>Access to USDC<\/dt><dd><span class="numeric"[^>]*>Up to [^<]+<\/span><small class="review-block-qualifier">Uniswap can use it<\/small>/);
    expect(shown).toContain('<dt>Other permissions</dt><dd><span class="review-block-permission">');
    expect(shown).toContain('Circle&#x27;s paymaster may take up to <span class="numeric">0.21 USDC</span> for the network fee; what is left stays approved until your next USDC permit');
    expect(shown).not.toContain('No new token permission');
    expect(visible(render(state({}), 'PT'))).toContain('O paymaster da Circle pode cobrar até <span class="numeric">0.21 USDC</span> pela taxa de rede');
  });
});

describe('review UX7: the facts of a Circle-paid group say two signatures and one operation', () => {
  it('never "One wallet confirmation", "calls in the batch" or "one per group" for it (EN/PT)', () => {
    expect(render(state({}))).not.toContain('Technical details');
    const technical = technicalOf(render(state({ started: true })));
    expect(technical).toContain('All 2 steps run as ONE operation on Base from your own account: two signatures in your wallet');
    // BUILD-FLOFI-EDITOR-VISUAL-FIDELITY-002: how the group runs and its calls are separate labelled rows of "Fees and permissions".
    expect(technical).toContain('<dd>Two signatures: a USDC permit for the fee, then the operation</dd></div><div><dt>Calls</dt><dd>4 calls in the operation (2 token approvals)</dd>');
    expect(technical).toContain('Network fee, at most 0.21 USDC — paid from your USDC through Circle');
    for (const wrong of ['One wallet confirmation: one atomic transaction', 'one per group', 'calls in the batch', 'ONE wallet confirmation'])
      expect(technical, wrong).not.toContain(wrong);
    expect(technicalOf(render(state({ started: true }), 'PT'))).toContain('As 2 etapas rodam como UMA operação em Base da sua própria conta');
    // A grouped workflow with a Circle-paid group: wallet requests, never "one per group".
    const grouped = technicalOf(render(state({ review: circleReview({ groups: [circleReview().groups[0]!, { ...swapBridgeReview().groups[0]!, index: 1, steps: [1, 1],
      calls: null, fee: null, signing: 'WHEN_DUE' }], counts: { ...circleReview().counts, walletPrompts: 3 } }), started: true })));
    expect(grouped).toContain('All 2 steps run in 3 wallet requests: a group whose network fee is paid from your USDC through Circle asks for two signatures');
    expect(grouped).not.toContain('one per group');
  });
  it('a native group keeps its own words', () => {
    const technical = technicalOf(render(state({ review: swapBridgeReview(), started: true })));
    expect(technical).toContain('<dd>One wallet confirmation: one atomic transaction</dd></div><div><dt>Calls</dt><dd>4 calls in the batch (2 token approvals)</dd>');
    expect(technical).not.toContain('Circle');
  });
});

describe('review UX2: a token fee names who receives it, by network', () => {
  const koraGroup = group(1, { chain: SOLANA, strategy: 'SOLANA_SIGN_ALL', steps: [1, 1], state: 'PREPARED',
    maxFee: { amount: '4200', unit: 'token', estimated: false, token: { symbol: 'USDT', decimals: 6 } } });
  const circleGroup = group(0, { state: 'PREPARED', strategy: 'EVM_USER_OPERATION', maxFee: { amount: '210000', unit: 'token', estimated: false,
    token: { address: USDC, symbol: 'USDC', decimals: 6 } } });
  it('a Kora fee on Solana: "paid from your USDT to Pimlico", never Circle or USDC (run view after a reload, EN/PT)', () => {
    const html = render(state({ review: null, phase: 'running', started: true, canReview: false, run: runOf({ groups: [circleGroup, koraGroup] }) }));
    expect(html).toContain('Network fee, at most 0.0042 USDT · paid from your USDT to Pimlico');
    expect(html).toContain('Network fee, at most 0.21 USDC — paid from your USDC through Circle');
    expect(html.match(/through Circle/g)).toHaveLength(1);
    const pt = render(state({ review: null, phase: 'running', started: true, canReview: false, run: runOf({ groups: [circleGroup, koraGroup] }) }), 'PT');
    expect(pt).toContain('Taxa de rede, no máximo 0.0042 USDT · paga com os seus USDT à Pimlico');
  });
  it('the same with the Review in this tab (a later Solana group prepared when due), and what was paid', () => {
    const review = swapBridgeReview({ mode: 'GROUPED', groups: [swapBridgeReview().groups[0]!, { ...swapBridgeReview().groups[0]!, index: 1, chain: SOLANA, network: 'Solana',
      strategy: 'SOLANA_SIGN_ALL', steps: [1, 1], calls: null, fee: null, signing: 'WHEN_DUE' }] });
    const html = render(state({ review, phase: 'running', started: true, canReview: false, run: runOf({ groups: [group(0, { state: 'RECONCILED', signed: true }), koraGroup] }) }));
    expect(html).toContain('Network fee, at most 0.0042 USDT · paid from your USDT to Pimlico');
    expect(html).not.toContain('through Circle');
    const paid = render(state({ review, phase: 'running', started: true, canReview: false, run: runOf({ groups: [group(0, { state: 'RECONCILED', signed: true }),
      { ...koraGroup, state: 'RECONCILED', signed: true, gasPaid: { amount: '5000', unit: 'lamports', payer: 'kora', paidInToken: { symbol: 'USDT', decimals: 6, amount: '4100' } } }] }) }));
    expect(paid).toContain('Network fees paid: 0.0041 USDT from your wallet to Pimlico');
  });
});

describe('review UX1: the panel asks to confirm a higher cap, and offers a way forward after a mechanism change', () => {
  const run = runOf({ groups: [group(0, { state: 'PREPARED', strategy: 'EVM_USER_OPERATION', validUntil: FUTURE })] });
  it('the cap that rose, beside the reviewed one, with its own confirmation (EN/PT)', () => {
    const updated = [{ index: 0, kind: 'fee' as const, reviewed: '0.21 USDC', now: '0.210413 USDC', code: CIRCLE_FEE_CAP_ROSE_CONFIRM }];
    const html = render(state({ run, started: true, canReview: false, phase: 'confirm-update', updated }));
    expect(html).toContain('Prices moved since your review. Confirm what your wallet will be asked:');
    expect(html).toContain(`data-update-code="${CIRCLE_FEE_CAP_ROSE_CONFIRM}">Network fee, at most 0.210413 USDC — paid from your USDC through Circle (reviewed 0.21 USDC:`);
    expect(html).toContain('>Confirm and continue in my wallet</button>');
    expect(html).not.toContain('these minimums');
    expect(html).not.toContain('ETH arrived');
    expect(render(state({ run, started: true, canReview: false, phase: 'confirm-update', updated }), 'PT'))
      .toContain('Taxa de rede, no máximo 0.210413 USDC — paga com seu USDC pela Circle (revisado: 0.21 USDC;');
    // Never shown before: the cap alone.
    expect(render(state({ run, started: true, canReview: false, phase: 'confirm-update', updated: [{ index: 0, kind: 'fee', reviewed: null, now: '0.21 USDC' }] })))
      .toContain('<li>Network fee, at most 0.21 USDC — paid from your USDC through Circle</li>');
  });
  it('a mechanism change: its words, "End and review again", and no "Authorize" for the group the Review bound (EN/PT)', () => {
    const html = render(state({ run, started: true, canReview: false, phase: 'running', error: 'GAS_MECHANISM_CHANGED_REVIEW_REQUIRED' }));
    expect(html).toContain('How the network fee is paid changed since your review: your ETH on this network now covers it, or no longer does. Nothing was sent. End this workflow and review it again');
    expect(html).toContain('>End and review again</button>');
    expect(html).not.toContain('Authorize steps 1–1 now');
    expect(render(state({ run, started: true, canReview: false, phase: 'running', error: 'GAS_MECHANISM_CHANGED_REVIEW_REQUIRED' }), 'PT'))
      .toContain('>Encerrar e revisar de novo</button>');
    // Any other error keeps the due group's "Authorize", and no "End and review again".
    const other = render(state({ run, started: true, canReview: false, phase: 'running', error: 'CIRCLE_PAYMASTER_REFUSED' }));
    expect(other).toContain('Authorize steps 1–1 now');
    expect(other).not.toContain('End and review again');
  });
  it('never "End and review again" while the run cannot be ended yet (a prepared wallet batch is still valid)', () => {
    const held = runOf({ groups: [group(0, { state: 'PREPARED', strategy: 'EVM_WALLET_BATCH', validUntil: FUTURE })] });
    const html = render(state({ run: held, started: true, canReview: false, phase: 'running', error: 'GAS_MECHANISM_CHANGED_REVIEW_REQUIRED' }));
    expect(html).not.toContain('End and review again');
    expect(html).toContain('the workflow can be ended after that');
  });
});

describe('review UX4: the two Circle signatures, one at a time', () => {
  const run = runOf({ groups: [group(0, { state: 'PREPARED', strategy: 'EVM_USER_OPERATION', validUntil: FUTURE })] });
  it('signature 1: the USDC permit and its cap; never "REQUEST 1 OF 2", the batch calls, or "every call of the batch" (EN/PT)', () => {
    const html = render(state({ run, started: true, canReview: false, phase: 'wallet', signing: { stage: 1, cap: '210000' } }));
    expect(html).toContain('EXECUTION · SIGNATURE 1 OF 2');
    expect(html).toContain('Signature 1 of 2: USDC permit, at most 0.21 USDC.');
    expect(html).toContain('Sign the USDC permit in your wallet. It sends no transaction.');
    for (const wrong of ['REQUEST 1 OF 2', 'Swap on Uniswap (step 1)', 'every call of the batch', 'This request has']) expect(html, wrong).not.toContain(wrong);
    const pt = render(state({ run, started: true, canReview: false, phase: 'wallet', signing: { stage: 1, cap: '210000' } }), 'PT');
    expect(pt).toContain('EXECUÇÃO · ASSINATURA 1 DE 2');
    expect(pt).toContain('Assinatura 1 de 2: permissão de USDC, no máximo 0.21 USDC.');
  });
  it('signature 2: the operation, once the permit step answered', () => {
    const html = render(state({ run, started: true, canReview: false, phase: 'wallet', signing: { stage: 2, cap: '210000' } }));
    expect(html).toContain('EXECUTION · SIGNATURE 2 OF 2');
    expect(html).toContain('Signature 2 of 2: the operation.');
    expect(html).toContain('Sign the operation in your wallet. It sends no transaction: FloFi relays it.');
    expect(html).not.toContain('every call of the batch');
  });
  it('a wallet batch keeps its request view', () => {
    const batch = runOf({ groups: [group(0, { state: 'PREPARED', validUntil: FUTURE, steps: [0, 1], planned: { steps: [], calls: 4, approvals: 2, healthFactorAfter: null } })] });
    const html = render(state({ review: swapBridgeReview(), run: batch, started: true, canReview: false, phase: 'wallet' }));
    expect(html).toContain('EXECUTION · REQUEST 1 OF 1');
    expect(html).toContain('It shows every call of the batch and the network fee.');
  });
});

describe('review B1/LQ1: a later step that needs the native coin is named before the first signature', () => {
  const kora = [{ chain: SOLANA, network: 'Solana', symbol: 'SOL' as const, after: 1, steps: [{ index: 2, action: 'add_liquidity' }] }];
  const robinhood = [{ chain: 'eip155:4663', network: 'Robinhood Chain', symbol: 'ETH' as const, after: 0, steps: [{ index: 1, action: 'bridge' }] }];
  it('visible in the Review (EN/PT), never a refusal: the Review can still be authorized', () => {
    const shown = visible(render(state({ review: swapBridgeReview({ nativeLater: kora }) })));
    expect(shown).toContain('A later step on Solana needs SOL for its network fee: step 3 (Add liquidity). Add SOL before starting, or the run will stop there.');
    expect(shown).not.toContain('review-block-alert');
    expect(visible(render(state({ review: swapBridgeReview({ nativeLater: kora }) }), 'PT')))
      .toContain('Uma etapa posterior em Solana precisa de SOL para a taxa de rede: etapa 3 (Adicionar liquidez). Adicione SOL antes de começar, ou a execução vai parar ali.');
    expect(visible(render(state({ review: swapBridgeReview() })))).not.toContain('before starting, or the run will stop there');
  });
  it('beside the Robinhood step-mode refusal, which then says which later step needs ETH', () => {
    const shown = visible(render(state({ review: swapBridgeReview({ nativeLater: robinhood, refusal: { code: 'USER_FUNDED_GASLESS_REQUIRES_STEP_MODE', step: 0 } }) })));
    // The step-mode refusal's own sentence (review Z1 wording: the swaps run one step at a time), then the later-step warning beside it.
    expect(shown).toContain('Run its swaps one step at a time: each swap can then pay its network fee from the tokens it swaps.');
    expect(shown).toContain('A later step on Robinhood Chain needs ETH for its network fee: step 2 (Bridge). Add ETH before starting, or the run will stop there.');
  });
  it('still shown once the run exists and nothing was signed; gone once a group was signed', () => {
    const review = swapBridgeReview({ nativeLater: kora });
    expect(render(state({ review, phase: 'running', started: true, canReview: false, run: runOf({ groups: [group(0, { state: 'PREPARED', validUntil: FUTURE })] }) })))
      .toContain('A later step on Solana needs SOL');
    expect(render(state({ review, phase: 'running', started: true, canReview: false, run: runOf({ groups: [group(0, { state: 'AUTHORIZED', signed: true })] }) })))
      .not.toContain('A later step on Solana needs SOL');
  });
});

describe('owner requirement: the Editor\'s step-by-step Review with FloFi Wallet says where its USDC fee is available', () => {
  const ON_APPROVAL = 'Paying the network fee in USDC through Circle with FloFi Wallet is available when a workflow is approved through a FloFi approval link (/approve) and authorized in groups. Here each step runs on its own and pays its network fee in ETH.';
  /** FloFi Wallet's two Base transfers: one owner-step group, nothing prepared by the Review (each step runs through its own flow). */
  const floFiWallet = (patch: Partial<EditorExecutionReview> = {}): EditorExecutionReview => {
    const base = swapBridgeReview();
    return { ...base, mode: 'STEP_BY_STEP', reasons: ['WALLET_ATOMIC_BATCH_UNKNOWN'], groups: [{ ...base.groups[0]!, strategy: 'EVM_OWNER_STEP', interactions: 2, calls: null,
      approvals: null, fee: null, signing: 'WHEN_DUE' }], counts: { ...base.counts, walletPrompts: 2, atLeast: true, signatures: 2, transactions: 2, batchedCalls: 0 }, ...patch };
  };
  it('names /approve and that each step run here pays its fee in ETH (EN/PT); never a USDC fee or Circle\'s signatures for these steps', () => {
    const html = render(state({ review: floFiWallet({ circleOnApproval: true }), grouped: false, stepByStep: true }));
    expect(visible(html)).toContain(`<p class="review-panel-note" role="note" data-circle-on-approval="">${ON_APPROVAL}</p>`);
    for (const wrong of ['paid from your USDC through Circle', 'Two signatures: a USDC permit', 'Circle paymaster', 'Circle&#x27;s paymaster may take']) expect(html, wrong).not.toContain(wrong);
    expect(visible(render(state({ review: floFiWallet({ circleOnApproval: true }), grouped: false, stepByStep: true }), 'PT')))
      .toContain('Pagar a taxa de rede em USDC pela Circle com a FloFi Wallet está disponível quando um fluxo é aprovado por um link de aprovação da FloFi (/approve) e autorizado em grupos. Aqui, cada etapa roda sozinha e paga a taxa de rede em ETH.');
  });
  it('absent for another wallet or a deployment without Circle (no flag), and never on a grouped Review', () => {
    expect(render(state({ review: floFiWallet(), grouped: false, stepByStep: true }))).not.toContain('data-circle-on-approval');
    expect(render(state({ review: swapBridgeReview({ circleOnApproval: true }) }))).not.toContain('data-circle-on-approval');
  });
});

// BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (R06): a native fee in the Editor's Review reads at six significant digits rounded up, never the
// former six-decimal cut ("0.057924 ETH", "< 0.000001 ETH"), so an estimate or a ceiling never reads below itself and a non-zero one never 0.
describe('R06: the native network fee of a group at six significant digits', () => {
  const review = (estimatedWei: string, maxWei: string) => {
    const base = swapBridgeReview();
    return swapBridgeReview({ groups: [{ ...base.groups[0]!, fee: { ...base.groups[0]!.fee!, estimatedWei, maxWei } }] });
  };
  it('rounds up the estimate and the ceiling at six significant digits', () => {
    const html = render(state({ review: review('57923834925903535', '115847669851807070'), started: true }));
    expect(html).toContain('about 0.0579239 ETH in network fees (up to 0.115848 ETH at today&#x27;s prices; your wallet sets the final fee)');
    expect(html).not.toContain('0.057924 ETH');
  });
  // MASTER-002: FloFi fixed the gas and the fee price of its wallet's own batch and of a first use, so the wallet sets none of it.
  it('a fee FloFi fixed is a maximum, or "at today\'s prices" where an L1 data fee is added; never one the wallet sets', () => {
    const base = swapBridgeReview().groups[0]!, fee = { ...base.fee!, estimatedWei: '100000000000000', maxWei: '200000000000000' };
    const shown = (patch: object) => render(state({ review: swapBridgeReview({ groups: [{ ...base, fee, ...patch }] }), started: true }));
    for (const patch of [{ ownFee: 'MAXIMUM' }, { firstUse: true }]) expect(shown(patch)).toContain('Network fee, at most 0.0002 ETH, from your ETH');
    expect(shown({ ownFee: 'TODAY' })).toContain('about 0.0001 ETH in network fees, from your ETH (up to 0.0002 ETH at today&#x27;s prices)');
    for (const patch of [{ ownFee: 'MAXIMUM' }, { ownFee: 'TODAY' }, { firstUse: true }]) expect(shown(patch)).not.toContain('your wallet sets the final fee');
    const row = (patch: object) => render(state({ review: swapBridgeReview({ groups: [{ ...base, fee, ...patch }] }) }));
    expect(row({ ownFee: 'MAXIMUM' })).toContain('<span>Paid by your wallet</span></small>');
    expect(row({ ownFee: 'TODAY' })).toContain('<span>Paid by your wallet · at today&#x27;s prices</span></small>');
  });
  it('a fee below a millionth of an ETH keeps its significant digits instead of "< 0.000001 ETH"', () => {
    const html = render(state({ review: review('123456789', '987654321987'), started: true }));
    expect(html).toContain('about 0.000000000123457 ETH in network fees (up to 0.000000987655 ETH');
    expect(html).not.toContain('&lt; 0.000001 ETH');
  });
});
