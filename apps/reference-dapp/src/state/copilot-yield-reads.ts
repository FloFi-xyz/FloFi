// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B03): the yield reads a chat makes when FloFi asks for one (`CopilotReply.yieldRead`): public market data, from this browser's own server
 * (`/api/yields`). Nothing is kept: each answer serves the message it was read for. A read that fails, does not answer in time or is not what was asked keeps a closed code, so FloFi says what
 * it could not read and never estimates it. Telegram's wiring (`channels/yields.ts`) joins its answers with the same function.
 */
import { yieldReadKey, type YieldAnswer, type YieldFacts, type YieldRead } from '../domain/yield-chat';
import { knownYieldMarketId } from '../domain/yield-execution';

/** Longer than the service's own budget (a cold list, then one market's history), so its answer about what failed arrives. */
export const YIELD_READ_TIMEOUT_MS = 25_000;
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const nullableText = (value: unknown) => value === null || typeof value === 'string';
/** Enough of an answer's shape that nothing written from it can fail: every market is one FloFi knows the kind of id of, with the fields the answer reads. */
export function yieldAnswerOf(value: unknown, read: YieldRead): YieldAnswer | null {
  if (!record(value) || !record(value.markets) || !Array.isArray(value.markets.markets) || !Array.isArray(value.markets.sources) || typeof value.markets.total !== 'number' || typeof value.markets.observedAt !== 'string') return null;
  const market = (item: unknown) => record(item) && knownYieldMarketId(item.id) && ['protocol', 'protocolName', 'network', 'symbol', 'retrievedAt'].every(field => typeof item[field] === 'string') && ['apy', 'apyBase', 'apyReward', 'borrowApy', 'apyMean30d', 'tvlUsd', 'note', 'observedAt'].every(field => nullableText(item[field]))
    && Array.isArray(item.tokens) && item.tokens.every(token => record(token) && nullableText(token.address) && nullableText(token.symbol)) && record(item.execution) && ['EXECUTABLE', 'CLOSED_NOW', 'RESEARCH_ONLY'].includes(String(item.execution.kind));
  if (!value.markets.markets.every(market) || !value.markets.sources.every(source => record(source) && typeof source.source === 'string' && typeof source.status === 'string')) return null;
  if (read.kind !== 'HISTORY') return value as unknown as YieldAnswer;
  const history = value.history;
  if (!record(history) || typeof history.ok !== 'boolean') return null;
  // A chart of another market is no answer to this question.
  return history.ok ? history.market === read.id && Array.isArray(history.points) && history.points.every(point => record(point) && typeof point.at === 'string' && Number.isFinite(Date.parse(point.at)) && nullableText(point.apy)) && typeof history.retrievedAt === 'string' ? value as unknown as YieldAnswer : null
    : typeof history.code === 'string' ? value as unknown as YieldAnswer : null;
}
export type YieldReadResult = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly code: string };
/** `ask` made once for a read, its answer checked and added to what this message already read. */
export function yieldReader(ask: (read: YieldRead) => Promise<YieldReadResult>) {
  return async (read: YieldRead, previous: YieldFacts = []): Promise<YieldFacts> => {
    const key = yieldReadKey(read), result = await ask(read).catch((): YieldReadResult => ({ ok: false, code: 'YIELD_DATA_UNAVAILABLE' })), answer = result.ok ? yieldAnswerOf(result.value, read) : null;
    return [...previous.filter(item => item.key !== key), answer ? { key, answer } : { key, code: result.ok ? 'YIELD_INVALID_RESPONSE' : CODE.test(result.code) ? result.code : 'YIELD_DATA_UNAVAILABLE' }];
  };
}
/** The browser's reader. The body holds the question about the markets and nothing about the person: no wallet, account or asset of theirs. */
export async function askYields(read: YieldRead, fetcher: typeof fetch = fetch): Promise<YieldReadResult> {
  try {
    const response = await fetcher('/api/yields', { method: 'POST', cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(YIELD_READ_TIMEOUT_MS), headers: { 'content-type': 'application/json' }, body: JSON.stringify(read) });
    const body = await response.json() as YieldReadResult;
    return body.ok === true ? { ok: true, value: body.value } : { ok: false, code: typeof body.code === 'string' ? body.code : 'YIELD_DATA_UNAVAILABLE' };
  } catch (error) { return { ok: false, code: error instanceof DOMException && error.name === 'TimeoutError' ? 'YIELD_READ_TIMEOUT' : 'YIELD_DATA_UNAVAILABLE' }; }
}
