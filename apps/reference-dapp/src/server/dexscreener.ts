// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MARKET-DATA-CONTINUITY-001 (P02) — DEX Screener's public API as a second source of reference market data. No key. Its API terms allow
 * commercial use, not reselling the API nor a product whose primary purpose competes with DEX Screener (docs.dexscreener.com/api/api-terms-and-conditions,
 * read 2026-12-30).
 *
 * Off unless `FLOFI_DEXSCREENER=enabled`: then nothing is requested. The browser tests' market harness never reaches it.
 *
 * - Sent: a contract, mint or pool address, or the search text. Never a wallet, a balance or an account.
 * - An answer is held 60 s (DEX Screener refreshes every 30 to 60 s) and one request is shared by concurrent callers. A refusal (403, 429) pauses every read
 *   for a minute or its longer `Retry-After`, at most 15 minutes; another failure holds that read for a minute. Nothing is retried.
 * - `retrievedAt` is when DEX Screener's edge produced the answer: its `Date` less its `Age`.
 */
import { dexPoolPage, dexTokenMarket, dexTokenPrices, DEXSCREENER_CHAINS } from '../domain/dexscreener-market.ts';
import { onchainAddress, onchainNetwork, onchainTokenIdentity, type OnchainNetwork, type OnchainPoolPage, type OnchainTokenMarket } from '../domain/onchain-market.ts';
import type { OnchainTokenPrices } from '../domain/onchain-portfolio.ts';
import { metered } from '../platform/operation-meter.ts';
import type { OnchainEndpoint, OnchainRead, OnchainSource, OnchainUnavailableReason } from './coingecko-onchain.ts';

type Env = Readonly<Record<string, string | undefined>>;
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export const DEXSCREENER_API = 'https://api.dexscreener.com';
export const DEXSCREENER_FRESH_MS = 60_000;
/** Addresses in one `/tokens/v1` request. */
export const DEXSCREENER_PRICE_BATCH = 30;
const TIMEOUT_MS = 5_000, PAUSE_MS = 60_000, PAUSE_MAX_MS = 15 * 60_000, MAX_BYTES = 2_000_000, ENTRIES = 300, SEARCH_MAX = 100;
export const dexScreenerEnabled = (env: Env) => env.FLOFI_DEXSCREENER === 'enabled' && env.FLOFI_COINGECKO_HARNESS !== 'MOCKED_LOOPBACK_ONLY';

type Answer = { readonly ok: true; readonly body: unknown; readonly retrievedAt: number; readonly dated: boolean }
  | { readonly ok: false; readonly reason: OnchainUnavailableReason; readonly status: number | null; readonly pauseMs: number };

export function createDexScreener({ env, fetcher = fetch, now = Date.now }: { readonly env: Env; readonly fetcher?: Fetch; readonly now?: () => number }) {
  const held = new Map<string, { readonly answer: Promise<Answer>; until: number }>();
  let pausedUntil = 0;
  async function ask(path: string): Promise<Answer> {
    const failed = (reason: OnchainUnavailableReason, status: number | null = null, pauseMs = PAUSE_MS): Answer => ({ ok: false, reason, status, pauseMs });
    try {
      const response = await metered('provider', () => fetcher(DEXSCREENER_API + path, { headers: { accept: 'application/json' }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) }));
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        const after = Number(response.headers.get('retry-after')), refused = response.status === 403 || response.status === 429;
        const pause = Math.min(Math.max(PAUSE_MS, Number.isFinite(after) ? after * 1000 : 0), PAUSE_MAX_MS);
        if (refused) pausedUntil = Math.max(pausedUntil, now() + pause);
        return failed(response.status === 429 ? 'RATE_LIMITED' : response.status === 403 ? 'FORBIDDEN' : response.status >= 500 ? 'UPSTREAM_ERROR' : 'REJECTED', response.status, refused ? pause : PAUSE_MS);
      }
      const written = await response.text(), received = now(), stated = Date.parse(response.headers.get('date') ?? ''), age = Number(response.headers.get('age') ?? 0);
      if (written.length > MAX_BYTES) return failed('INVALID_RESPONSE', response.status);
      let body: unknown;
      try { body = JSON.parse(written); } catch { return failed('INVALID_RESPONSE', response.status); }
      const dated = Number.isFinite(stated), produced = dated ? stated - (Number.isFinite(age) && age > 0 ? age * 1000 : 0) : received;
      return { ok: true, body, retrievedAt: Math.min(produced, received), dated };
    } catch (error) {
      const name = (error as { name?: unknown } | null)?.name;
      return failed(name === 'TimeoutError' || name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR');
    }
  }
  async function read<T>(endpoint: OnchainEndpoint, network: OnchainNetwork, path: string, parse: (body: unknown) => T | 'NOT_FOUND' | null): Promise<OnchainRead<T>> {
    const source: OnchainSource = { provider: 'dexscreener', api: 'dex', endpoint, network: network.network };
    const unavailable = (reason: OnchainUnavailableReason, status: number | null = null, retryAfterMs: number | null = null): OnchainRead<T> => ({ kind: 'UNAVAILABLE', reason, status, retryAfterMs, source });
    if (!dexScreenerEnabled(env)) return unavailable('NOT_CONFIGURED');
    let entry = held.get(path);
    if (!entry || entry.until <= now()) {
      if (now() < pausedUntil) return unavailable('RATE_LIMITED', null, pausedUntil - now());
      const created: { answer: Promise<Answer>; until: number } = { answer: ask(path), until: Number.POSITIVE_INFINITY };
      void created.answer.then(answer => { created.until = now() + (answer.ok ? DEXSCREENER_FRESH_MS : answer.pauseMs); });
      held.delete(path); held.set(path, created); entry = created;
      while (held.size > ENTRIES) held.delete(held.keys().next().value!);
    }
    const answer = await entry.answer;
    if (!answer.ok) return unavailable(answer.reason, answer.status, Math.max(0, Math.min(entry.until, now() + PAUSE_MAX_MS) - now()));
    const data = parse(answer.body);
    if (data === 'NOT_FOUND') return { kind: 'NOT_FOUND', source };
    if (data === null) return unavailable('INVALID_RESPONSE', 200);
    return { kind: 'OK', data: data as T, source, retrievedAt: new Date(answer.retrievedAt).toISOString(), ageMs: Math.max(0, now() - answer.retrievedAt), dated: answer.dated, stale: false, staleReason: null };
  }
  const unsupported = (reason: 'UNSUPPORTED_NETWORK' | 'INVALID_ADDRESS' | 'INVALID_PARAMETER') => Promise.resolve({ kind: 'UNSUPPORTED' as const, reason });
  const chainOf = (network: OnchainNetwork) => DEXSCREENER_CHAINS[network.network];
  const found = (page: OnchainPoolPage | null) => page && !page.pools.length ? 'NOT_FOUND' as const : page;
  return Object.freeze({
    enabled: () => dexScreenerEnabled(env),
    tokenMarket({ chain, address }: { chain: string; address: string }): Promise<OnchainRead<OnchainTokenMarket>> {
      const network = onchainNetwork(chain), identity = onchainTokenIdentity(chain, address);
      if (!network) return unsupported('UNSUPPORTED_NETWORK');
      if (!identity) return unsupported('INVALID_ADDRESS');
      return read('token', network, `/token-pairs/v1/${chainOf(network)}/${identity.address}`, body => dexTokenMarket(body, identity));
    },
    /** The token's pairs, most liquid first (one page: DEX Screener answers at most DEXSCREENER_MAX_PAIRS). */
    tokenPools({ chain, address, page = 1 }: { chain: string; address: string; page?: number }): Promise<OnchainRead<OnchainPoolPage>> {
      const network = onchainNetwork(chain), identity = onchainTokenIdentity(chain, address);
      if (!network) return unsupported('UNSUPPORTED_NETWORK');
      if (!identity) return unsupported('INVALID_ADDRESS');
      if (page !== 1) return unsupported('INVALID_PARAMETER');
      return read('token_pools', network, `/token-pairs/v1/${chainOf(network)}/${identity.address}`, body => found(dexPoolPage(body, network, identity.address)));
    },
    /** Pairs on this network that match an address, symbol or name. DEX Screener searches every network at once, so those of others are left out. */
    searchPools({ chain, query, page = 1 }: { chain: string; query: string; page?: number }): Promise<OnchainRead<OnchainPoolPage>> {
      const network = onchainNetwork(chain), asked = typeof query === 'string' ? query.trim() : '';
      if (!network) return unsupported('UNSUPPORTED_NETWORK');
      if (page !== 1 || !asked || asked.length > SEARCH_MAX || [...asked].some(char => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)) return unsupported('INVALID_PARAMETER');
      return read('search_pools', network, `/latest/dex/search?q=${encodeURIComponent(asked)}`, body => found(dexPoolPage(body, network)));
    },
    tokenPrices({ chain, addresses }: { chain: string; addresses: readonly string[] }): Promise<OnchainRead<OnchainTokenPrices>> {
      const network = onchainNetwork(chain), canonical = network ? addresses.map(address => onchainAddress(network, address)) : [];
      if (!network) return unsupported('UNSUPPORTED_NETWORK');
      if (!canonical.length || canonical.some(address => address === null)) return unsupported('INVALID_ADDRESS');
      const asked = [...new Set(canonical as string[])].sort();
      if (asked.length > DEXSCREENER_PRICE_BATCH) return unsupported('INVALID_PARAMETER');
      return read('token_price', network, `/tokens/v1/${chainOf(network)}/${asked.join(',')}`, body => dexTokenPrices(body, network, asked));
    },
  });
}
export type DexScreener = ReturnType<typeof createDexScreener>;
