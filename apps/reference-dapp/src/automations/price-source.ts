// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: read-only market observations behind one provider abstraction. A price is a deterministic input to a
 * comparison and nothing else: no source can sign, submit, approve or move anything, and a failed, slow or stale observation changes
 * no automation state.
 *
 *   chainlink   Chainlink AggregatorV3 proxies on Base mainnet, read with `eth_call` (latestRoundData, decimals, description) through
 *               a configured RPC endpoint. Feed addresses are CONFIGURATION, never unverified pins in code; before any answer is used,
 *               the endpoint must report chain 8453 and the feed must describe itself as "<ASSET> / USD" with sane decimals. The
 *               answer's own `updatedAt` is the observation time. Evidence: PUBLIC_READ_ONLY.
 *               An observed asset (ETH, BTC, SOL) without a configured feed is read from CoinGecko where its key is set (`completedPriceSource`).
 *   fixture     a JSON file under /tmp for tests and local rehearsals (refused on hosted deployments). Evidence: MOCKED.
 *   off         every observation is PRICE_SOURCE_OFF.
 *
 * The transport can only send `eth_chainId` and `eth_call`; any other method (`eth_sendRawTransaction`, `eth_sendTransaction`, …) is
 * refused before anything leaves the process (AUTOMATION_RPC_METHOD_FORBIDDEN). Every request is bounded (5 s, 64 KiB, no redirects).
 */
import { readFile } from 'node:fs/promises';
import { metered } from '../platform/operation-meter.ts';
import { formatScaled, parseScaled, PRICE_SCALE } from './decimal.ts';
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';
import { OBSERVED_ASSETS } from './trigger.ts';

/**
 * The USD feeds a price source can serve: the automation trigger assets (`OBSERVED_ASSETS`, unchanged) plus the canonical USDC and USDT
 * used to value the Dashboard portfolio (BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001). A stablecoin is valued only from its own verified feed,
 * never assumed to be $1; a deployment without that feed values it at nothing.
 */
/** BUILD-FLOFI-AVALANCHE-001: AVAX values what a wallet holds on Avalanche C-Chain, where the build registers it. No rule observes it (`OBSERVED_ASSETS`). */
export type PriceFeedAsset = (typeof OBSERVED_ASSETS)[number] | 'USDC' | 'USDT' | 'EUR' | 'BRL' | 'AVAX';
export const PRICE_FEED_ASSETS: readonly PriceFeedAsset[] = Object.freeze<PriceFeedAsset[]>([...OBSERVED_ASSETS, 'USDC', 'USDT', 'EUR', 'BRL', ...whereAvalanche('AVAX' as const)]);
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P05): the dollar rate of the euro and of the real, for how far a coin of theirs is from its peg. They are currencies, never an asset a rule observes or a wallet holds.
 * Both are Chainlink's own feeds on Base mainnet (its reference data directory; "EUR / USD" and "BRL / USD", 8 decimals, read on the chain 2026-12-25). A deployment that configures another address uses
 * that one. As with every feed, the chain, the description and the decimals are asked before an answer is used, so a wrong address answers nothing.
 */
export const CURRENCY_FEEDS: Readonly<Record<'EUR' | 'BRL', string>> = Object.freeze({ EUR: '0xc91d87e81fab8f93699ecf7ee9b44d11e1d53f0f', BRL: '0x0b0e64c05083fdf9ed7c5d3d8262c4216efc9394' });

export type PriceEvidence = 'PUBLIC_READ_ONLY' | 'MOCKED';
export type PriceObservation = {
  readonly asset: PriceFeedAsset; readonly priceUsd: string; readonly observedAt: string; readonly receivedAt: string;
  readonly source: 'CHAINLINK' | 'COINGECKO' | 'FIXTURE'; readonly evidence: PriceEvidence;
  readonly provenance: { readonly provider?: 'coingecko'; readonly network?: 'base'; readonly chainId?: number; readonly feed?: string; readonly roundId?: string; readonly description?: string };
};
export type PriceResult = { readonly ok: true; readonly observation: PriceObservation } | { readonly ok: false; readonly code: string };
export interface PriceSource {
  readonly id: 'chainlink' | 'fixture' | 'off';
  /** Observations older than this (by the source's own timestamp) are stale and never used. */
  readonly maxAgeMs: number;
  /** The assets this source can observe on this deployment. */
  readonly assets: readonly PriceFeedAsset[];
  /** Those of `assets` that have no configured feed and are read from CoinGecko (`market-source.ts` `completedPriceSource`). */
  readonly reference?: readonly PriceFeedAsset[];
  readonly observe: (asset: PriceFeedAsset, now: Date) => Promise<PriceResult>;
}
/**
 * BUILD-FLOFI-PRODUCT-FIX-002 (P03): the shortest age at which a feed's answer may be called stale. Chainlink's USDC/USD and USDT/USD feeds on Base
 * update on a 0.3% deviation or a 24-hour heartbeat, so a stable stablecoin price is normally hours old: under the deployment's one-hour default it
 * was stale most of the day and USDC showed "Valuation unavailable" beside a priced WETH. A stablecoin feed is therefore stale only past its
 * heartbeat plus an hour of margin. AVAX/USD on Base is the same kind of feed (a 0.5% move or 24 hours; Chainlink's directory, 2027-01-01). It is still only its own verified feed (never assumed to be $1); ETH, BTC and SOL keep the configured age.
 */
export const FEED_HEARTBEAT_MAX_AGE_MS: Readonly<Partial<Record<PriceFeedAsset, number>>> = Object.freeze({ USDC: 25 * 3_600_000, USDT: 25 * 3_600_000, AVAX: 25 * 3_600_000 });
const HOUR_MS = 3_600_000, WEEK_MS = 168 * HOUR_MS, CLOSED_MS = 48 * HOUR_MS;
/** A Friday 22:00 UTC, when the currency markets close; they open again 48 hours later. */
const CLOSING_MS = Date.UTC(2026, 0, 2, 22);
/** How old the last rate of a currency may be: six hours of an open market (its feed moves on 0.1%, or every hour or few), and the whole weekend while it is closed. A holiday is not known here: the rate is then old. */
function currencyMaxAgeMs(now: Date): number {
  const since = ((now.getTime() - CLOSING_MS) % WEEK_MS + WEEK_MS) % WEEK_MS;
  return 6 * HOUR_MS + (since < CLOSED_MS ? since : since < CLOSED_MS + 6 * HOUR_MS ? CLOSED_MS : 0);
}
/** The maximum age an observation of `asset` may have: the configured one, or the feed's heartbeat bound when that is longer. */
export const feedMaxAgeMs = (asset: PriceFeedAsset, configuredMs: number, now = new Date()) => asset === 'EUR' || asset === 'BRL' ? currencyMaxAgeMs(now) : Math.max(configuredMs, FEED_HEARTBEAT_MAX_AGE_MS[asset] ?? 0);
/** Fresh: not older than `maxAgeMs` and not more than a minute in the future. */
export const observationFresh = (o: PriceObservation, now: Date, maxAgeMs: number) => {
  const at = Date.parse(o.observedAt);
  return Number.isFinite(at) && now.getTime() - at <= maxAgeMs && at - now.getTime() <= 60_000;
};

export const OFF_SOURCE: PriceSource = Object.freeze({ id: 'off', maxAgeMs: 0, assets: [], observe: async () => ({ ok: false, code: 'PRICE_SOURCE_OFF' }) as const });

// ── JSON-RPC (read-only by construction) ───────────────────────────────────────────────────────────────────────────────────────
export const PRICE_RPC_METHODS: ReadonlySet<string> = new Set(['eth_chainId', 'eth_call']);
export type RpcTransport = (method: string, params: readonly unknown[]) => Promise<unknown>;
/** A JSON-RPC transport that refuses every method outside the read allowlist before any byte is sent. */
export function readOnlyRpc(url: string, fetchImpl: typeof fetch = fetch, timeoutMs = 5_000): RpcTransport {
  let id = 0;
  return async (method, params) => {
    if (!PRICE_RPC_METHODS.has(method)) throw new Error('AUTOMATION_RPC_METHOD_FORBIDDEN');
    let response: Response;
    try {
      response = await metered('rpc', () => fetchImpl(url, { method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs),
        headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) }));
    } catch (error) {
      throw new Error(error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError') ? 'PRICE_SOURCE_TIMEOUT' : 'PRICE_SOURCE_UNREACHABLE', { cause: error });
    }
    if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw new Error(response.status === 429 ? 'PRICE_SOURCE_RATE_LIMITED' : 'PRICE_SOURCE_ERROR'); }
    const text = await response.text().catch(() => '');
    if (!text || text.length > 65_536) throw new Error('PRICE_SOURCE_RESPONSE_INVALID');
    let body: { result?: unknown; error?: unknown };
    try { body = JSON.parse(text) as typeof body; } catch { throw new Error('PRICE_SOURCE_RESPONSE_INVALID'); }
    if (!body || typeof body !== 'object' || body.error !== undefined || body.result === undefined) throw new Error('PRICE_SOURCE_ERROR');
    return body.result;
  };
}

const SELECTORS = Object.freeze({ latestRoundData: '0xfeaf968c', decimals: '0x313ce567', description: '0x7284e416' });
const HEX = /^0x[0-9a-fA-F]*$/;
const words = (hex: unknown): bigint[] => {
  if (typeof hex !== 'string' || !HEX.test(hex) || (hex.length - 2) % 64 !== 0) throw new Error('PRICE_SOURCE_RESPONSE_INVALID');
  return Array.from({ length: (hex.length - 2) / 64 }, (_, i) => BigInt('0x' + hex.slice(2 + i * 64, 66 + i * 64)));
};
/** The ABI `string` return value (offset, length, bytes), bounded. */
export function decodeAbiString(hex: unknown): string {
  const w = words(hex);
  if (w.length < 2 || w[0] !== 32n || w[1]! > 64n) throw new Error('PRICE_SOURCE_RESPONSE_INVALID');
  const length = Number(w[1]), bytes = Buffer.from((hex as string).slice(2 + 128, 2 + 128 + length * 2), 'hex');
  if (bytes.length !== length) throw new Error('PRICE_SOURCE_RESPONSE_INVALID');
  return bytes.toString('utf8');
}
const INT256 = 1n << 255n, UINT256 = 1n << 256n;
/** latestRoundData() → (roundId, answer, startedAt, updatedAt, answeredInRound). */
export function decodeRound(hex: unknown): { readonly roundId: bigint; readonly answer: bigint; readonly updatedAt: bigint } {
  const w = words(hex);
  if (w.length !== 5) throw new Error('PRICE_SOURCE_RESPONSE_INVALID');
  const answer = w[1]! >= INT256 ? w[1]! - UINT256 : w[1]!;
  return { roundId: w[0]!, answer, updatedAt: w[3]! };
}
/** An integer answer with `decimals` → the exact decimal USD price at PRICE_SCALE (truncated beyond 8 decimals). */
export function scaledPrice(answer: bigint, decimals: number): string {
  const units = decimals >= PRICE_SCALE ? answer / 10n ** BigInt(decimals - PRICE_SCALE) : answer * 10n ** BigInt(PRICE_SCALE - decimals);
  return formatScaled(units, PRICE_SCALE);
}

export type ChainlinkConfig = { readonly rpc: RpcTransport; readonly feeds: Readonly<Partial<Record<PriceFeedAsset, string>>>; readonly maxAgeMs: number };
const BASE_CHAIN_ID = 8453;
/** The Chainlink source: every feed is verified on-chain (chain, description, decimals) once per process before its answers are used. */
export function chainlinkSource(input: ChainlinkConfig): PriceSource {
  const config = { ...input, feeds: { ...CURRENCY_FEEDS, ...input.feeds } };
  const verified = new Map<PriceFeedAsset, Promise<{ decimals: number; description: string }>>();
  let chain: Promise<void> | null = null;
  const call = (to: string, data: string) => config.rpc('eth_call', [{ to, data }, 'latest']);
  const verifyChain = () => chain ??= (async () => {
    const id = await config.rpc('eth_chainId', []);
    if (typeof id !== 'string' || !/^0x[0-9a-fA-F]{1,16}$/.test(id) || Number.parseInt(id, 16) !== BASE_CHAIN_ID) throw new Error('PRICE_SOURCE_WRONG_CHAIN');
  })().catch(error => { chain = null; throw error; });
  const verifyFeed = (asset: PriceFeedAsset, feed: string) => {
    let v = verified.get(asset);
    if (!v) {
      v = (async () => {
        await verifyChain();
        const description = decodeAbiString(await call(feed, SELECTORS.description));
        const decimals = Number(words(await call(feed, SELECTORS.decimals))[0] ?? -1n);
        if (description !== `${asset} / USD`) throw new Error('PRICE_FEED_MISMATCH');
        if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) throw new Error('PRICE_FEED_MISMATCH');
        return { decimals, description };
      })();
      v.catch(() => verified.delete(asset));
      verified.set(asset, v);
    }
    return v;
  };
  const assets = PRICE_FEED_ASSETS.filter(a => Boolean(input.feeds[a]));
  return Object.freeze({ id: 'chainlink' as const, maxAgeMs: config.maxAgeMs, assets, async observe(asset: PriceFeedAsset, now: Date): Promise<PriceResult> {
    const feed = config.feeds[asset];
    if (!feed) return { ok: false, code: 'PRICE_ASSET_UNSUPPORTED' } as const;
    try {
      const { decimals, description } = await verifyFeed(asset, feed);
      const round = decodeRound(await call(feed, SELECTORS.latestRoundData));
      if (round.answer <= 0n || round.updatedAt <= 0n || round.updatedAt > BigInt(Math.floor(Number.MAX_SAFE_INTEGER / 1000))) return { ok: false, code: 'PRICE_SOURCE_RESPONSE_INVALID' } as const;
      const observation: PriceObservation = { asset, priceUsd: scaledPrice(round.answer, decimals), observedAt: new Date(Number(round.updatedAt) * 1000).toISOString(),
        receivedAt: now.toISOString(), source: 'CHAINLINK', evidence: 'PUBLIC_READ_ONLY',
        provenance: { network: 'base', chainId: BASE_CHAIN_ID, feed: feed.toLowerCase(), roundId: round.roundId.toString(), description } };
      return observationFresh(observation, now, feedMaxAgeMs(asset, config.maxAgeMs, now)) ? { ok: true, observation } as const : { ok: false, code: 'PRICE_STALE' } as const;
    } catch (error) {
      return { ok: false, code: error instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(error.message) ? error.message : 'PRICE_SOURCE_ERROR' } as const;
    }
  } });
}

/** How long one answered observation serves the other rules of the same sweep. */
export const SHARED_OBSERVATION_MS = 10_000;
/**
 * BUILD-FLOFI-PERFORMANCE-CORE-001: one observation of an asset for every rule that asks at about the same time. A sweep makes many rules due at once and
 * a worker evaluates several together, so ten rules on ETH read the same feed ten times. A read in flight is joined; an answer is shared for
 * SHARED_OBSERVATION_MS on the evaluations' own clock; a failure is shared with nobody who asks after it. The price is public and carries its own time,
 * and every caller still judges its age at its own instant (`observationFresh`). Nothing of a rule, an account or a wallet is part of what is shared.
 */
export function sharedPriceSource(source: PriceSource, windowMs = SHARED_OBSERVATION_MS): PriceSource {
  const held = new Map<PriceFeedAsset, { readonly at: number; readonly read: Promise<PriceResult> }>();
  function observe(asset: PriceFeedAsset, now: Date): Promise<PriceResult> {
    const at = now.getTime(), found = held.get(asset);
    // An answer that aged past the maximum since it was read is not handed on: the feed may have published a newer round, so it is asked again.
    if (found && Math.abs(at - found.at) <= windowMs) return found.at === at ? found.read : found.read.then(result => {
      if (!result.ok || observationFresh(result.observation, now, source.maxAgeMs)) return result;
      if (held.get(asset) === found) held.delete(asset);
      return observe(asset, now);
    });
    const entry = { at, read: source.observe(asset, now) }, forget = () => { if (held.get(asset) === entry) held.delete(asset); };
    held.set(asset, entry);
    entry.read.then(result => { if (!result.ok) forget(); }, forget);
    return entry.read;
  }
  return Object.freeze({ ...source, observe });
}

/**
 * The fixture source: `{ "ETH": { "priceUsd": "2950.5", "observedAt": "2026-10-08T09:00:00Z" }, … }` read on every observation (tests
 * rewrite it). An entry without `observedAt` is observed "now".
 */
export function fixtureSource(path: string, maxAgeMs: number, read: (path: string) => Promise<string> = p => readFile(p, 'utf8')): PriceSource {
  return Object.freeze({ id: 'fixture' as const, maxAgeMs, assets: [...PRICE_FEED_ASSETS], async observe(asset: PriceFeedAsset, now: Date): Promise<PriceResult> {
    let entry: { priceUsd?: unknown; observedAt?: unknown } | undefined;
    try { entry = (JSON.parse(await read(path)) as Record<string, typeof entry>)[asset]; } catch { return { ok: false, code: 'PRICE_SOURCE_UNREACHABLE' } as const; }
    if (!entry) return { ok: false, code: 'PRICE_ASSET_UNSUPPORTED' } as const;
    const units = parseScaled(entry.priceUsd, PRICE_SCALE), observedAt = entry.observedAt === undefined ? now.toISOString() : entry.observedAt;
    if (units === null || units <= 0n || typeof observedAt !== 'string' || Number.isNaN(Date.parse(observedAt))) return { ok: false, code: 'PRICE_SOURCE_RESPONSE_INVALID' } as const;
    const observation: PriceObservation = { asset, priceUsd: formatScaled(units, PRICE_SCALE), observedAt: new Date(observedAt).toISOString(), receivedAt: now.toISOString(),
      source: 'FIXTURE', evidence: 'MOCKED', provenance: {} };
    return observationFresh(observation, now, feedMaxAgeMs(asset, maxAgeMs, now)) ? { ok: true, observation } as const : { ok: false, code: 'PRICE_STALE' } as const;
  } });
}
