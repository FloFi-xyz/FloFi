// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P06, KAN-116): the daily closes of one asset, for the conditions that compare how it moved (`domain/price-series.ts`). Read-only, from CoinGecko with the
 * configuration, key and refusal rules of the market cards (`market-overview.ts`): no other provider, no paid endpoint, no new setting.
 *
 *   the asset    ETH, BTC or SOL is that coin; a token is its platform and exact address, never a symbol
 *   the closes   `market_chart` with `interval=daily`: one price at 00:00 UTC of each day, so every asset's are of the same instants. The last point is the price of now, and is left out
 *   one request  for each asset, always of the longest window, whatever windows and rules ask. An answer is kept until the next day's close can be there, and shared while in flight
 *   a refusal    pauses every history read of this process for as long as the provider asked. A closed code says why there is none; nothing is guessed from another source
 */
import type { PriceSubject } from '../automations/expression.ts';
import { priceSubjectKey } from '../automations/expression.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import { DAY_MS, SERIES_DAYS, type DailyClose } from '../domain/price-series.ts';
import { MARKET_ASSET_PLATFORMS } from '../domain/market-asset.ts';
import { deploymentCoinGeckoQuota, quotaFetch } from './coingecko-quota.ts';
import { coinGeckoConfig, coinGeckoHarness, MARKET_RETRY_MS, refusalPause } from './market-overview.ts';

type Env = Readonly<Record<string, string | undefined>>;
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export type PriceHistory = { readonly ok: true; readonly closes: readonly DailyClose[]; readonly source: 'COINGECKO'; readonly mocked: boolean } | { readonly ok: false; readonly code: string };
/** Null when this deployment has no provider of prices. */
export type PriceHistoryPort = { /** `use`: OPEN for a person looking at the past. An answer that is kept is free to it, and a new read is made only while browsing has quota left, so it never takes the conditions'. */ readonly daily: (subject: PriceSubject, use?: 'OPEN') => Promise<PriceHistory> };
const COINS: Readonly<Record<string, string>> = Object.freeze({ ETH: 'ethereum', BTC: 'bitcoin', SOL: 'solana', USDC: 'usd-coin', USDT: 'tether' });
const ENTRIES = 200, TIMEOUT_MS = 6_000, MAX_BYTES = 262_144, /** After midnight UTC, until a close is published. */ PUBLISHED_MS = 20 * 60_000, UNLISTED_MS = 3_600_000, /** Requests under way at once, and over how long the assets' next reads are spread: the key's budget is every price rule's. */ AT_ONCE = 4, SPREAD_MS = 40 * 60_000;

/** The closes of a `market_chart` answer: exactly the points at midnight UTC. Null when it is not one, or states two prices for one day. */
export function dailyCloses(body: unknown): readonly DailyClose[] | null {
  const prices = body && typeof body === 'object' ? (body as { readonly prices?: unknown }).prices : null;
  if (!Array.isArray(prices) || prices.length > 1_000) return null;
  const closes = new Map<number, number>();
  for (const point of prices as readonly unknown[]) {
    if (!Array.isArray(point) || point.length !== 2 || !Number.isSafeInteger(point[0]) || typeof point[1] !== 'number' || !(point[1] > 0) || !Number.isFinite(point[1])) return null;
    const at = point[0] as number, price = point[1];
    if (at % DAY_MS !== 0) continue;
    if (closes.has(at / DAY_MS) && closes.get(at / DAY_MS) !== price) return null;
    closes.set(at / DAY_MS, price);
  }
  return [...closes].map(([day, price]) => ({ day, price })).sort((a, b) => a.day - b.day);
}

/** The one history of a process and environment, so conditions and backtests share its answers, its requests under way and its pauses. Null when this deployment has no provider of prices. */
const histories = new WeakMap<Env, { readonly port: PriceHistoryPort | null }>();
export function deploymentPriceHistory(env: Env): PriceHistoryPort | null {
  const held = histories.get(env) ?? { port: createPriceHistory({ env, fetcher: quotaFetch(() => 'ESSENTIAL', () => deploymentCoinGeckoQuota(env)), mayBrowse: () => deploymentCoinGeckoQuota(env).allows('OPEN') }) };
  histories.set(env, held);
  return held.port;
}
export function createPriceHistory({ env, fetcher = fetch, mayBrowse = () => true, now = Date.now, days = SERIES_DAYS.max + 2 }: { readonly env: Env; readonly fetcher?: Fetch; readonly mayBrowse?: () => boolean; readonly now?: () => number;
  /** The days asked for. A deployment asks for the longest window of a condition and no more: how far back a plan goes, and what its terms allow, was not proved. Only the owner's own check of that asks for others (`price-history.live.test.ts`). */ readonly days?: number }): PriceHistoryPort | null {
  const config = coinGeckoConfig(env), mocked = coinGeckoHarness(env);
  if (!config) return null;
  const held = new Map<string, { readonly read: Promise<PriceHistory>; until: number }>();
  let pausedUntil = 0, running = 0; const waiting: (() => void)[] = [];
  /** One request in its turn. The last close is a day old at most either way, so when in the hour it is read again changes no figure. */
  async function inTurn<T>(work: () => Promise<T>): Promise<T> {
    if (running >= AT_ONCE) await new Promise<void>(resolve => { waiting.push(resolve); }); else running += 1;
    try { return await work(); } finally { const next = waiting.shift(); if (next) next(); else running -= 1; }
  }
  const spread = (key: string): number => [...key].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % SPREAD_MS, 7);
  const pathOf = (subject: PriceSubject): string | null => {
    const query = `market_chart?vs_currency=usd&days=${days}&interval=daily`;
    if (subject.asset !== 'TOKEN') return COINS[subject.asset] ? `/coins/${COINS[subject.asset]}/${query}` : null;
    const platform = MARKET_ASSET_PLATFORMS[networkIdentity(subject.token.network)?.chain ?? '']?.platform;
    return platform ? `/coins/${platform}/contract/${encodeURIComponent(subject.token.mint)}/${query}` : null;
  };
  async function ask(path: string): Promise<{ readonly history: PriceHistory; readonly keepMs: number }> {
    const at = now(), refused = (code: string, keepMs: number) => ({ history: { ok: false as const, code }, keepMs });
    try {
      const response = await fetcher(`${config!.base}${path}`, { headers: { accept: 'application/json', [config!.header]: config!.key }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        if (response.status === 404) return refused('PRICE_NOT_STATED', UNLISTED_MS);
        const pause = refusalPause(response);
        if (pause > MARKET_RETRY_MS) pausedUntil = Math.max(pausedUntil, at + pause);
        return refused('HISTORY_UNAVAILABLE', pause);
      }
      const text = await response.text(), closes = text.length > MAX_BYTES ? null : dailyCloses(JSON.parse(text));
      if (!closes) return refused('HISTORY_UNAVAILABLE', MARKET_RETRY_MS);
      // Today's close can be missing just after midnight: then it is asked again soon, else once the next one can be there.
      const today = Math.floor(at / DAY_MS), next = closes.at(-1)?.day === today ? (today + 1) * DAY_MS + PUBLISHED_MS - at : PUBLISHED_MS;
      return { history: { ok: true, closes, source: 'COINGECKO', mocked }, keepMs: next };
    } catch { return refused('HISTORY_UNAVAILABLE', MARKET_RETRY_MS); }
  }
  return Object.freeze({
    daily(subject: PriceSubject, use?: 'OPEN'): Promise<PriceHistory> {
      const key = priceSubjectKey(subject), found = held.get(key), path = pathOf(subject);
      if (found && found.until > now()) return found.read;
      if (!path) return Promise.resolve({ ok: false, code: 'PRICE_NOT_STATED' });
      // Nothing is kept of this refusal: a condition that asks next is not refused for it.
      if (pausedUntil > now() || use === 'OPEN' && !mayBrowse()) return Promise.resolve({ ok: false, code: 'HISTORY_UNAVAILABLE' });
      const entry: { read: Promise<PriceHistory>; until: number } = { until: Number.POSITIVE_INFINITY, read: inTurn(() => pausedUntil > now() ? Promise.resolve({ history: { ok: false as const, code: 'HISTORY_UNAVAILABLE' }, keepMs: MARKET_RETRY_MS }) : ask(path)).then(({ history, keepMs }) => { entry.until = now() + keepMs + (history.ok ? spread(key) : 0); return history; }) };
      held.delete(key); held.set(key, entry);
      while (held.size > ENTRIES) held.delete(held.keys().next().value!);
      return entry.read;
    },
  });
}
