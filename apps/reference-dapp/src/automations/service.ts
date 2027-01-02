// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: the owner's automation operations. Every call names the owner whose wallet session the caller verified
 * (`automation-action.ts`); every store query is scoped to that owner. Nothing here signs, submits, claims or applies anything:
 *
 *   create        validate the closed input; bind the action BY VALUE to its canonical StrategySpec and workflow hash (from a route or
 *                 a saved single-swap workflow, whose id/hash/version are recorded); check the binding limits, the price source and
 *                 that this deployment would hand the action to its owner at all (supported by code, enabled, allowed by policy)
 *   open          an open occurrence → re-verify the binding and the source workflow, request a handoff on the SHARED approval model
 *                 (authority NONE), then attach it under the rule lock with the limits re-checked; the owner continues on /approve
 *                 (wallet proof, fresh simulation, Strategy Manifest Review, own signature). The previous handoff is withdrawn
 *                 first; if the owner already applied it, the occurrence is completed instead (one occurrence, one proposal)
 *   dismiss       the owner declines: its handoff is withdrawn first (an applied one completes the occurrence instead), then it ends
 *   watch         Buy / Sell on a watch report prepares FloFi's ordinary authoring command for the owner's own Build draft
 *                 (Apply proposal → Simulate → Review → sign); it is the owner's manual action, never an automated proposal
 *   rebind        the owner's explicit acceptance of a changed saved workflow (or re-composition after an engine change), re-checked
 *                 against the limits; proposals made under the old binding are withdrawn
 *   replace       the owner's explicit schedule change. A rule's definition is immutable (AUTOMATION_RULE_IMMUTABLE), so the change is a
 *                 NEW rule — the old definition with only the schedule changed, the same bound action (by value), limits, expiry and
 *                 CONFIRM_EACH_TIME mode, re-checked like a creation — and the old rule archived (compare-and-set on its version), both in
 *                 ONE transaction; the old rule's open proposals are withdrawn. A paused rule's replacement stays paused, and its limits
 *                 keep counting the occurrences of the rules it replaced (`pg-store.ts` lineage)
 *   reuse         a rule that ended (archived or expired) as the start of a NEW one: the input its owner reviewed again, validated like any
 *                 creation, under a new id. The ended rule stays ended with its history; nothing of it is reactivated
 *
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P04): a schedule changed, replaced or reused never proposes twice in the period its owner already took up
 * (`schedule.ts` continueAfter): the payment made on the 5th is not asked again on the 10th because the rule moved there on the 6th.
 *
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001, condition expressions (`expression.ts`). `create`, `edit` and `preview` refuse a metric this deployment cannot read
 * (CONDITION_METRIC_UNAVAILABLE), read every comparison once and return what they read, so the owner sees today's values before the first check. `preview` does the
 * same and saves nothing. `open` evaluates the expression again, after the previous approval link was withdrawn: a condition that is no longer met
 * (CONDITION_NO_LONGER_MET) or cannot be read now (CONDITION_UNKNOWN) prepares nothing. Rules without an expression are opened exactly as before.
 *
 * BUILD-FLOFI-POSITION-GUARDIAN-001, Guardians (`guardian.ts`). `create`, `edit` and `preview` read once what a Guardian would watch and return it, target by target, so the owner
 * sees what already holds. What could never work is refused then, not found out at every check: a position that is not in the wallet, a network it does not live on, a figure nobody
 * reads or that the protocol does not state, a recipe FloFi has no way to prepare there. A Guardian changes through a Guardian's own edit only (GUARDIAN_EDIT_REQUIRED), and is bound
 * to the FloFi account that holds the wallet as it is saved. `guardianPrepare` asks the condition again for one target and has a workflow built from what is read now: a draft for
 * the ordinary Simulate, Review and signature. Its alert stays open, and history keeps that it was prepared, without a figure.
 *
 * KAN-114, recurring Aave deposits (`supply.ts`). The wallet credited is the rule's owner, bound here from the verified owner and never from input. `create`, `rebind`, `open` and
 * an `edit` of the deposit itself ask whether the reserve takes it now (a new name, hour or notification moves no other deposit): one proved closed refuses with its own code, and one that could not be read does not (its due slot asks again, and Simulate reads the chain).
 */
import { started } from '../platform/bounded-reads.ts';
import { requestHash, type Database } from '@defi-workflow-engine/cloud-runtime';
import { savedWorkflowHash } from '../domain/saved-workflow.ts';
import { composeWorkflowBound, NETWORKS, strategyNetwork } from '../engine/strategy-engine';
import type { StrategyInput, StrategySpec } from '../engine/strategy-spec';
import { atomicBatchAvailable, deploymentGate, evaluateWorkflowGates, requestApproval, sharedRunsRead, type EngineRuntime, type HandoffRecord, type HandoffStore, type WindowLimit } from '../platform/index.ts';
import { createSavedWorkflowStore } from '../server/saved-workflow-store.ts';
import { networkScope } from '../server/network-scope.ts';
import { automationApprovalScheme, automationRequester, AUTOMATION_HANDOFF_RULES, ruleScope, sameOwner, handoffTracksSettlement } from './approval.ts';
import { createAccountStore } from '../accounts/account-store.ts';
import { bitcoinRoute, recordableSpend, spendOf, EXECUTION_ROUTES, isTradedAsset, marketSwapAsset, observedAssetOf, quoteOfNetwork, observedOf, routeStrategy, sideOf, tradedAssetOf, tradedMintOf, TRADED_ASSETS, type Side, type SwapNetwork,
  type TradedAsset } from './assets.ts';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import type { TokenPriceSource } from './market-source.ts';
import { bindStrategy, prepareBoundCatalog, prepareTokenCatalog, singleStrategy, sourceDrift, strategyOfSavedWorkflow, verifyBinding, type Binding } from './binding.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import { officialCatalogLoaded } from '../domain/asset-catalogs.ts';
import type { AutomationConfig } from './config.ts';
import { endsBeforeFirstRun, validateAutomationInput, type ActionRequest, type Definition, type ValidatedInput } from './definition.ts';
import { conditionReport, evaluateExpression, evidenceOf, expressionEvidence, expressionText, leavesOf, networkName, nodesOf, parseExpression, predicatesOf, sustainedClocks, sustainedProgress, sustainedUnproven, windowsReachable, type ConditionObserver,
  type Expression, type ExpressionEvidence, type Predicate } from './expression.ts';
import { formatScaled } from './decimal.ts';
import { limitViolation, readConditions, readGuarded } from './evaluator.ts';
import { CLAIMS_OF, PORTFOLIO_TARGET, allocationPlace, allocationSwapsOf, GUARDIAN_LIFECYCLE, GUARDIAN_TARGET, guardianText, ownerKey, POOLS_OF, parseGuardian, readGuardianRecipe, targetKey, targetMark, type AllocationSwap, type Guardian, type GuardianAttention, type GuardianObserver, type GuardianRecipe, type GuardianReportView, type GuardianSubject,
  type GuardianView, type MarketChoice } from './guardian.ts';
import { guardianReport, POSITION_LIQUIDATED, recheckGuardian, stepGuardian, UNREAD_CHECKS, unreadChecks, walletOffset } from './guardian-evaluator.ts';
import { bindingViolation } from './limits.ts';
import { DEFAULT_SLIPPAGE_BPS } from '../domain/slippage-policy.ts';
import { shortAddress } from '../domain/wallet-portfolio.ts';
import type { AutomationLogger } from './log.ts';
import type { PriceSource } from './price-source.ts';
import { canonicalSchedule, continueAfter, nextSlotAfter, sameSchedule, scheduleShape, type Schedule } from './schedule.ts';
import { MAX_RULES_PER_OWNER, OPEN_OCCURRENCE, RULES_LISTED, type AutomationStore, type EvaluationRecord, type OccurrenceRecord, type Owner, type RuleRecord } from './store.ts';
import { setTelegramConsent, telegramConsent, ACCOUNT_ID, accountBucket, accountLinksAvailable, accountOfWallet, accountTargetOf, createAccountLinkCode, createLinkCode, ownerBucket, targetsOf, unlinkAccount, unlinkHolderAccount,
  priceCheckBucket, unlinkOwner } from './subscriptions.ts';
import { movedOf, placeOf, readPlan, planNamespacesOf, planSlippage, runsAsWorkflow, stepsOf } from './plan.ts';
import { planOfWorkflow } from './workflow-plan.ts';
import { SUPPLY_NETWORKS, supplyOf, supplyReserves, supplyStrategy, type ReserveReader } from './supply.ts';
import { conditionScale, conditionThreshold, INITIAL_TRIGGER_STATE, OBSERVED_ASSETS, type MarketToken, type ObservedAsset } from './trigger.ts';
import { onceEachRun, recordedRunFacts } from './run-facts.ts';
import { lineagesOf, PERFORMANCE_LIMITS, strategyFacts } from './performance.ts';
import type { StrategiesFacts } from '../domain/strategy-performance.ts';
import type { ActionView, CapabilityView, SupplyCapability, ConditionPreviewView, ConditionReportView, GuardianPrepareDetail, GuardianPrepareRequest, HistoryEntryView, LinkCodeView, ObservationView, OccurrenceView, OpenedView, OverviewView, PreparedWorkflowView,
  ReplacedView, RuleHistoryView, RuleView, RouteCapability, SchedulePatchView } from './views.ts';

export type ServiceDeps = {
  readonly config: AutomationConfig; readonly db: Database; readonly store: AutomationStore; readonly handoffs: HandoffStore; readonly allow: WindowLimit;
  readonly runtime: EngineRuntime; /** Whether this database accepts a workflow run of one step (migration 0032): what a repeated single operation needs. */ readonly singleStepRuns?: () => Promise<boolean>; readonly price: PriceSource; readonly log: AutomationLogger; readonly now: () => Date; readonly newId: (prefix: 'aut' | 'occ') => string;
  /** CG-008: CoinGecko observations of Solana tokens by exact mint (null or absent: token conditions and watches cannot be created here). */
  readonly tokens?: TokenPriceSource | null;
  /** Where a token's price is asked for at creation (`runtime.ts`); absent: `tokens`. */ readonly tokenCheck?: TokenPriceSource | null;
  /** The readings of condition expressions (absent or null: no expression can be saved or opened here). */ readonly conditions?: ConditionObserver | null;
  /** What a Guardian watches, in its owner's own wallet (absent or null: no Guardian can be saved here). */ readonly guardians?: GuardianObserver | null;
  /** Builds the workflow of a Guardian's recipe from the wallet as it is now (`server/guardian-prepare.ts`). Absent: nothing can be prepared here. */ readonly prepareGuardian?: PrepareGuardian;
  /** Whether an Aave reserve takes a deposit now (`supply.ts`). Absent: not read here, which refuses nothing. */ readonly reserves?: ReserveReader | null;
  /** Whether a channel that can carry automation notifications (Telegram) is enabled on this deployment. */
  readonly telegramAvailable: boolean;
};
const refuse = (code: string): never => { throw new Error(code); };
/** One position, deposit or asset of the owner's own wallet, as the server's own scan named it. */
export type PrepareTarget = Pick<GuardianSubject, 'network' | 'protocol' | 'positionId' | 'asset'>;
export type PrepareGuardian = (input: { readonly owner: Owner; readonly recipe: GuardianRecipe; readonly target: PrepareTarget; readonly now: Date;
  /** The market its owner picked to move to. */ readonly market?: string; /** The markets each comparison of the Guardian's condition counts; absent: it names none. */ readonly markets?: readonly MarketChoice[];
  /** ALLOCATE: exactly what is swapped, by the assets' keys. */ readonly swaps?: readonly AllocationSwap[] }) => Promise<{ readonly ok: true; readonly value: PreparedWorkflowView } | { readonly ok: false; readonly code: string } & GuardianPrepareDetail>;
/** A refusal with more to say than its code: what a preparation is missing, what the owner can pick, or which step of a plan it is about. It goes to that owner's screen and nowhere else, never to a log. */
export class PreparationRefused extends Error {
  readonly detail: GuardianPrepareDetail;
  constructor(code: string, detail: GuardianPrepareDetail) { super(code); this.detail = detail; }
}

// ── Views ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The exact token a rule's action trades by network and address: the one its condition observes, or the one it buys on a schedule. */
/** More than an owner's rules (`MAX_RULES_PER_OWNER`) can need. */
const PRICE_CHECKS_PER_HOUR = 30;
/** First readings of expressions per owner and hour, in a budget of their own: a review step reads again each time the person changes something. */
const CONDITION_READS_PER_HOUR = 60;
/** How old what an allocation's swaps were worked out from may be when they are prepared: the card they were pressed on is then of another market. */
const ALLOCATION_PLAN_MS = 15 * 60_000;
/** Workflows prepared for a Guardian per owner and hour. Apart from the readings above, so a person who tried many conditions can still act on an alert. */
const PREPARATIONS_PER_HOUR = 60;
/** Readings that say the comparison can never be made as it stands; every other failure may pass by the next check, and the rule can be saved. */
const NEVER_READABLE: ReadonlyMap<string, string> = new Map([['PRICE_ASSET_UNSUPPORTED', 'PRICE_ASSET_NOT_OBSERVABLE'], ['PRICE_BELOW_PRECISION', 'PRICE_NOT_STATED'],
  ...['PRICE_NOT_STATED', 'YIELD_MARKET_NOT_FOUND', 'YIELD_NOT_STATED', 'YIELD_SOURCE_DISABLED', 'YIELD_HISTORY_UNAVAILABLE', 'ASSET_IDENTITY_MISMATCH', 'HOLDING_IS_POSITION', 'CONDITION_METRIC_UNAVAILABLE'].map(code => [code, code] as const)]);
const actionToken = (definition: Definition | undefined): MarketToken | null => definition?.condition?.asset === 'TOKEN' ? definition.condition.token : definition?.token ?? null;
function actionView(bound: StrategyInput | null, token: MarketToken | null = null): ActionView {
  if (runsAsWorkflow(bound)) {
    const [first] = stepsOf(bound), moved = movedOf(bound), network = strategyNetwork(first!), places = [...new Set(stepsOf(bound).map(step => placeOf(strategyNetwork(step))))];
    return { plan: bound, network, networkLabel: places.join(' + '), inputAsset: moved?.asset ?? '', outputAsset: moved?.asset ?? '', amount: moved?.amount ?? '', slippageBps: planSlippage(bound), side: null, fundsClass: 'REAL_FUNDS' };
  }
  const strategy = singleStrategy(bound);
  if (strategy?.action === 'bridge') {
    const route = bitcoinRoute(strategy);
    if (!route) return null;
    const name = NETWORKS[route.network].label, buy = route.side === 'BUY';
    return { network: strategy.sourceNetwork, destinationNetwork: strategy.destinationNetwork, recipient: route.recipient,
      networkLabel: buy ? `${name} → Bitcoin` : `Bitcoin → ${name}`, inputAsset: buy ? route.quote : 'BTC', outputAsset: buy ? 'BTC' : route.quote,
      amount: strategy.amount, slippageBps: strategy.slippageBps ?? null, side: route.side, fundsClass: 'REAL_FUNDS' };
  }
  const supply = supplyOf(strategy);
  // What a deposit gives back is a claim on the same asset, so it is one asset on both sides and no side of the market.
  if (supply) return { protocol: 'AAVE_V3', network: supply.network, networkLabel: NETWORKS[supply.network].label, inputAsset: supply.asset, outputAsset: supply.asset, amount: supply.amount, slippageBps: null, side: null,
    fundsClass: 'REAL_FUNDS' };
  if (!strategy || strategy.action !== 'swap') return null;
  return { network: strategy.network, networkLabel: NETWORKS[strategy.network].label, inputAsset: strategy.inputAsset, outputAsset: strategy.outputAsset,
    amount: strategy.amount, slippageBps: strategy.slippageBps ?? null, side: sideOf(strategy), fundsClass: NETWORKS[strategy.network].class === 'MAINNET' ? 'REAL_FUNDS' : 'TEST_FUNDS',
    // The binding was checked against this exact token when it was made (`bindingAllowed`); the view only names it.
    ...token && token.network === strategy.network && tradesToken(strategy, token) ? { token: { ...token } } : {} };
}
function observations(raw: Readonly<Record<string, unknown>> | null): ObservationView[] {
  if (!raw) return [];
  if (Array.isArray((raw as { assets?: unknown }).assets)) return (raw as { assets: ObservationView[] }).assets;
  return typeof (raw as { asset?: unknown }).asset === 'string' ? [raw as ObservationView] : [];
}
const conditionView = (c: Definition['condition']): RuleView['condition'] => c ? { type: c.type, asset: c.asset, threshold: 'threshold' in c ? c.threshold : null, reference: 'reference' in c ? c.reference : null,
  percent: 'percent' in c ? c.percent : null, effectiveThreshold: formatScaled(conditionThreshold(c), conditionScale(c)), checkEveryMinutes: c.checkEveryMinutes,
  ...c.asset === 'TOKEN' ? { token: { ...c.token } } : {} } : null;
/** The expression part of a rule's view: the condition itself, its exact words and its latest evaluation (or the first reading an owner just asked for). */
function expressionView(rule: RuleRecord, first?: ExpressionEvidence | null): Pick<RuleView, 'expression' | 'expressionText' | 'report'> {
  if (rule.kind !== 'PRICE_TRIGGER' || rule.definition.expression === undefined) return {};
  const expression = parseExpression(rule.definition.expression), evidence = first ?? evidenceOf(rule.lastObservation);
  if (!expression) return { expression: null };
  return { expression, expressionText: textOf(expression, rule.timezone),
    report: evidence ? conditionReport(evidence, sustainedProgress(expression, sustainedClocks(rule.triggerState.clocks, rule.version))) : null };
}
const textOf = (expression: Expression, timezone: string) => ({ EN: expressionText(expression, 'EN', timezone), PT: expressionText(expression, 'PT', timezone) });
/**
 * Why a Guardian asks for its owner, from its own record and its last report. What it was told of and could not be read since is not over. One its owner paused, or that ended,
 * asks for nothing: what it last found is from before.
 */
function attentionOf(rule: Pick<RuleRecord, 'state' | 'lastOutcome' | 'triggerState'>, { scope, recipe }: Guardian, report: GuardianReportView | null): GuardianAttention | null {
  if (rule.state !== 'ACTIVE') return rule.state === 'PAUSED' && rule.lastOutcome === 'GUARDIAN_WALLET_REVOKED' ? 'REVOKED' : null;
  const targets = report?.targets ?? [], holding = targets.filter(target => target.truth === 'TRUE');
  if (scope.kind === 'POSITION' && targets.some(target => target.state === 'CLOSED')) return 'CLOSED';
  if (holding.length || targets.some(target => target.alerted)) return recipe && holding.some(target => target.state === 'OPEN') ? 'PREPARE' : 'ALERT';
  return unreadChecks(rule.triggerState) >= UNREAD_CHECKS ? 'UNREAD' : null;
}
/** A Guardian for its owner: what it was asked, its exact words and what it last found. `seen`: what was read just now, before it is or was saved. */
function guardianOf(guardian: Guardian, rule: Pick<RuleRecord, 'state' | 'lastOutcome' | 'triggerState' | 'timezone'>, report: GuardianReportView | null): GuardianView {
  const { id, type, mode, scope, expression, cooldownMinutes, recovery, recipe, schedule } = guardian, symbols = new Set(report?.targets.map(target => target.symbol) ?? []), symbol = symbols.size === 1 ? [...symbols][0]! : null;
  // An amount of the asset itself takes its name from the targets when they share one.
  const text = (language: 'EN' | 'PT') => guardianText(expression, language, symbol, rule.timezone);
  // Collecting ends the condition, so what is left to do is told by the alert that asked for it.
  const told = recipe?.kind === 'COLLECT_BRIDGE' ? rule.triggerState?.lastTriggeredAt ?? null : null;
  return { id, type, mode, scope, expression, cooldownMinutes, recovery, recipe, ...schedule ? { schedule } : {}, text: { EN: text('EN'), PT: text('PT') }, report, attention: attentionOf(rule, guardian, report), ...told ? { toldAt: told } : {} };
}
function guardianView(rule: RuleRecord, seen?: GuardianReportView | null): Pick<RuleView, 'guardian'> {
  if (rule.definition.guardian === undefined) return {};
  const guardian = parseGuardian(rule.definition.guardian);
  return { guardian: guardian && guardianOf(guardian, rule, seen ?? guardianReport(rule.lastObservation)) };
}
/** KAN-144: how long a page of automations waits for a token list before it answers without it; the read goes on, and the next page has it. */
const CATALOG_WAIT_MS = 3_000;
/**
 * KAN-144: a rule that trades a listed token is written back as the form's own fields only where the official catalog of its network is loaded, which an API instance
 * that has just started has not done. A read of rules loads what they name first; it answers without it when the list cannot be read in time (`editWaits`).
 */
async function catalogsOf(rules: readonly RuleRecord[]): Promise<void> {
  // One token for each network: they share its list. A list this process already reads the token from is not asked for again.
  const named = new Map<string, MarketToken>();
  for (const rule of rules) {
    const token = rule.binding && rule.executionMode === 'CONFIRM_EACH_TIME' ? actionToken(rule.definition) : null;
    if (token && token.network !== 'solana' && marketSwapAsset(token) === null) named.set(token.network, token);
  }
  if (!named.size) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.all([...named.values()].map(prepareTokenCatalog)), new Promise(resolve => { timer = setTimeout(resolve, CATALOG_WAIT_MS); })]);
  clearTimeout(timer);
}
export function ruleView(rule: RuleRecord, pending = 0, first?: ExpressionEvidence | null, seen?: GuardianReportView | null): RuleView {
  const d = rule.definition, c = d.condition;
  let editRoute, editSupply, editPlan, editWaits = false;
  if (rule.binding && rule.executionMode === 'CONFIRM_EACH_TIME') {
    try {
      const route = actionRequestOf({ ...rule.binding, source: null }, actionToken(d));
      if (route.kind === 'ROUTE') editRoute = route;
      if (route.kind === 'SUPPLY') editSupply = route;
      if (route.kind === 'PLAN') editPlan = route;
    } catch {
      // Older bindings remain readable. KAN-144: one that names its token may only be waiting for the catalog of its network.
      const token = actionToken(d);
      editWaits = token !== null && token.network !== 'solana' && marketSwapAsset(token) === null && !officialCatalogLoaded(networkIdentity(token.network)!.chain);
    }
  }
  return { ...editRoute ? { editRoute } : {}, ...editSupply ? { editSupply } : {}, ...editPlan ? { editPlan } : {}, ...editWaits ? { editWaits: true as const } : {}, ...rule.telegramEnabled !== undefined ? { telegramEnabled: rule.telegramEnabled } : {}, ...rule.proposal ? { proposalId: rule.proposal.id } : {}, ruleId: rule.ruleId, name: rule.name, kind: rule.kind, state: rule.state, executionMode: rule.executionMode, authorizationId: rule.authorizationId,
    version: rule.version, timezone: rule.timezone,
    schedule: d.schedule ? scheduleShape(d.schedule) : null,
    condition: conditionView(c), ...expressionView(rule, first), ...guardianView(rule, seen),
    watch: d.watch ? { assets: [...d.watch.assets], ...d.watch.tokens ? { tokens: d.watch.tokens.map(token => ({ ...token })) } : {} } : null, limits: d.limits,
    action: rule.executionMode === 'DELEGATED_WITH_LIMITS' ? actionView(singleStrategy(rule.binding?.strategy ?? null), actionToken(d)) : actionView(rule.binding?.strategy ?? null, actionToken(d)),
    source: rule.binding?.source ? { workflowId: rule.binding.source.workflowId, version: rule.binding.source.version } : null,
    // A check after the rule's own end never happens, so it is not said.
    nextEvaluationAt: rule.state === 'ACTIVE' && rule.nextEvaluationAt && !(rule.expiresAt && rule.nextEvaluationAt >= rule.expiresAt) ? rule.nextEvaluationAt.toISOString() : null, lastEvaluationAt: rule.lastEvaluationAt?.toISOString() ?? null,
    lastOutcome: rule.lastOutcome, lastObservation: rule.kind === 'PRICE_TRIGGER' ? observations(rule.lastObservation)[0] ?? null : null,
    armed: rule.kind === 'PRICE_TRIGGER' ? rule.triggerState.armed : null, attention: rule.attention, expiresAt: rule.expiresAt?.toISOString() ?? null,
    createdAt: rule.createdAt.toISOString(), pending };
}
/** The evidence of one evaluation or occurrence; `editedAt`: the rule's last edit, before which the leaf ids may have named other comparisons. */
const reportView = (observation: Readonly<Record<string, unknown>> | null, at: Date, editedAt: Date | null = null): { readonly report?: ConditionReportView } => {
  const evidence = evidenceOf(observation);
  return evidence ? { report: { ...conditionReport(evidence), ...editedAt && at < editedAt ? { earlier: true as const } : {} } } : {};
};
const targetsView = (observation: Readonly<Record<string, unknown>> | null, at: Date, editedAt: Date | null): Pick<HistoryEntryView, 'targets'> => {
  const report = guardianReport(observation);
  // A portfolio of before the last edit can have been of other wallets, or against another target: its figures are not told of the one there is now.
  return !report ? {} : { targets: editedAt && at < editedAt ? report.targets.filter(target => target.network !== PORTFOLIO_TARGET) : report.targets };
};
const historyView = (e: EvaluationRecord, editedAt: Date | null): HistoryEntryView => ({ at: e.at.toISOString(), outcome: e.outcome, occurrenceId: e.occurrenceId,
  observation: observations(e.observation)[0] ?? null, detail: e.detail, ...reportView(e.observation, e.at, editedAt), ...targetsView(e.observation, e.at, editedAt) });
/** What an alert of a Guardian was about, as it was then, and what can still be prepared for it: only while it waits for its owner, and by the recipe the Guardian has now. */
function alertView(o: OccurrenceRecord, rule: RuleRecord | undefined, editedAt: Date | null): Pick<OccurrenceView, 'guardian'> {
  const { targets } = targetsView(o.observation, o.dueAt, editedAt);
  return targets ? { guardian: { targets, prepare: o.state === 'PENDING_OWNER' ? parseGuardian(rule?.definition.guardian)?.recipe?.kind ?? null : null } } : {};
}
// ── What a Guardian can be asked ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The protocols of a portfolio snapshot whose positions each kind of recipe can act on. */
const LENDERS: readonly string[] = ['Aave V3', 'Kamino Lend', 'Jupiter Lend'], ON_SOLANA: ReadonlySet<string> = new Set(['Kamino Lend', 'Jupiter Lend', 'Orca Whirlpools', 'Meteora DLMM', 'Raydium CLMM']);
/** Of these FloFi keeps what a position opened with, which a loss against holding and all it ever earned are measured from. */
const OPENINGS_KEPT: readonly string[] = ['Uniswap V3', 'Orca Whirlpools'];
const networkOf = (key: string) => key.slice(0, key.indexOf(':'));
/** The protocols a scope can find anything on, among `served`: the ones its owner named, on the kind of network the wallet lives on. */
const reachable = (served: readonly string[], { scope }: Pick<Guardian, 'scope'>, solana: boolean) => served.filter(protocol => ON_SOLANA.has(protocol) === solana
  && (scope.kind === 'POSITION' ? scope.protocol === protocol : scope.kind === 'WALLET' && (!scope.protocols.length || scope.protocols.includes(protocol))));
/** Whether FloFi could ever prepare this recipe for something the scope finds. Whether it can for one position, now, is asked when its owner opens it. */
function preparable(recipe: GuardianRecipe, guardian: Pick<Guardian, 'scope'>, solana: boolean): boolean {
  switch (recipe.kind) {
    // A health factor is Aave's own: another protocol's loan can only be brought to a loan-to-value.
    case 'REPAY': case 'ADD_COLLATERAL': return reachable(recipe.target.metric === 'HEALTH_FACTOR' ? ['Aave V3'] : LENDERS, guardian, solana).length > 0;
    case 'WITHDRAW': case 'MIGRATE': return reachable(LENDERS, guardian, solana).length > 0;
    case 'REBALANCE': case 'EXIT': case 'COLLECT': case 'COLLECT_BRIDGE': return reachable(POOLS_OF[recipe.kind]!, guardian, solana).length > 0;
    // Into a coin of the network the coin is on: where the owner looks has to be one of those.
    case 'CONVERT': {
      const { scope } = guardian, looks = scope.kind === 'POSITION' ? [scope.network] : scope.kind === 'PORTFOLIO' ? [] : scope.networks.length ? scope.networks : scope.assets.map(networkOf);
      return Object.keys(recipe.to).some(network => (network === 'solana') === solana && (!looks.length || looks.includes(network)));
    }
    case 'SUPPLY': case 'ALLOCATE': return true;
  }
}
/**
 * What a Guardian asks of a wallet. When that changes, what was found and told so far answers another question, and one that only recorded has told nobody anything. How often it looks and
 * tells, what it prepares and whose account it is in are no part of it: changing those tells nobody twice, and an open alert stays open.
 */
const questionOf = ({ type, scope, expression: { root }, mode }: Guardian, timezone: string): string => canonical({ type, scope, root, recorded: mode === 'MONITOR', timezone: nodesOf(root).some(node => node.op === 'DURING') ? timezone : null });
/** Key-order-independent JSON, to compare a stored definition (jsonb) with a freshly validated one. */
const canonical = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v as object).sort().map(k => [k, (v as Record<string, unknown>)[k]])) : v);
/** CG-008: whether a swap trades the observed token on its network at the specified decimals. */
function tradesToken(strategy: StrategySpec, token: MarketToken): boolean {
  if (strategy.action !== 'swap') return false;
  if (strategy.network !== token.network) return false;
  if (token.network !== 'solana') {
    // The token against the network's own quote asset only (BUY spends USDC/USDG, SELL spends the token), as a route action would.
    const asset = marketSwapAsset(token), quote = quoteOfNetwork(token.network);
    return asset !== null && quote !== null && ((strategy.inputAsset === quote && strategy.outputAsset === asset) || (strategy.inputAsset === asset && strategy.outputAsset === quote));
  }
  if (tradedMintOf(strategy) === token.mint) return [strategy.inputAsset, strategy.outputAsset].includes(`${token.mint}@${token.decimals}`);
  const listed = Object.values(SOLANA_MAINNET_TOKENS).find(item => item.mint === token.mint && item.decimals === token.decimals);
  return strategy.network === 'solana' && !!listed && [strategy.inputAsset, strategy.outputAsset].includes(listed.symbol);
}
/**
 * The bound action of a rule as the owner's input names it: its saved workflow, or the route its single swap is — by the exact asset it trades
 * (BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: a rule bound to WETH stays WETH, one bound to native ETH stays ETH).
 */
function actionRequestOf(binding: Binding, token: MarketToken | null): ActionRequest {
  if (binding.source) return { kind: 'SAVED_WORKFLOW', workflowId: binding.source.workflowId };
  if (runsAsWorkflow(binding.strategy)) return { kind: 'PLAN', strategy: binding.strategy };
  const strategy = singleStrategy(binding.strategy), asset = strategy && tradedAssetOf(strategy), side = strategy && sideOf(strategy), supply = supplyOf(strategy);
  if (supply) return { kind: 'SUPPLY', protocol: 'AAVE_V3', network: supply.network, asset: supply.asset, amount: supply.amount };
  if (strategy?.action === 'bridge' && bitcoinRoute(strategy) && typeof strategy.slippageBps === 'number')
    return { kind: 'ROUTE', asset: 'BTC', ...bitcoinRoute(strategy)!, amount: strategy.amount, slippageBps: strategy.slippageBps };
  // A recurring buy of an exact token names that token again, never the symbol or listed asset its swap resolves to.
  if (token && strategy?.action === 'swap' && side && typeof strategy.slippageBps === 'number' && tradesToken(strategy, token))
    return { kind: 'ROUTE', asset: 'TOKEN', token: { ...token }, side, network: token.network, amount: strategy.amount, slippageBps: strategy.slippageBps };
  // KAN-144: a swap saved from a workflow or as an operation names no token of its own: it is the whole operation it always was.
  if (!token && strategy?.action === 'swap' && !asset) return { kind: 'PLAN', strategy: binding.strategy };
  if (token || !strategy || strategy.action !== 'swap' || !asset || !side || typeof strategy.slippageBps !== 'number') return refuse('AUTOMATION_ACTION_UNSUPPORTED');
  return { kind: 'ROUTE', asset, side, network: strategy.network as SwapNetwork as Extract<ActionRequest, { kind: 'ROUTE' }>['network'], amount: strategy.amount,
    slippageBps: strategy.slippageBps };
}
/** The owner's input that recreates `rule` with only its schedule changed (validated like any creation). */
function replacementInput(rule: RuleRecord, schedule: Schedule): unknown {
  const base = { version: 1, name: rule.name, expiresAt: rule.expiresAt?.toISOString() ?? null,
    schedule: { ...scheduleShape(schedule), timezone: schedule.timezone } };
  if (rule.kind === 'DAILY_WATCH') return { ...base, kind: 'DAILY_WATCH', watch: { assets: [...rule.definition.watch?.assets ?? []],
    ...rule.definition.watch?.tokens ? { tokens: rule.definition.watch.tokens.map(token => ({ ...token })) } : {} } };
  if (rule.kind !== 'SCHEDULED_DCA' || !rule.binding) return refuse('AUTOMATION_REPLACE_UNSUPPORTED');
  const l = rule.definition.limits;
  const action = actionRequestOf(rule.binding, rule.definition.token ?? null);
  return { ...base, kind: 'SCHEDULED_DCA', action: rule.definition.bitcoinSource ? { ...action, bitcoinSource: rule.definition.bitcoinSource } : action, limits: { maxAmountPerExecution: l.maxAmountPerExecution,
    maxAmountPerPeriod: l.maxAmountPerPeriod, maxOccurrencesPerPeriod: l.maxOccurrencesPerPeriod, cooldownMinutes: l.cooldownMinutes, maxSlippageBps: l.maxSlippageBps } };
}

export function createAutomationService(deps: ServiceDeps) {
  const { store, config } = deps;
  const scheme = automationApprovalScheme(config.keys);
  const savedWorkflows = (owner: Owner) => createSavedWorkflowStore(deps.db, config.tenantId, owner);

  /** The first step of a refused plan that is refused alone, from 0: what its owner has to change. Undefined: only the whole is. */
  async function refusedStep(strategy: StrategyInput): Promise<number | undefined> {
    const steps = stepsOf(strategy);
    if (steps.length < 2) return undefined;
    for (const [i, step] of steps.entries()) {
      const alone = composeWorkflowBound({ ...step, version: 1 }, undefined);
      if (!alone.ok || !(await evaluateWorkflowGates(alone, deps.runtime, config.policy, { run: true })).handoff.allowed) return i;
    }
    return undefined;
  }
  const refusePlan = (code: string, step: number | null | undefined): never => { throw typeof step === 'number' ? new PreparationRefused(code, { step }) : new Error(code); };
  async function gatesOf(strategy: StrategyInput) {
    const workflow = composeWorkflowBound(strategy, undefined), run = runsAsWorkflow(strategy);
    if (!workflow.ok) return { allowed: false, reason: workflow.code };
    const gates = await evaluateWorkflowGates(workflow, deps.runtime, config.policy, run ? { run } : {});
    if (!run || !gates.handoff.allowed) return { allowed: gates.handoff.allowed, reason: gates.handoff.reason };
    // The same two facts its approval will ask (`platform/approvals.ts`): a run of one step needs its schema, and a Batch Payment the owner's own atomic batch.
    if (workflow.steps.length === 1 && !await deps.singleStepRuns?.().catch(() => false)) return { allowed: false, reason: 'WORKFLOW_RUN_SINGLE_STEP_NOT_ENABLED' };
    return workflow.batches?.length && !await atomicBatchAvailable(workflow, gates, deps.runtime) ? { allowed: false, reason: 'BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE' } : { allowed: true, reason: null };
  }
  /** The bound action of a request: a route, a deposit credited to this owner, or a saved single-swap workflow of theirs (recorded by id, hash and version). */
  async function bind(owner: Owner, action: ActionRequest): Promise<Binding> {
    if (action.kind === 'SUPPLY') {
      // Aave V3 is on EVM networks only, and what is bound credits the rule's owner: another kind of wallet can neither sign it nor hold it.
      if (owner.namespace !== 'eip155') refuse('AUTOMATION_WALLET_NAMESPACE_MISMATCH');
      const bound = bindStrategy(supplyStrategy(action, owner.address));
      return bound.ok ? bound.binding : refuse(bound.code);
    }
    if (action.kind === 'ROUTE') {
      const route = routeStrategy(action);
      if (!route.ok) refuse(route.code);
      const bound = bindStrategy(route.ok ? route.strategy : null);
      return bound.ok ? bound.binding : refuse(bound.code);
    }
    if (action.kind === 'PLAN') {
      const plan = readPlan(action.strategy);
      if (!plan.ok) return refusePlan(plan.code, plan.step);
      const prepared = await prepareBoundCatalog(action.strategy), bound = bindStrategy(action.strategy);
      if (!bound.ok && !prepared) refuse('ASSET_CATALOG_UNAVAILABLE');
      return own(owner, bound);
    }
    const saved = await savedWorkflows(owner).get(action.workflowId) ?? refuse('WORKFLOW_NOT_FOUND');
    // One swap keeps the route it always had; anything else is the whole workflow, when the engine reproduces every card of it.
    const swap = strategyOfSavedWorkflow(saved.workflow), derived = swap.ok ? swap : await planOfWorkflow(saved.workflow);
    if (!derived.ok) refusePlan(derived.code, 'step' in derived ? derived.step : null);
    const bound = bindStrategy(derived.ok ? derived.strategy : null, { workflowId: saved.workflowId, workflowHash: savedWorkflowHash(saved.workflow), version: saved.version });
    return own(owner, bound);
  }
  /** A binding this owner's wallet can carry out: its first step is signed by the wallet that owns the rule, and a loan or a deposit on Aave is that wallet's own. */
  function own(owner: Owner, bound: ReturnType<typeof bindStrategy>): Binding {
    if (!bound.ok) return refuse(bound.code);
    const { binding } = bound;
    // Whatever flow carries it out: a saved workflow or a plan can name another wallet, and what is said of an automation never shows one.
    if (stepsOf(binding.strategy).some(step => 'beneficiary' in step && (owner.namespace !== 'eip155' || step.beneficiary.toLowerCase() !== owner.address.toLowerCase()))) refuse('AUTOMATION_PLAN_BENEFICIARY');
    if (runsAsWorkflow(binding.strategy) && planNamespacesOf(binding.strategy)[0] !== owner.namespace) refuse('AUTOMATION_WALLET_NAMESPACE_MISMATCH');
    return binding;
  }
  /**
   * BUILD-FLOFI-PRODUCT-FIX-008 (P05): a token CoinGecko answered without a usable price can never be observed, so no rule is created for it on any surface.
   * A read that failed (a timeout, a pause) proves nothing about the token: the rule is created and its checks try again.
   */
  async function priced(owner: Owner, tokens: readonly MarketToken[], now: Date) {
    if (!tokens.length || !deps.tokens) return;
    // The read uses the deployment's shared CoinGecko key: never for an owner who cannot create the rule, and bounded for the others.
    if ((await store.listRules(owner)).filter(rule => rule.state !== 'ARCHIVED').length >= MAX_RULES_PER_OWNER) refuse('AUTOMATION_RULE_LIMIT');
    if (!await deps.allow(priceCheckBucket(config.keys, owner), PRICE_CHECKS_PER_HOUR, 3_600, now)) refuse('AUTOMATION_PRICE_CHECK_LIMITED');
    const read = await (deps.tokenCheck ?? deps.tokens).observe(tokens, now).catch(() => null);
    for (const result of read?.values() ?? []) {
      if (result.ok) continue;
      if (result.code === 'PRICE_ASSET_UNSUPPORTED') refuse('PRICE_ASSET_NOT_OBSERVABLE');
      if (result.code === 'PRICE_NOT_STATED' || result.code === 'PRICE_BELOW_PRECISION') refuse('PRICE_NOT_STATED');
    }
  }
  /** The networks a wallet comparison names: a rule reads its owner's wallet only, so they must be networks that wallet lives on. */
  const walletNetwork = (p: Predicate): string | null => p.metric === 'BALANCE' || p.metric === 'BALANCE_USD' || p.metric === 'TOTAL_BALANCE' || p.metric === 'TOTAL_BALANCE_USD' || p.metric === 'ASSET_ALLOCATION' || p.metric === 'NETWORK_ALLOCATION' || p.metric === 'HEALTH_FACTOR'
    || p.metric === 'LTV' || p.metric === 'LIQUIDATION_DISTANCE' || p.metric === 'POSITION_APY' || p.metric === 'POSITION_USD' || p.metric === 'COLLECTABLE_FEES_USD' || p.metric === 'IN_RANGE' ? p.subject.network : null;
  /**
   * Whether this deployment can read an expression at all, then its first reading: what every comparison is worth now. A comparison no source will ever answer
   * refuses the rule; one that failed for now does not. Nothing is stored: the rule arms at its first check, as every price rule does.
   */
  async function firstReading(owner: Owner, expression: Expression, timezone: string, now: Date, creating: boolean): Promise<ExpressionEvidence> {
    const predicates = predicatesOf(expression.root), offered = deps.conditions?.metrics();
    if (!offered || predicates.some(p => !offered.has(p.metric))) refuse('CONDITION_METRIC_UNAVAILABLE');
    if (predicates.some(p => { const network = walletNetwork(p); return network !== null && (network === 'solana') !== (owner.namespace === 'solana'); })) refuse('CONDITION_WALLET_NETWORK_MISMATCH');
    const assets = predicates.flatMap(p => p.metric === 'PRICE' || p.metric === 'PRICE_CHANGE' || p.metric === 'PEG_DEVIATION' ? [p.subject.asset] : p.metric === 'PRICE_DIFFERENCE' ? [p.subject.asset, p.right.asset] : []);
    if (assets.some(asset => asset === 'TOKEN' ? !deps.tokens : !deps.price.assets.includes(asset))) refuse('PRICE_ASSET_NOT_OBSERVABLE');
    // The read uses the deployment's shared keys and endpoints: never for an owner who cannot create the rule, and bounded for the others.
    if (creating && (await store.listRules(owner)).filter(rule => rule.state !== 'ARCHIVED').length >= MAX_RULES_PER_OWNER) refuse('AUTOMATION_RULE_LIMIT');
    if (!await deps.allow(`${priceCheckBucket(config.keys, owner)}:conditions`, CONDITION_READS_PER_HOUR, 3_600, now)) refuse('AUTOMATION_PRICE_CHECK_LIMITED');
    const readings = await readConditions(deps.conditions, owner, predicates, now);
    for (const reading of readings.values()) if (!reading.ok && NEVER_READABLE.has(reading.code)) refuse(NEVER_READABLE.get(reading.code)!);
    return expressionEvidence(expression, evaluateExpression(expression, readings, { now: now.getTime(), timezone }), readings, now);
  }
  /** Whether the FloFi account of this session verifiably holds the wallet. */
  const holds = async (owner: Owner, account: string | null): Promise<boolean> => account !== null && ACCOUNT_ID.test(account) && await accountLinksAvailable(deps.db) && await accountOfWallet(deps.db, config.tenantId, owner) === account;
  /**
   * Views of rules, where a Guardian that was stopped because its wallet left the account no longer says so once the account holds the wallet again: then its owner can resume it. Asked only
   * when there is such a rule; an answer that does not come leaves it as it was recorded.
   */
  async function asHeldNow(owner: Owner, rules: readonly RuleRecord[]): Promise<(view: RuleView) => RuleView> {
    const stopped = rules.flatMap(rule => { const guardian = rule.state === 'PAUSED' && rule.lastOutcome === 'GUARDIAN_WALLET_REVOKED' ? parseGuardian(rule.definition.guardian) : null; return guardian ? [{ ruleId: rule.ruleId, guardian }] : []; });
    // Of several wallets, all of them are back or it is still stopped.
    const back = new Set((await Promise.all(stopped.map(async ({ ruleId, guardian }) => guardian.account !== null && await stillHeld(owner, guardian).then(() => true, () => false) ? [ruleId] : []))).flat());
    return view => view.guardian && back.has(view.ruleId) ? { ...view, guardian: { ...view.guardian, attention: null } } : view;
  }
  /** When a Guardian that is created, edited or resumed looks first: at once, or at the next run of its schedule. */
  const guardianStart = ({ schedule }: Guardian, timezone: string, now: Date): Date => schedule ? new Date(nextSlotAfter({ ...schedule, timezone }, now.getTime()).at) : now;
  /** The wallets of a portfolio beside the one its rule lives in. */
  const beside = (owner: Owner, scope: Guardian['scope']): readonly Owner[] => scope.kind === 'PORTFOLIO' ? scope.wallets.filter(wallet => ownerKey(wallet) !== ownerKey(owner)) : [];
  /** A Guardian that belongs to an account the wallet left does nothing any more, whoever asks. */
  const stillHeld = async (owner: Owner, { account, scope }: Guardian): Promise<void> => {
    // A portfolio of several wallets belongs to it whole: all of them are still the account's, or nothing is read or prepared.
    const others = beside(owner, scope);
    if (account === null && others.length) refuse('GUARDIAN_WALLET_REVOKED');
    for (const wallet of account === null ? [] : [owner, ...others]) if (await accountOfWallet(deps.db, config.tenantId, wallet) !== account) refuse('GUARDIAN_WALLET_REVOKED');
  };
  /**
   * A Guardian as it would be saved, and what it finds now. What can never work is refused; what failed for now is not, except the one position it is about: that has to have been
   * seen in the wallet at least once. `edited`: the Guardian an edit changes. One that still asks the same is not read again: its last report is still the answer.
   */
  async function firstWatch(owner: Owner, v: ValidatedInput, account: string | null, now: Date, creating: boolean,
    edited: { readonly guardian: Guardian; readonly timezone: string } | null): Promise<{ readonly guardian: Guardian; readonly seen: GuardianReportView | null }> {
    const current = edited?.guardian ?? null;
    const sent = v.definition.guardian ?? refuse('GUARDIAN_INVALID'), { type, scope, expression, recipe } = sent, solana = owner.namespace === 'solana', leaves = leavesOf(expression.root), observer = deps.guardians, offered = observer?.metrics();
    if (current && sent.id !== current.id) refuse('GUARDIAN_INVALID');
    if (current && type !== current.type) refuse('GUARDIAN_TYPE_FIXED');
    // Saved under the account that holds the wallet now. An edit made without that account keeps the one it had: it never sets a Guardian free of its revocation.
    const proven = await holds(owner, account), guardian: Guardian = { ...sent, account: proven ? account : current?.account ?? null };
    if (current && canonical(guardian) === canonical(current) && v.timezone === edited!.timezone) return { guardian, seen: null };
    if (!offered || leaves.some(p => !offered.has(p.metric))) refuse('CONDITION_METRIC_UNAVAILABLE');
    if (scope.kind === 'PORTFOLIO') {
      // The rule lives in one of its wallets, and the others are verifiably the same account's: a request can never bring in somebody else's.
      if (!scope.wallets.some(wallet => ownerKey(wallet) === ownerKey(owner))) refuse('GUARDIAN_SCOPE_INVALID');
      // Other wallets are read, added and dropped only in a session of the account that holds them. The account on record says whose they are, not who is asking.
      if (current && !proven && [scope, current.scope].some(item => beside(owner, item).length)) refuse('ACCOUNT_SESSION_REQUIRED');
      for (const wallet of beside(owner, scope)) if (!await holds(wallet, guardian.account)) refuse('GUARDIAN_WALLET_NOT_IN_ACCOUNT');
    } else if ((scope.kind === 'POSITION' ? [scope.network] : [...scope.networks, ...scope.assets.map(networkOf)]).some(network => (network === 'solana') !== solana)) refuse('CONDITION_WALLET_NETWORK_MISMATCH');
    if (leaves.some(p => p.metric === 'HEALTH_FACTOR') && !reachable(['Aave V3'], sent, solana).length) refuse('POSITION_RISK_NOT_STATED');
    // Claims are read of the protocols that state them (`CLAIMS_OF`), and what a position lost only from one that FloFi opened: anywhere else the figure would be unknown for ever.
    if (leaves.some(p => p.metric === 'CLAIMABLE_USD') && !reachable(CLAIMS_OF[type] ?? [], sent, solana).length || leaves.some(p => p.metric === 'IMPERMANENT_LOSS' || p.metric === 'FEES_EARNED_USD') && !reachable(OPENINGS_KEPT, sent, solana).length) refuse('POSITION_RISK_NOT_STATED');
    if (recipe && !preparable(recipe, sent, solana)) refuse('GUARDIAN_RECIPE_UNSUPPORTED');
    if (!windowsReachable(expression, v.timezone, now.getTime(), walletOffset(owner))) refuse('CONDITION_WINDOW_NEVER_CHECKED');
    if (current && questionOf(guardian, v.timezone) === questionOf(current, edited!.timezone)) return { guardian, seen: null };
    // The read uses the deployment's shared keys and endpoints: never for an owner who cannot create the rule, and bounded for the others.
    if (creating && (await store.listRules(owner)).filter(rule => rule.state !== 'ARCHIVED').length >= MAX_RULES_PER_OWNER) refuse('AUTOMATION_RULE_LIMIT');
    if (!await deps.allow(`${priceCheckBucket(config.keys, owner)}:conditions`, CONDITION_READS_PER_HOUR, 3_600, now)) refuse('AUTOMATION_PRICE_CHECK_LIMITED');
    const step = stepGuardian(guardian, await readGuarded(observer, owner, guardian, now), INITIAL_TRIGGER_STATE, { version: 1, now, timezone: v.timezone }) ?? refuse('GUARDIAN_INVALID');
    const [only] = step.report.targets;
    if (scope.kind === 'POSITION' && !(current && canonical(scope) === canonical(current.scope))) {
      if (only?.state === 'CLOSED') refuse('POSITION_NOT_FOUND');
      if (!only || only.state === 'UNREAD') refuse('POSITIONS_UNAVAILABLE');
    }
    if (scope.kind === 'POSITION') { const never = only?.readings.find(reading => reading.code === 'NO_OTHER_MARKET' || reading.code === 'NO_LENDING_MARKET' || reading.code === 'POSITION_RISK_NOT_STATED' || reading.code === 'OPENING_NOT_RECORDED' || reading.code === 'OPENING_CHANGED')?.code; if (never) refuse(never); }
    // Nobody was told of anything: the first check does that.
    return { guardian, seen: { ...step.report, targets: step.report.targets.map(target => ({ ...target, alerted: false })) } };
  }
  /**
   * The expression again, when its owner opens a proposal: the clocks its checks left count, and nothing is written. Null when it is met. A sustained condition that
   * this version of the rule has not read yet (its clocks belong to another one, or no check since could read it) was not watched: nobody knows, so it does not pass.
   */
  async function conditionRefusal(rule: RuleRecord, now: Date): Promise<'CONDITION_NO_LONGER_MET' | 'CONDITION_UNKNOWN' | 'CONDITION_UNSUPPORTED' | null> {
    if (rule.kind !== 'PRICE_TRIGGER' || rule.definition.expression === undefined) return null;
    const expression = parseExpression(rule.definition.expression);
    if (!expression) return 'CONDITION_UNSUPPORTED';
    const readings = await readConditions(deps.conditions, rule.owner, predicatesOf(expression.root), now), { clocks } = rule.triggerState;
    const { truth } = evaluateExpression(expression, readings, { now: now.getTime(), timezone: rule.timezone, clocks: sustainedClocks(clocks, rule.version), unproven: sustainedUnproven(clocks, rule.version, true) });
    return truth === 'TRUE' ? null : truth === 'FALSE' ? 'CONDITION_NO_LONGER_MET' : 'CONDITION_UNKNOWN';
  }
  async function bindingAllowed(rule: Pick<RuleRecord, 'definition'>, binding: Binding) {
    if (runsAsWorkflow(binding.strategy)) {
      const plan = binding.strategy, limit = bindingViolation(rule.definition.limits, movedOf(plan), planSlippage(plan)), gates = limit ? null : await gatesOf(plan);
      if (limit) refuse(limit);
      if (!gates?.allowed) refusePlan(gates?.reason ?? 'AUTOMATION_ACTION_NOT_ENABLED', await refusedStep(plan));
      return;
    }
    const strategy = singleStrategy(binding.strategy) ?? refuse('AUTOMATION_ACTION_UNSUPPORTED');
    // P04 review: a proposal records what it spends. One that could not be recorded would fail at every occurrence, unseen: it is never accepted.
    if (!recordableSpend(spendOf(strategy)?.asset ?? '')) refuse('AUTOMATION_TOKEN_SALE_UNAVAILABLE');
    const token = actionToken(rule.definition);
    if (token && !tradesToken(strategy, token)) refuse('AUTOMATION_ACTION_ASSET_MISMATCH');
    const limit = bindingViolation(rule.definition.limits, spendOf(strategy),
      strategy.action === 'swap' || strategy.action === 'bridge' ? strategy.slippageBps ?? null : null);
    if (limit) refuse(limit);
    const gates = await gatesOf(strategy);
    if (!gates.allowed) refuse(gates.reason ?? 'AUTOMATION_ACTION_NOT_ENABLED');
  }

  /** Refuses a deposit in a reserve that provably takes none now. One that could not be read is not refused: a failed read says nothing about it. */
  async function reserveOpen(strategy: StrategyInput | null) {
    for (const step of strategy ? stepsOf(strategy) : []) {
      const supply = supplyOf(step), now = supply && deps.reserves ? await deps.reserves(supply).catch(() => null) : null;
      if (now?.state === 'CLOSED') refuse(now.code);
    }
  }

  /** The wallet namespace that must claim a strategy's approval (Solana networks need a Solana wallet). */
  const namespaceOf = (strategy: StrategyInput): Owner['namespace'] => runsAsWorkflow(strategy) ? planNamespacesOf(strategy)[0]! : ownNamespace(strategy as StrategySpec);
  const ownNamespace = (strategy: StrategySpec): Owner['namespace'] => (strategy.action === 'swap' ? strategy.network.startsWith('solana') : bitcoinRoute(strategy)?.network === 'solana') ? 'solana' : 'eip155';
  /** P06: the signed-in account's notification link and whether it holds this wallet (null without an account session or before 0044). */
  async function accountNotifications(owner: Owner, account: string | null, now: Date, held = holding(owner)): Promise<OverviewView['telegram']['account'] & (object | null)> {
    if (account === null || !ACCOUNT_ID.test(account) || !await held.links()) return null;
    const [target, holder] = await Promise.all([accountTargetOf(deps.db, config.tenantId, account, 'TELEGRAM', now), held.holder()]);
    const portfolio = target && holder === account ? await telegramConsent(deps.db, config.tenantId, config.keys, account, now) : undefined;
    return { linked: target !== null, holdsWallet: holder === account, ...portfolio ? { portfolio } : {} };
  }
  /**
   * BUILD-FLOFI-PERFORMANCE-CORE-001: whether account links exist here and which account holds this wallet, each read at most once for one answer (an overview
   * asked both up to four times). Made for one request and dropped with it: ownership is never remembered between requests.
   */
  function holding(owner: Owner) {
    let links: Promise<boolean> | undefined, holder: Promise<string | null> | undefined;
    return { links: () => links ??= accountLinksAvailable(deps.db), holder: () => holder ??= accountOfWallet(deps.db, config.tenantId, owner) };
  }
  async function linkedBitcoin(owner: Owner, account: string | null, held = holding(owner)) {
    if (!account || !await held.links() || await held.holder() !== account) return null;
    return (await createAccountStore(deps.db, config.tenantId).bitcoinWalletLink(account))?.address ?? null;
  }
  async function capabilities(owner: Owner, account: string | null, held = holding(owner)): Promise<CapabilityView> {
    const routes: RouteCapability[] = [], unavailable: { asset: TradedAsset; code: string }[] = [];
    const admitted = config.policy.destinationOnly?.includes('bitcoin');
    const linked = admitted ? await linkedBitcoin(owner, account, held) : null;
    const bitcoinGates = new Map<Side, Awaited<ReturnType<typeof deploymentGate>>>();
    for (const asset of TRADED_ASSETS) {
      if (asset === 'BTC' && !admitted) { unavailable.push({ asset, code: 'BTC_EXECUTION_ROUTE_UNAVAILABLE' }); continue; }
      if (!EXECUTION_ROUTES[asset].length) { unavailable.push({ asset, code: `${asset}_EXECUTION_ROUTE_UNAVAILABLE` }); continue; }
      // BUILD-FLOFI-MAINNET-PRODUCT-001: the public product offers mainnet routes only.
      for (const route of EXECUTION_ROUTES[asset].filter(r => networkScope() === 'ENGINEERING' || NETWORKS[r.network].class === 'MAINNET')) {
        if (asset === 'BTC') {
          for (const side of ['BUY', 'SELL'] as const) {
            const mismatch = (route.network === 'solana') !== (owner.namespace === 'solana');
            let reason = mismatch ? 'AUTOMATION_WALLET_NAMESPACE_MISMATCH'
              : !config.policy.mainnetNetworks.includes(route.network) ? 'MAINNET_HANDOFF_DISABLED_BY_POLICY'
              : side === 'SELL' && !linked ? 'BITCOIN_WALLET_PROOF_REQUIRED' : null;
            if (!reason) {
              // Both Relay flows expose a single deployment switch each. Query once per overview.
              const sale = side === 'SELL';
              const gate = bitcoinGates.get(side) ?? await deploymentGate({ flow: sale ? 'bitcoin-transfer' : 'crosschain-universal',
                networks: sale ? ['bitcoin', route.network] : [route.network] }, deps.runtime, sale);
              bitcoinGates.set(side, gate);
              reason = gate.reason;
            }
            routes.push({ ...route, asset, side, networkLabel: NETWORKS[route.network].label, executable: !reason, reason,
              fundsClass: 'REAL_FUNDS', ...linked ? { bitcoinSource: linked } : {} });
          }
          continue;
        }
        const probe = routeStrategy({ asset, side: 'BUY', network: route.network, amount: '1', slippageBps: 50 });
        // Only the owner's own wallet can claim a proposal, so a route of another wallet namespace is never offered.
        const gates = !probe.ok ? { allowed: false, reason: probe.code } : namespaceOf(probe.strategy) !== owner.namespace
          ? { allowed: false, reason: 'AUTOMATION_WALLET_NAMESPACE_MISMATCH' } : await gatesOf(probe.strategy);
        routes.push({ asset, network: route.network, networkLabel: NETWORKS[route.network].label, quote: route.quote, base: route.base, executable: gates.allowed,
          reason: gates.reason, fundsClass: NETWORKS[route.network].class === 'MAINNET' ? 'REAL_FUNDS' : 'TEST_FUNDS' });
      }
    }
    // CG-008: Solana tokens by exact mint, observed through CoinGecko; a swap of one goes through the Solana mainnet Jupiter route and its gates.
    const solana = routes.find(route => route.asset === 'SOL' && route.network === 'solana');
    const accountHeld = Boolean(account && await held.links() && await held.holder() === account);
    // KAN-114: the Aave markets a recurring deposit can use, each with the reserves of the registry and whether this deployment hands one to its owner.
    const supplies = await Promise.all(SUPPLY_NETWORKS.map(async (network): Promise<SupplyCapability> => {
      const assets = supplyReserves(network).map(reserve => reserve.symbol);
      const gates = owner.namespace !== 'eip155' ? { allowed: false, reason: 'AUTOMATION_WALLET_NAMESPACE_MISMATCH' }
        : await gatesOf(supplyStrategy({ kind: 'SUPPLY', protocol: 'AAVE_V3', network, asset: assets[0]!, amount: '1' }, owner.address));
      return { protocol: 'AAVE_V3', network, networkLabel: NETWORKS[network].label, assets, executable: gates.allowed, reason: gates.reason };
    }));
    const sequences = await deps.runtime.sequences?.().catch(() => null) ?? null, plans = { executable: sequences?.enabled === true, reason: sequences?.enabled ? null : 'WORKFLOW_RUNS_NOT_ENABLED' };
    return { accountHeld, plans, priceSource: deps.price.id, priceEvidence: deps.price.id === 'chainlink' ? 'PUBLIC_READ_ONLY' : deps.price.id === 'fixture' ? 'MOCKED' : null,
      // A stablecoin feed configured for the Dashboard portfolio is never an automation trigger asset.
      observable: deps.price.assets.filter((asset): asset is ObservedAsset => (OBSERVED_ASSETS as readonly string[]).includes(asset)), routes, unavailable,
      ...deps.conditions ? { conditionMetrics: [...deps.conditions.metrics()] } : {}, ...deps.guardians ? { guardianMetrics: [...deps.guardians.metrics()] } : {},
      ...deps.price.reference?.length ? { referencePrices: deps.price.reference as readonly ObservedAsset[] } : {}, supplies,
      tokenPrices: deps.tokens ? { source: deps.tokens.id, maxAgeSeconds: Math.round(deps.tokens.maxAgeMs / 1000), minCheckEveryMinutes: 5 } : null,
      tokenRoute: solana ? { network: 'solana', networkLabel: solana.networkLabel, executable: solana.executable, reason: solana.reason, fundsClass: solana.fundsClass } : null };
  }

  /** The last public transaction a step recorded: an approval comes before the action. */
  const hashOf = (transactions: unknown): string | null => { const last = Array.isArray(transactions) ? (transactions.at(-1) as { hash?: unknown } | undefined)?.hash : null; return typeof last === 'string' ? last : null; };
  /** The steps of the workflow run of an approval, for the wallet that claimed it. Null: there is none yet, or it could not be read. */
  async function workflowProgress(handoffId: string, owner: string): Promise<NonNullable<NonNullable<OccurrenceView['approval']>['workflow']> | null> {
    const row = await deps.db.query<{ state: string; current: number; code: string | null; steps: readonly { state: string; outcome: { transactions?: unknown } | null }[] }>(`SELECT r.state, r.current_step AS current, r.code,
        (SELECT coalesce(jsonb_agg(jsonb_build_object('state', s.state, 'outcome', s.outcome) ORDER BY s.step_index), '[]') FROM workflow_run_steps s WHERE s.tenant_id = r.tenant_id AND s.run_id = r.run_id) AS steps
      FROM workflow_runs r WHERE r.tenant_id = $1 AND r.handoff_id = $2 AND r.owner_account = $3 AND r.requester_kind = 'AUTOMATION_RULE'`, [config.tenantId, handoffId, owner]).then(({ rows }) => rows[0], () => undefined);
    return row ? { state: row.state, current: Number(row.current), code: row.code, steps: row.steps.map(step => ({ state: step.state, transactionHash: hashOf(step.outcome?.transactions) })) } : null;
  }
  /** The owner's view of one occurrence: its approval state and, once applied, the runs of the owner's own wallet that reviewed exactly it. */
  async function occurrenceView(o: OccurrenceRecord, rules: ReadonlyMap<string, RuleRecord>, withProgress: boolean, notified: ReadonlyMap<string, OccurrenceView['notifications']>, reads = onceEachRun(deps.runtime), editedAt: Date | null = null): Promise<OccurrenceView> {
    let approval: OccurrenceView['approval'] = null, settles = false;
    if (o.handoffId && withProgress) {
      const h = await deps.handoffs.forRequester(o.handoffId, ruleScope(o.ruleId), deps.now());
      if (h) {
        settles = handoffTracksSettlement(h);
        if (!settles && h.status === 'APPLIED' && o.state === 'APPROVAL_CREATED') await store.completeApproval(o.occurrenceId, h.handoffId, deps.now()).catch(() => false);
        // The viewer IS the owner (a verified session) and the claim policy only lets the owner's wallet claim: reading the owner's own runs
        // needs no sharing choice. Runs of any other wallet are never read.
        const claimant = h.claimed && sameOwner(o.owner, h.claimed) ? h.claimed.address : null;
        // BUILD-FLOFI-E2E-RELIABILITY-001 (workflow review): a failed run read is INCOMPLETE — never turned back into "no runs" (it read as
        // "Intention only — not simulated or sent yet" for a proposal whose swap may have executed).
        const read = claimant ? await sharedRunsRead({ ...h, shareStatus: true } as HandoffRecord, reads, deps.handoffs).catch(() => ({ runs: [], complete: false, truncated: false })) : null;
        const owned = read?.runs ?? null;
        // Issue #149: each run's own recorded attempts (from the same read), so the History never calls a simulation or a refusal an execution.
        // An applied proposal whose runs this deployment could not read at all (no run reads, no claim time) is incomplete, never "no run".
        const applied = h.status === 'APPLIED' && claimant !== null;
        const workflow = runsAsWorkflow(o.strategy) && claimant ? await workflowProgress(h.handoffId, claimant) : null;
        approval = { status: h.status, ...workflow ? { workflow } : {}, runsComplete: workflow !== null || !applied || (read !== null && read.complete), ...applied && read?.truncated ? { runsTruncated: true } : {}, runs: await Promise.all((owned ?? []).map(async r => ({ executionId: r.executionId, status: r.status, reconciled: r.reconciled,
          terminal: r.terminal, errorCode: r.errorCode, evidenceEnvironment: r.evidenceEnvironment, evidenceOutcome: r.evidenceOutcome, evidenceBundleHash: r.evidenceBundleHash,
          ...await recordedRunFacts(reads, r.executionId, claimant!) }))) };
      }
    }
    const state = !settles && approval?.status === 'APPLIED' && o.state === 'APPROVAL_CREATED' ? 'COMPLETED' : o.state;
    return { occurrenceId: o.occurrenceId, ruleId: o.ruleId, ruleName: rules.get(o.ruleId)?.name ?? '', kind: o.kind, state, dueAt: o.dueAt.toISOString(), expiresAt: o.expiresAt.toISOString(),
      action: actionView(rules.get(o.ruleId)?.executionMode === 'DELEGATED_WITH_LIMITS' ? singleStrategy(o.strategy) : o.strategy, actionToken(rules.get(o.ruleId)?.definition)), observations: observations(o.observation), ...reportView(o.observation, o.createdAt, editedAt),
      ...alertView(o, rules.get(o.ruleId), editedAt), outcome: o.outcome, decidedAt: o.decidedAt?.toISOString() ?? null, approval,
      notifications: notified.get(o.occurrenceId) ?? [] };
  }
  /**
   * Withdraws an occurrence's current handoff before the occurrence is proposed again or dismissed. Revocation is a transaction on the
   * shared handoff row, so a withdrawn handoff can no longer be claimed or applied; one the owner ALREADY applied means the occurrence
   * was used — it is completed (and keeps counting against the limits), never proposed or dismissed a second time. Fails closed.
   */
  async function withdraw(o: OccurrenceRecord, now: Date): Promise<void> {
    if (!o.handoffId) return;
    const h = await deps.handoffs.revokeForRequester(o.handoffId, ruleScope(o.ruleId), now);
    if (h?.status !== 'APPLIED') return;
    if (handoffTracksSettlement(h)) refuse('AUTOMATION_APPROVAL_APPLIED');
    await store.completeApproval(o.occurrenceId, h.handoffId, now);
    refuse('AUTOMATION_OCCURRENCE_COMPLETED');
  }
  async function notificationsOf(owner: Owner, list: readonly OccurrenceRecord[]) {
    const map = new Map<string, { channel: string; status: string; code: string | null }[]>();
    for (const n of await store.notifications(owner, list.map(o => o.occurrenceId))) (map.get(n.occurrenceId) ?? map.set(n.occurrenceId, []).get(n.occurrenceId)!)
      .push({ channel: n.channel, status: n.status, code: n.code });
    return map;
  }

  /** The next check of a schedule whose slots up to `cursor` are handled: now, or later while a period its owner took up is not over. */
  const continueFrom = (schedule: Schedule, cursor: number) => ({ nextEvaluationAt: new Date(nextSlotAfter(schedule, cursor).at), scheduleCursor: new Date(cursor) });
  /**
   * Where the schedule of a rule that follows `previous` continues: after the period its owner already took up under it (`continueAfter`). A schedule that did not change goes on from where it
   * was: what an earlier change skipped stays skipped, and a run that is due and not proposed yet is still due.
   */
  async function continued(owner: Owner, previous: RuleRecord, schedule: Schedule, now: Date, expiresAt: Date | null): Promise<{ readonly nextEvaluationAt: Date; readonly scheduleCursor: Date }> {
    const old = previous.definition.schedule, active = previous.state === 'ACTIVE', same = old !== null && old.timezone === schedule.timezone && sameSchedule(old, schedule), handled = Math.max(active ? 0 : now.getTime(), previous.scheduleCursor?.getTime() ?? now.getTime());
    if (same && previous.state !== 'ARCHIVED' && previous.state !== 'EXPIRED') { const next = continueFrom(schedule, handled); return next.nextEvaluationAt > now ? next : { ...next, nextEvaluationAt: now }; }
    const taken = await store.lastTaken(owner, previous.ruleId);
    // A run made before the rule was last changed (or before this one took another's place) was made under a schedule nobody knows here: it counts in the new one's own period, so passing through
    // another frequency never pays the same month twice.
    const since = Math.max(previous.createdAt.getTime(), (await store.lastEdits(owner, previous.ruleId)).get(previous.ruleId)?.getTime() ?? 0), under = old !== null && taken !== null && taken.getTime() >= since ? old : null;
    const cursor = Math.max(same ? handled : 0, continueAfter(under, schedule, taken?.getTime() ?? null, now.getTime()));
    // Moved past its own end: its owner chooses another day or another end, and nothing is saved.
    if (endsBeforeFirstRun(schedule, expiresAt, cursor)) refuse('AUTOMATION_EXPIRES_BEFORE_FIRST_RUN');
    return continueFrom(schedule, cursor);
  }
  async function prepareRule(owner: Owner, input: unknown, account: string | null, purpose: 'CREATE' | 'EDIT' | 'PREVIEW', edited: Parameters<typeof firstWatch>[5] = null, /** The bound action an edit starts from. */ kept: string | null = null) {
    const now = deps.now(), validated = validateAutomationInput(input, now.getTime());
    if (!validated.ok) refuse(validated.code);
    let v: ValidatedInput = validated.ok ? validated.value : refuse('AUTOMATION_INPUT_INVALID');
    if (v.definition.guardian) {
      const { guardian, seen } = await firstWatch(owner, v, account, now, purpose === 'CREATE', edited);
      return { now, v: { ...v, definition: { ...v.definition, guardian } }, bitcoinSource: null, binding: null, nextEvaluationAt: guardianStart(guardian, v.timezone, now), schedule: null, first: null, seen };
    }
    const traded = actionToken(v.definition);
    if (v.action && traded && !await prepareTokenCatalog(traded)) refuse('AUTOMATION_TOKEN_ROUTE_UNAVAILABLE');
    const binding = v.action ? await bind(owner, v.action) : null;
    // Only the owner's own wallet can claim a proposal: its namespace must be the action's.
    if (binding && namespaceOf(binding.strategy) !== owner.namespace) refuse('AUTOMATION_WALLET_NAMESPACE_MISMATCH');
    // A trade, a Bitcoin route or a deposit; a plan is none of them, and watches whatever its condition says.
    const single = binding && !runsAsWorkflow(binding.strategy) ? singleStrategy(binding.strategy) : null;
    const bitcoinSource = single?.action === 'bridge' && single.sourceNetwork === 'bitcoin'
      ? await linkedBitcoin(owner, account) ?? refuse('BITCOIN_WALLET_PROOF_REQUIRED') : null;
    if (bitcoinSource && (v.action?.kind !== 'ROUTE' || v.action.asset !== 'BTC' || v.action.bitcoinSource !== bitcoinSource)) refuse('BITCOIN_WALLET_PROOF_REQUIRED');
    // A single condition trades the asset it watches. An expression whose saved workflow trades another one stays an expression, which has no such rule.
    if (v.expression && v.definition.condition && single && !(v.definition.condition.asset === 'TOKEN' ? tradesToken(single, v.definition.condition.token) : observedAssetOf(single) === v.definition.condition.asset))
      v = { ...v, definition: { ...v.definition, condition: null, expression: v.expression } };
    if (binding) await bindingAllowed({ definition: v.definition }, binding);
    if (binding?.workflowHash !== kept) await reserveOpen(binding?.strategy ?? null);
    const condition = v.definition.condition;
    if (condition && single && condition.asset !== 'TOKEN' && observedAssetOf(single) !== condition.asset) refuse('AUTOMATION_ACTION_ASSET_MISMATCH');
    for (const asset of condition ? condition.asset === 'TOKEN' ? [] : [condition.asset] : v.definition.watch?.assets ?? [])
      if (!deps.price.assets.includes(asset)) refuse('PRICE_ASSET_NOT_OBSERVABLE');
    // CG-008: a token is observable only where this deployment reads CoinGecko.
    if ((condition?.asset === 'TOKEN' || v.definition.watch?.tokens?.length) && !deps.tokens) refuse('PRICE_ASSET_NOT_OBSERVABLE');
    const reads = v.expression && (v.definition.expression || purpose === 'PREVIEW' && deps.conditions), first = reads ? await firstReading(owner, v.expression!, v.timezone, now, purpose === 'CREATE') : null;
    if (!reads) await priced(owner, condition?.asset === 'TOKEN' ? [condition.token] : v.definition.watch?.tokens ?? [], now);
    const schedule = v.definition.schedule;
    // Slots before creation never count as missed; a price rule observes at once (arming on its first fresh observation).
    const nextEvaluationAt = schedule ? new Date(nextSlotAfter(schedule, now.getTime()).at) : now;
    return { now, v, bitcoinSource, binding, nextEvaluationAt, schedule, first, seen: null };
  }

  return {
    async editSchedule(owner: Owner, ruleId: string, version: number, patch: { readonly schedule: SchedulePatchView }, account: string | null): Promise<RuleView> {
      const current = await store.getRule(owner, ruleId) ?? refuse('AUTOMATION_NOT_FOUND');
      if (current.version !== version) refuse('AUTOMATION_VERSION_CONFLICT');
      await catalogsOf([current]);
      const input = replacementInput(current, canonicalSchedule({ ...patch.schedule, timezone: current.timezone }));
      return this.edit(owner, ruleId, version, input, current.telegramEnabled ?? true, account);
    },
    async edit(owner: Owner, ruleId: string, version: number, input: unknown, telegramEnabled: boolean, account: string | null = null): Promise<RuleView> {
      const current = await store.getRule(owner, ruleId) ?? refuse('AUTOMATION_NOT_FOUND');
      if (current.version !== version) refuse('AUTOMATION_VERSION_CONFLICT');
      // A form that knows nothing of Guardians would save one as a plain alert, without a word.
      const guarding = current.definition.guardian !== undefined;
      if (guarding !== Boolean(input && typeof input === 'object' && 'guardian' in input)) refuse('GUARDIAN_EDIT_REQUIRED');
      if (typeof telegramEnabled !== 'boolean' || current.executionMode !== 'CONFIRM_EACH_TIME' || current.telegramEnabled === undefined)
        refuse('AUTOMATION_REPLACE_UNSUPPORTED');
      // One saved by a newer version is not overwritten by what this one understands of it.
      const edited = guarding ? { guardian: parseGuardian(current.definition.guardian) ?? refuse('CONDITION_UNSUPPORTED'), timezone: current.timezone } : null;
      const { now, v, bitcoinSource, binding, nextEvaluationAt, schedule, first, seen } = await prepareRule(owner, input, account, 'EDIT', edited, current.binding?.workflowHash ?? null);
      if (v.kind !== current.kind || v.expiresAt?.getTime() !== current.expiresAt?.getTime() ||
          canonical(binding?.source) !== canonical(current.binding?.source)) refuse('AUTOMATION_REPLACE_UNSUPPORTED');
      // On a schedule that did not change, a run that is due or being tried again stays where it is.
      const was = edited?.guardian.schedule, own = v.definition.guardian?.schedule, due = was && own && sameSchedule(was, own) && current.timezone === v.timezone && current.state === 'ACTIVE' ? current.nextEvaluationAt : null;
      const definition = bitcoinSource ? { ...v.definition, bitcoinSource, bitcoinAccount: account! } : v.definition;
      const differs = canonical(definition) !== canonical(current.definition) || current.timezone !== v.timezone ||
        canonical(binding) !== canonical(current.binding), changed = differs && !(edited && definition.guardian && questionOf(definition.guardian, v.timezone) === questionOf(edited.guardian, edited.timezone));
      return ruleView(await store.editRule({ ruleId, owner, name: v.name, kind: v.kind, definition, binding, timezone: v.timezone, expiresAt: v.expiresAt,
        ...schedule ? await continued(owner, current, schedule, now, v.expiresAt) : { nextEvaluationAt: due ?? nextEvaluationAt, scheduleCursor: null } }, version, telegramEnabled, changed, now, differs), 0, first, seen);
    },
    async overview(owner: Owner, account: string | null = null): Promise<OverviewView> {
      const now = deps.now(), held = holding(owner), telegram = deps.telegramAvailable, unnamed = !(account !== null && ACCOUNT_ID.test(account));
      // BUILD-FLOFI-PERFORMANCE-CORE-001: what does not depend on another answer is asked together. This page waited for ten reads one after another.
      // Applied proposals leave the open list before a wallet request exists. Read the still-live
      // handoffs independently of the short history window and share each run lookup across proposals.
      const beside = started(Promise.all([capabilities(owner, account, held), telegram ? targetsOf(deps.db, config.tenantId, owner, now) : [],
        telegram ? accountNotifications(owner, account, now, held) : null, telegram && unnamed && held.links().then(async links => links ? { heldByAccount: await held.holder() !== null } : null)]));
      const timed = async <T>(kind: string, read: () => Promise<T>) => {
        const start = performance.now();
        try { return await read(); }
        finally { deps.log.info('automation.overview_read', { kind, duration_ms: Math.round(performance.now() - start) }); }
      };
      const [rules, occurrences, applied] = await Promise.all([timed('RULES', () => store.listRules(owner)),
        timed('OCCURRENCES', () => store.listOccurrences(owner, { limit: 60 }, now)),
        timed('APPLIED', () => store.listOccurrences(owner, { applied: true, limit: 200 }, now))]);
      const owned = new Map(rules.map(r => [r.ruleId, r]));
      const reads = onceEachRun(deps.runtime), editOf = (o: OccurrenceRecord) => edited.get(o.ruleId) ?? null;
      // Only the evidence of a condition can have outlived the comparisons it names.
      const needsEdits = [...occurrences, ...applied].some(o => evidenceOf(o.observation) || guardianReport(o.observation)?.targets.some(target => target.network === PORTFOLIO_TARGET));
      const open = occurrences.filter(o => o.state === 'PENDING_OWNER' || o.state === 'APPROVAL_CREATED');
      const [edited, notified, asHeld] = await Promise.all([
        needsEdits ? timed('EDITS', () => store.lastEdits(owner)) : new Map<string, Date>(),
        timed('NOTIFICATIONS', () => notificationsOf(owner, occurrences.slice(0, 30))),
        timed('HOLDINGS', () => asHeldNow(owner, rules)), timed('CATALOGS', () => catalogsOf(rules)),
      ]);
      const pending = await Promise.all(open.map(o => occurrenceView(o, owned, true, notified, reads, editOf(o))));
      const history = occurrences.filter(o => !open.includes(o)).slice(0, 20);
      const live = new Set(applied.map(o => o.occurrenceId));
      const shown = new Set([...history, ...open].map(o => o.occurrenceId));
      const candidates = [...history, ...applied.filter(o => !shown.has(o.occurrenceId))];
      const progress = await Promise.all(candidates.map((o, i) => occurrenceView(o, owned, o.handoffId !== null && (i < 5 || live.has(o.occurrenceId)), notified, reads, editOf(o))));
      const recent = progress.filter((o, i) => i < history.length || o.approval?.runs.some(run => run.reviewExpiresAt));
      const counts = new Map<string, number>();
      const waiting = pending.filter(o => o.approval?.status !== 'APPLIED' && (o.state === 'PENDING_OWNER' || o.state === 'APPROVAL_CREATED'));
      for (const o of waiting) counts.set(o.ruleId, (counts.get(o.ruleId) ?? 0) + 1);
      const [offered, targets, linkedAccount, heldByAccount] = await beside();
      const linked = targets.find(t => t.channel === 'TELEGRAM') ?? null;
      return { rules: rules.map(r => asHeld(ruleView(r, counts.get(r.ruleId) ?? 0))), pending: waiting,
        recent: [...pending.filter(o => !waiting.includes(o)), ...recent], capabilities: offered,
        telegram: { available: telegram, linked: linked ? { expiresAt: linked.expiresAt.toISOString(), scope: linked.scope } : null,
          account: linkedAccount, ...heldByAccount || {} } };
    },

    /** A rule that ended, as the start of a new one: `input` is what its owner reviewed again (see the module comment). */
    async reuse(owner: Owner, ruleId: string, input: unknown, proposalId?: string, account: string | null = null): Promise<RuleView> {
      const ended = await store.getRule(owner, ruleId) ?? refuse('AUTOMATION_NOT_FOUND');
      if (ended.state !== 'ARCHIVED' && ended.state !== 'EXPIRED' || ended.executionMode !== 'CONFIRM_EACH_TIME') refuse('AUTOMATION_REUSE_UNSUPPORTED');
      return this.create(owner, input, proposalId, account, ended);
    },
    async create(owner: Owner, input: unknown, proposalId?: string, account: string | null = null, /** Only of `reuse`. */ ended: RuleRecord | null = null): Promise<RuleView> {
      if (proposalId !== undefined && !/^[a-zA-Z0-9._:-]{1,256}$/.test(proposalId)) refuse('AUTOMATION_INPUT_INVALID');
      const { now, v, bitcoinSource, binding, nextEvaluationAt, schedule, first, seen } = await prepareRule(owner, input, account, 'CREATE');
      if (ended && ended.kind !== v.kind) refuse('AUTOMATION_REUSE_UNSUPPORTED');
      if (endsBeforeFirstRun(schedule, v.expiresAt, now.getTime())) refuse('AUTOMATION_EXPIRES_BEFORE_FIRST_RUN');
      const rule = await store.createRule({ ruleId: deps.newId('aut'), owner, name: v.name, kind: v.kind, definition: bitcoinSource ? { ...v.definition, bitcoinSource, bitcoinAccount: account! } : v.definition, binding, timezone: v.timezone,
        ...proposalId ? { proposal: { id: proposalId, digest: requestHash('automation-proposal', canonical(ended ? [ended.ruleId, input] : input)) } } : {},
        expiresAt: v.expiresAt, ...schedule && ended ? await continued(owner, ended, schedule, now, v.expiresAt) : { nextEvaluationAt, scheduleCursor: schedule ? now : null } },
      now, MAX_RULES_PER_OWNER, ended ? (tx, created) => store.linkReused(tx, owner, ended.ruleId, created, now) : undefined);
      deps.log.info('automation.created', { rule: rule.ruleId, kind: rule.kind, ...ended ? { reuses: ended.ruleId } : {}, ...v.definition.guardian ? { guardian: v.definition.guardian.type } : {} });
      return ruleView(rule, 0, first, seen);
    },
    /**
     * A condition trigger read once before it is saved, with every check of a creation: its exact words, what each comparison is worth now, and what it would
     * prepare. Nothing is stored. The action is composed, never priced or simulated.
     */
    async preview(owner: Owner, input: unknown, account: string | null = null): Promise<ConditionPreviewView> {
      const { v, binding, first, seen } = await prepareRule(owner, input, account, 'PREVIEW'), { guardian } = v.definition;
      if (v.kind !== 'PRICE_TRIGGER') refuse('AUTOMATION_PREVIEW_UNSUPPORTED');
      if (guardian) return { expression: null, text: null, condition: null, report: null, action: null, checkEveryMinutes: guardian.expression.checkEveryMinutes,
        guardian: guardianOf(guardian, { state: 'ACTIVE', lastOutcome: null, triggerState: INITIAL_TRIGGER_STATE, timezone: v.timezone }, seen) };
      return { expression: v.expression ?? null, text: v.expression ? textOf(v.expression, v.timezone) : null, condition: conditionView(v.definition.condition), report: first ? conditionReport(first) : null,
        action: actionView(binding?.strategy ?? null, actionToken(v.definition)), checkEveryMinutes: v.definition.condition?.checkEveryMinutes ?? v.definition.expression?.checkEveryMinutes ?? null };
    },

    async setState(owner: Owner, ruleId: string, expectedVersion: number, action: 'PAUSE' | 'RESUME' | 'ARCHIVE'): Promise<RuleView> {
      const now = deps.now(), current = await store.getRule(owner, ruleId) ?? refuse('AUTOMATION_NOT_FOUND');
      // Only a proved wallet session may resume an automation wallet, through automationWalletResume.
      if (action === 'RESUME' && current.executionMode === 'DELEGATED_WITH_LIMITS') refuse('EXECUTOR_FUNDED_GAS_RETIRED');
      // The next check would only pause it again; saying so now is an answer.
      const watching = action === 'RESUME' ? parseGuardian(current.definition.guardian) : null;
      if (watching) await stillHeld(owner, watching);
      const schedule = current.definition.schedule;
      // What passed while it was paused is over; a period its owner had already taken up when the schedule moved is not offered again either.
      const resume = action !== 'RESUME' ? undefined : schedule ? continueFrom(schedule, Math.max(now.getTime(), current.scheduleCursor?.getTime() ?? 0)) : { nextEvaluationAt: watching ? guardianStart(watching, current.timezone, now) : now, scheduleCursor: null };
      const rule = await store.setState(owner, ruleId, expectedVersion, action === 'PAUSE' ? 'PAUSED' : action === 'RESUME' ? 'ACTIVE' : 'ARCHIVED', now, resume);
      if (action === 'ARCHIVE') for (const o of await store.listOccurrences(owner, { ruleId, limit: 50 }, now))
        if (o.handoffId) await deps.handoffs.revokeForRequester(o.handoffId, ruleScope(ruleId), now).catch(() => null);
      deps.log.info(action === 'PAUSE' ? 'automation.paused' : action === 'RESUME' ? 'automation.resumed' : 'automation.archived', { rule: ruleId, version: rule.version });
      await catalogsOf([rule]);
      return (await asHeldNow(owner, [rule]))(ruleView(rule));
    },

    async rebind(owner: Owner, ruleId: string, expectedVersion: number): Promise<RuleView> {
      const now = deps.now(), rule = await store.getRule(owner, ruleId) ?? refuse('AUTOMATION_NOT_FOUND');
      // A delegated rule's action changes only through a new authorization revision the owner signs (Automations → Re-authorize).
      if (rule.executionMode === 'DELEGATED_WITH_LIMITS') refuse('DELEGATED_REAUTHORIZATION_REQUIRED');
      if (!rule.binding) refuse('AUTOMATION_ACTION_UNSUPPORTED');
      if (!await prepareBoundCatalog(rule.binding!.strategy)) refuse('AUTOMATION_TOKEN_ROUTE_UNAVAILABLE');
      const binding = rule.binding!.source ? await bind(owner, { kind: 'SAVED_WORKFLOW', workflowId: rule.binding!.source.workflowId })
        : (() => { const b = bindStrategy(rule.binding!.strategy); return b.ok ? b.binding : refuse(b.code); })();
      await bindingAllowed(rule, binding);
      await reserveOpen(binding.strategy);
      const updated = await store.rebind(owner, ruleId, expectedVersion, binding, now);
      for (const o of await store.listOccurrences(owner, { ruleId, limit: 50 }, now))
        if (o.handoffId) await deps.handoffs.revokeForRequester(o.handoffId, ruleScope(ruleId), now).catch(() => null);
      deps.log.info('automation.rebound', { rule: ruleId, version: updated.version });
      return ruleView(updated);
    },

    /** The owner's explicit schedule change: a new rule replaces the old one (see the module comment). */
    async replace(owner: Owner, ruleId: string, expectedVersion: number, patch: { readonly schedule: SchedulePatchView }): Promise<ReplacedView> {
      const now = deps.now(), current = await store.getRule(owner, ruleId) ?? refuse('AUTOMATION_NOT_FOUND');
      // A delegated rule's definition changes only through a new authorization revision the owner signs (retired here, EXECUTOR_FUNDED_GAS_RETIRED).
      if (current.executionMode !== 'CONFIRM_EACH_TIME') refuse('DELEGATED_REAUTHORIZATION_REQUIRED');
      if (current.version !== expectedVersion) refuse('AUTOMATION_VERSION_CONFLICT');
      if (current.state !== 'ACTIVE' && current.state !== 'PAUSED') refuse(`AUTOMATION_${current.state}`);
      if (current.expiresAt && current.expiresAt <= now) refuse('AUTOMATION_EXPIRED');
      // A rule waiting for a rebind is rebound first: a replacement never carries a stale or drifted action forward silently.
      if (current.attention) refuse(`AUTOMATION_${current.attention}`);
      // Only scheduled rules have a schedule to change (a price trigger's condition is not a schedule).
      const old = current.definition.schedule ?? refuse('AUTOMATION_REPLACE_UNSUPPORTED');
      const schedule: Schedule = canonicalSchedule({ ...scheduleShape(patch.schedule), timezone: old.timezone });
      if (sameSchedule(schedule, old)) refuse('AUTOMATION_SCHEDULE_UNCHANGED');
      if (!await prepareBoundCatalog(current.binding?.strategy ?? null)) refuse('AUTOMATION_TOKEN_ROUTE_UNAVAILABLE');
      const validated = validateAutomationInput(replacementInput(current, schedule), now.getTime());
      if (!validated.ok) refuse(validated.code);
      const v = validated.ok ? validated.value : refuse('AUTOMATION_INPUT_INVALID');
      // Only the schedule changes: the validated definition must be the stored one with the new schedule, under the same name, kind, zone and expiry.
      if (canonical({ ...current.definition, ...v.definition }) !== canonical({ ...current.definition, schedule }) || v.kind !== current.kind || v.name !== current.name || v.timezone !== current.timezone
        || (v.expiresAt?.getTime() ?? null) !== (current.expiresAt?.getTime() ?? null)) refuse('AUTOMATION_REPLACE_UNSUPPORTED');
      // The bound action is kept BY VALUE and re-checked like a creation: it still reproduces, its source workflow is unchanged, the owner's wallet
      // can claim it, and its limits and this deployment's gates still allow it.
      const binding = current.binding;
      if (binding) {
        if (!verifyBinding(binding).ok) refuse('STRATEGY_STALE');
        if (v.action?.kind === 'ROUTE') {
          const route = routeStrategy(v.action), rebuilt = route.ok ? bindStrategy(route.strategy) : null;
          if (!rebuilt?.ok || rebuilt.binding.workflowHash !== binding.workflowHash) refuse('STRATEGY_STALE');
        }
        if ((v.action?.kind === 'SUPPLY' || v.action?.kind === 'PLAN') && (await bind(owner, v.action)).workflowHash !== binding.workflowHash) refuse('STRATEGY_STALE');
        if (binding.source) {
          const saved = await savedWorkflows(owner).get(binding.source.workflowId);
          if (sourceDrift(binding.source, saved ? { workflowHash: savedWorkflowHash(saved.workflow), version: saved.version } : null)) refuse('AUTOMATION_WORKFLOW_CHANGED');
        }
        if (namespaceOf(binding.strategy) !== owner.namespace) refuse('AUTOMATION_WALLET_NAMESPACE_MISMATCH');
        await bindingAllowed({ definition: v.definition }, binding);
      }
      for (const asset of v.definition.watch?.assets ?? []) if (!deps.price.assets.includes(asset)) refuse('PRICE_ASSET_NOT_OBSERVABLE');
      if (v.definition.watch?.tokens?.length && !deps.tokens) refuse('PRICE_ASSET_NOT_OBSERVABLE');
      // One transaction: the new rule is inserted (the owner's creation lock held, one extra live rule admitted because the old one leaves),
      // then the old one is archived and the live count re-checked against the cap — any refusal rolls both back.
      const done: { archived?: RuleRecord } = {};
      const created = await store.createRule({ ruleId: deps.newId('aut'), owner, name: v.name, kind: v.kind, definition: { ...current.definition, schedule }, binding, timezone: v.timezone,
        expiresAt: v.expiresAt, ...await continued(owner, current, schedule, now, v.expiresAt), paused: current.state === 'PAUSED' },
      now, MAX_RULES_PER_OWNER + 1, async (tx, inserted) => { done.archived = await store.archiveReplaced(tx, owner, ruleId, expectedVersion, inserted, now, MAX_RULES_PER_OWNER); });
      const replaced = done.archived ?? refuse('AUTOMATION_REPLACE_UNSUPPORTED');
      // As for an archive: the old rule's approval links are revoked (best effort; the occurrences already ended in the transaction).
      for (const o of await store.listOccurrences(owner, { ruleId, limit: 50 }, now))
        if (o.handoffId) await deps.handoffs.revokeForRequester(o.handoffId, ruleScope(ruleId), now).catch(() => null);
      deps.log.info('automation.replaced', { rule: ruleId, replacement: created.ruleId, version: replaced.version });
      return { created: ruleView(created), archived: ruleView(replaced) };
    },

    /** What the owner's strategies carried out and moved, from what is stored (`performance.ts`). A read: the prices, and what it all comes to, are the caller's (`server/strategy-performance.ts`). */
    async performance(owner: Owner): Promise<StrategiesFacts> {
      const now = deps.now(), rules = await store.listRules(owner), all = lineagesOf(rules, await store.continuations(owner)), { occurrences: each, acted: total, strategies } = PERFORMANCE_LIMITS;
      const occurrences = await store.actedOccurrences(owner, all.flatMap(({ ruleIds }) => ruleIds), each, total, now), held = new Map<string, number>(); for (const o of occurrences) held.set(o.ruleId, (held.get(o.ruleId) ?? 0) + 1);
      // One that ended without a single date is no strategy anybody would ask about.
      const real = all.filter(({ rule, ruleIds }) => rule.state === 'ACTIVE' || rule.state === 'PAUSED' || ruleIds.some(id => held.has(id))), lineages = real.slice(0, strategies), short = occurrences.length >= total;
      await catalogsOf(lineages.map(({ rule }) => rule));
      return { strategies: await strategyFacts(deps.db, config.tenantId, owner, lineages, rules, occurrences, new Set(lineages.filter(({ ruleIds }) => short || ruleIds.some(id => (held.get(id) ?? 0) >= each)).map(({ rule }) => rule.ruleId)), now),
        ...real.length > strategies || rules.length >= RULES_LISTED ? { more: true as const } : {} };
    },

    async history(owner: Owner, ruleId: string): Promise<RuleHistoryView> {
      const now = deps.now(), rule = await store.getRule(owner, ruleId) ?? refuse('AUTOMATION_NOT_FOUND');
      const [entries, list, edited, steps] = await Promise.all([store.history(owner, ruleId, 100), store.listOccurrences(owner, { ruleId, limit: 50 }, now), store.lastEdits(owner, ruleId),
        rule.definition.guardian === undefined ? null : store.history(owner, ruleId, 50, GUARDIAN_LIFECYCLE), catalogsOf([rule])]);
      const owned = new Map([[rule.ruleId, rule]]), notified = await notificationsOf(owner, list), editedAt = edited.get(ruleId) ?? null;
      return { rule: (await asHeldNow(owner, [rule]))(ruleView(rule)), entries: entries.map(e => historyView(e, editedAt)), ...steps ? { steps: steps.map(e => historyView(e, editedAt)) } : {}, occurrences: await Promise.all(list.map((o, i) => occurrenceView(o, owned, i < 10, notified, undefined, editedAt))) };
    },

    /** The owner opens an occurrence for review: a fresh handoff on the shared approval model (see the module comment). */
    async open(owner: Owner, occurrenceId: string, account: string | null = null): Promise<OpenedView> {
      const now = deps.now(), o = await store.getOccurrence(owner, occurrenceId, now) ?? refuse('AUTOMATION_OCCURRENCE_NOT_FOUND');
      if (o.state !== 'PENDING_OWNER' && o.state !== 'APPROVAL_CREATED') refuse(`AUTOMATION_OCCURRENCE_${o.state}`);
      if (!o.strategy || !o.workflowHash) refuse('AUTOMATION_OCCURRENCE_HAS_NO_ACTION');
      const rule = await store.getRule(owner, o.ruleId) ?? refuse('AUTOMATION_NOT_FOUND');
      if (rule.state !== 'ACTIVE') refuse(rule.state === 'PAUSED' ? 'AUTOMATION_PAUSED' : `AUTOMATION_${rule.state}`);
      if (rule.attention) refuse(`AUTOMATION_${rule.attention}`);
      if (!await prepareBoundCatalog(o.strategy)) refuse('AUTOMATION_TOKEN_ROUTE_UNAVAILABLE');
      // The proposal is exactly the rule's current binding, which still reproduces, from an unchanged source workflow.
      if (!rule.binding || rule.binding.workflowHash !== o.workflowHash || !verifyBinding({ strategy: o.strategy!, workflowHash: o.workflowHash! }).ok) refuse('STRATEGY_STALE');
      if (rule.binding!.source) {
        const saved = await savedWorkflows(owner).get(rule.binding!.source.workflowId);
        if (sourceDrift(rule.binding!.source, saved ? { workflowHash: savedWorkflowHash(saved.workflow), version: saved.version } : null)) refuse('AUTOMATION_WORKFLOW_CHANGED');
      }
      if (rule.definition.bitcoinSource && (account !== rule.definition.bitcoinAccount || await linkedBitcoin(owner, account) !== rule.definition.bitcoinSource)) refuse('BITCOIN_WALLET_PROOF_REQUIRED');
      // The same operation was sent for an earlier date and nobody knows yet how it ended: this one waits for that answer. It is not refused for good.
      if (runsAsWorkflow(o.strategy) && await store.unsettled(owner, o.workflowHash!, o.occurrenceId)) refuse('AUTOMATION_PREVIOUS_UNSETTLED');
      // The previous handoff is withdrawn FIRST, so it can never be used alongside the new one (one occurrence, at most one proposal).
      await withdraw(o, now);
      // An expression is asked again now. After the withdrawal: a condition that no longer holds leaves no earlier link that still would.
      const unmet = await conditionRefusal(rule, now);
      if (unmet) { deps.log.info('automation.open_refused', { rule: rule.ruleId, occurrence: occurrenceId, code: unmet }); refuse(unmet); }
      // Nor does a deposit go on to a reserve that closed since it was proposed, or that nobody asked about: a worker of the release before recurring deposits records one without its amount.
      if (supplyOf(singleStrategy(o.strategy)) && !o.spend) refuse('STRATEGY_STALE');
      await reserveOpen(o.strategy);
      const approval = await requestApproval({ origin: config.origin, scheme, handoffs: deps.handoffs, allow: deps.allow, runtime: deps.runtime, policy: config.policy,
        rules: AUTOMATION_HANDOFF_RULES, now, ...deps.singleStepRuns ? { singleStepRuns: deps.singleStepRuns } : {} }, automationRequester(rule, o), o.strategy, o.workflowHash!, runsAsWorkflow(o.strategy) ? { automationRun: true } : {});
      if (!approval.ok) refuse(approval.code);
      const created = approval.ok ? approval.value : refuse('APPROVAL_FAILED');
      const attached = await store.attachHandoff(owner, occurrenceId, { handoffId: o.handoffId, ruleVersion: rule.version }, created.approvalId, now,
        async (locked, occurrence, reads) => {
          if (locked.binding?.source) {
            const current = await reads.source(owner, locked.binding.source);
            if (sourceDrift(locked.binding.source, current)) return 'AUTOMATION_WORKFLOW_CHANGED';
          }
          return limitViolation({ ...locked, binding: locked.binding }, reads, now, occurrence.occurrenceId).then(code => code === 'LIMIT_COOLDOWN' ? null : code);
        });
      if (!attached.ok) {
        await deps.handoffs.revokeForRequester(created.approvalId, ruleScope(rule.ruleId), now).catch(() => null);
        refuse(attached.code);
      }
      deps.log.info('automation.approval_requested', { rule: rule.ruleId, occurrence: occurrenceId, handoff: created.approvalId });
      return { approvalUrl: created.approvalUrl, expiresAt: created.expiresAt };
    },

    async dismiss(owner: Owner, occurrenceId: string): Promise<OccurrenceView> {
      const now = deps.now(), current = await store.getOccurrence(owner, occurrenceId, now) ?? refuse('AUTOMATION_OCCURRENCE_NOT_FOUND');
      if (!OPEN_OCCURRENCE.includes(current.state)) refuse(`AUTOMATION_OCCURRENCE_${current.state}`);
      // A proposal the owner already added to their workflow is not dismissed (it keeps counting against the limits).
      await withdraw(current, now);
      const o = await store.decide(owner, occurrenceId, 'DISMISSED', 'OWNER_DISMISSED', now, current.handoffId);
      deps.log.info('automation.dismissed', { rule: o.ruleId, occurrence: o.occurrenceId });
      return occurrenceView(o, new Map(), false, new Map());
    },

    /**
     * Buy or Sell on a watch report: FloFi's ordinary authoring command for the owner's own Build draft (then Apply, Simulate, Review,
     * sign), for an executable route of the observed asset. The report becomes COMPLETED; nothing is proposed on the owner's behalf.
     */
    async prepareWatchAction(owner: Owner, occurrenceId: string, request: { readonly asset: TradedAsset; readonly side: Side; readonly network: string; readonly amount: string;
      readonly slippageBps: number; readonly quote?: string; readonly recipient?: string; readonly wallet?: string }, account: string | null = null) {
      const now = deps.now(), o = await store.getOccurrence(owner, occurrenceId, now) ?? refuse('AUTOMATION_OCCURRENCE_NOT_FOUND');
      if (o.kind !== 'WATCH' || o.state !== 'PENDING_OWNER') refuse('AUTOMATION_OCCURRENCE_NOT_OPEN');
      const watched = observations(o.observation).map(a => a.asset);
      // The asset traded is the one asked (native ETH, WETH, SOL); its price must be one the report watched (WETH follows ETH's).
      if (!isTradedAsset(request.asset) || !watched.includes(observedOf(request.asset))) refuse('AUTOMATION_ASSET_NOT_WATCHED');
      const route = routeStrategy({ ...request, network: request.network as never });
      if (!route.ok) refuse(route.code);
      let trader = owner;
      if (route.ok && namespaceOf(route.strategy) !== owner.namespace) {
        trader = { namespace: namespaceOf(route.strategy), address: request.wallet ?? '' };
        if (!account || !trader.address || !await accountLinksAvailable(deps.db) || await accountOfWallet(deps.db, config.tenantId, owner) !== account
          || await accountOfWallet(deps.db, config.tenantId, trader) !== account) refuse('AUTOMATION_WALLET_NAMESPACE_MISMATCH');
      }
      if (request.asset === 'BTC' && request.side === 'SELL' && !await linkedBitcoin(trader, account)) refuse('BITCOIN_WALLET_PROOF_REQUIRED');
      const workflow = composeWorkflowBound(route.ok ? route.strategy : null, undefined);
      if (!workflow.ok || workflow.steps.length !== 1) refuse(workflow.ok ? 'AUTOMATION_ACTION_UNSUPPORTED' : workflow.code);
      const composition = workflow.ok ? workflow.steps[0]! : refuse('AUTOMATION_ACTION_UNSUPPORTED');
      const gates = await gatesOf(composition.strategy);
      if (!gates.allowed) refuse(gates.reason ?? 'AUTOMATION_ACTION_NOT_ENABLED');
      await store.decide(owner, occurrenceId, 'COMPLETED', request.side === 'BUY' ? 'OWNER_PREPARED_BUY' : 'OWNER_PREPARED_SELL', now);
      return { command: composition.command, workflowHash: composition.workflowHash, summary: composition.summary };
    },

    /**
     * A workflow built now, from the owner's own wallet as it is now: for one target of an alert or of a Guardian, by the Guardian's recipe and only while its condition holds for that
     * target; or for one position the owner names, by a recipe they name, without a condition. A draft: nothing is created, approved or sent, and an alert stays open, so opening it
     * again computes it again. The target comes from what this wallet's own scan finds: a request can only choose among that.
     */
    async guardianPrepare(owner: Owner, request: GuardianPrepareRequest, account: string | null = null): Promise<PreparedWorkflowView> {
      const now = deps.now(), prepare = deps.prepareGuardian ?? refuse('GUARDIAN_PREPARE_UNAVAILABLE');
      const allowed = async () => { if (!await deps.allow(`${priceCheckBucket(config.keys, owner)}:prepare`, PREPARATIONS_PER_HOUR, 3_600, now)) refuse('AUTOMATION_PRICE_CHECK_LIMITED'); };
      // A token picked for it is one of this same position: it never turns the alert about one deposit into a workflow about another.
      const { choice } = request, built = async (recipe: GuardianRecipe, { network, protocol, positionId, asset }: PrepareTarget, markets: readonly MarketChoice[] = [], allocation: { readonly wallet: Owner; readonly swaps: readonly AllocationSwap[] } | null = null, second = false): Promise<PreparedWorkflowView> => {
        if (choice?.asset && (networkOf(choice.asset) !== network || asset !== null && asset !== choice.asset)) refuse('GUARDIAN_TARGET_NOT_FOUND');
        const result = await prepare({ owner: allocation?.wallet ?? owner, recipe, target: { network, protocol, positionId, asset: choice?.asset ?? asset }, now, ...choice?.market && !allocation ? { market: choice.market } : {}, ...markets.length ? { markets } : {}, ...allocation ? { swaps: allocation.swaps } : {}, ...second ? { second } : {} });
        if (result.ok) return result.value;
        throw new PreparationRefused(result.code, { ...result.figures?.length ? { figures: result.figures } : {}, ...result.choices?.length ? { choices: result.choices } : {} });
      };
      if (request.from === 'POSITION') {
        const { network, protocol, positionId, asset } = request, recipe = readGuardianRecipe(request.recipe) ?? refuse('GUARDIAN_RECIPE_INVALID'), solana = owner.namespace === 'solana';
        if ((network === 'solana') !== solana) refuse('CONDITION_WALLET_NETWORK_MISMATCH');
        // Converting or supplying a balance is about an asset of the wallet, not about a position.
        if (recipe.kind === 'CONVERT' || recipe.kind === 'SUPPLY' || !preparable(recipe, { scope: { kind: 'POSITION', network, protocol, positionId, asset } }, solana)) refuse('GUARDIAN_RECIPE_UNSUPPORTED');
        await allowed();
        return built(recipe, { network, protocol, positionId, asset });
      }
      if (request.from === 'ALLOCATION') {
        // The owner pressed these swaps. They are read again as data, and every balance behind them is read now, by the builder: what was shown is prepared as it was, or not at all.
        const { network, observedAt } = request, swaps = allocationSwapsOf(request.swaps, network) ?? refuse('GUARDIAN_RECIPE_INVALID'), read = Date.parse(String(observedAt));
        if ((network === 'solana') !== (owner.namespace === 'solana')) refuse('CONDITION_WALLET_NETWORK_MISMATCH');
        if (!(now.getTime() - read <= ALLOCATION_PLAN_MS) || read - now.getTime() > 60_000) refuse('GUARDIAN_PREPARE_PLAN_OLD');
        await allowed();
        return built({ kind: 'ALLOCATE', slippageBps: DEFAULT_SLIPPAGE_BPS }, { network, protocol: null, positionId: null, asset: null }, [], { wallet: owner, swaps });
      }
      const alert = request.from === 'OCCURRENCE' ? await store.getOccurrence(owner, request.occurrenceId, now) ?? refuse('AUTOMATION_OCCURRENCE_NOT_FOUND') : null;
      if (alert && alert.state !== 'PENDING_OWNER') refuse(`AUTOMATION_OCCURRENCE_${alert.state}`);
      const ruleId = request.from === 'RULE' ? request.ruleId : alert!.ruleId, rule = await store.getRule(owner, ruleId) ?? refuse('AUTOMATION_NOT_FOUND');
      if (rule.definition.guardian === undefined) refuse('GUARDIAN_NOT_FOUND');
      const guardian = parseGuardian(rule.definition.guardian) ?? refuse('CONDITION_UNSUPPORTED');
      // First of all, also of one that is paused: a wallet that left says so, and one that is back only has to be resumed.
      await stillHeld(owner, guardian);
      // What it prepares can be of another of its wallets, with that one's balances: for the account that holds them all.
      if (beside(owner, guardian.scope).length && account !== guardian.account) refuse('ACCOUNT_SESSION_REQUIRED');
      if (rule.state !== 'ACTIVE') refuse(`AUTOMATION_${rule.state}`);
      if (rule.expiresAt && rule.expiresAt <= now) refuse('AUTOMATION_EXPIRED');
      const recipe = guardian.recipe ?? refuse('GUARDIAN_HAS_NO_RECIPE');
      // An alert is about the targets it listed, and no other.
      const told = alert ? (guardianReport(alert.observation)?.targets ?? []) : null, mark = request.target ?? (told?.length === 1 ? targetMark(told[0]!.key) : refuse('GUARDIAN_TARGET_REQUIRED'));
      if (told && !told.some(target => targetMark(target.key) === mark)) refuse('GUARDIAN_TARGET_NOT_FOUND');
      await allowed();
      // Only this target is asked about again, by the scope that names it. One no check has recorded yet, just after the Guardian was saved, is looked for in everything it watches.
      const known: PrepareTarget | undefined = [...told ?? [], ...guardianReport(rule.lastObservation)?.targets ?? []].find(target => targetMark(target.key) === mark)
        // The one position a Guardian names is known by its scope, also when a check no longer lists it.
        ?? (guardian.scope.kind === 'POSITION' && targetMark(targetKey(guardian.scope)) === mark ? guardian.scope : undefined);
      const narrow: Guardian = !known || guardian.scope.kind === 'PORTFOLIO' ? guardian : { ...guardian, scope: GUARDIAN_TARGET[guardian.type] !== 'ASSET' && known.protocol !== null && known.positionId !== null
        ? { kind: 'POSITION', network: known.network, protocol: known.protocol, positionId: known.positionId, asset: known.asset } : { kind: 'WALLET', networks: [known.network], protocols: [], assets: known.asset === null ? [] : [known.asset] } };
      const observed = await readGuarded(deps.guardians, owner, narrow, now), checked = recheckGuardian(narrow, observed, rule.triggerState, mark, { version: rule.version, now, timezone: rule.timezone });
      // The second half of a rebalance starts where the first one ended: the position is gone, and the builder answers only from the owner's own reconciled exit of exactly it.
      const reopening = checked?.closed === true && recipe.kind === 'REBALANCE' && known !== undefined;
      // Collecting ends the condition it was collected for. What is left then is only to send what that collection paid: the builder offers nothing else.
      const sending = recipe.kind === 'COLLECT_BRIDGE' && checked?.closed === false && checked.truth === 'FALSE' && known !== undefined;
      const refused = !checked ? 'CONDITION_UNSUPPORTED' : reopening || sending ? null : checked.closed ? 'POSITION_NOT_FOUND' : checked.truth === 'FALSE' ? 'CONDITION_NO_LONGER_MET'
        : checked.truth === 'UNKNOWN' || !checked.subject ? 'CONDITION_UNKNOWN' : checked.liquidated ? POSITION_LIQUIDATED : null;
      // The log does not say what became of the position, only that nothing was prepared for it; its owner is told why.
      if (refused) { deps.log.info('automation.open_refused', { rule: rule.ruleId, ...alert ? { occurrence: alert.occurrenceId } : {}, guardian: guardian.type,
        code: refused === 'CONDITION_UNKNOWN' || refused === 'CONDITION_UNSUPPORTED' ? refused : 'GUARDIAN_PREPARE_REFUSED' }); refuse(refused); }
      // What is prepared is what this very scan found under that name.
      if (recipe.kind === 'ALLOCATE') {
        // One wallet on one network is one workflow. With several, the owner says which comes first; the rest is worked out again from what is there after it.
        const places = observed.swaps ?? [], place = choice?.market ? places.find(item => allocationPlace(item) === choice.market) ?? refuse('GUARDIAN_PREPARE_PLACE_GONE') : places.length > 1 ? null : places[0] ?? refuse('GUARDIAN_PREPARE_NO_SWAP');
        if (!place) throw new PreparationRefused('GUARDIAN_PREPARE_CHOOSE_PLACE', { choices: places.map(item => { const label = `${networkName(item.network)}: ${item.label}`, detail = `≈ $${item.usd} · ${shortAddress(item.wallet.address)}`; return { asset: null, market: allocationPlace(item), label: { EN: label, PT: label }, detail: { EN: detail, PT: detail } }; }) });
        const swapped = await built(recipe, { network: place.network, protocol: null, positionId: null, asset: null }, [], place);
        await store.recordPrepared(owner, rule.ruleId, alert?.occurrenceId ?? null, { recipe: recipe.kind, target: mark }, now);
        deps.log.info('automation.guardian_prepared', { rule: rule.ruleId, ...alert ? { occurrence: alert.occurrenceId } : {}, guardian: guardian.type });
        return swapped;
      }
      const prepared = await built(recipe, reopening || sending ? known! : checked!.subject!, leavesOf(guardian.expression.root).flatMap(leaf => leaf.market ?? []), null, sending);
      await store.recordPrepared(owner, rule.ruleId, alert?.occurrenceId ?? null, { recipe: recipe.kind, target: mark }, now);
      deps.log.info('automation.guardian_prepared', { rule: rule.ruleId, ...alert ? { occurrence: alert.occurrenceId } : {}, guardian: guardian.type });
      return prepared;
    },

    /**
     * P06: a signed-in FloFi account (verified server-side by the caller, never an argument the browser chose) links ONE chat for every wallet
     * it verifiably holds; without an account session, or before 0044 is applied, the code links this wallet only, as before.
     */
    async telegramPortfolio(owner: Owner, account: string | null, revision: string, enabled: boolean) {
      if (!deps.telegramAvailable || !account || !ACCOUNT_ID.test(account)
        || !await accountLinksAvailable(deps.db) || await accountOfWallet(deps.db, config.tenantId, owner) !== account)
        return refuse('ACCOUNT_SESSION_REQUIRED');
      return setTelegramConsent(deps.db, config.tenantId, config.keys, account, deps.now(), revision, enabled);
    },
    async telegramLinkCode(owner: Owner, account: string | null = null): Promise<LinkCodeView> {
      if (!deps.telegramAvailable) refuse('AUTOMATION_CHAT_NOTIFICATIONS_UNAVAILABLE');
      const now = deps.now(), forAccount = account !== null && ACCOUNT_ID.test(account) && await accountLinksAvailable(deps.db);
      if (!await deps.allow(forAccount ? accountBucket(config.keys, account!) : ownerBucket(config.keys, owner), 5, 3_600, now)) refuse('AUTOMATION_LINK_RATE_LIMITED');
      const { code, expiresAt } = forAccount ? await createAccountLinkCode(deps.db, config.tenantId, config.keys, account!, now)
        : await createLinkCode(deps.db, config.tenantId, config.keys, owner, now);
      return { code, expiresAt: expiresAt.toISOString(), command: `automations ${code}`, scope: forAccount ? 'ACCOUNT' : 'WALLET' };
    },
    /**
     * P06: one action ends the account's link (when signed in) and this wallet's own link, if any.
     *
     * BUILD-FLOFI-PRODUCT-FIX-003 (P01): the overview shows this wallet the link of the account that verifiably HOLDS the wallet (`targetsOf`),
     * whether or not the browser still has that account's session. Unlink only ended the session's account, so a person whose account session
     * had lapsed (or was absent) saw "Telegram unlinked" while the persisted account link stayed, kept Disconnect and could never issue a new
     * code. Unlink now also ends the holder's link, but only when no other account is signed in here (the verified wallet is that account's:
     * `HELD_WALLETS` leaves out any address two accounts claim) — never another account's link. `linked` is the canonical state afterwards.
     */
    async telegramUnlink(owner: Owner, account: string | null = null): Promise<{ readonly unlinked: boolean; readonly linked: boolean }> {
      const session = account !== null && ACCOUNT_ID.test(account) ? account : null;
      const accounts = await accountLinksAvailable(deps.db);
      // Signed in: that account's link (its holder's link too when it is the holder). Not signed in: the holder's link, resolved atomically.
      let unlinked = accounts && (session !== null ? await unlinkAccount(deps.db, config.tenantId, session, 'TELEGRAM')
        : await unlinkHolderAccount(deps.db, config.tenantId, owner, 'TELEGRAM'));
      if (await unlinkOwner(deps.db, config.tenantId, owner, 'TELEGRAM')) unlinked = true;
      const linked = (await targetsOf(deps.db, config.tenantId, owner, deps.now())).some(t => t.channel === 'TELEGRAM')
        || (session !== null && accounts && await accountTargetOf(deps.db, config.tenantId, session, 'TELEGRAM', deps.now()) !== null);
      return { unlinked, linked };
    },
  };
}
export type AutomationService = ReturnType<typeof createAutomationService>;
