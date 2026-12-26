// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P03, P06): the allocations a person speaks of in a conversation, in closed fields. The model says what they said; FloFi keeps each allocation by a number, changes one weight and
 * leaves the others as they were, and asks when the weights do not add up. The same number is what is tested on past prices, compared with the wallets, prepared and watched.
 *
 *   readPortfolioCall     the arguments of the backtest tool as a closed call, or the first thing wrong with them (the same refusals as `automation-rules.ts`)
 *   allocationOf          one allocation of a call, whole: weights that add up to exactly 100%. What is missing goes back as a question; nothing is normalized, spread or rounded in silence
 *   portfolioTestOf       capital, period, day of the month and clock of a test, over the ones of the last test. What nobody said and FloFi fills in is named in `assumed` and shown
 *   portfolioMemoryOf     the allocations of a conversation, read again wherever they come from: a stored message, a request of the page
 *
 * Pure: no I/O. The arithmetic is of hundredths of a percent, whole numbers.
 */
import { ALLOCATION_ASSETS_MAX, countedTwice, sameAllocation, targetAllocationOf, targetAssetKey, WHOLE_BPS, type TargetAllocation, type TargetAsset, type TargetWeight } from '../automations/allocation.ts';
import { AMOUNT_SCALE, formatScaled, parseScaled } from '../automations/decimal.ts';
import { addDays, dateKey, dateOf, localDay, localToInstant, validTime } from '../automations/schedule.ts';
import { CALL_FIELDS, refusalOf, type CallRefusal, type RuleNetwork } from './automation-rules.ts';
import { digitsIn, quotesShare, quotes, wroteIt } from './guardian-spec.ts';
import { listedZone } from './listed-zone.ts';

/** HOLD: bought once and kept. MONTHLY: brought back to the target once a month. */
export const REBALANCE_MODES = ['HOLD', 'MONTHLY'] as const;
export type RebalanceMode = (typeof REBALANCE_MODES)[number];
export type KeptAllocation = { /** The number FloFi shows it by. */ readonly id: number; readonly target: TargetAllocation };
export type PortfolioAssumed = 'CAPITAL' | 'MONTH_DAY' | 'TIME' | 'TIMEZONE';
/** What every column of a comparison shares, so that only the allocation and the rebalancing differ. */
export type PortfolioTest = { readonly capital: string; /** Local dates of the time zone, both included. */ readonly start: string; readonly end: string; readonly modes: readonly RebalanceMode[]; readonly monthDay: number; readonly time: string; readonly timezone: string; readonly assumed?: readonly PortfolioAssumed[] };
/** The allocations of a conversation, oldest first. `shown`: the ones the last answer was about. */
export type PortfolioMemory = { readonly allocations: readonly KeptAllocation[]; readonly shown: readonly number[]; readonly test?: PortfolioTest };
export const PORTFOLIO_LIMITS = Object.freeze({ kept: 6, /** Allocations of one call, and columns of one comparison. */ allocations: 3, columns: 4, days: 731, /** The shortest period: a day has one price, and a purchase and its value need two. */ least: 7, /** Dollars a test starts from when nobody named an amount: a base to read percentages on, and said to be one. */ capital: '1000', capitalMax: '1000000000', time: '09:00' });

const { refuse, absent, record, list, text, one, network, positive, whole, clock, zone } = CALL_FIELDS;
type Raw = Parameters<typeof text>[0];
const percentText = (bps: number): string => formatScaled(BigInt(bps), 2);
/** A weight as people write it: "50", "33.34", with a "%" or without. Zero takes an asset out of an allocation that is changed. */
function weightOf(raw: Raw, field: string): number {
  const said = text(raw, 'percent', field, 12)?.replace(/\s*%$/, '') ?? absent(`${field}.percent`, 'which percentage'), bps = parseScaled(said, 2);
  return bps !== null && bps <= BigInt(WHOLE_BPS) ? Number(bps) : refuse('VALUE_INVALID', `${field}.percent`, 'a percentage from 0 to 100 with at most 2 decimals, written with a point');
}
export type WeightSaid = { readonly asset: string; readonly network: RuleNetwork | null; readonly bps: number };
export type AllocationSaid = { /** The allocation it starts from. */ readonly from: number | null; readonly weights: readonly WeightSaid[]; /** The person said the assets they did not name keep their proportion. */ readonly others: 'PROPORTIONAL' | null; /** Their exact words for what they did not write in digits. */ readonly said: string | null };
/** What the person wrote in this conversation: a percentage in digits, their exact words for one, or another number. A model has no percentage of its own to bring. */
export type Wrote = { readonly percent: (bps: number) => boolean; readonly words: (text: string, bps: number) => boolean; readonly number: (value: string) => boolean };
/** `texts`: the person's own messages. */
export function wroteIn(texts: readonly string[]): Wrote {
  const figures = new Set(texts.flatMap(digitsIn).flatMap(figure => parseScaled(figure, 2)?.toString() ?? []));
  // Words FloFi reads whole and that say another number or none ("BTC and ETH") are of no percentage. The whole of something needs none: "everything in ETH".
  return { percent: bps => figures.has(String(bps)), words: (text, bps) => bps === WHOLE_BPS ? quotes(texts, text) : quotesShare(texts, text, percentText(bps)), number: value => wroteIt(texts, value) };
}
/** An allocation as a call names it, or null when it names none. */
export function allocationSaidOf(value: unknown, field: string): AllocationSaid {
  const raw = record(value, field, ['from', 'assets', 'others', 'said']), from = whole(raw, 'from', field, 1, 99);
  const weights = list(raw, 'assets', field, ALLOCATION_ASSETS_MAX).map((item, i): WeightSaid => { const at = `${field}.assets[${i}]`, own = record(item, at, ['asset', 'network', 'percent']); return { asset: text(own, 'asset', at, 80) ?? absent(`${at}.asset`, 'which asset'), network: network(own, at), bps: weightOf(own, at) }; });
  const others = one(raw, 'others', field, ['PROPORTIONAL'] as const);
  if (from === null && !weights.length) return refuse('VALUE_MISSING', `${field}.assets`, 'The user has not said which assets and percentages. Ask them; never choose an allocation yourself');
  if (others && (from === null || !weights.length)) return refuse('ARGUMENTS_INVALID', `${field}.others`, 'only of a change: `from` and the weights that change');
  return { from: from === null ? null : Number(from), weights, others, said: text(raw, 'said', field, 120) };
}
export type PortfolioCall = { readonly allocations: readonly AllocationSaid[]; readonly modes: readonly RebalanceMode[]; readonly capital: string | null; readonly days: number | null; readonly start: string | null; readonly end: string | null; readonly monthDay: number | null; readonly time: string | null; readonly timezone: string | null };
function day(raw: Raw, key: string): string | null { const said = text(raw, key, 'arguments', 10); return said === null || dateOf(said) ? said : refuse('VALUE_INVALID', `arguments.${key}`, 'a calendar date, written YYYY-MM-DD'); }
export function readPortfolioCall(value: unknown): { readonly ok: true; readonly call: PortfolioCall } | CallRefusal {
  try {
    const raw = record(value, 'arguments', ['allocations', 'rebalance', 'capital', 'days', 'start', 'end', 'monthDay', 'time', 'timezone']), days = whole(raw, 'days', 'arguments', PORTFOLIO_LIMITS.least, PORTFOLIO_LIMITS.days), start = day(raw, 'start'), end = day(raw, 'end'), monthDay = whole(raw, 'monthDay', 'arguments', 1, 31), capital = positive(raw, 'capital', 'arguments');
    if (days && start) refuse('ARGUMENTS_INVALID', 'arguments.days', 'give days (counted back from the end) or start, not both');
    if (start && end && start >= end) refuse('VALUE_INVALID', 'arguments.end', 'it ends before it starts');
    if (capital !== null && !capitalOk(capital)) refuse('VALUE_INVALID', 'arguments.capital', `US dollars up to ${PORTFOLIO_LIMITS.capitalMax} with at most 2 decimals`);
    return { ok: true, call: { allocations: list(raw, 'allocations', 'arguments', PORTFOLIO_LIMITS.allocations).map((item, i) => allocationSaidOf(item, `allocations[${i}]`)), modes: [...new Set(list(raw, 'rebalance', 'arguments', REBALANCE_MODES.length).map((item, i) => one({ mode: item }, 'mode', `rebalance[${i}]`, REBALANCE_MODES) ?? refuse('ARGUMENTS_INVALID', `rebalance[${i}]`, `one of ${REBALANCE_MODES.join(', ')}`)))],
      capital, days: days ? Number(days) : null, start, end, monthDay: monthDay ? Number(monthDay) : null, time: clock(raw, 'time', 'arguments'), timezone: zone(raw, 'arguments') } };
  } catch (cause) { return refusalOf(cause) ?? { ok: false, code: 'ARGUMENTS_INVALID', field: 'arguments', detail: 'not readable' }; }
}
const capitalOk = (capital: string): boolean => { const units = parseScaled(capital, 2); return units !== null && units > 0n && units <= parseScaled(PORTFOLIO_LIMITS.capitalMax, 2)!; };

// ── One allocation, whole ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The name an asset of a target goes by in a refusal and in a model's note. */
export const targetSymbol = ({ coin, token }: TargetAsset): string => coin ?? token.symbol ?? token.mint;
/** `total` split in the proportion of `parts`, in whole hundredths that add up to it: what a division leaves goes to the largest remainders, the first of two equal ones first. */
function inProportion(parts: readonly number[], total: number): readonly number[] {
  const sum = parts.reduce((all, part) => all + part, 0), cut = parts.map(part => Math.floor(part * total / sum)), rest = parts.map((part, at) => ({ at, left: part * total % sum })).sort((a, b) => b.left - a.left || a.at - b.at);
  for (const { at } of rest.slice(0, total - cut.reduce((all, part) => all + part, 0))) cut[at]! += 1;
  return cut;
}
/**
 * The allocation a call names: a new one, one the conversation has, or one of those with some weights changed. `resolve`: the asset behind a name, by its one identity. Throws what is missing or does not add up as a
 * refusal (`refusalOf`): the difference to 100% is the person's to place, and so is every percentage of it (`wrote`).
 */
export function allocationOf({ from, weights, others, said: quote }: AllocationSaid, memory: PortfolioMemory | null | undefined, resolve: (asset: string, network: RuleNetwork | null, field: string) => TargetAsset, wrote: Wrote, field: string): TargetAllocation {
  const known = memory?.allocations ?? [], base = from === null ? null : known.find(item => item.id === from) ?? refuse('ALLOCATION_UNKNOWN', `${field}.from`, known.length ? `FloFi has the allocations ${known.map(item => item.id).join(', ')}. Ask the user which one` : 'no allocation was named in this conversation yet: send its assets and percentages');
  const said = weights.map(({ asset, network: on, bps }, i): TargetWeight => ({ ...resolve(asset, on, `${field}.assets[${i}].asset`), bps }));
  if (new Set(said.map(targetAssetKey)).size !== said.length) return refuse('ARGUMENTS_INVALID', `${field}.assets`, 'the same asset twice: send each once');
  const before = new Map((base?.target ?? []).map(item => [targetAssetKey(item), item.bps])), own = said.find(item => item.bps > 0 && before.get(targetAssetKey(item)) !== item.bps && !wrote.percent(item.bps) && !(quote && wrote.words(quote, item.bps)));
  if (own) return refuse('VALUE_MISSING', `${field}.assets`, `the user did not write ${percentText(own.bps)}% for ${targetSymbol(own)}. Send their exact words for it in said ("half", "the rest"), or ask them: never choose a percentage`);
  const named = new Map(said.map(item => [targetAssetKey(item), item])), kept = (base?.target ?? []).filter(item => !named.has(targetAssetKey(item))), set = said.reduce((sum, item) => sum + item.bps, 0);
  if (others && (!kept.length || set >= WHOLE_BPS)) return refuse('ARGUMENTS_INVALID', `${field}.others`, 'nothing is left for the other assets: send every weight');
  const spread = others ? inProportion(kept.map(item => item.bps), WHOLE_BPS - set) : null, rest = kept.map((item, i): TargetWeight => spread ? { ...item, bps: spread[i]! } : item);
  // In the order they were in, and what is new after it.
  const order = (base?.target ?? []).map(targetAssetKey), at = (item: TargetWeight) => { const place = order.indexOf(targetAssetKey(item)); return place < 0 ? order.length : place; };
  const all = [...rest, ...said].filter(item => item.bps > 0).map((item, i) => ({ item, i })).sort((a, b) => at(a.item) - at(b.item) || a.i - b.i).map(({ item }) => item), sum = all.reduce((total, item) => total + item.bps, 0);
  const twice = countedTwice(all);
  if (twice) return refuse('ARGUMENTS_INVALID', `${field}.assets`, `${targetSymbol({ token: twice.token })} is counted as ${twice.coin} already: one of the two, with the whole percentage. Ask the user which`);
  if (sum !== WHOLE_BPS) {
    const added = all.map(item => `${targetSymbol(item)} ${percentText(item.bps)}%`).join(' + '), gap = WHOLE_BPS - sum;
    return refuse('ALLOCATION_NOT_100', `${field}.assets`, `${added || 'nothing'} adds up to ${percentText(sum)}%, not 100%. ${gap > 0 ? `Ask the user where the other ${percentText(gap)}% goes` : `Ask the user what gives up ${percentText(-gap)}%`}${base ? ', or whether the other assets keep their proportion (others: PROPORTIONAL)' : ''}. Never choose it yourself`);
  }
  return targetAllocationOf(all) ?? refuse('VALUE_INVALID', `${field}.assets`, `at most ${ALLOCATION_ASSETS_MAX} assets`);
}

// ── What a test shares ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** `timezone`: the clock of the person's device, or the one a surface counts in where it knows none. */
export function portfolioTestOf(call: Pick<PortfolioCall, 'modes' | 'capital' | 'days' | 'start' | 'end' | 'monthDay' | 'time' | 'timezone'>, last: PortfolioTest | undefined, { timezone: device, now }: { readonly timezone: string; readonly now: number }): PortfolioTest {
  const timezone = call.timezone ?? last?.timezone ?? device, today = localDay(now, timezone), end = call.end ?? (last && !call.days && last.end < today ? last.end : today), modes = call.modes.length ? call.modes : last?.modes ?? ['HOLD' as const];
  const start = call.days ? dateKey(addDays(dateOf(end)!, -call.days)) : call.start ?? last?.start ?? absent('arguments.days', 'over which period in the past'), time = call.time ?? last?.time ?? PORTFOLIO_LIMITS.time;
  if (end > today) refuse('VALUE_INVALID', 'arguments.end', 'a backtest ends today at the latest: nothing here says what a price will be');
  if (start >= end) refuse('VALUE_INVALID', 'arguments.start', 'it starts after it ends');
  if (dateKey(addDays(dateOf(start)!, PORTFOLIO_LIMITS.least)) > end) refuse('VALUE_INVALID', `arguments.${call.start ? 'start' : 'end'}`, `a period of at least ${PORTFOLIO_LIMITS.least} days`);
  if (dateKey(addDays(dateOf(start)!, PORTFOLIO_LIMITS.days)) < end) refuse('VALUE_INVALID', `arguments.${call.start ? 'start' : 'days'}`, `a period of at most ${PORTFOLIO_LIMITS.days} days`);
  const kept = (part: PortfolioAssumed, stated: unknown) => stated === null && (last ? last.assumed?.includes(part) === true : true);
  // The day of the month nobody named is the one the test starts on, so another period counts from its own first day.
  const ownDay = kept('MONTH_DAY', call.monthDay), monthDay = call.monthDay ?? (ownDay ? dateOf(start)!.day : last!.monthDay);
  const assumed = ([['CAPITAL', call.capital], ['MONTH_DAY', call.monthDay], ['TIME', call.time], ['TIMEZONE', call.timezone]] as const).flatMap(([part, stated]) => kept(part, stated) ? [part] : []);
  return { capital: call.capital ?? last?.capital ?? PORTFOLIO_LIMITS.capital, start, end, modes: REBALANCE_MODES.filter(mode => modes.includes(mode)), monthDay, time, timezone, ...assumed.length ? { assumed } : {} };
}
/** When the portfolio of a test is bought: its first local date at its time. */
export const boughtAt = ({ start, time, timezone }: Pick<PortfolioTest, 'start' | 'time' | 'timezone'>): number => localToInstant(dateOf(start)!, Number(time.slice(0, 2)), Number(time.slice(3)), listedZone(timezone) ?? timezone);

// ── The allocations of a conversation ────────────────────────────────────────────────────────────────────────────────────────────────────
/** `next` beside the ones there are, each with its number: the one it has when it is there already, else the next one. The one nobody spoke of for longest goes first when there are too many. */
export function withAllocations(memory: PortfolioMemory | null | undefined, next: readonly TargetAllocation[], test?: PortfolioTest): { readonly memory: PortfolioMemory; readonly kept: readonly KeptAllocation[] } {
  let allocations = [...memory?.allocations ?? []];
  const kept = next.map((target): KeptAllocation => {
    const found = allocations.find(item => sameAllocation(item.target, target)), item = found ?? { id: Math.max(0, ...allocations.map(({ id }) => id)) % 99 + 1, target };
    allocations = [...allocations.filter(({ id }) => id !== item.id), item].slice(-PORTFOLIO_LIMITS.kept);
    return item;
  });
  const shown = kept.length ? [...new Set(kept.map(({ id }) => id))] : memory?.shown ?? [], held = test ?? memory?.test;
  return { memory: { allocations, shown, ...held ? { test: held } : {} }, kept };
}
const plain = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const ASSUMED: readonly PortfolioAssumed[] = ['CAPITAL', 'MONTH_DAY', 'TIME', 'TIMEZONE'];
function testOf(value: unknown): PortfolioTest | null {
  if (!plain(value)) return null;
  const { capital, start, end, modes, monthDay, time, timezone, assumed } = value;
  if (typeof capital !== 'string' || !capitalOk(capital) || typeof start !== 'string' || typeof end !== 'string' || !dateOf(start) || !dateOf(end) || start >= end || dateKey(addDays(dateOf(start)!, PORTFOLIO_LIMITS.days)) < end || !validTime(time) || typeof timezone !== 'string' || timezone.length > 64 || !listedZone(timezone)
    || !Number.isInteger(monthDay) || (monthDay as number) < 1 || (monthDay as number) > 31 || !Array.isArray(modes) || !modes.length || !modes.every(mode => (REBALANCE_MODES as readonly unknown[]).includes(mode))) return null;
  const filled = Array.isArray(assumed) ? ASSUMED.filter(part => assumed.includes(part)) : [];
  return { capital, start, end, modes: REBALANCE_MODES.filter(mode => modes.includes(mode)), monthDay: monthDay as number, time, timezone, ...filled.length ? { assumed: filled } : {} };
}
/** The memory a message or a request holds, each allocation read whole again. Null: there is none, or one of them does not read as itself, and then no number can be trusted to mean what was shown. */
export function portfolioMemoryOf(value: unknown): PortfolioMemory | null {
  if (!plain(value) || !Array.isArray(value.allocations) || !value.allocations.length || value.allocations.length > PORTFOLIO_LIMITS.kept || !Array.isArray(value.shown)) return null;
  const allocations = value.allocations.map((item: unknown): KeptAllocation | null => { const target = plain(item) && Number.isInteger(item.id) && (item.id as number) >= 1 && (item.id as number) <= 99 ? targetAllocationOf(item.target) : null; return target && { id: (item as { id: number }).id, target }; });
  if (!allocations.every(item => item !== null) || new Set(allocations.map(({ id }) => id)).size !== allocations.length || !value.shown.every(id => allocations.some(item => item.id === id)) || value.shown.length > PORTFOLIO_LIMITS.kept) return null;
  const test = value.test === undefined ? undefined : testOf(value.test);
  return test === null ? null : { allocations, shown: [...new Set(value.shown as number[])], ...test ? { test } : {} };
}
/** An allocation in the fields a model takes and gives. */
export const allocationView = ({ id, target }: KeptAllocation): Record<string, unknown> => ({ allocation: id, assets: target.map(item => ({ asset: targetSymbol(item), ...item.token ? { network: item.token.network, address: item.token.mint } : {}, percent: percentText(item.bps) })) });
/** Dollars of a test as an integer at the scale of its sums. */
export const capitalUnits = ({ capital }: Pick<PortfolioTest, 'capital'>): bigint => parseScaled(capital, AMOUNT_SCALE)!;
