// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTELLIGENCE-001: the typed operational state of one conversation, derived — never stored separately — from FloFi's canonical
 * state: the conversation engine's open request (its draft, validated evidence, carried values and FloFi's own questions), the canonical
 * workflow and its revision, the visible pending proposal, the proposals FloFi showed, and the connected wallets' public network context.
 *
 *   validated   a value the user's own words in the open request state (amount, network, token with its chain-scoped identity)
 *   carried     a value FloFi took from a step or proposal the user already authored or saw (previously confirmed)
 *   corrected   a field the user changed in this request ("make it 2", "USDT on the destination instead")
 *   missing     what FloFi still asks for; `asked` counts each question so a settled field is never asked again unnoticed
 *   awaiting    an asset whose network catalog is not loaded yet: named, but not verified
 *
 * The transcript is context for the model only; financial values come from this state and the user's validated words. The `contextCard` is
 * the sanitized part a model may read through a tool: step kinds, networks and FloFi's own step summaries, never node ids, chain ids, wallet
 * addresses or recipients. Of a workflow FloFi prepared from a Guardian or a position it says the steps and none of the figures that came with it, and of a step whose amount
 * FloFi took from a balance, everything but the amount (`privateAmounts`). Pure.
 */
import type { CopilotConversation, CopilotEnvironment } from '../copilot-conversation';
import { stepSummary } from '../copilot-answers';
import { workflowSteps, type WorkflowStep } from '../workflow-steps';
import { isPreparedWorkflow } from '../initial-workflow';
import { networkIdentity } from '../network-registry';
import { redactPositionIds } from '../copilot-positions';
import { officialCatalogLoaded } from '../asset-catalogs';
import { validatedDraftFields } from '../copilot-draft';
import { formatTokenAmount } from '../jupiter-authoring';
import { copilotLendingOwner } from '../solana-lending-copilot';
import { amountReadings, canonicalDecimal } from '../written-number';
import { BALANCE_ANSWER } from '../agent-typed';

export const CONTEXT_CARD_VERSION = 1;
export const CONTEXT_CARD_LIMITS = Object.freeze({ maxSteps: 8, maxSummaryLength: 160, maxFields: 24, maxValueLength: 60, maxBytes: 6_000 });
export type FieldStatus = 'VALIDATED' | 'CARRIED' | 'CORRECTED' | 'MISSING';
export type OperationalField = { readonly step: number; readonly field: string; readonly value: string | null; readonly status: FieldStatus;
  readonly verification: 'VERIFIED' | 'AWAITING_VERIFICATION' | 'NOT_APPLICABLE' };
export type OperationalState = {
  readonly version: typeof CONTEXT_CARD_VERSION; readonly revision: number;
  readonly request: { readonly open: boolean; readonly kind: string | null; readonly operations: readonly string[]; readonly fields: readonly OperationalField[];
    readonly missing: readonly string[]; readonly asked: Readonly<Record<string, number>>; readonly repeatedQuestions: number; readonly clarifications: number };
  readonly pending: { readonly summary: string } | null;
  readonly steps: readonly { readonly index: number; readonly kind: string; readonly network: string | null; readonly summary: string }[];
  readonly wallet: { readonly evm: { readonly connected: boolean; readonly network: string | null }; readonly solana: { readonly connected: boolean;
    /**
     * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the connected Solana owner's Kamino Lend / Jupiter Lend positions when FloFi read them this turn —
     * protocol, market label, supplied and borrowed amounts and the protocol's own risk measure in the Dashboard's terms (Kamino LTV vs max and
     * liquidation LTV; a Jupiter Lend vault's debt ratio vs collateral factor and liquidation threshold; Earn none); never an Aave health factor;
     * a value FloFi could not read is null, never zero. No address or identifier. Absent: not read.
     */
    readonly lending?: readonly { readonly protocol: string; readonly market: string; readonly supplied: readonly string[]; readonly borrowed: readonly string[];
      readonly risk: LendingCardRisk }[] } };
  readonly proposalsShown: number;
  /**
   * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (A05): the simulation of exactly this revision, as FloFi verified it — its status, and only while it is
   * CURRENT the quote's expiry, each step's expected and minimum output and the cost lines, plus FloFi's fee (`charged` only while that CURRENT
 * Review's own transaction carries it, BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001). Absent
   * when the surface knows no simulation facts. Never an address, node id or chain id.
   */
  readonly simulation?: OperationalSimulation;
};
export type OperationalSimulation = { readonly status: string; readonly revision: number; readonly expiresAt: string | null;
  readonly steps: readonly { readonly step: number; readonly action: string; readonly input: string; readonly output: string | null; readonly minimum: string | null }[];
  readonly costs: readonly { readonly label: string; readonly value: string }[];
  readonly platformFee: { readonly rate: string; readonly amounts: readonly string[]; readonly recorded: string | null; readonly charged: boolean } };
/** Wallet addresses, Solana public keys, position ids and node ids never leave FloFi in a context card. */
// Build 006 (KAN Perps chat): chain ids go FIRST. Redacting the base58 genesis hash first left "solana:[address]", the chain pattern no longer matched,
// and the server refused the whole card as COPILOT_INPUT_INVALID ("…up to 1,024 characters") for every message while a Perps step (an `OTHER`
// step summarised as "perp.position.open · solana:…") was on the plan.
export const redactCard = (text: string): string => redactPositionIds(text.replace(/eip155:\d+|solana:[A-Za-z0-9]+/g, '').replace(/0x[0-9a-fA-F]{40}/g, '[address]')
  .replace(/(?<![A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9])/g, '[address]').replace(/node-\d+/g, 'step')).slice(0, CONTEXT_CARD_LIMITS.maxSummaryLength);

// ── BUILD-FLOFI-POSITION-GUARDIAN-001: a workflow FloFi prepared from a Guardian or a position ────────────────────────────────────────────
/** Where a step keeps its amounts (`workflow-steps.ts` StepDetail). */
const AMOUNTS: ReadonlySet<string> = new Set(['amount', 'amountA', 'amountB', 'maxUsdc', 'maxWeth', 'maxSol', 'maxDevUsdc', 'supply', 'borrow', 'total']);
const amountsIn = (value: unknown): readonly string[] => !value || typeof value !== 'object' ? [] : Object.entries(value).flatMap(([key, item]) => typeof item === 'string' ? AMOUNTS.has(key) && /\d/.test(item) ? [item] : [] : amountsIn(item));
const amountsOf = ({ workflow, context }: Pick<CopilotEnvironment, 'workflow' | 'context'>): readonly string[] => [...new Set(workflowSteps(workflow, context).flatMap(step => amountsIn(step.detail)))];
/** Whether an amount is one of these, however it is spelled. */
const among = (amounts: readonly string[]) => { const known = new Set(amounts.map(canonicalDecimal)); return (written: string): boolean => amountReadings(written).some(value => known.has(value)); };
/** The amounts of a prepared workflow as this page first saw them: what the person writes after that is theirs. */
export type PreparedAmounts = { readonly workflowId: string; readonly amounts: readonly string[] };
export function preparedAmounts(last: PreparedAmounts | null, { workflow, context }: Pick<CopilotEnvironment, 'workflow' | 'context'>): PreparedAmounts | null {
  if (!isPreparedWorkflow(workflow)) return null;
  return last?.workflowId === workflow.workflowId ? last : workflow.nodes.length ? { workflowId: workflow.workflowId, amounts: amountsOf({ workflow, context }) } : null;
}
/**
 * The amounts no model is told, wherever they stand: in the step they came in, in one the person adds with "the same amount", in a line FloFi wrote. After a reload which ones came with the workflow
 * is not known, and every amount of it is one of them.
 * BUILD-FLOFI-AI-ORCHESTRATION-001: and, in an agent conversation, every amount FloFi took from a balance ("half my USDC", its 25/50/75/Max buttons): each says what the wallet holds.
 */
export const privateAmounts = (env: Pick<CopilotEnvironment, 'workflow' | 'context' | 'preparedAmounts' | 'derivedAmounts' | 'agent'>, conversation?: Pick<CopilotConversation, 'derived' | 'transcript'>): readonly string[] => {
  const prepared = !isPreparedWorkflow(env.workflow) ? [] : env.preparedAmounts?.workflowId === env.workflow.workflowId ? env.preparedAmounts.amounts : amountsOf(env);
  const derived = [...env.derivedAmounts ?? [], ...conversation ? derivedAmounts(env, conversation) : []];
  return derived.length ? [...prepared, ...derived] : prepared;
};
/**
 * The ones this conversation holds. Opened again, it still shows that there was one (a line with a figure taken out) and no longer which: every amount of the plan the
 * person did not write in it is then one of them, as after a reload of a prepared workflow.
 */
export function derivedAmounts(env: Pick<CopilotEnvironment, 'workflow' | 'context' | 'agent'>, { derived, transcript }: Pick<CopilotConversation, 'derived' | 'transcript'>): readonly string[] {
  if (derived || !env.agent || isPreparedWorkflow(env.workflow) || !transcript.some(entry => entry.role === 'user' ? entry.text === BALANCE_ANSWER : /(?:^|[\s(“])…\s[A-Z][\p{L}\d.]{1,11}/u.test(entry.text))) return derived ?? [];
  const written = among(transcript.flatMap(entry => entry.role === 'user' ? (entry.text.match(/\d+(?:[.,]\d+)*/g) ?? []).flatMap(amountReadings) : []));
  return amountsOf(env).filter(amount => !written(amount));
}
/** Whether a command holds one of these amounts: a workflow that starts with it is as private as the one it was read in. */
export const holdsAmount = (command: object, amounts: readonly string[]): boolean => amountsIn(command).some(among(amounts));
/** A sentence of FloFi's without these amounts. The number of a step, a percentage and basis points are none. */
export function withoutFigures(text: string, amounts: readonly string[]): string {
  if (!amounts.length) return text;
  const kept = among(amounts);
  return text.replace(/(?<![\d.,\p{L}]|\b(?:step|passo|etapa) )\d+(?:[.,]\d+)*(?!\d|[.,]\d|\s?%|\s?bps\b)/giu, figure => kept(figure) ? '…' : figure);
}
const PRIVATE_FIGURE = 'shown only to the user';
const withoutAmounts = (value: unknown, kept: (amount: string) => boolean): unknown => Array.isArray(value) ? value.map(item => withoutAmounts(item, kept)) : !value || typeof value !== 'object' ? value
  : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, typeof item === 'string' && AMOUNTS.has(key) ? kept(item) ? '' : item : withoutAmounts(item, kept)]));
function summaryFor(step: WorkflowStep, kept: (amount: string) => boolean): string {
  if (!amountsIn(step.detail).some(kept)) return stepSummary(step, 'EN');
  // Where an amount was, the summary has two spaces.
  return `${stepSummary({ ...step, detail: withoutAmounts(step.detail, kept) as WorkflowStep['detail'] }, 'EN').replace(/ \((?:at most|expected) {2}[^)]*\)/, '').replace(/ ≤(?= {2})/, '').replace(/ {2,}/g, ' ')} · amount ${PRIVATE_FIGURE}`;
}

const OPERATION: Readonly<Record<string, string>> = { SWAP: 'swap', BRIDGE: 'bridge', SUPPLY: 'supply', BORROW: 'borrow', REPAY: 'repay', WITHDRAW: 'withdraw',
  LIQUIDITY: 'add_liquidity', TRANSFER: 'transfer' };
const ASSET_FIELDS = new Set(['asset', 'inputAsset', 'outputAsset']);
const NETWORK_FIELDS: Readonly<Record<string, string>> = { asset: 'network', inputAsset: 'network', outputAsset: 'destinationNetwork' };

/** The operational state of `conversation` against `env`, now. */
export function operationalState(conversation: CopilotConversation, env: CopilotEnvironment): OperationalState {
  const draft = conversation.draft, intent = draft?.intent ?? null, text = conversation.segment.join('\n'), amounts = privateAmounts(env, conversation), kept = among(amounts), all = workflowSteps(env.workflow, env.context).filter(step => step.kind !== 'TEMPLATE');
  // One amount that is kept keeps the figures of the whole simulation: a cost or FloFi's fee tells the amount it was taken from. So does a step that states none, for the simulation says what it pays.
  // A share of a balance FloFi filled in is kept the same way, in a workflow the person made.
  const details = env.facts?.simulation?.details, bounded = (value: string) => redactCard(value).slice(0, CONTEXT_CARD_LIMITS.maxValueLength);
  const prepared = isPreparedWorkflow(env.workflow), withheld = (prepared || amounts.length > 0) && (all.some(step => { const said = amountsIn(step.detail); return prepared && !said.length || said.some(kept); })
    // Nor of a step changed since the simulation that still says it.
    || env.agent === true && (details?.steps ?? []).some(step => withoutFigures(step.input, amounts) !== step.input));
  const actions = intent?.kind === 'ACTION' ? [intent.action] : intent?.kind === 'COMPOSITION' ? intent.actions : [];
  const validated = intent ? validatedDraftFields(intent, text) : [];
  const corrected = new Set(conversation.ledger?.corrected ?? []), carried = new Set(draft?.extras?.carried ?? []);
  const fields: OperationalField[] = [];
  for (const [step, action] of actions.entries()) for (const [field, value] of Object.entries(action)) {
    if (typeof value !== 'string' || fields.length >= CONTEXT_CARD_LIMITS.maxFields) continue;
    const evidence = validated.find(item => item.step === step && item.field === field);
    const status: FieldStatus | null = corrected.has(field) ? 'CORRECTED' : evidence ? 'VALIDATED' : carried.has(field as never) ? 'CARRIED' : null;
    if (!status) continue;
    const network = (action as Record<string, unknown>)[action.type === 'BRIDGE' ? (field === 'outputAsset' ? 'destinationNetwork' : 'sourceNetwork') : NETWORK_FIELDS[field] ?? 'network'];
    const chain = typeof network === 'string' ? networkIdentity(network)?.chain ?? null : null;
    const verification = !ASSET_FIELDS.has(field) ? 'NOT_APPLICABLE' : evidence?.identity ? 'VERIFIED' : chain && !officialCatalogLoaded(chain) ? 'AWAITING_VERIFICATION' : 'NOT_APPLICABLE';
    // An amount FloFi carried over from a step it prepared is that step's figure still, and so is one the person chose by its button. What they wrote themselves the model reads in their message.
    fields.push({ step, field, value: /amount/i.test(field) && kept(value) ? null : value.slice(0, CONTEXT_CARD_LIMITS.maxValueLength), status, verification });
  }
  const missing = draft?.expected?.filter(field => field !== 'target') ?? [];
  for (const field of missing) if (!fields.some(item => item.field === field)) fields.push({ step: 0, field, value: null, status: 'MISSING', verification: 'NOT_APPLICABLE' });
  const asked = Object.fromEntries((conversation.ledger?.asked ?? []).map(item => [item.field, item.count]));
  const steps = all.slice(0, CONTEXT_CARD_LIMITS.maxSteps).map(step => {
    const node = env.workflow.nodes.find(item => item.nodeId === step.nodeId);
    return { index: step.index, kind: step.kind, network: node ? networkIdentity(node.chainId)?.name ?? null : null, summary: redactCard(summaryFor(step, kept)) };
  });
  const pending = env.pending ? conversation.referents.find(referent => referent.command === env.pending!.command) : undefined;
  const evmNetwork = env.walletChainId ? networkIdentity(env.walletChainId)?.name ?? null : null;
  const simulation: OperationalSimulation | null = details ? { status: details.status, revision: details.revision,
    expiresAt: details.status === 'CURRENT' && details.expiresAt !== null ? new Date(details.expiresAt).toISOString() : null,
    steps: details.steps.slice(0, CONTEXT_CARD_LIMITS.maxSteps).map(step => withheld ? { step: step.number, action: bounded(step.action), input: PRIVATE_FIGURE, output: null, minimum: null } : ({ step: step.number, action: bounded(step.action), input: bounded(step.input),
      output: step.output === null ? null : bounded(step.output), minimum: step.minimum === null ? null : bounded(step.minimum) })),
    costs: withheld ? [] : details.costs.slice(0, CONTEXT_CARD_LIMITS.maxSteps).map(line => ({ label: bounded(line.label), value: bounded(line.value) })),
    platformFee: { rate: details.platformFee.rate, amounts: withheld ? [] : details.platformFee.amounts.map(bounded), recorded: withheld || details.platformFee.recorded === null ? null : bounded(details.platformFee.recorded),
      // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: true only while the CURRENT Review's own transaction carries the fee.
      charged: details.status === 'CURRENT' && details.platformFee.charged === true } } : null;
  return { version: CONTEXT_CARD_VERSION, revision: env.workflow.revision,
    request: { open: Boolean(draft) || conversation.segment.length > 0, kind: intent?.kind ?? null,
      operations: [...new Set(actions.map(action => OPERATION[action.type] ?? action.type.toLowerCase()))], fields, missing,
      asked, repeatedQuestions: conversation.ledger?.repeats ?? 0, clarifications: conversation.clarifications },
    pending: env.pending ? { summary: redactCard(withoutFigures(pending?.sentence ?? env.pending.command.type, amounts)) } : null,
    steps, wallet: { evm: { connected: Boolean(env.wallet), network: env.wallet ? evmNetwork : null },
      solana: { connected: Boolean(env.verified?.solanaOwner), ...lendingCard(env) } },
    proposalsShown: conversation.referents.length, ...simulation ? { simulation } : {} };
}

/** The Dashboard's protocol-native risk shape (`domain/solana-lending-positions.ts` LendingPositionRisk) as the context card states it. */
type LendingCardRisk = { readonly model: 'KAMINO_LTV'; readonly ltvBps: number | null; readonly maxLtvBps: number | null; readonly liquidationLtvBps: number | null }
  | { readonly model: 'JUPITER_VAULT_RATIO'; readonly debtRatioBps: number | null; readonly collateralFactorBps: number | null; readonly liquidationThresholdBps: number | null }
  | { readonly model: 'NONE' };
const riskBps = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the lending positions FloFi read for the connected Solana owner, as amounts and labels only (at most 6). */
function lendingCard(env: CopilotEnvironment): { readonly lending?: NonNullable<OperationalState['wallet']['solana']['lending']> } {
  // Read for the Solana mainnet session owner (never an engineering Devnet owner).
  const owner = copilotLendingOwner(env.verified), read = owner && env.verified?.lending?.owner === owner ? env.verified.lending.positions : undefined;
  if (!read || !('positions' in read)) return {};
  const amount = (token: { readonly amount: string; readonly decimals: number; readonly symbol: string | null }) => `${formatTokenAmount(token.amount, token.decimals)} ${token.symbol ?? ''}`.trim();
  return { lending: read.positions.slice(0, 6).map(fact => {
    const v = fact.view, label = fact.protocol === 'kamino-lend' ? 'Kamino Lend' : 'Jupiter Lend';
    if (v.model === 'KAMINO_OBLIGATION') return { protocol: label, market: 'Kamino Main Market', supplied: v.deposits.map(amount), borrowed: v.borrows.map(amount),
      risk: { model: 'KAMINO_LTV' as const, ltvBps: riskBps(v.ltvBps), maxLtvBps: riskBps(v.maxLtvBps), liquidationLtvBps: riskBps(v.liquidationLtvBps) } };
    if (v.model === 'JUPITER_VAULT') return { protocol: label, market: fact.marketId ?? `vault ${v.vaultId}`, supplied: [amount(v.collateral)], borrowed: [amount(v.debt)],
      risk: { model: 'JUPITER_VAULT_RATIO' as const, debtRatioBps: riskBps(v.debtRatioBps), collateralFactorBps: riskBps(v.collateralFactorBps),
        liquidationThresholdBps: riskBps(v.liquidationThresholdBps) } };
    return { protocol: label, market: fact.marketId ?? 'Earn', supplied: [amount(v.underlying)], borrowed: [], risk: { model: 'NONE' as const } };
  }) };
}
/** The sanitized context a model may read through `get_workflow_context` / `get_wallet_context`: the operational state minus counters. */
export type CopilotContextCard = Pick<OperationalState, 'version' | 'revision' | 'pending' | 'steps' | 'wallet' | 'simulation'> & {
  readonly request: Pick<OperationalState['request'], 'open' | 'kind' | 'operations' | 'fields' | 'missing'> };
export function contextCard(state: OperationalState): CopilotContextCard {
  const { open, kind, operations, fields, missing } = state.request;
  let card: CopilotContextCard = { version: state.version, revision: state.revision, pending: state.pending, steps: state.steps, wallet: state.wallet,
    request: { open, kind, operations, fields: fields.map(field => ({ ...field, value: field.value === null ? null : redactCard(field.value) })), missing },
    ...state.simulation ? { simulation: state.simulation } : {} };
  // Bounded: past the size limit the oldest steps, then the open request's fields, are left out (never the revision, pending proposal or wallet).
  while (JSON.stringify(card).length > CONTEXT_CARD_LIMITS.maxBytes && (card.steps.length > 1 || card.request.fields.length))
    card = card.steps.length > 1 ? { ...card, steps: card.steps.slice(1) } : { ...card, request: { ...card.request, fields: card.request.fields.slice(0, -1) } };
  return card;
}
/** A short, stable fingerprint of a card: the server echoes it, and a turn whose context changed meanwhile never applies the answer. */
export function contextKey(card: CopilotContextCard): string {
  const text = JSON.stringify(card);
  let a = 0x811c9dc5, b = 0x01000193;
  for (let i = 0; i < text.length; i += 1) { a = Math.imul(a ^ text.charCodeAt(i), 0x01000193) >>> 0; b = Math.imul(b ^ text.charCodeAt(i), 0x5bd1e995) >>> 0; }
  return `c${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}
