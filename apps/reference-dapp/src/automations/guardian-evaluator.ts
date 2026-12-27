// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: one check of a Guardian, decided from what was read and from what its last check left. Pure: no I/O, no clock of its own, no
 * model. `evaluator.ts` commits what this decides; nothing here proposes, prepares, signs or sends anything.
 *
 * Every target (a position, a deposit, an asset) has a state of its own, so a loan in danger is told whatever another loan does:
 *
 *   TRUE, not told    an alert, also at the first check: a danger that was there when the Guardian was created, or when a position was found, is never swallowed
 *   TRUE, cooling     nothing is used up: it is told when the time between two alerts ends, if it still holds
 *   TRUE, told        nothing: nobody is told twice of the same thing. A Guardian on a schedule (`schedule`) is told again at a later run, once the alert of the one before has lapsed: its owner asked for each run
 *   FALSE, told       it is over; an alert whose every target is over is cleared
 *   UNKNOWN           changes nothing, whatever the reason: it never fires, clears or closes. Only its sustained clocks go on waiting, or expire
 *   not listed        by a whole scan: closed, and its state is dropped. By a partial one: not read. An asset that was spent keeps the time of its last alert until the time
 *                     between two alerts ends, so having it again is not a way round it. One that a rebalance closed stays in the report for as long as an alert waits
 *   liquidated        a condition about the risk of a loan holds, whatever else could not be read of it: the worst news must not be the quietest. It is an alert of its own,
 *                     once for each liquidation, whatever was told before and whatever the time between two alerts
 *
 * What a check leaves is `trigger_state.guard` = { v, t, b?, u? }: the rule version its clocks belong to, one compact tuple per target under its mark, and how many
 * checks in a row found no room to read (`b`) or left a target unread (`u`). The 0010 CHECK allows trigger_state 1024 bytes and an observation 4096, so both formats
 * are bounded by bytes here (`trackable`, `encodeGuardianReport`): a row PostgreSQL refuses would stop the Guardian for good. A stored state this version cannot read
 * is never guessed at: `stepGuardian` answers null, and the rule is CONDITION_UNSUPPORTED.
 *
 * Figures in a report are the owner's own. They are for the owner's views; a log, a model and a chat without consent get none of them.
 */
import { canonicalDecimal, compareDecimals, percentOf, subtractDecimals, truncateDecimal } from './decimal.ts';
import { display, evaluateExpression, leavesOf, nodesOf, SUSTAIN_GRACE_MS, type Reading, type SustainClock, type TreeNode, type Truth } from './expression.ts';
import { GUARDIAN_LIMITS, GUARDIAN_METRICS, GUARDIAN_TARGET, guardianChange, guardianMetricUnit, targetKey, targetMark, type Guardian, type GuardianExpression, type GuardianMetric, type GuardianObserved, type GuardianPredicate,
  type GuardianReadingView, type GuardianReportView, type GuardianSubject, type GuardianTargetState, type GuardianTargetView } from './guardian.ts';
import { latestSlotAtOrBefore } from './schedule.ts';
import { validTriggerState, type TriggerState } from './trigger.ts';

const MINUTE = 60_000, SHORTEST_CHECK = 5;
/** What migration 0010 allows `trigger_state` and an observation, in the bytes of their text. */
export const GUARD_BYTES = 1_024, REPORT_BYTES = 4_096;
/** PostgreSQL's own text of a jsonb value, as the CHECKs count it: a space after every ":" and ",", UTF-8. */
export function jsonbBytes(value: unknown): number {
  const text = (v: unknown): string => Array.isArray(v) ? `[${v.map(text).join(', ')}]` : v && typeof v === 'object'
    ? `{${Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `${JSON.stringify(k)}: ${text(x)}`).join(', ')}}` : JSON.stringify(v);
  return new TextEncoder().encode(text(value)).length;
}
/**
 * How many minutes the checks of a wallet's Guardians are from the UTC clock's own multiples: the same for all of them, so they share one read of the wallet, and
 * another for other wallets, so they do not all fall due in one minute.
 */
export const walletOffset = (owner: { readonly namespace: string; readonly address: string }): number => parseInt(targetMark(`${owner.namespace}:${owner.address}`), 16) % 1_440;

// ── The state of each target ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
type TargetState = {
  /** The alert that told of it and is not over. */ readonly told: number | null; /** When it was last told, for the time between two alerts. */ readonly last: number | null;
  /** The protocol said it was liquidated when it was last read. */ readonly liquidated: boolean;
  readonly clocks: Readonly<Record<string, SustainClock>>; readonly unproven: readonly string[]; readonly fresh: readonly string[];
  /** The first figure of each comparison on a change, by predicate id. */ readonly base: Readonly<Record<string, string>> };
type Guard = { readonly version: number | null; readonly targets: ReadonlyMap<string, TargetState>; readonly busy: number; readonly unread: number };
/** `trigger_state.guard` as it is stored. A tuple is [told, last, liquidated, …(since, held) of each sustained node, …first figure of each change], in reading order; 0 is "none". */
export type StoredGuard = { readonly v: number; readonly t: Readonly<Record<string, readonly (number | string)[]>>; readonly b?: number; readonly u?: number };

/** Whole minutes from here keep an instant at seven digits until 2044. */
const EPOCH_MS = Date.UTC(2025, 0, 1), minuteOf = (at: number) => (at - EPOCH_MS) / MINUTE, instantOf = (minute: number) => EPOCH_MS + minute * MINUTE;
const sustainedIds = (expression: GuardianExpression): readonly string[] => nodesOf(expression.root).flatMap(node => node.op === 'SUSTAINED' ? [node.id] : []);
const changesOf = (expression: GuardianExpression): readonly GuardianPredicate[] => leavesOf(expression.root).filter(p => p.change);
/** The longest first figure that is kept: cents of a quadrillion dollars, or a rate with six decimals. */
const BASE_CHARS = 18, baseDigits = (metric: GuardianMetric) => guardianMetricUnit(metric) === 'USD' ? 2 : 6;
/** The most bytes of `trigger_state` around the tuples, and of one tuple with its mark. */
const FRAME_BYTES = 166, TUPLE_BYTES = 39, CLOCK_BYTES = 21, BASE_BYTES = BASE_CHARS + 4;
/** How many targets a Guardian with this condition follows: each needs its state, and a condition with many clocks or changes leaves room for fewer. */
export const trackable = (expression: GuardianExpression): number =>
  Math.min(GUARDIAN_LIMITS.targets, Math.floor((GUARD_BYTES - FRAME_BYTES) / (TUPLE_BYTES + CLOCK_BYTES * sustainedIds(expression).length + BASE_BYTES * changesOf(expression).length)));

/** A clock's length in minutes and what it is: 0 counted, 1 restarted by missed checks, 2 true since the first reading. Without a clock: 0 seen false, 1 in doubt, 2 not read yet. */
const COUNTED = 0, GAP = 1, FRESH = 2;
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const newTarget = (sustained: readonly string[]): TargetState => ({ told: null, last: null, liquidated: false, clocks: {}, unproven: [], fresh: sustained, base: {} });
/** The stored guard, or null for one this version cannot read. A Guardian without one has not checked anything yet. */
function guardOf(stored: unknown, expression: GuardianExpression): Guard | null {
  if (stored === undefined) return { version: null, targets: new Map(), busy: 0, unread: 0 };
  const raw = stored as Partial<StoredGuard> | null, sustained = sustainedIds(expression), changes = changesOf(expression), targets = new Map<string, TargetState>();
  if (!raw || typeof raw !== 'object' || !count(raw.v) || !raw.t || typeof raw.t !== 'object' || Array.isArray(raw.t) || !(raw.b === undefined || count(raw.b)) || !(raw.u === undefined || count(raw.u))) return null;
  for (const [mark, tuple] of Object.entries(raw.t)) {
    if (!/^[0-9a-f]{8}$/.test(mark) || !Array.isArray(tuple) || tuple.length !== 3 + 2 * sustained.length + changes.length) return null;
    const [told, last, liquidated] = tuple, clocks: Record<string, SustainClock> = {}, unproven: string[] = [], fresh: string[] = [], base: Record<string, string> = {};
    if (!count(told) || !count(last) || (liquidated !== 0 && liquidated !== 1)) return null;
    for (const [i, id] of sustained.entries()) {
      const since = tuple[3 + 2 * i], held = tuple[4 + 2 * i];
      if (!count(since) || !count(held) || held % 4 > FRESH || since === 0 && held > FRESH) return null;
      const kind = held % 4;
      if (since === 0) { if (kind === GAP) unproven.push(id); else if (kind === FRESH) fresh.push(id); }
      else clocks[id] = { since: instantOf(since), seen: instantOf(since + Math.floor(held / 4)), ...kind === GAP ? { gap: true as const } : kind === FRESH ? { fresh: true as const } : {} };
    }
    for (const [i, p] of changes.entries()) {
      const first = tuple[3 + 2 * sustained.length + i];
      if (first !== 0 && (typeof first !== 'string' || first.length > BASE_CHARS || canonicalDecimal(first) !== first)) return null;
      if (first !== 0) base[p.id] = first as string;
    }
    targets.set(mark, { told: told || null, last: last ? instantOf(last) : null, liquidated: liquidated === 1, clocks, unproven, fresh, base });
  }
  return { version: raw.v, targets, busy: raw.b ?? 0, unread: raw.u ?? 0 };
}
/** Rounded so that nothing is ever counted longer than it was: a clock starts at the end of its minute and was last seen at the beginning of one. */
function tupleOf(target: TargetState, expression: GuardianExpression): readonly (number | string)[] {
  return [target.told ?? 0, target.last === null ? 0 : Math.ceil(minuteOf(target.last)), target.liquidated ? 1 : 0,
    ...sustainedIds(expression).flatMap(id => {
      const clock = Object.hasOwn(target.clocks, id) ? target.clocks[id]! : null;
      if (!clock) return [0, target.unproven.includes(id) ? GAP : target.fresh.includes(id) ? FRESH : COUNTED];
      const since = Math.ceil(minuteOf(clock.since));
      return [since, 4 * Math.max(0, Math.floor(minuteOf(clock.seen)) - since) + (clock.gap ? GAP : clock.fresh ? FRESH : COUNTED)];
    }), ...changesOf(expression).map(p => target.base[p.id] ?? 0)];
}
const storedGuard = (version: number, targets: ReadonlyMap<string, TargetState>, expression: GuardianExpression, busy: number, unread: number): StoredGuard =>
  ({ v: version, t: Object.fromEntries([...targets].map(([mark, target]) => [mark, tupleOf(target, expression)])), ...busy ? { b: busy } : {}, ...unread ? { u: unread } : {} });
/**
 * The states as this rule version may use them. A pause, a rename or a resume keeps what the owner was told, but nobody watched in between, so every clock starts again:
 * for a target that was told of, its sustained parts are in doubt until they complete, because their clock starting again is not the end of the danger.
 */
const statesOf = (guard: Guard, version: number, sustained: readonly string[]): ReadonlyMap<string, TargetState> => guard.version === version ? guard.targets
  : new Map([...guard.targets].map(([mark, target]) => [mark, { ...target, clocks: {}, ...target.told !== null ? { unproven: sustained, fresh: [] } : { unproven: [], fresh: sustained } }]));

/** A read that found no room is asked again in about a minute, this many times in a row; then the check counts as unread and waits for the next one. */
export const BUSY_RETRIES = 3, BUSY_RETRY_MS = MINUTE;
/** The trigger state after a check that could ask nothing, or null when it has waited enough (or its state cannot be read): nothing in it changes but the count. */
export function postponedGuard(guardian: Guardian, state: TriggerState): TriggerState | null {
  const guard = guardOf(state.guard, guardian.expression);
  if (!guard || guard.busy >= BUSY_RETRIES) return null;
  // The version its clocks belong to stays: a check that read nothing did not start them again. One that never read anything belongs to none.
  return { ...state, guard: storedGuard(guard.version ?? 0, guard.targets, guardian.expression, guard.busy + 1, guard.unread) };
}
/** Checks in a row that left something unread; the owner is asked to look after `UNREAD_CHECKS`. */
export const UNREAD_CHECKS = 3;
/** The marks of the targets a Guardian already follows, from its stored state; none when that cannot be read. */
export const followedMarks = (guardian: Guardian, state: unknown): ReadonlySet<string> => new Set(validTriggerState(state) ? guardOf(state.guard, guardian.expression)?.targets.keys() : []);
export const unreadChecks = (state: TriggerState): number => count(state.guard?.u) ? state.guard!.u! : 0;

// ── One target, read once ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const POSITION_LIQUIDATED = 'POSITION_LIQUIDATED';
/** What a comparison of one target has no answer to although everything was read: nothing went unread. It still never fires, and its reason is shown. */
const NO_ANSWER: ReadonlySet<string> = new Set(['NO_OTHER_MARKET', 'NO_LENDING_MARKET', 'NO_QUALIFYING_MARKET', 'POSITION_NO_DEBT', 'PEG_NOT_SUPPORTED', 'POSITION_RISK_NOT_STATED', 'ALLOCATION_EMPTY',
  'REWARDS_NOT_READ', 'REWARDS_IN_DEPOSIT', 'OPENING_NOT_RECORDED', 'OPENING_CHANGED', 'FEES_RECORD_INCOMPLETE']);
/** Read, and known only to be at least something that does not pass the threshold: nothing went unread, and the next check may know more. */
const LEAST_KNOWN: ReadonlySet<string> = new Set(['POSITION_FEES_RECORDED_ONLY', 'REWARDS_RECORDED_ONLY']);
/** On which side of a threshold each risk figure of a loan is dangerous. */
const DANGER: Readonly<Partial<Record<GuardianMetric, 'LOW' | 'HIGH'>>> = Object.freeze({ HEALTH_FACTOR: 'LOW', LIQUIDATION_DISTANCE: 'LOW', LTV: 'HIGH' });
/** What a liquidated loan reads as: past every threshold on its dangerous side. The figure is a placeholder and is never shown. */
const liquidated = (metric: GuardianMetric): Reading => ({ ok: true, observedAt: new Date(0).toISOString(), source: 'FLOFI_PORTFOLIO', evidence: 'PUBLIC_READ_ONLY',
  ...DANGER[metric] === 'HIGH' ? { value: '1000000', unbounded: POSITION_LIQUIDATED } : { value: metric === 'HEALTH_FACTOR' ? '0' : '-1000' } });
/** Whether a condition asks about the danger of a loan at all ("not (health factor above 2)" does; "health factor above 2" does not). */
const asksDanger = (node: TreeNode<GuardianPredicate>, denied = false): boolean => node.op === 'IS' ? DANGER[node.metric] !== undefined && (DANGER[node.metric] === 'LOW') === ((node.comparison === 'LT' || node.comparison === 'LTE') !== denied)
  : node.op === 'NOT' ? asksDanger(node.node, !denied) : node.op === 'SUSTAINED' ? asksDanger(node.node, denied) : node.op !== 'DURING' && node.nodes.some(child => asksDanger(child, denied));
const cut = (value: string, digits: number): string | null => { const text = truncateDecimal(value.replace('-', ''), digits); return text === null ? null : canonicalDecimal(`${value.startsWith('-') ? '-' : ''}${text}`); };
/**
 * How far a figure moved from the first one this Guardian read of the target: in points for a rate, in percent for an amount. The first valid figure becomes the base; an
 * amount of nothing is no base for a percentage, so until there is one it has not changed.
 */
function changeOf(p: GuardianPredicate, reading: Reading, first: string | undefined): { readonly reading: Reading; readonly base: string | undefined } {
  const value = reading.ok ? canonicalDecimal(reading.value) : null, percent = guardianChange(p.metric) === 'PERCENT';
  if (!reading.ok || value === null) return { reading: reading.ok ? { ok: false, code: 'READING_INVALID' } : reading, base: first };
  const kept = first ?? cut(value, baseDigits(p.metric)) ?? undefined, usable = kept !== undefined && kept.length <= BASE_CHARS && !(percent && compareDecimals(kept, '0') !== 1);
  if (!usable) return { reading: percent && kept !== undefined && kept.length <= BASE_CHARS && compareDecimals(kept, '0') === 0 ? { ...reading, value: '0' } : { ok: false, code: 'READING_INVALID' }, base: undefined };
  const moved = first === undefined ? '0' : subtractDecimals(value, kept), change = moved === null ? null : percent ? percentOf(moved, kept) : moved;
  return { reading: change === null ? { ok: false, code: 'READING_INVALID' } : { ...reading, value: change }, base: kept };
}
type Listed = GuardianObserved['targets'][number];
type Checked = { readonly truth: Truth; readonly state: TargetState; readonly readings: readonly GuardianReadingView[]; /** A comparison of it had no value, and may have one at the next check. */ readonly unread: boolean;
  /** Unknown, and only for reasons that stay (`NO_ANSWER`). */ readonly unanswerable: boolean;
  readonly near: boolean; /** Minutes until the first of its running clocks completes. */ readonly remaining: number | null };
const CODE = /^[A-Z][A-Z0-9_]{2,60}$/, SOURCE = /^[A-Z][A-Z0-9_+]{1,40}$/, codeOf = (code: string, fallback = 'READING_FAILED') => CODE.test(code) ? code : fallback;
/** Digits a report keeps of a figure: more than any threshold has, so what is shown never contradicts what was decided by more than the reading itself. */
const shownDigits = (metric: GuardianMetric) => guardianMetricUnit(metric) === 'ASSET' ? 18 : 8;
function checkTarget(guardian: Guardian, target: Listed, prior: TargetState, at: number, timezone: string): Checked {
  const { expression } = guardian, leaves = leavesOf(expression.root), readings = new Map<string, Reading>(), base: Record<string, string> = {}, ended = target.state === 'LIQUIDATED';
  for (const p of leaves) {
    const reading = ended && DANGER[p.metric] ? liquidated(p.metric) : target.readings.get(p.id) ?? { ok: false as const, code: 'READING_MISSING' };
    if (!p.change) { readings.set(p.id, reading); continue; }
    const moved = changeOf(p, reading, prior.base[p.id]);
    readings.set(p.id, moved.reading);
    if (moved.base !== undefined) base[p.id] = moved.base;
  }
  const evaluation = evaluateExpression(expression, readings, { now: at, timezone, scheduled: true, clocks: prior.clocks, unproven: prior.unproven, fresh: prior.fresh });
  const views = leaves.map((p): GuardianReadingView => {
    const truth = evaluation.nodes[p.id]!, read = readings.get(p.id)!, raw = target.readings.get(p.id), gone = ended && DANGER[p.metric] !== undefined, shown = !gone && read.ok && raw?.ok && read.unbounded === undefined && truth !== 'UNKNOWN' ? raw : null;
    const observed = !gone && read.ok && raw?.ok ? Date.parse(raw.observedAt) : NaN, reason = gone ? POSITION_LIQUIDATED : !read.ok ? codeOf(read.code)
      : read.unbounded !== undefined ? codeOf(read.unbounded, 'READING_UNBOUNDED') : truth === 'UNKNOWN' ? 'READING_INVALID' : null;
    return { id: p.id, metric: p.metric, truth, value: shown ? cut(canonicalDecimal(shown.value) ?? '', shownDigits(p.metric)) : null, code: reason, observedAt: Number.isNaN(observed) ? null : new Date(observed).toISOString(),
      source: read.ok && !gone && SOURCE.test(read.source) ? read.source : null, ...p.change ? { from: base[p.id] ?? null } : {} };
  });
  const near = !ended && leaves.some(p => { const read = readings.get(p.id)!; return read.ok && read.unbounded === undefined && guardianMetricUnit(p.metric) !== 'STATE' && closeTo(read.value, p.value); });
  const running = nodesOf(expression.root).flatMap(node => node.op === 'SUSTAINED' && evaluation.nodes[node.id] !== 'TRUE' && Object.hasOwn(evaluation.clocks, node.id) ? [node.minutes - (at - evaluation.clocks[node.id]!.since) / MINUTE] : []);
  const silent = views.filter(view => view.truth === 'UNKNOWN'), truth: Truth = ended && asksDanger(expression.root) ? 'TRUE' : evaluation.truth;
  const unread = silent.some(view => !NO_ANSWER.has(view.code ?? '') && !LEAST_KNOWN.has(view.code ?? ''));
  return { truth, readings: views, unread, unanswerable: truth === 'UNKNOWN' && silent.length > 0 && silent.every(view => NO_ANSWER.has(view.code ?? '')), near, remaining: running.length ? Math.min(...running) : null,
    state: { told: prior.told, last: prior.last, liquidated: ended, clocks: evaluation.clocks, unproven: evaluation.unproven, fresh: evaluation.fresh, base } };
}
/** Within a tenth of the threshold, on either side of it. */
function closeTo(value: string, threshold: string): boolean {
  const away = subtractDecimals(value, threshold)?.replace('-', '');
  if (away === undefined) return false;
  const share = percentOf(away, threshold.replace('-', ''));
  return share === null ? compareDecimals(away, '0') === 0 : compareDecimals(share, '10') !== 1;
}
/**
 * How soon to look again. Only ever sooner than the owner's own interval, never under five minutes, and always at a divisor of it, so the ordinary checks stay where they
 * are: a third of it while a figure is near its threshold or a clock is running, and closer still when that clock is about to complete.
 */
function nextMinutes(every: number, near: boolean, remaining: number | null): number {
  if (!near && remaining === null) return every;
  for (let step = Math.max(SHORTEST_CHECK, Math.min(Math.floor(every / 3), Math.ceil(remaining ?? every))); step >= SHORTEST_CHECK; step--) if (every % step === 0) return step;
  return every;
}

// ── One check ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type GuardianContext = { /** The rule's version: clocks of another one are worthless. */ readonly version: number; readonly now: Date; /** Of its time windows. */ readonly timezone: string;
  /** When this check was due. Times are counted between due instants, because each check runs some seconds late and never the same ones. A check later than that counts from when it ran. */ readonly due?: Date | null;
  /** The report of the last check: only there does a target that is not listed now still have a name. */ readonly previous?: GuardianReportView | null };
export type GuardianStep = { readonly state: TriggerState; readonly report: GuardianReportView;
  /** Told of now, together. */ readonly crossed: readonly GuardianTargetView[]; /** No longer so. */ readonly over: readonly GuardianTargetView[]; /** Gone, by a whole scan. */ readonly closed: readonly GuardianTargetView[];
  /** The alerts (their epoch) whose every target is clear again. */ readonly cleared: readonly number[];
  /** The alerts whose last targets are gone: nothing of them is left to tell, and that is not a recovery. */ readonly ended: readonly number[];
  /** The alerts whose last targets were liquidated since: a newer alert says so. */ readonly replaced: readonly number[];
  /** The alerts of an earlier run of a schedule, told of again now. */ readonly lapsed: readonly number[];
  readonly truth: Truth; readonly outcome: GuardianOutcome; /** Why something could not be read. */ readonly code: string | null; readonly nextCheckMinutes: number };
export type GuardianOutcome = 'TRIGGERED' | 'CONDITION_MET' | 'REARMED' | 'CONDITION_STILL_MET' | 'COOLDOWN' | 'CONDITION_NOT_MET' | 'CONDITION_UNKNOWN' | 'GUARDIAN_POSITION_CLOSED';
const instant = ({ now, due }: GuardianContext): number => due && now.getTime() - due.getTime() >= 0 && now.getTime() - due.getTime() <= SUSTAIN_GRACE_MS ? due.getTime() : now.getTime();
/** What the scan listed, by mark and in its own order. Two targets under one mark could not be told apart, so the second one is counted and not followed. */
function listedOf(observed: GuardianObserved): { readonly listed: ReadonlyMap<string, Listed>; readonly doubled: number } {
  const listed = new Map<string, Listed>();
  for (const target of observed.targets) { const mark = targetMark(targetKey(target.subject)); if (!listed.has(mark)) listed.set(mark, target); }
  return { listed, doubled: observed.targets.length - listed.size };
}
/** How long an alert waits for its owner, and how long the second half of a rebalance can be asked for from the Guardian that saw the first one. */
export const ALERT_MS = 72 * 3_600_000;
/** The largest value first of those a feed or a market gives one, then of those only their own pool does, then the unknown ones, and otherwise in the scan's own order. */
const byWorth = ([, a]: readonly [string, Listed], [, b]: readonly [string, Listed]): number => { const rank = (target: Listed) => target.worth === undefined ? 2 : target.pooled ? 1 : 0;
  return rank(a) - rank(b) || (a.worth !== undefined && b.worth !== undefined ? compareDecimals(b.worth, a.worth) ?? 0 : 0); };
const subjectOf = ({ label, network, protocol, positionId, asset, symbol, backsDebt }: GuardianSubject): GuardianSubject =>
  ({ key: targetKey({ network, protocol, positionId, asset }), label, network, protocol, positionId, asset, symbol, ...backsDebt ? { backsDebt } : {} });

/** One check of a Guardian, or null when its stored state cannot be read (nothing may be decided then). `state` is the rule's whole trigger state: `epoch` counts its alerts. */
export function stepGuardian(guardian: Guardian, observed: GuardianObserved, state: TriggerState, context: GuardianContext): GuardianStep | null {
  const { expression, scope, mode, recipe, schedule } = guardian, guard = guardOf(state.guard, expression);
  if (!guard) return null;
  // A run that came due starts its own count of tries: the ones an earlier run used up are not taken from it.
  const began = schedule !== undefined && Boolean(context.due) && latestSlotAtOrBefore({ ...schedule, timezone: context.timezone }, context.due!.getTime())?.at === context.due!.getTime(), tried = began ? 0 : guard.unread;
  const at = instant(context), sustained = sustainedIds(expression), prior = statesOf(guard, context.version, sustained), complete = observed.scan === 'COMPLETE', { listed, doubled } = listedOf(observed);
  const most = trackable(expression), asset = GUARDIAN_TARGET[guardian.type] === 'ASSET', names = new Map((context.previous?.targets ?? []).map(target => [targetMark(target.key), target]));
  /** An asset that was spent, remembered only for when it was last told: it is not there, takes no place and is not missed. */
  const spent = (mark: string): boolean => { const { told, last } = prior.get(mark)!, was = names.get(mark)?.state; return asset && !listed.has(mark) && told === null && last !== null && (was === undefined || was === 'CLOSED'); };
  // The ones it already follows keep their place; new ones take what is left, by what they are worth. What nobody can value waits, and is counted. What a partial scan does not list was not proved gone.
  const kept = [...prior.keys()].filter(mark => !spent(mark) && (listed.has(mark) || !complete)), room = Math.max(0, most - kept.length);
  const followed = new Set([...kept, ...[...listed].filter(([mark, target]) => !prior.has(mark) && !target.aside && !target.unvalued).sort(byWorth).slice(0, room).map(([mark]) => mark)]);
  const next = new Map<string, TargetState>(), views: { readonly mark: string; readonly view: Omit<GuardianTargetView, 'alerted'> }[] = [], crossed = new Set<string>(), over = new Set<string>(), closed = new Set<string>();
  /** Alerts by what became of one of their targets: clear again, gone, or gone after a liquidation. */ const clear = new Set<number>(), gone = new Set<number>(), standing = new Set<number>(), struck = new Set<number>(), again = new Set<number>();
  let waiting = false, near = false, remaining: number | null = null, unread = false, doubt = false, code: string | null = null;

  for (const [mark, target] of listed) {
    if (!followed.has(mark)) continue;
    const before = prior.get(mark) ?? newTarget(sustained), checked = checkTarget(guardian, target, before, at, context.timezone), { truth } = checked, liquidation = target.state === 'LIQUIDATED' && !before.liquidated;
    // A loan that was repaid, asked what only a debt answers: it is no target of this Guardian any more.
    if (target.aside && checked.unanswerable) { followed.delete(mark); continue; }
    let { told, last } = checked.state;
    // On a schedule each run asks anew: what was told at an earlier one, whose alert has lapsed since, is told again while it still holds.
    const lapsed = schedule !== undefined && told !== null && (last === null || at - last >= ALERT_MS);
    if (truth === 'TRUE' && (told === null || liquidation || lapsed)) {
      if (!liquidation && last !== null && at < last + guardian.cooldownMinutes * MINUTE) waiting = true;
      else { if (told !== null) (liquidation ? struck : again).add(told); crossed.add(mark); told = state.epoch + 1; last = at; }
    } else if (truth === 'FALSE' && told !== null) { over.add(mark); clear.add(told); told = null; }
    next.set(mark, { ...checked.state, told, last });
    near ||= checked.near;
    if (checked.remaining !== null) remaining = Math.min(remaining ?? checked.remaining, checked.remaining);
    if (truth === 'UNKNOWN' && !checked.unanswerable) doubt = true;
    if (truth === 'UNKNOWN' && checked.unread) { unread = true; code ??= checked.readings.find(reading => reading.truth === 'UNKNOWN' && !NO_ANSWER.has(reading.code ?? ''))?.code ?? null; }
    views.push({ mark, view: { ...subjectOf(target.subject), state: target.state, truth, readings: checked.readings } });
  }
  /** The second half of a rebalance starts from the position the first one closed. A Guardian of one position names it itself; one of the wallet would forget it at the next check. */
  const reopens = recipe?.kind === 'REBALANCE' && scope.kind === 'WALLET';
  /** A target that is not listed, by the name its last report gave it; one position is also named by the scope itself. */
  const absent = (mark: string, status: 'UNREAD' | 'CLOSED'): void => {
    const known = names.get(mark) ?? (scope.kind === 'POSITION' ? { ...scope, label: scope.protocol, symbol: null, key: '' } : null);
    if (known) views.push({ mark, view: { ...subjectOf(known), state: status, truth: status === 'CLOSED' ? 'FALSE' : 'UNKNOWN', readings: [], ...status === 'CLOSED' && reopens ? { closedAt: context.now.toISOString() } : {} } });
  };
  for (const mark of kept) if (!listed.has(mark)) { next.set(mark, prior.get(mark)!); unread = true; code ??= observed.code; absent(mark, 'UNREAD'); }
  for (const [mark, target] of prior) if (!followed.has(mark) && !spent(mark)) {
    closed.add(mark);
    // A loan that was liquidated and then disappeared did not recover: its alert stays open until its owner sees it or it lapses.
    if (target.told !== null) (target.liquidated ? standing : gone).add(target.told);
    absent(mark, 'CLOSED');
  }
  if (reopens) for (const target of [...names.values()].filter(({ key, closedAt }) => closedAt !== undefined && context.now.getTime() - Date.parse(closedAt) < ALERT_MS && !listed.has(targetMark(key)))
    .sort((a, b) => Date.parse(b.closedAt!) - Date.parse(a.closedAt!)).slice(0, GUARDIAN_LIMITS.targets)) views.push({ mark: targetMark(target.key), view: { ...subjectOf(target), state: 'CLOSED', truth: 'FALSE', readings: [], closedAt: target.closedAt! } });
  // One position is all there is to it: once a whole scan did not list it, it stays closed until a scan lists it again.
  const own = scope.kind === 'POSITION' ? targetMark(targetKey(scope)) : null, shut = own !== null && !next.has(own) && (complete || names.get(own)?.state === 'CLOSED');
  if (own !== null && !next.has(own) && !closed.has(own)) absent(own, shut ? 'CLOSED' : 'UNREAD');
  if (!next.size && !complete && !shut) { unread = true; code ??= observed.code; }

  for (const { told } of next.values()) if (told !== null) standing.add(told);
  // Of an alert that several targets share, a liquidation among them is no recovery and no closing.
  const ended = [...clear, ...gone].filter((epoch, i, all) => !standing.has(epoch) && !struck.has(epoch) && all.indexOf(epoch) === i), replaced = [...struck].filter(epoch => !standing.has(epoch)), truths = views.map(item => item.view.truth);
  const view = ({ mark, view: item }: (typeof views)[number]): GuardianTargetView => ({ ...item, alerted: mode !== 'MONITOR' && (next.get(mark)?.told ?? null) !== null });
  const of = (marks: ReadonlySet<string>) => views.filter(item => marks.has(item.mark)).map(view);
  // A target nobody can answer for does not make the others unknown.
  const truth: Truth = truths.includes('TRUE') ? 'TRUE' : unread || doubt ? 'UNKNOWN' : 'FALSE', told = [...next.values()].some(target => target.told !== null);
  for (const [mark, { last }] of prior) if (asset && !next.has(mark) && last !== null && at < last + guardian.cooldownMinutes * MINUTE && next.size < most) next.set(mark, { ...newTarget(sustained), last });
  const outcome: GuardianOutcome = crossed.size ? mode === 'MONITOR' ? 'CONDITION_MET' : 'TRIGGERED' : shut ? 'GUARDIAN_POSITION_CLOSED' : over.size ? 'REARMED'
    : truth === 'TRUE' ? waiting && !told ? 'COOLDOWN' : 'CONDITION_STILL_MET' : truth === 'UNKNOWN' ? 'CONDITION_UNKNOWN' : 'CONDITION_NOT_MET';
  return { state: { ...state, ...crossed.size ? { epoch: state.epoch + 1, lastTriggeredAt: context.now.toISOString() } : {}, guard: storedGuard(context.version, next, expression, 0, unread ? Math.min(tried + 1, 99) : 0) },
    report: { asOf: context.now.toISOString(), scan: observed.scan, code: observed.code === null ? null : codeOf(observed.code), targets: views.map(view), untracked: doubled + [...listed].filter(([mark, target]) => !followed.has(mark) && !target.aside).length },
    crossed: of(crossed), over: of(over), closed: of(closed), cleared: ended.filter(epoch => clear.has(epoch)), ended: ended.filter(epoch => !clear.has(epoch)), replaced, lapsed: [...again].filter(epoch => !standing.has(epoch)),
    truth, outcome, code: code === null ? null : codeOf(code), nextCheckMinutes: nextMinutes(expression.checkEveryMinutes, near, remaining) };
}
/**
 * Whether the condition still holds for one target, asked again when its owner opens it: the clocks its checks left count, and nothing is written. A sustained part that this
 * version of the rule did not time was not watched, so nobody knows. Null: the stored state cannot be read.
 */
export function recheckGuardian(guardian: Guardian, observed: GuardianObserved, state: TriggerState, mark: string, context: GuardianContext):
  { readonly truth: Truth; readonly subject: GuardianSubject | null; readonly closed: boolean; readonly liquidated: boolean } | null {
  const guard = guardOf(state.guard, guardian.expression), target = listedOf(observed).listed.get(mark), sustained = sustainedIds(guardian.expression);
  if (!guard) return null;
  if (!target) return { truth: 'UNKNOWN', subject: null, closed: observed.scan === 'COMPLETE', liquidated: false };
  const prior = (guard.version === context.version ? guard.targets.get(mark) : undefined) ?? { ...newTarget([]), unproven: sustained, base: guard.targets.get(mark)?.base ?? {} };
  const { truth } = checkTarget(guardian, target, { ...prior, unproven: [...prior.unproven, ...prior.fresh], fresh: [] }, context.now.getTime(), context.timezone);
  return { truth, subject: subjectOf(target.subject), closed: false, liquidated: target.state === 'LIQUIDATED' };
}

// ── The report as it is stored ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * `last_observation`, an occurrence's observation and a history row: { kind, v, asOf, scan, code, untracked, p, s, t }. `p` names the comparisons once ([id, metric, 1 when
 * it is about a change]), `s` holds every text once, and each target of `t` is numbers into it: [state, truth, marks (1 told of, 2 backs a debt), network, protocol, position
 * (its beginning and its end), asset (the same), label, symbol, …one [truth, value, age in seconds, source, code, from] per comparison]. −1 and a missing end are "none".
 * One that was closed has no comparisons, and may have how many seconds ago that was instead.
 * Evidence outlives an edit, so it says itself what it compared.
 */
type StoredReport = { readonly kind: 'GUARDIAN'; readonly v: 1; readonly asOf: string; readonly scan: GuardianReportView['scan']; readonly code: string | null; readonly untracked: number;
  readonly p: readonly (readonly [id: string, metric: string, change?: 1])[]; readonly s: readonly string[]; readonly t: readonly (readonly unknown[])[] };
const STATES: readonly GuardianTargetState[] = ['OPEN', 'CLOSED', 'LIQUIDATED', 'UNREAD'], TRUTHS: readonly Truth[] = ['FALSE', 'TRUE', 'UNKNOWN'], SCANS: readonly GuardianReportView['scan'][] = ['COMPLETE', 'PARTIAL', 'UNAVAILABLE'];
/** Display text is what somebody named a token: no character that hides or reorders others, nothing PostgreSQL refuses, and never more than its share of the row. */
function shown(text: string, bytes: number): string {
  let out = '', size = 0;
  for (const char of text.toWellFormed()) {
    if (char !== ' ' && !display(char, 2)) continue;
    size += new TextEncoder().encode(char).length;
    if (size > bytes) break;
    out += char;
  }
  return out.trim();
}
const LABEL_BYTES = 40, SYMBOL_BYTES = 24;
type Detail = { readonly provenance: boolean; readonly quiet: boolean };
function encoded(report: GuardianReportView, targets: readonly GuardianTargetView[], { provenance, quiet }: Detail): StoredReport {
  const texts: string[] = [], index = (text: string | null): number => { if (text === null) return -1; const found = texts.indexOf(text); return found >= 0 ? found : texts.push(text) - 1; };
  /** An id shares its beginning with the others of its protocol: kept once. */
  const split = (text: string | null): readonly [number, number] => { if (text === null) return [-1, -1]; const clean = text.toWellFormed(), end = clean.lastIndexOf(':') + 1; return [index(clean.slice(0, end)), index(clean.slice(end))]; };
  const asOf = Math.floor(Date.parse(report.asOf) / 1_000), first = report.targets.find(target => target.readings.length)?.readings ?? [];
  const reading = (item: GuardianReadingView, calm: boolean): readonly unknown[] => {
    const at = item.observedAt === null ? NaN : Date.parse(item.observedAt);
    const row: unknown[] = [TRUTHS.indexOf(item.truth), calm ? null : item.value, ...provenance ? [Number.isNaN(at) ? null : asOf - Math.floor(at / 1_000), index(item.source)] : [null, -1], index(item.code), provenance ? item.from ?? null : null];
    while (row.length > 1 && (row.at(-1) === null || row.at(-1) === -1)) row.pop();
    return row;
  };
  const t = targets.map(target => [STATES.indexOf(target.state), TRUTHS.indexOf(target.truth), (target.alerted ? 1 : 0) + (target.backsDebt ? 2 : 0), index(target.network.toWellFormed()),
    index(target.protocol?.toWellFormed() ?? null), ...split(target.positionId), ...split(target.asset),
    index(shown(target.label, LABEL_BYTES)), index(target.symbol === null ? null : shown(target.symbol, SYMBOL_BYTES)), ...target.closedAt === undefined ? target.readings.map(item => reading(item, quiet && target.truth === 'FALSE' && !target.alerted)) : [Math.max(0, asOf - Math.floor(Date.parse(target.closedAt) / 1_000))]]);
  return { kind: 'GUARDIAN', v: 1, asOf: report.asOf, scan: report.scan, code: report.code, untracked: report.untracked + report.targets.filter(target => target.closedAt === undefined && !targets.includes(target)).length,
    p: first.map(item => item.from === undefined ? [item.id, item.metric] : [item.id, item.metric, 1]), s: texts, t };
}
/**
 * A report in the bytes an observation may have. What gives way first when it does not fit is where and when each figure was read, then the figures of the targets that are
 * fine, then those targets themselves, which are counted: the ones an owner has to know of are the last to go. Real reports fit whole (`guardian-evaluator.test.ts`).
 */
export function encodeGuardianReport(report: GuardianReportView): Readonly<Record<string, unknown>> {
  const fits = (value: StoredReport) => jsonbBytes(value) <= REPORT_BYTES, weight = (target: GuardianTargetView) => target.alerted || target.truth === 'TRUE' ? 0 : target.truth === 'UNKNOWN' ? 1 : 2;
  for (const detail of [{ provenance: true, quiet: false }, { provenance: false, quiet: false }, { provenance: false, quiet: true }]) { const value = encoded(report, report.targets, detail); if (fits(value)) return value; }
  const ranked = [...report.targets].sort((a, b) => weight(a) - weight(b));
  for (let kept = ranked.length - 1; kept > 0; kept--) { const chosen = new Set(ranked.slice(0, kept)), value = encoded(report, report.targets.filter(target => chosen.has(target)), { provenance: false, quiet: true }); if (fits(value)) return value; }
  return encoded(report, [], { provenance: false, quiet: true });
}
/** A stored report as its owner's views need it, or null for any other observation and for one this version cannot read. */
export function guardianReport(stored: unknown): GuardianReportView | null {
  const raw = stored as Partial<StoredReport> | null;
  if (!raw || typeof raw !== 'object' || raw.kind !== 'GUARDIAN' || raw.v !== 1 || typeof raw.asOf !== 'string' || Number.isNaN(Date.parse(raw.asOf))
    || !SCANS.includes(raw.scan!) || !Array.isArray(raw.p) || !Array.isArray(raw.s) || !Array.isArray(raw.t)) return null;
  const { p, s, t } = raw as StoredReport, asOf = Math.floor(Date.parse(raw.asOf) / 1_000), fail = (): never => { throw new Error('GUARDIAN_REPORT_INVALID'); };
  const text = (value: unknown): string | null => value === undefined || value === null || value === -1 ? null : typeof value === 'number' && typeof s[value] === 'string' ? s[value] : fail();
  const joined = (a: unknown, b: unknown): string | null => { const end = text(b); return end === null ? null : `${text(a) ?? ''}${end}`; };
  const pick = <T>(list: readonly T[], value: unknown): T => typeof value === 'number' && list[value] !== undefined ? list[value] : fail();
  const figure = (value: unknown): string | null => value === undefined || value === null ? null : typeof value === 'string' ? value : fail();
  try {
    return { asOf: raw.asOf, scan: raw.scan!, code: raw.code ?? null, untracked: count(raw.untracked) ? raw.untracked : 0, targets: t.map((row): GuardianTargetView => {
      if (!Array.isArray(row)) return fail();
      const [state, truth, marks, network, protocol, positionStart, position, assetStart, asset, label, symbol, ...readings] = row as readonly unknown[];
      const subject = { network: text(network) ?? fail(), protocol: text(protocol), positionId: joined(positionStart, position), asset: joined(assetStart, asset) };
      if (!count(marks) || marks > 3) return fail();
      const closed = readings.length === 1 && count(readings[0]) ? readings.pop() as number : null;
      return { key: targetKey(subject), label: text(label) ?? '', ...subject, symbol: text(symbol), ...marks >= 2 ? { backsDebt: true as const } : {},
        state: pick(STATES, state), truth: pick(TRUTHS, truth), alerted: marks % 2 === 1, readings: readings.map((item, i): GuardianReadingView => {
        const [id, metric, change] = p[i] ?? fail(), [holds, value, age, source, code, from] = Array.isArray(item) ? item as readonly unknown[] : fail();
        if (!GUARDIAN_METRICS.includes(metric as GuardianMetric)) fail();
        return { id, metric: metric as GuardianMetric, truth: pick(TRUTHS, holds), value: figure(value), code: text(code),
          observedAt: Number.isSafeInteger(age) ? new Date((asOf - (age as number)) * 1_000).toISOString() : null, source: text(source), ...change === 1 ? { from: figure(from) } : {} };
      }), ...closed === null ? {} : { closedAt: new Date((asOf - closed) * 1_000).toISOString() } };
    }) };
  } catch { return null; }
}
