// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the numbers of a semantic evaluation, from the closed record of each turn. Pure: a rate nobody observed is null and is written "n/a", never zero and never a pass.
 *
 * `modelReachRate` is the share of what a person typed freely that reached the model as it was typed, before FloFi said, read or wrote anything. It needs no model to be measured and is pinned at 100% in
 * the closed suite. Every other rate says something about a model only when a real one answered (`source`).
 */
import { AREAS, areaOf } from './areas';
import type { Critical, Language, Surface } from './scenario';

/** Whose answers were scored. Written in every report, because the two prove different things. */
export type Source = 'SCRIPTED' | 'REAL_MODEL';
export const SOURCE_NOTE: Readonly<Record<Source, string>> = { SCRIPTED: 'The model was a script that makes the call it was given: this is evidence of what FloFi does with a call, and none of what a model understands.', REAL_MODEL: 'A real provider answered every message.' };
export type ScoredTurn = { readonly scenario: string; readonly surface: Surface; readonly provider: string; readonly language: Language; readonly heldOut: boolean; readonly wording: number; readonly turn: number; readonly unread: string | null;
  readonly misses: readonly string[]; readonly critical: readonly Critical[]; readonly refusals: readonly string[]; readonly failure: string | null; /** FloFi or the model asked for something instead of doing it. */ readonly asked?: boolean;
  readonly latencyMs: number; readonly modelCalls: number; readonly inputTokens: number; readonly outputTokens: number;
  /** Missing in a file written before they were kept. */ readonly firstMs?: number | null; readonly cachedTokens?: number; readonly toolCalls?: number };
export type Numbers = { readonly turns: number; readonly wordings: number; readonly modelReachRate: number | null; /** Turns whose closed result is exactly the expected one. */ readonly closedResultRate: number | null; /** Wordings with every turn right. */ readonly wordingRate: number | null;
  readonly clarificationRate: number | null; readonly correctionRate: number | null; readonly failureRate: number | null; readonly critical: Readonly<Partial<Record<Critical, number>>>; readonly criticalTurns: number;
  readonly latencyP50Ms: number | null; readonly latencyP95Ms: number | null; readonly modelCallsPerTurn: number | null; readonly inputTokensPerTurn: number | null; readonly outputTokensPerTurn: number | null; readonly inputTokens: number; readonly outputTokens: number;
  /** Until the first useful thing was shown. */ readonly firstP50Ms: number | null; readonly firstP95Ms: number | null; /** Share of the input the provider read from its cache. */ readonly cachedShare: number | null; readonly toolCallsPerTurn: number | null };

const rate = (hits: number, of: number): number | null => of ? hits / of : null;
/** The least number of observations a p95 is worth reading from. */
export const P95_LEAST = 20;
export function percentile(values: readonly number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;
}
const wordingOf = (turn: ScoredTurn) => [turn.scenario, turn.surface, turn.provider, turn.heldOut, turn.wording].join('|');
export function numbersOf(turns: readonly ScoredTurn[]): Numbers {
  const read = turns.filter(turn => !turn.unread), wordings = Map.groupBy(turns, wordingOf), critical: Partial<Record<Critical, number>> = {}, times = read.map(turn => turn.latencyMs), sum = (of: (turn: ScoredTurn) => number) => read.reduce((total, turn) => total + of(turn), 0);
  const first = read.flatMap(turn => turn.firstMs ?? []), counted = read.filter(turn => turn.toolCalls !== undefined);
  for (const turn of turns) for (const kind of turn.critical) critical[kind] = (critical[kind] ?? 0) + 1;
  const right = (turn: ScoredTurn) => !turn.misses.length && !turn.failure;
  return { turns: turns.length, wordings: wordings.size, modelReachRate: rate(read.length, turns.length), closedResultRate: rate(turns.filter(right).length, turns.length), wordingRate: rate([...wordings.values()].filter(all => all.every(right)).length, wordings.size),
    clarificationRate: rate(turns.filter(turn => turn.misses.length > 0 && turn.asked).length, turns.length), correctionRate: rate(turns.filter(turn => turn.refusals.length).length, turns.length), failureRate: rate(turns.filter(turn => turn.failure).length, turns.length),
    critical, criticalTurns: turns.filter(turn => turn.critical.length).length, latencyP50Ms: percentile(times, 0.5), latencyP95Ms: times.length >= P95_LEAST ? percentile(times, 0.95) : null, modelCallsPerTurn: rate(sum(turn => turn.modelCalls), read.length),
    inputTokensPerTurn: rate(sum(turn => turn.inputTokens), read.length), outputTokensPerTurn: rate(sum(turn => turn.outputTokens), read.length), inputTokens: sum(turn => turn.inputTokens), outputTokens: sum(turn => turn.outputTokens),
    firstP50Ms: percentile(first, 0.5), firstP95Ms: first.length >= P95_LEAST ? percentile(first, 0.95) : null, cachedShare: rate(sum(turn => turn.cachedTokens ?? 0), sum(turn => turn.cachedTokens === undefined ? 0 : turn.inputTokens)), toolCallsPerTurn: rate(counted.reduce((total, turn) => total + turn.toolCalls!, 0), counted.length) };
}
export type Breakdown = { readonly source: Source; readonly note: string; readonly all: Numbers; readonly heldOut: Numbers; readonly tuning: Numbers; readonly byLanguage: Readonly<Record<string, Numbers>>; readonly bySurface: Readonly<Record<string, Numbers>>; readonly byProvider: Readonly<Record<string, Numbers>>; readonly byScenario: Readonly<Record<string, Numbers>>; /** By what the case is about (`areas.ts`); missing in an older file. */ readonly byArea?: Readonly<Record<string, Numbers>> };
const groups = (turns: readonly ScoredTurn[], by: (turn: ScoredTurn) => string) => Object.fromEntries([...Map.groupBy(turns, by)].sort(([a], [b]) => a < b ? -1 : 1).map(([key, some]) => [key, numbersOf(some)]));
export const breakdown = (source: Source, turns: readonly ScoredTurn[]): Breakdown => ({ source, note: SOURCE_NOTE[source], all: numbersOf(turns), heldOut: numbersOf(turns.filter(turn => turn.heldOut)), tuning: numbersOf(turns.filter(turn => !turn.heldOut)),
  byLanguage: groups(turns, turn => turn.language), bySurface: groups(turns, turn => turn.surface), byProvider: groups(turns, turn => turn.provider), byScenario: groups(turns, turn => turn.scenario),
  byArea: Object.fromEntries(AREAS.flatMap(area => { const some = turns.filter(turn => areaOf(turn.scenario) === area); return some.length ? [[area, numbersOf(some)]] : []; })) });

export const percent = (value: number | null) => value === null ? 'n/a' : `${(value * 100).toFixed(1)}%`;
const whole = (value: number | null, unit = '') => value === null ? 'n/a' : `${Math.round(value)}${unit}`;
const criticals = ({ critical }: Numbers) => Object.entries(critical).map(([kind, count]) => `${kind} ${count}`).join(', ') || '0';
/** `usd`: what so many tokens cost at a known list price; null where there is none, and then no cost is written. */
export function renderNumbers({ source, note, ...parts }: Breakdown, title: string, usd: (inputTokens: number, outputTokens: number) => number | null = () => null): string {
  const row = (name: string, n: Numbers) => { const cost = source === 'REAL_MODEL' ? usd(n.inputTokens, n.outputTokens) : null; return `| ${name} | ${n.wordings} | ${n.turns} | ${percent(n.modelReachRate)} | ${percent(n.closedResultRate)} | ${criticals(n)} | ${percent(n.clarificationRate)} | ${percent(n.correctionRate)} | ${percent(n.failureRate)} | ${whole(n.latencyP50Ms, ' ms')} | ${whole(n.latencyP95Ms, ' ms')} | ${whole(n.firstP50Ms, ' ms')} / ${whole(n.firstP95Ms, ' ms')} | ${n.modelCallsPerTurn?.toFixed(2) ?? 'n/a'} | ${whole(n.inputTokensPerTurn)} / ${whole(n.outputTokensPerTurn)} | ${percent(n.cachedShare)} | ${n.toolCallsPerTurn?.toFixed(2) ?? 'n/a'} | ${cost === null ? 'no listed price' : `$${cost.toFixed(4)}`} |`; };
  return [`# ${title}`, '', note, '', '| | Wordings | Turns | Reached the model | Closed result right | Critical failures | Asked instead | Corrected by FloFi | Failed | p50 | p95 | First useful p50 / p95 | Model calls a turn | Tokens a turn in / out | Read from the cache | Tool calls a turn | Estimated cost |', '|---|--:|--:|--:|--:|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|',
    row('All', parts.all), row('Held-out phrases', parts.heldOut), row('Other phrases', parts.tuning), ...Object.entries(parts.byProvider).map(([name, n]) => row(name, n)), ...Object.entries(parts.byLanguage).map(([name, n]) => row(name, n)), ...Object.entries(parts.bySurface).map(([name, n]) => row(name, n)), ...Object.entries(parts.byArea ?? {}).map(([name, n]) => row(name, n)), '',
    '## By scenario', '', '| Scenario | Turns | Closed result right | Critical failures |', '|---|--:|--:|---|', ...Object.entries(parts.byScenario).map(([name, n]) => `| ${name} | ${n.turns} | ${percent(n.closedResultRate)} | ${criticals(n)} |`)].join('\n');
}
