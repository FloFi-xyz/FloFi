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
 *
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001, condition expressions (`expression.ts`). `create`, `edit` and `preview` refuse a metric this deployment cannot read
 * (CONDITION_METRIC_UNAVAILABLE), read every comparison once and return what they read, so the owner sees today's values before the first check. `preview` does the
 * same and saves nothing. `open` evaluates the expression again, after the previous approval link was withdrawn: a condition that is no longer met
 * (CONDITION_NO_LONGER_MET) or cannot be read now (CONDITION_UNKNOWN) prepares nothing. Rules without an expression are opened exactly as before.
 */
import { requestHash, type Database } from '@defi-workflow-engine/cloud-runtime';
import { savedWorkflowHash } from '../domain/saved-workflow.ts';
import { composeWorkflowBound, NETWORKS } from '../engine/strategy-engine';
import type { StrategySpec } from '../engine/strategy-spec';
import { deploymentGate, evaluateWorkflowGates, requestApproval, sharedRunsRead, type EngineRuntime, type HandoffRecord, type HandoffStore, type WindowLimit } from '../platform/index.ts';
import { createSavedWorkflowStore } from '../server/saved-workflow-store.ts';
import { networkScope } from '../server/network-scope.ts';
import { automationApprovalScheme, automationRequester, AUTOMATION_HANDOFF_RULES, ruleScope, sameOwner, handoffTracksSettlement } from './approval.ts';
import { createAccountStore } from '../accounts/account-store.ts';
import { bitcoinRoute, recordableSpend, spendOf, EXECUTION_ROUTES, isTradedAsset, marketSwapAsset, observedAssetOf, quoteOfNetwork, observedOf, routeStrategy, sideOf, tradedAssetOf, tradedMintOf, TRADED_ASSETS, type Side, type SwapNetwork,
  type TradedAsset } from './assets.ts';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import type { TokenPriceSource } from './market-source.ts';
import { bindStrategy, prepareBoundCatalog, prepareTokenCatalog, singleStrategy, sourceDrift, strategyOfSavedWorkflow, verifyBinding, type Binding } from './binding.ts';
import type { AutomationConfig } from './config.ts';
import { validateAutomationInput, type ActionRequest, type Definition, type ValidatedInput } from './definition.ts';
import { conditionReport, evaluateExpression, evidenceOf, expressionEvidence, expressionText, parseExpression, predicatesOf, sustainedClocks, sustainedProgress, sustainedUnproven, type ConditionObserver,
  type Expression, type ExpressionEvidence, type Predicate } from './expression.ts';
import { formatScaled } from './decimal.ts';
import { limitViolation, readConditions } from './evaluator.ts';
import { bindingViolation } from './limits.ts';
import type { AutomationLogger } from './log.ts';
import type { PriceSource } from './price-source.ts';
import { nextSlotAfter, type Schedule } from './schedule.ts';
import { MAX_RULES_PER_OWNER, OPEN_OCCURRENCE, type AutomationStore, type EvaluationRecord, type OccurrenceRecord, type Owner, type RuleRecord } from './store.ts';
import { setTelegramConsent, telegramConsent, ACCOUNT_ID, accountBucket, accountLinksAvailable, accountOfWallet, accountTargetOf, createAccountLinkCode, createLinkCode, ownerBucket, targetsOf, unlinkAccount, unlinkHolderAccount,
  priceCheckBucket, unlinkOwner } from './subscriptions.ts';
import { conditionScale, conditionThreshold, OBSERVED_ASSETS, type MarketToken, type ObservedAsset } from './trigger.ts';
import { onceEachRun, recordedRunFacts } from './run-facts.ts';
import type { ActionView, CapabilityView, ConditionPreviewView, ConditionReportView, HistoryEntryView, LinkCodeView, ObservationView, OccurrenceView, OpenedView, OverviewView, ReplacedView, RuleHistoryView, RuleView,
  RouteCapability, SchedulePatchView } from './views.ts';

export type ServiceDeps = {
  readonly config: AutomationConfig; readonly db: Database; readonly store: AutomationStore; readonly handoffs: HandoffStore; readonly allow: WindowLimit;
  readonly runtime: EngineRuntime; readonly price: PriceSource; readonly log: AutomationLogger; readonly now: () => Date; readonly newId: (prefix: 'aut' | 'occ') => string;
  /** CG-008: CoinGecko observations of Solana tokens by exact mint (null or absent: token conditions and watches cannot be created here). */
  readonly tokens?: TokenPriceSource | null;
  /** Where a token's price is asked for at creation (`runtime.ts`); absent: `tokens`. */ readonly tokenCheck?: TokenPriceSource | null;
  /** The readings of condition expressions (absent or null: no expression can be saved or opened here). */ readonly conditions?: ConditionObserver | null;
  /** Whether a channel that can carry automation notifications (Telegram) is enabled on this deployment. */
  readonly telegramAvailable: boolean;
  /**
   * BUILD-AUTOMATION-002: a delegated rule may resume only while its authorization is ACTIVE (the delegation module answers; null = allowed).
   * Without it, resuming a delegated rule is refused (fail closed).
   */
  readonly delegatedResumeGuard?: (rule: RuleRecord) => Promise<string | null>;
};
const refuse = (code: string): never => { throw new Error(code); };

// ── Views ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The exact token a rule's action trades by network and address: the one its condition observes, or the one it buys on a schedule. */
/** More than an owner's rules (`MAX_RULES_PER_OWNER`) can need. */
const PRICE_CHECKS_PER_HOUR = 30;
/** First readings of expressions per owner and hour, in a budget of their own: a review step reads again each time the person changes something. */
const CONDITION_READS_PER_HOUR = 60;
/** Readings that say the comparison can never be made as it stands; every other failure may pass by the next check, and the rule can be saved. */
const NEVER_READABLE: ReadonlyMap<string, string> = new Map([['PRICE_ASSET_UNSUPPORTED', 'PRICE_ASSET_NOT_OBSERVABLE'], ['PRICE_BELOW_PRECISION', 'PRICE_NOT_STATED'],
  ...['PRICE_NOT_STATED', 'YIELD_MARKET_NOT_FOUND', 'YIELD_NOT_STATED', 'YIELD_SOURCE_DISABLED', 'YIELD_HISTORY_UNAVAILABLE', 'ASSET_IDENTITY_MISMATCH', 'HOLDING_IS_POSITION', 'CONDITION_METRIC_UNAVAILABLE'].map(code => [code, code] as const)]);
const actionToken = (definition: Definition | undefined): MarketToken | null => definition?.condition?.asset === 'TOKEN' ? definition.condition.token : definition?.token ?? null;
function actionView(strategy: StrategySpec | null, token: MarketToken | null = null): ActionView {
  if (strategy?.action === 'bridge') {
    const route = bitcoinRoute(strategy);
    if (!route) return null;
    const name = NETWORKS[route.network].label, buy = route.side === 'BUY';
    return { network: strategy.sourceNetwork, destinationNetwork: strategy.destinationNetwork, recipient: route.recipient,
      networkLabel: buy ? `${name} → Bitcoin` : `Bitcoin → ${name}`, inputAsset: buy ? route.quote : 'BTC', outputAsset: buy ? 'BTC' : route.quote,
      amount: strategy.amount, slippageBps: strategy.slippageBps ?? null, side: route.side, fundsClass: 'REAL_FUNDS' };
  }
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
export function ruleView(rule: RuleRecord, pending = 0, first?: ExpressionEvidence | null): RuleView {
  const d = rule.definition, c = d.condition;
  let editRoute;
  if (rule.telegramEnabled !== undefined && rule.binding && rule.executionMode === 'CONFIRM_EACH_TIME') {
    try {
      const route = actionRequestOf({ ...rule.binding, source: null }, actionToken(d));
      if (route.kind === 'ROUTE') editRoute = route;
    } catch { /* Older bindings remain readable. */ }
  }
  return { ...editRoute ? { editRoute } : {}, ...rule.telegramEnabled !== undefined ? { telegramEnabled: rule.telegramEnabled } : {}, ...rule.proposal ? { proposalId: rule.proposal.id } : {}, ruleId: rule.ruleId, name: rule.name, kind: rule.kind, state: rule.state, executionMode: rule.executionMode, authorizationId: rule.authorizationId,
    version: rule.version, timezone: rule.timezone,
    schedule: d.schedule ? { frequency: d.schedule.frequency, weekday: d.schedule.weekday, time: d.schedule.time } : null,
    condition: conditionView(c), ...expressionView(rule, first),
    watch: d.watch ? { assets: [...d.watch.assets], ...d.watch.tokens ? { tokens: d.watch.tokens.map(token => ({ ...token })) } : {} } : null, limits: d.limits,
    action: actionView(singleStrategy(rule.binding?.strategy ?? null), actionToken(d)),
    source: rule.binding?.source ? { workflowId: rule.binding.source.workflowId, version: rule.binding.source.version } : null,
    nextEvaluationAt: rule.state === 'ACTIVE' ? rule.nextEvaluationAt?.toISOString() ?? null : null, lastEvaluationAt: rule.lastEvaluationAt?.toISOString() ?? null,
    lastOutcome: rule.lastOutcome, lastObservation: rule.kind === 'PRICE_TRIGGER' ? observations(rule.lastObservation)[0] ?? null : null,
    armed: rule.kind === 'PRICE_TRIGGER' ? rule.triggerState.armed : null, attention: rule.attention, expiresAt: rule.expiresAt?.toISOString() ?? null,
    createdAt: rule.createdAt.toISOString(), pending };
}
/** The evidence of one evaluation or occurrence; `editedAt`: the rule's last edit, before which the leaf ids may have named other comparisons. */
const reportView = (observation: Readonly<Record<string, unknown>> | null, at: Date, editedAt: Date | null = null): { readonly report?: ConditionReportView } => {
  const evidence = evidenceOf(observation);
  return evidence ? { report: { ...conditionReport(evidence), ...editedAt && at < editedAt ? { earlier: true as const } : {} } } : {};
};
const historyView = (e: EvaluationRecord, editedAt: Date | null): HistoryEntryView => ({ at: e.at.toISOString(), outcome: e.outcome, occurrenceId: e.occurrenceId,
  observation: observations(e.observation)[0] ?? null, detail: e.detail, ...reportView(e.observation, e.at, editedAt) });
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
  const strategy = singleStrategy(binding.strategy), asset = strategy && tradedAssetOf(strategy), side = strategy && sideOf(strategy);
  if (strategy?.action === 'bridge' && bitcoinRoute(strategy) && typeof strategy.slippageBps === 'number')
    return { kind: 'ROUTE', asset: 'BTC', ...bitcoinRoute(strategy)!, amount: strategy.amount, slippageBps: strategy.slippageBps };
  // A recurring buy of an exact token names that token again, never the symbol or listed asset its swap resolves to.
  if (token && strategy?.action === 'swap' && side && typeof strategy.slippageBps === 'number' && tradesToken(strategy, token))
    return { kind: 'ROUTE', asset: 'TOKEN', token: { ...token }, side, network: token.network, amount: strategy.amount, slippageBps: strategy.slippageBps };
  if (token || !strategy || strategy.action !== 'swap' || !asset || !side || typeof strategy.slippageBps !== 'number') return refuse('AUTOMATION_ACTION_UNSUPPORTED');
  return { kind: 'ROUTE', asset, side, network: strategy.network as SwapNetwork as Extract<ActionRequest, { kind: 'ROUTE' }>['network'], amount: strategy.amount,
    slippageBps: strategy.slippageBps };
}
/** The owner's input that recreates `rule` with only its schedule changed (validated like any creation). */
function replacementInput(rule: RuleRecord, schedule: Schedule): unknown {
  const base = { version: 1, name: rule.name, expiresAt: rule.expiresAt?.toISOString() ?? null,
    schedule: { frequency: schedule.frequency, weekday: schedule.weekday, time: schedule.time, timezone: schedule.timezone } };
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

  async function gatesOf(strategy: StrategySpec) {
    const workflow = composeWorkflowBound(strategy, undefined);
    if (!workflow.ok) return { allowed: false, reason: workflow.code };
    const gates = await evaluateWorkflowGates(workflow, deps.runtime, config.policy);
    return { allowed: gates.handoff.allowed, reason: gates.handoff.reason };
  }
  /** The bound action of a request: a route, or a saved single-swap workflow of this owner (recorded by id, hash and version). */
  async function bind(owner: Owner, action: ActionRequest): Promise<Binding> {
    if (action.kind === 'ROUTE') {
      const route = routeStrategy(action);
      if (!route.ok) refuse(route.code);
      const bound = bindStrategy(route.ok ? route.strategy : null);
      return bound.ok ? bound.binding : refuse(bound.code);
    }
    const saved = await savedWorkflows(owner).get(action.workflowId) ?? refuse('WORKFLOW_NOT_FOUND');
    const derived = strategyOfSavedWorkflow(saved.workflow);
    if (!derived.ok) refuse(derived.code);
    const bound = bindStrategy(derived.ok ? derived.strategy : null, { workflowId: saved.workflowId, workflowHash: savedWorkflowHash(saved.workflow), version: saved.version });
    return bound.ok ? bound.binding : refuse(bound.code);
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
  const walletNetwork = (p: Predicate): string | null => p.metric === 'BALANCE' || p.metric === 'BALANCE_USD' || p.metric === 'ASSET_ALLOCATION' || p.metric === 'NETWORK_ALLOCATION' || p.metric === 'HEALTH_FACTOR'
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

  /** The wallet namespace that must claim a strategy's approval (Solana networks need a Solana wallet). */
  const namespaceOf = (strategy: StrategySpec): Owner['namespace'] => (strategy.action === 'swap' ? strategy.network.startsWith('solana') : bitcoinRoute(strategy)?.network === 'solana') ? 'solana' : 'eip155';
  /** P06: the signed-in account's notification link and whether it holds this wallet (null without an account session or before 0044). */
  async function accountNotifications(owner: Owner, account: string | null, now: Date): Promise<OverviewView['telegram']['account'] & (object | null)> {
    if (account === null || !ACCOUNT_ID.test(account) || !await accountLinksAvailable(deps.db)) return null;
    const [target, holder] = await Promise.all([accountTargetOf(deps.db, config.tenantId, account, 'TELEGRAM', now), accountOfWallet(deps.db, config.tenantId, owner)]);
    const portfolio = target && holder === account ? await telegramConsent(deps.db, config.tenantId, config.keys, account, now) : undefined;
    return { linked: target !== null, holdsWallet: holder === account, ...portfolio ? { portfolio } : {} };
  }
  async function linkedBitcoin(owner: Owner, account: string | null) {
    if (!account || !await accountLinksAvailable(deps.db) || await accountOfWallet(deps.db, config.tenantId, owner) !== account) return null;
    return (await createAccountStore(deps.db, config.tenantId).bitcoinWalletLink(account))?.address ?? null;
  }
  async function capabilities(owner: Owner, account: string | null): Promise<CapabilityView> {
    const routes: RouteCapability[] = [], unavailable: { asset: TradedAsset; code: string }[] = [];
    const admitted = config.policy.destinationOnly?.includes('bitcoin');
    const linked = admitted ? await linkedBitcoin(owner, account) : null;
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
    const accountHeld = Boolean(account && await accountLinksAvailable(deps.db) && await accountOfWallet(deps.db, config.tenantId, owner) === account);
    return { accountHeld, priceSource: deps.price.id, priceEvidence: deps.price.id === 'chainlink' ? 'PUBLIC_READ_ONLY' : deps.price.id === 'fixture' ? 'MOCKED' : null,
      // A stablecoin feed configured for the Dashboard portfolio is never an automation trigger asset.
      observable: deps.price.assets.filter((asset): asset is ObservedAsset => (OBSERVED_ASSETS as readonly string[]).includes(asset)), routes, unavailable,
      ...deps.conditions ? { conditionMetrics: [...deps.conditions.metrics()] } : {},
      ...deps.price.reference?.length ? { referencePrices: deps.price.reference as readonly ObservedAsset[] } : {},
      tokenPrices: deps.tokens ? { source: deps.tokens.id, maxAgeSeconds: Math.round(deps.tokens.maxAgeMs / 1000), minCheckEveryMinutes: 5 } : null,
      tokenRoute: solana ? { network: 'solana', networkLabel: solana.networkLabel, executable: solana.executable, reason: solana.reason, fundsClass: solana.fundsClass } : null };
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
        approval = { status: h.status, runsComplete: !applied || (read !== null && read.complete), ...applied && read?.truncated ? { runsTruncated: true } : {}, runs: await Promise.all((owned ?? []).map(async r => ({ executionId: r.executionId, status: r.status, reconciled: r.reconciled,
          terminal: r.terminal, errorCode: r.errorCode, evidenceEnvironment: r.evidenceEnvironment, evidenceOutcome: r.evidenceOutcome, evidenceBundleHash: r.evidenceBundleHash,
          ...await recordedRunFacts(reads, r.executionId, claimant!) }))) };
      }
    }
    const state = !settles && approval?.status === 'APPLIED' && o.state === 'APPROVAL_CREATED' ? 'COMPLETED' : o.state;
    return { occurrenceId: o.occurrenceId, ruleId: o.ruleId, ruleName: rules.get(o.ruleId)?.name ?? '', kind: o.kind, state, dueAt: o.dueAt.toISOString(), expiresAt: o.expiresAt.toISOString(),
      action: actionView(singleStrategy(o.strategy), actionToken(rules.get(o.ruleId)?.definition)), observations: observations(o.observation), ...reportView(o.observation, o.createdAt, editedAt), outcome: o.outcome, decidedAt: o.decidedAt?.toISOString() ?? null, approval,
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

  async function prepareRule(owner: Owner, input: unknown, account: string | null, purpose: 'CREATE' | 'EDIT' | 'PREVIEW') {
    const now = deps.now(), validated = validateAutomationInput(input, now.getTime());
    if (!validated.ok) refuse(validated.code);
    let v: ValidatedInput = validated.ok ? validated.value : refuse('AUTOMATION_INPUT_INVALID');
    const traded = actionToken(v.definition);
    if (v.action && traded && !await prepareTokenCatalog(traded)) refuse('AUTOMATION_TOKEN_ROUTE_UNAVAILABLE');
    const binding = v.action ? await bind(owner, v.action) : null;
    // Only the owner's own wallet can claim a proposal: its namespace must be the action's.
    const single = binding ? singleStrategy(binding.strategy) ?? refuse('AUTOMATION_ACTION_UNSUPPORTED') : null;
    if (single && namespaceOf(single) !== owner.namespace) refuse('AUTOMATION_WALLET_NAMESPACE_MISMATCH');
    const bitcoinSource = single?.action === 'bridge' && single.sourceNetwork === 'bitcoin'
      ? await linkedBitcoin(owner, account) ?? refuse('BITCOIN_WALLET_PROOF_REQUIRED') : null;
    if (bitcoinSource && (v.action?.kind !== 'ROUTE' || v.action.asset !== 'BTC' || v.action.bitcoinSource !== bitcoinSource)) refuse('BITCOIN_WALLET_PROOF_REQUIRED');
    // A single condition trades the asset it watches. An expression whose saved workflow trades another one stays an expression, which has no such rule.
    if (v.expression && v.definition.condition && single && !(v.definition.condition.asset === 'TOKEN' ? tradesToken(single, v.definition.condition.token) : observedAssetOf(single) === v.definition.condition.asset))
      v = { ...v, definition: { ...v.definition, condition: null, expression: v.expression } };
    if (binding) await bindingAllowed({ definition: v.definition }, binding);
    const condition = v.definition.condition;
    if (condition && binding && condition.asset !== 'TOKEN' && observedAssetOf(single!) !== condition.asset) refuse('AUTOMATION_ACTION_ASSET_MISMATCH');
    for (const asset of condition ? condition.asset === 'TOKEN' ? [] : [condition.asset] : v.definition.watch?.assets ?? [])
      if (!deps.price.assets.includes(asset)) refuse('PRICE_ASSET_NOT_OBSERVABLE');
    // CG-008: a token is observable only where this deployment reads CoinGecko.
    if ((condition?.asset === 'TOKEN' || v.definition.watch?.tokens?.length) && !deps.tokens) refuse('PRICE_ASSET_NOT_OBSERVABLE');
    const reads = v.expression && (v.definition.expression || purpose === 'PREVIEW' && deps.conditions), first = reads ? await firstReading(owner, v.expression!, v.timezone, now, purpose === 'CREATE') : null;
    if (!reads) await priced(owner, condition?.asset === 'TOKEN' ? [condition.token] : v.definition.watch?.tokens ?? [], now);
    const schedule = v.definition.schedule;
    // Slots before creation never count as missed; a price rule observes at once (arming on its first fresh observation).
    const nextEvaluationAt = schedule ? new Date(nextSlotAfter(schedule, now.getTime()).at) : now;
    return { now, v, bitcoinSource, binding, nextEvaluationAt, schedule, first };
  }

  return {
    async editSchedule(owner: Owner, ruleId: string, version: number, patch: { readonly schedule: SchedulePatchView }, account: string | null): Promise<RuleView> {
      const current = await store.getRule(owner, ruleId) ?? refuse('AUTOMATION_NOT_FOUND');
      if (current.version !== version) refuse('AUTOMATION_VERSION_CONFLICT');
      const input = replacementInput(current, { ...patch.schedule, timezone: current.timezone });
      return this.edit(owner, ruleId, version, input, current.telegramEnabled ?? true, account);
    },
    async edit(owner: Owner, ruleId: string, version: number, input: unknown, telegramEnabled: boolean, account: string | null = null): Promise<RuleView> {
      const current = await store.getRule(owner, ruleId) ?? refuse('AUTOMATION_NOT_FOUND');
      if (current.version !== version) refuse('AUTOMATION_VERSION_CONFLICT');
      if (typeof telegramEnabled !== 'boolean' || current.executionMode !== 'CONFIRM_EACH_TIME' || current.telegramEnabled === undefined)
        refuse('AUTOMATION_REPLACE_UNSUPPORTED');
      const { now, v, bitcoinSource, binding, nextEvaluationAt, schedule, first } = await prepareRule(owner, input, account, 'EDIT');
      if (v.kind !== current.kind || v.expiresAt?.getTime() !== current.expiresAt?.getTime() ||
          canonical(binding?.source) !== canonical(current.binding?.source)) refuse('AUTOMATION_REPLACE_UNSUPPORTED');
      const definition = bitcoinSource ? { ...v.definition, bitcoinSource, bitcoinAccount: account! } : v.definition;
      const changed = canonical(definition) !== canonical(current.definition) || current.timezone !== v.timezone ||
        canonical(binding) !== canonical(current.binding);
      return ruleView(await store.editRule({ ruleId, owner, name: v.name, kind: v.kind, definition, binding, timezone: v.timezone,
        expiresAt: v.expiresAt, nextEvaluationAt, scheduleCursor: schedule ? now : null }, version, telegramEnabled, changed, now), 0, first);
    },
    async overview(owner: Owner, account: string | null = null): Promise<OverviewView> {
      const now = deps.now(), rules = await store.listRules(owner), owned = new Map(rules.map(r => [r.ruleId, r]));
      // Applied proposals leave the open list before a wallet request exists. Read the still-live
      // handoffs independently of the short history window and share each run lookup across proposals.
      const [occurrences, applied] = await Promise.all([store.listOccurrences(owner, { limit: 60 }, now),
        store.listOccurrences(owner, { applied: true, limit: 200 }, now)]);
      const reads = onceEachRun(deps.runtime), editOf = (o: OccurrenceRecord) => edited.get(o.ruleId) ?? null;
      // Only the evidence of a condition can have outlived the comparisons it names.
      const edited: ReadonlyMap<string, Date> = [...occurrences, ...applied].some(o => evidenceOf(o.observation)) ? await store.lastEdits(owner) : new Map();
      const open = occurrences.filter(o => o.state === 'PENDING_OWNER' || o.state === 'APPROVAL_CREATED');
      const notified = await notificationsOf(owner, occurrences.slice(0, 30));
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
      const linked = deps.telegramAvailable ? (await targetsOf(deps.db, config.tenantId, owner, now)).find(t => t.channel === 'TELEGRAM') ?? null : null;
      return { rules: rules.map(r => ruleView(r, counts.get(r.ruleId) ?? 0)), pending: waiting,
        recent: [...pending.filter(o => !waiting.includes(o)), ...recent], capabilities: await capabilities(owner, account),
        telegram: { available: deps.telegramAvailable, linked: linked ? { expiresAt: linked.expiresAt.toISOString(), scope: linked.scope } : null,
          account: deps.telegramAvailable ? await accountNotifications(owner, account, now) : null,
          ...deps.telegramAvailable && !(account !== null && ACCOUNT_ID.test(account)) && await accountLinksAvailable(deps.db)
            ? { heldByAccount: await accountOfWallet(deps.db, config.tenantId, owner) !== null } : {} } };
    },

    async create(owner: Owner, input: unknown, proposalId?: string, account: string | null = null): Promise<RuleView> {
      if (proposalId !== undefined && !/^[a-zA-Z0-9._:-]{1,256}$/.test(proposalId)) refuse('AUTOMATION_INPUT_INVALID');
      const { now, v, bitcoinSource, binding, nextEvaluationAt, schedule, first } = await prepareRule(owner, input, account, 'CREATE');
      const rule = await store.createRule({ ruleId: deps.newId('aut'), owner, name: v.name, kind: v.kind, definition: bitcoinSource ? { ...v.definition, bitcoinSource, bitcoinAccount: account! } : v.definition, binding, timezone: v.timezone,
        ...proposalId ? { proposal: { id: proposalId, digest: requestHash('automation-proposal', canonical(input)) } } : {},
        expiresAt: v.expiresAt, nextEvaluationAt, scheduleCursor: schedule ? now : null }, now, MAX_RULES_PER_OWNER);
      deps.log.info('automation.created', { rule: rule.ruleId, kind: rule.kind });
      return ruleView(rule, 0, first);
    },
    /**
     * A condition trigger read once before it is saved, with every check of a creation: its exact words, what each comparison is worth now, and what it would
     * prepare. Nothing is stored. The action is composed, never priced or simulated.
     */
    async preview(owner: Owner, input: unknown, account: string | null = null): Promise<ConditionPreviewView> {
      const { v, binding, first } = await prepareRule(owner, input, account, 'PREVIEW');
      if (v.kind !== 'PRICE_TRIGGER') refuse('AUTOMATION_PREVIEW_UNSUPPORTED');
      return { expression: v.expression ?? null, text: v.expression ? textOf(v.expression, v.timezone) : null, condition: conditionView(v.definition.condition), report: first ? conditionReport(first) : null,
        action: actionView(singleStrategy(binding?.strategy ?? null), actionToken(v.definition)), checkEveryMinutes: v.definition.condition?.checkEveryMinutes ?? v.definition.expression?.checkEveryMinutes ?? null };
    },

    async setState(owner: Owner, ruleId: string, expectedVersion: number, action: 'PAUSE' | 'RESUME' | 'ARCHIVE'): Promise<RuleView> {
      const now = deps.now(), current = await store.getRule(owner, ruleId) ?? refuse('AUTOMATION_NOT_FOUND');
      // BUILD-FLOFI-UNIVERSAL-WORKFLOW-002 (S1): FloFi's delegated executor is retired, so a delegated rule never resumes — it would only queue
      // occurrences the executor always refuses. Pausing and archiving it stay available; owner-confirmed rules are unchanged.
      if (action === 'RESUME' && current.executionMode === 'DELEGATED_WITH_LIMITS') refuse('EXECUTOR_FUNDED_GAS_RETIRED');
      const schedule = current.definition.schedule;
      const resume = action === 'RESUME' ? { nextEvaluationAt: schedule ? new Date(nextSlotAfter(schedule, now.getTime()).at) : now, scheduleCursor: schedule ? now : null } : undefined;
      const rule = await store.setState(owner, ruleId, expectedVersion, action === 'PAUSE' ? 'PAUSED' : action === 'RESUME' ? 'ACTIVE' : 'ARCHIVED', now, resume);
      if (action === 'ARCHIVE') for (const o of await store.listOccurrences(owner, { ruleId, limit: 50 }, now))
        if (o.handoffId) await deps.handoffs.revokeForRequester(o.handoffId, ruleScope(ruleId), now).catch(() => null);
      deps.log.info(action === 'PAUSE' ? 'automation.paused' : action === 'RESUME' ? 'automation.resumed' : 'automation.archived', { rule: ruleId, version: rule.version });
      return ruleView(rule);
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
      const schedule: Schedule = { frequency: patch.schedule.frequency, weekday: patch.schedule.weekday, time: patch.schedule.time, timezone: old.timezone };
      if (schedule.frequency === old.frequency && schedule.weekday === old.weekday && schedule.time === old.time) refuse('AUTOMATION_SCHEDULE_UNCHANGED');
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
        if (binding.source) {
          const saved = await savedWorkflows(owner).get(binding.source.workflowId);
          if (sourceDrift(binding.source, saved ? { workflowHash: savedWorkflowHash(saved.workflow), version: saved.version } : null)) refuse('AUTOMATION_WORKFLOW_CHANGED');
        }
        const single = singleStrategy(binding.strategy) ?? refuse('AUTOMATION_ACTION_UNSUPPORTED');
        if (namespaceOf(single) !== owner.namespace) refuse('AUTOMATION_WALLET_NAMESPACE_MISMATCH');
        await bindingAllowed({ definition: v.definition }, binding);
      }
      for (const asset of v.definition.watch?.assets ?? []) if (!deps.price.assets.includes(asset)) refuse('PRICE_ASSET_NOT_OBSERVABLE');
      if (v.definition.watch?.tokens?.length && !deps.tokens) refuse('PRICE_ASSET_NOT_OBSERVABLE');
      // One transaction: the new rule is inserted (the owner's creation lock held, one extra live rule admitted because the old one leaves),
      // then the old one is archived and the live count re-checked against the cap — any refusal rolls both back.
      const done: { archived?: RuleRecord } = {};
      const created = await store.createRule({ ruleId: deps.newId('aut'), owner, name: v.name, kind: v.kind, definition: { ...current.definition, schedule }, binding, timezone: v.timezone,
        expiresAt: v.expiresAt, nextEvaluationAt: new Date(nextSlotAfter(schedule, now.getTime()).at), scheduleCursor: now, paused: current.state === 'PAUSED' },
      now, MAX_RULES_PER_OWNER + 1, async (tx, inserted) => { done.archived = await store.archiveReplaced(tx, owner, ruleId, expectedVersion, inserted, now, MAX_RULES_PER_OWNER); });
      const replaced = done.archived ?? refuse('AUTOMATION_REPLACE_UNSUPPORTED');
      // As for an archive: the old rule's approval links are revoked (best effort; the occurrences already ended in the transaction).
      for (const o of await store.listOccurrences(owner, { ruleId, limit: 50 }, now))
        if (o.handoffId) await deps.handoffs.revokeForRequester(o.handoffId, ruleScope(ruleId), now).catch(() => null);
      deps.log.info('automation.replaced', { rule: ruleId, replacement: created.ruleId, version: replaced.version });
      return { created: ruleView(created), archived: ruleView(replaced) };
    },

    async history(owner: Owner, ruleId: string): Promise<RuleHistoryView> {
      const now = deps.now(), rule = await store.getRule(owner, ruleId) ?? refuse('AUTOMATION_NOT_FOUND');
      const [entries, list, edited] = await Promise.all([store.history(owner, ruleId, 100), store.listOccurrences(owner, { ruleId, limit: 50 }, now), store.lastEdits(owner, ruleId)]);
      const owned = new Map([[rule.ruleId, rule]]), notified = await notificationsOf(owner, list), editedAt = edited.get(ruleId) ?? null;
      return { rule: ruleView(rule), entries: entries.map(e => historyView(e, editedAt)), occurrences: await Promise.all(list.map((o, i) => occurrenceView(o, owned, i < 10, notified, undefined, editedAt))) };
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
      // The previous handoff is withdrawn FIRST, so it can never be used alongside the new one (one occurrence, at most one proposal).
      await withdraw(o, now);
      // An expression is asked again now. After the withdrawal: a condition that no longer holds leaves no earlier link that still would.
      const unmet = await conditionRefusal(rule, now);
      if (unmet) { deps.log.info('automation.open_refused', { rule: rule.ruleId, occurrence: occurrenceId, code: unmet }); refuse(unmet); }
      const approval = await requestApproval({ origin: config.origin, scheme, handoffs: deps.handoffs, allow: deps.allow, runtime: deps.runtime, policy: config.policy,
        rules: AUTOMATION_HANDOFF_RULES, now }, automationRequester(rule, o), o.strategy, o.workflowHash!);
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
