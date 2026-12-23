// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: one evaluation of one rule — the body of the `automation.evaluate` work item, run by whichever worker claims
 * it (the scheduler endpoint's drain or the Railway worker). Delivery is at least once; the outcome is at most one occurrence per
 * trigger event.
 *
 *   phase 1 (no lock)    load the rule; for price and watch rules make the read-only observations (bounded, classified failures)
 *   phase 2 (locked)     `store.evaluate`: re-check ACTIVE and due under the rule's row lock, then decide here with reads made in that
 *                        transaction — binding drift, schedule slot (missed-run policy), trigger step, limits — and commit the rule's
 *                        new state, the occurrence (unique trigger key), history and the notification work item atomically
 *
 * A crash before the commit changes nothing (the retried item evaluates again); after it, the retried item finds the rule advanced
 * and does nothing. A paused, archived, expired or rebound rule is re-checked under the lock, so a queued evaluation cannot act on it.
 *
 * This module holds no key and has no way to sign, submit or approve anything: it writes proposals for the owner, nothing else.
 *
 * CG-008: a condition or a watch on a token by network and address observes CoinGecko through `deps.tokens` (one batch per network),
 * fresh within that source's own maximum age; the trigger step, its crossing, cooldown and deduplication are the same as for every price rule.
 * A due recurring buy (or a crossing) whose swap needs its network's official catalog waits when that catalog cannot be read: it is retried, never
 * marked stale and never proposed from an incomplete registration.
 *
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001: a PRICE_TRIGGER with an `expression` reads every comparison once in phase 1, for one instant (`deps.conditions`), and decides
 * under the lock with the same trigger step, attention, limits and occurrence as a price rule. Its truth has three values. CONDITION_UNKNOWN (a reading is missing,
 * failed or too old, and the rest does not settle it) changes no trigger state: it never fires, rearms or uses up a crossing. The clocks of "at every check for N
 * minutes" live in `trigger_state`, stamped with the rule's version: a pause, an edit or a rebind starts them again. A stored expression this version cannot read is
 * CONDITION_UNSUPPORTED: nothing is read, nothing changes, and it is looked at again at its next check.
 */
import { routeStrategyLabel } from './labels.ts';
import { spendOf } from './assets.ts';
import { prepareBoundCatalog, prepareTokenCatalog, singleStrategy, sourceDrift, verifyBinding } from './binding.ts';
import { limitPeriods, occurrenceViolation } from './limits.ts';
import type { AutomationLogger } from './log.ts';
import { observationFresh, type PriceObservation, type PriceResult, type PriceSource } from './price-source.ts';
import { tokenObservationFresh, type TokenObservation, type TokenPriceResult, type TokenPriceSource } from './market-source.ts';
import { dueAt, latestSlotAtOrBefore, nextPriceCheck, periodStart, type Schedule } from './schedule.ts';
import { evaluateExpression, expressionEvidence, hasSustained, parseExpression, predicatesOf, sustainedBefore, sustainedClocks, sustainedFresh, sustainedUnproven, sustainState, type ConditionObserver, type Expression, type Predicate, type Reading } from './expression.ts';
import type { Attention, AutomationStore, EvaluationCommit, EvaluationReads, EvaluationResult, NewEvaluation, NewOccurrence, Owner, RuleRecord } from './store.ts';
import { marketTokenKey, stepMet, stepTrigger, validTriggerState, INITIAL_TRIGGER_STATE, type TriggerState } from './trigger.ts';

export type EvaluatorDeps = { readonly store: AutomationStore; readonly price: PriceSource; readonly log: AutomationLogger; readonly now: () => Date;
  readonly newId: (prefix: 'occ') => string;
  /** CG-008: CoinGecko observations by network and address (absent or null: a token rule observes nothing, PRICE_SOURCE_OFF). */
  readonly tokens?: TokenPriceSource | null;
  /** The readings of condition expressions (absent or null: every comparison is unknown, CONDITION_SOURCE_OFF). */
  readonly conditions?: ConditionObserver | null };
type Observed = PriceResult | TokenPriceResult;
/** CG-008: the key of a watched token in a watch's observations (an asset of the price source keeps its symbol). */
const tokenKey = (mint: string) => `token:${mint}`;
/** How soon a due recurring buy is evaluated again after its official swap catalog could not be read (a temporary failure). */
export const CATALOG_RETRY_MINUTES = 5;
/** How long an occurrence waits for its owner. */
export const OCCURRENCE_TTL = Object.freeze({ scheduleMaxMs: 24 * 3_600_000, priceMs: 6 * 3_600_000 });

/** The public part of an observation that history and notifications may keep (CG-008: a token's mint, CoinGecko's attribution and its last trade). */
export const observationView = (o: PriceObservation | TokenObservation) => o.asset === 'TOKEN'
  ? { asset: o.asset, token: { ...o.token }, priceUsd: o.priceUsd, observedAt: o.observedAt, source: o.source, evidence: o.evidence, provider: o.provenance.provider,
    lastTradeAt: o.provenance.lastTradeAt }
  : { asset: o.asset, priceUsd: o.priceUsd, observedAt: o.observedAt, source: o.source, evidence: o.evidence,
    ...o.provenance.provider ? { provider: o.provenance.provider } : {},
    ...o.provenance.feed ? { feed: o.provenance.feed, roundId: o.provenance.roundId ?? null, chainId: o.provenance.chainId ?? null } : {} };

/** Binding and source checks; null when the rule may propose. */
async function attentionOf(rule: RuleRecord, reads: EvaluationReads): Promise<Attention | null> {
  if (!rule.binding) return null;
  if (!verifyBinding(rule.binding, { multiStep: rule.executionMode === 'DELEGATED_WITH_LIMITS' }).ok) return 'STRATEGY_STALE';
  if (rule.binding.source && sourceDrift(rule.binding.source, await reads.source(rule.owner, rule.binding.source))) return 'WORKFLOW_CHANGED';
  return null;
}
/** Limits for one more occurrence of `rule` at `now`; null when they hold. */
export async function limitViolation(rule: RuleRecord, reads: EvaluationReads, now: Date, except?: string): Promise<string | null> {
  const limits = rule.definition.limits, periods = limitPeriods(limits), tz = rule.timezone;
  const usage = await reads.usage({ amount: periods.amount ? new Date(periodStart(periods.amount, now.getTime(), tz)) : null,
    count: periods.count ? new Date(periodStart(periods.count, now.getTime(), tz)) : null }, except);
  const strategy = singleStrategy(rule.binding?.strategy ?? null);
  return occurrenceViolation(limits, strategy ? spendOf(strategy) : null, strategy && (strategy.action === 'swap' || strategy.action === 'bridge') ? strategy.slippageBps ?? null : null, usage, now.getTime());
}

function occurrenceOf(deps: EvaluatorDeps, rule: RuleRecord, kind: NewOccurrence['kind'], triggerKey: string, dueAtMs: number, expiresAtMs: number,
  observation: Readonly<Record<string, unknown>> | null): NewOccurrence {
  const strategy = kind === 'WATCH' ? null : rule.binding?.strategy ?? null;
  const single = singleStrategy(strategy);
  return { occurrenceId: deps.newId('occ'), triggerKey, kind, strategy, workflowHash: strategy ? rule.binding!.workflowHash : null,
    spend: single ? spendOf(single) : null, observation, dueAt: new Date(dueAtMs), expiresAt: new Date(expiresAtMs) };
}

/** Scheduled DCA and daily watch: the missed-run policy, then (when due) one proposal or report for the latest slot. */
async function scheduled(deps: EvaluatorDeps, rule: RuleRecord, reads: EvaluationReads, now: Date, watch: ReadonlyMap<string, Observed>, catalog = true): Promise<EvaluationCommit> {
  const schedule = rule.definition.schedule as Schedule, since = (rule.scheduleCursor ?? rule.createdAt).getTime();
  const decision = dueAt(schedule, since, now.getTime());
  if (decision.kind === 'NOT_DUE') return { nextEvaluationAt: new Date(decision.next.at), lastOutcome: 'NOT_DUE', evaluations: [] };
  // The slot stays due (the cursor does not move) until the catalog is read or the slot leaves the grace window (MISSED).
  if (decision.kind === 'DUE' && !catalog) return { nextEvaluationAt: new Date(nextPriceCheck(now.getTime(), CATALOG_RETRY_MINUTES)), lastOutcome: 'ASSET_CATALOG_UNAVAILABLE',
    evaluations: rule.lastOutcome === 'ASSET_CATALOG_UNAVAILABLE' ? [] : [{ at: now, outcome: 'ASSET_CATALOG_UNAVAILABLE', triggerKey: null, occurrenceId: null, observation: null, detail: null }] };
  const evaluations: NewEvaluation[] = [], missed = decision.missed;
  if (missed > 0) evaluations.push({ at: now, outcome: 'MISSED', triggerKey: null, occurrenceId: null, observation: null, detail: { count: missed, policy: 'LATEST_WITHIN_GRACE' } });
  if (decision.kind === 'MISSED') {
    // Every slot up to now is handled: none of them will ever be proposed.
    return { nextEvaluationAt: new Date(decision.next.at), scheduleCursor: new Date(latestSlotAtOrBefore(schedule, now.getTime())!.at), lastOutcome: 'MISSED', evaluations };
  }
  const slot = decision.slot, next = new Date(decision.next.at), cursor = new Date(slot.at), expires = Math.min(decision.next.at, slot.at + OCCURRENCE_TTL.scheduleMaxMs);
  if (rule.kind === 'DAILY_WATCH') {
    const previous = (rule.lastObservation as { assets?: Record<string, { priceUsd: string; observedAt: string }> } | null)?.assets ?? {};
    const assets: Record<string, unknown>[] = [], current: Record<string, { priceUsd: string; observedAt: string }> = {};
    for (const asset of rule.definition.watch?.assets ?? []) {
      const result = watch.get(asset);
      if (result?.ok && result.observation.asset !== 'TOKEN' && observationFresh(result.observation, now, deps.price.maxAgeMs)) {
        const prior = previous[asset];
        assets.push({ ...observationView(result.observation), previousPriceUsd: prior?.priceUsd ?? null, previousObservedAt: prior?.observedAt ?? null });
        current[asset] = { priceUsd: result.observation.priceUsd, observedAt: result.observation.observedAt };
      } else assets.push({ asset, code: result && !result.ok ? result.code : 'PRICE_STALE' });
    }
    for (const token of rule.definition.watch?.tokens ?? []) {
      const key = tokenKey(marketTokenKey(token)), result = watch.get(key);
      if (result?.ok && tokenObservationFresh(result.observation, now, deps.tokens?.maxAgeMs ?? 0)) {
        const prior = previous[key];
        assets.push({ ...observationView(result.observation), previousPriceUsd: prior?.priceUsd ?? null, previousObservedAt: prior?.observedAt ?? null });
        current[key] = { priceUsd: result.observation.priceUsd, observedAt: result.observation.observedAt };
      } else assets.push({ asset: 'TOKEN', token: { ...token }, code: result && !result.ok ? result.code : 'PRICE_STALE' });
    }
    const occurrence = occurrenceOf(deps, rule, 'WATCH', `watch:${slot.key}`, slot.at, expires, { assets });
    evaluations.push({ at: now, outcome: 'WATCH_REPORTED', triggerKey: occurrence.triggerKey, occurrenceId: occurrence.occurrenceId, observation: { assets }, detail: null });
    return { nextEvaluationAt: next, scheduleCursor: cursor, lastOutcome: 'WATCH_REPORTED', lastObservation: { assets: { ...previous, ...current } }, occurrence, evaluations };
  }
  const triggerKey = `slot:${slot.key}`, attention = await attentionOf(rule, reads);
  if (attention) {
    evaluations.push({ at: now, outcome: attention, triggerKey, occurrenceId: null, observation: null, detail: null });
    return { nextEvaluationAt: next, scheduleCursor: cursor, lastOutcome: attention, attention, evaluations };
  }
  const violation = await limitViolation(rule, reads, now);
  if (violation) {
    evaluations.push({ at: now, outcome: 'LIMIT_BLOCKED', triggerKey, occurrenceId: null, observation: null, detail: { code: violation } });
    return { nextEvaluationAt: next, scheduleCursor: cursor, lastOutcome: 'LIMIT_BLOCKED', evaluations };
  }
  const occurrence = occurrenceOf(deps, rule, 'SCHEDULE', triggerKey, slot.at, expires, null);
  evaluations.push({ at: now, outcome: 'TRIGGERED', triggerKey, occurrenceId: occurrence.occurrenceId, observation: null, detail: { action: routeStrategyLabel(singleStrategy(occurrence.strategy)) } });
  return { nextEvaluationAt: next, scheduleCursor: cursor, lastOutcome: 'TRIGGERED', occurrence, evaluations };
}

/** A price rule: one trigger step on a fresh observation, then (on a crossing) one proposal unless a binding check or limit consumes it. */
async function priced(deps: EvaluatorDeps, rule: RuleRecord, reads: EvaluationReads, now: Date, result: Observed | null): Promise<EvaluationCommit> {
  const condition = rule.definition.condition!, next = new Date(nextPriceCheck(now.getTime(), condition.checkEveryMinutes));
  const prior: TriggerState = validTriggerState(rule.triggerState) ? rule.triggerState : INITIAL_TRIGGER_STATE;
  // Each source's own maximum age (a token: CoinGecko's answer time; ETH, BTC, SOL: the feed's own timestamp, as before).
  const fresh = !!result?.ok && (result.observation.asset === 'TOKEN' ? tokenObservationFresh(result.observation, now, deps.tokens?.maxAgeMs ?? 0)
    : observationFresh(result.observation, now, deps.price.maxAgeMs));
  const step = stepTrigger(condition, prior, result?.ok ? result.observation : null, fresh, now.getTime(), rule.definition.limits.cooldownMinutes * 60_000);
  const view = result?.ok ? observationView(result.observation) : null;
  const failure = !result ? 'PRICE_SOURCE_OFF' : !result.ok ? result.code : !fresh ? 'PRICE_STALE' : null;
  const changed = rule.lastOutcome !== (failure ?? step.outcome);
  const evaluations: NewEvaluation[] = [];
  const base = { nextEvaluationAt: next, triggerState: step.state, ...view ? { lastObservation: view } : {} };
  if (step.outcome !== 'TRIGGERED') {
    // Repeated identical outcomes (still met, still not met, the same failure) are not history: only changes are.
    if (changed) evaluations.push({ at: now, outcome: failure ?? step.outcome, triggerKey: null, occurrenceId: null, observation: view, detail: failure ? { code: failure } : null });
    return { ...base, lastOutcome: failure ?? step.outcome, evaluations };
  }
  return crossed(deps, rule, reads, now, step.triggerKey!, base, view, null);
}
/** A crossing, whatever condition it belongs to: one proposal, unless a binding check or a limit consumes it. `view` is what was observed, `detail` what else history keeps. */
async function crossed(deps: EvaluatorDeps, rule: RuleRecord, reads: EvaluationReads, now: Date, triggerKey: string, base: Omit<EvaluationCommit, 'lastOutcome' | 'evaluations'>,
  view: Readonly<Record<string, unknown>> | null, detail: Readonly<Record<string, unknown>> | null): Promise<EvaluationCommit> {
  const evaluated = (outcome: string, occurrenceId: string | null, more: Readonly<Record<string, unknown>> | null): readonly NewEvaluation[] =>
    [{ at: now, outcome, triggerKey, occurrenceId, observation: view, detail: detail || more ? { ...detail, ...more } : null }];
  const attention = await attentionOf(rule, reads);
  if (attention) return { ...base, lastOutcome: attention, attention, evaluations: evaluated(attention, null, null) };
  const violation = await limitViolation(rule, reads, now);
  if (violation) return { ...base, lastOutcome: 'LIMIT_BLOCKED', evaluations: evaluated('LIMIT_BLOCKED', null, { code: violation }) };
  const occurrence = occurrenceOf(deps, rule, 'PRICE', triggerKey, now.getTime(), now.getTime() + OCCURRENCE_TTL.priceMs, view);
  return { ...base, lastOutcome: 'TRIGGERED', occurrence, evaluations: evaluated('TRIGGERED', occurrence.occurrenceId, { action: routeStrategyLabel(singleStrategy(occurrence.strategy)) }) };
}
/** Every comparison read once for `now`. Without an observer, or if one breaks its promise not to throw, each is a coded failure: unknown, never false. */
export async function readConditions(observer: ConditionObserver | null | undefined, owner: Owner, predicates: readonly Predicate[], now: Date): Promise<ReadonlyMap<string, Reading>> {
  const none = (code: string) => new Map(predicates.map(p => [p.id, { ok: false, code } as const]));
  return observer ? observer.observe({ owner, predicates, now }).catch(() => none('READING_FAILED')) : none('CONDITION_SOURCE_OFF');
}
/** How often a rule whose stored condition cannot be read is looked at again when it does not say itself. */
const UNREADABLE_CHECK_MINUTES = 60;
type Conditions = { readonly expression: Expression; readonly readings: ReadonlyMap<string, Reading>; /** False: the official catalog of the action's swap could not be read now. */ readonly catalog: boolean };
/** An expression rule: its truth from the readings of phase 1, one trigger step, then the same crossing as a price rule. */
async function expressed(deps: EvaluatorDeps, rule: RuleRecord, reads: EvaluationReads, now: Date, conditions: Conditions | null): Promise<EvaluationCommit> {
  if (!conditions) {
    const every = rule.definition.expression?.checkEveryMinutes, minutes = Number.isInteger(every) && every! >= 5 && every! <= 1_440 ? every! : UNREADABLE_CHECK_MINUTES;
    return { nextEvaluationAt: new Date(nextPriceCheck(now.getTime(), minutes)), lastOutcome: 'CONDITION_UNSUPPORTED',
      evaluations: rule.lastOutcome === 'CONDITION_UNSUPPORTED' ? [] : [{ at: now, outcome: 'CONDITION_UNSUPPORTED', triggerKey: null, occurrenceId: null, observation: null, detail: null }] };
  }
  const { expression, readings } = conditions, { clocks: stored, ...prior }: TriggerState = validTriggerState(rule.triggerState) ? rule.triggerState : INITIAL_TRIGGER_STATE;
  // A rule that already decided something but has no clock of this version (its owner renamed or rebound it) was not seen false: its sustained parts are unknown until
  // they complete, so a change that is not about the condition never makes a crossing, however many checks in between could not read it. A rule about to arm starts
  // watching now, except a part whose time was complete before a pause or an edit: that one is not a new crossing until it is seen false.
  const evaluation = evaluateExpression(expression, readings, { now: now.getTime(), timezone: rule.timezone, clocks: sustainedClocks(stored, rule.version),
    unproven: sustainedUnproven(stored, rule.version, prior.armed !== null || sustainedBefore(stored, expression)), ...(ids => ids ? { fresh: ids } : {})(sustainedFresh(stored, rule.version)) });
  const evidence = expressionEvidence(expression, evaluation, readings, now), detail = { nodes: evaluation.nodes };
  const step = stepMet(evaluation.truth === 'UNKNOWN' ? null : evaluation.truth === 'TRUE', prior, now.getTime(), rule.definition.limits.cooldownMinutes * 60_000);
  // A crossing whose swap cannot be prepared from the official catalog now is not used: the trigger state stays, and only the clocks move on.
  const blocked = step.outcome === 'TRIGGERED' && !conditions.catalog, unknown = evidence.leaves.find(leaf => leaf.truth === 'UNKNOWN' && leaf.code !== null)?.code;
  const outcome = step.met === null ? 'CONDITION_UNKNOWN' : blocked ? 'ASSET_CATALOG_UNAVAILABLE' : step.outcome;
  const base = { nextEvaluationAt: new Date(nextPriceCheck(now.getTime(), expression.checkEveryMinutes)), lastObservation: evidence,
    triggerState: { ...blocked ? prior : step.state, ...hasSustained(expression) ? { clocks: sustainState(rule.version, evaluation) } : {} } };
  if (outcome === 'TRIGGERED') return crossed(deps, rule, reads, now, step.triggerKey!, base, evidence, detail);
  return { ...base, lastOutcome: outcome, evaluations: rule.lastOutcome === outcome ? []
    : [{ at: now, outcome, triggerKey: null, occurrenceId: null, observation: evidence, detail: { ...detail, ...outcome === 'CONDITION_UNKNOWN' && unknown ? { code: unknown } : {} } }] };
}

export type EvaluationReport = EvaluationResult | { readonly kind: 'FAILED'; readonly code: string };
/** Evaluates one rule now (phase 1 and phase 2). Throws only for infrastructure failures, which the work item retries. */
export async function evaluateRule(deps: EvaluatorDeps, ruleId: string): Promise<EvaluationReport> {
  const now = deps.now(), started = performance.now();
  const rule = await deps.store.ruleById(ruleId);
  if (!rule) return { kind: 'SKIPPED', reason: 'NOT_FOUND' };
  if (rule.state !== 'ACTIVE' || !rule.nextEvaluationAt || rule.nextEvaluationAt > now) return { kind: 'SKIPPED', reason: rule.state !== 'ACTIVE' ? 'NOT_ACTIVE' : 'NOT_DUE' };
  // Phase 1: read-only observations, outside any transaction (never holding a lock across the network).
  let price: Observed | null = null;
  const watch = new Map<string, Observed>(), condition = rule.definition.condition;
  if (rule.kind === 'PRICE_TRIGGER' && condition) price = condition.asset === 'TOKEN'
    ? deps.tokens ? (await deps.tokens.observe([condition.token], now)).get(marketTokenKey(condition.token)) ?? null : null
    : deps.price.id === 'off' ? null : await deps.price.observe(condition.asset, now);
  const due = rule.definition.schedule !== null && dueAt(rule.definition.schedule, (rule.scheduleCursor ?? rule.createdAt).getTime(), now.getTime()).kind === 'DUE';
  if (rule.kind === 'DAILY_WATCH' && due) {
    for (const asset of rule.definition.watch?.assets ?? []) watch.set(asset, await deps.price.observe(asset, now));
    // A watch's tokens are read in one batched CoinGecko request per network.
    const tokens = rule.definition.watch?.tokens ?? [], read = tokens.length && deps.tokens ? await deps.tokens.observe(tokens, now) : null;
    for (const token of tokens) watch.set(tokenKey(marketTokenKey(token)), read?.get(marketTokenKey(token)) ?? { ok: false, code: 'PRICE_SOURCE_OFF' });
  }
  // An expression reads every comparison once, all for this instant. A stored one this version cannot read is never evaluated.
  const expression = rule.kind === 'PRICE_TRIGGER' && !condition ? parseExpression(rule.definition.expression) : null;
  const predicates = expression ? predicatesOf(expression.root) : [], conditions: Conditions | null = expression && { expression, catalog: await prepareBoundCatalog(rule.binding?.strategy ?? null),
    readings: await readConditions(deps.conditions, rule.owner, predicates, now) };
  // A temporary catalog failure cannot consume a crossing or prepare an action from a stale registration.
  if (price?.ok && rule.binding && condition?.asset === 'TOKEN' && !await prepareTokenCatalog(condition.token))
    price = { ok: false, code: 'ASSET_CATALOG_UNAVAILABLE' };
  const catalog = rule.kind !== 'SCHEDULED_DCA' || !due || await prepareBoundCatalog(rule.binding?.strategy ?? null);
  // Phase 2: the locked decision and its atomic commit.
  const result = await deps.store.evaluate(ruleId, now, async (locked, reads) => locked.kind === 'PRICE_TRIGGER' ? locked.definition.condition ? priced(deps, locked, reads, now, price) : expressed(deps, locked, reads, now, conditions)
    : scheduled(deps, locked, reads, now, watch, catalog), rule.version);
  const duration_ms = Math.round(performance.now() - started);
  if (result.kind === 'SKIPPED') { deps.log.info('automation.evaluated', { rule: ruleId, outcome: `SKIPPED_${result.reason}`, duration_ms }); return result; }
  deps.log.info('automation.evaluated', { rule: ruleId, kind: rule.kind, outcome: result.rule.lastOutcome, duration_ms, duplicate: result.duplicate,
    ...price?.ok ? { source: price.observation.source.toLowerCase(), evidence: price.observation.evidence } : price ? { code: price.code } : {},
    // Counts and the first closed code only: which asset, market or wallet figure was read never reaches a log.
    ...conditions ? { predicates: predicates.length, unread: predicates.filter(p => !conditions.readings.get(p.id)?.ok).length, code: predicates.flatMap(p => { const r = conditions.readings.get(p.id); return r && !r.ok ? [r.code] : []; })[0] } : {} });
  if (result.occurrence) {
    deps.log.info('automation.trigger_matched', { rule: ruleId, kind: result.occurrence.kind, occurrence: result.occurrence.occurrenceId });
    deps.log.info('automation.occurrence_created', { rule: ruleId, occurrence: result.occurrence.occurrenceId, state: result.occurrence.state });
  } else if (result.rule.lastOutcome === 'CONDITION_NOT_MET' && rule.lastOutcome !== 'CONDITION_NOT_MET') deps.log.info('automation.condition_not_met', { rule: ruleId });
  if (result.rule.state === 'EXPIRED') deps.log.info('automation.expired', { rule: ruleId });
  return result;
}
