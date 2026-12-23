// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): the readings of a condition expression, from the sources FloFi already has. Read-only: no source here can sign, submit,
 * approve or move anything, and nothing here asks a model.
 *
 *   prices      the deployment's price source (Chainlink, or CoinGecko for a listed asset without a feed) and CoinGecko by exact network and address for tokens
 *   yields      the yield port (`server/yield-service.ts`): exact markets by id, the best market FloFi can execute, and the provider's history where one is enabled
 *   portfolio   a snapshot of the rule owner's OWN wallet (`server/portfolio-service.ts`), checked to be of that wallet and no other
 *
 * Every failure is a Reading with a closed code, so the predicate is UNKNOWN: a figure that was not read, is too old, is partial or is missing is never 0 and never
 * a guess. A figure a partial read could only bound (a total without one network, or without the tokens a failed search would have found, a sum without one position)
 * is not used either. What the wallet's owner never asked for does not count as a gap: anyone can send a token or a pool position that nobody prices, and it stays out
 * of the totals here as it does on the Portfolio page, instead of leaving every condition on the wallet unknown for ever.
 *
 * Rules that watch the same thing share one read: for a short time (`MEMO_MS`, on the evaluation's own clock) a price, a market or one wallet's snapshot is asked
 * once, also while it is still in flight. A snapshot is kept under its wallet and answers only that wallet. Failures are kept shorter, so a source that recovers is
 * read again at the next check.
 *
 * Not offered: whether a liquidity position is in its price range (a snapshot does not carry it), and anything no source states (reward amounts, volatility).
 */
import { AAVE_V3_MARKETS, JUPITER_LEND_MAINNET, solanaLendingMarketById } from '@defi-workflow-engine/action-registry';
import { networkIdentity } from '../domain/network-registry.ts';
import { exactCatalogSymbol } from '../domain/asset-catalogs.ts';
import { displayPriceAsset } from '../domain/price-assets.ts';
import { markedRow, type PortfolioSnapshot, type PortfolioSnapshotResult, type SnapshotNetworkCoverage, type SnapshotProtocolCoverage, type SnapshotRow } from '../domain/portfolio-snapshot.ts';
import type { YieldHistoryResult, YieldMarket, YieldMarketsResult, YieldReadPort } from '../domain/yield-market.ts';
import { compareDecimals, formatScaled, percentOf, subtractDecimals } from './decimal.ts';
import { holdingKey, METRICS, priceSubjectKey, yieldSubjectKey, type ConditionObserver, type HoldingSubject, type Metric, type PositionSubject, type Predicate, type PriceSubject, type Reading,
  type YieldSubject } from './expression.ts';
import { tokenObservationFresh, type TokenPriceSource } from './market-source.ts';
import { feedMaxAgeMs, type PriceSource } from './price-source.ts';
import { marketTokenKey, type MarketToken } from './trigger.ts';

export type PortfolioReader = (wallet: { readonly namespace: 'eip155' | 'solana'; readonly address: string }) => Promise<PortfolioSnapshotResult>;
export type ConditionObserverDeps = { readonly price: PriceSource; readonly tokens: TokenPriceSource | null; readonly yields?: YieldReadPort | null;
  /** Whether the yield port has a provider with history (DefiLlama enabled): without it a TVL change cannot be read, and the metric is unavailable. */ readonly yieldHistory?: boolean;
  readonly portfolio?: PortfolioReader | null;
  /** The clock of the short memo; default: each evaluation's own instant. */ readonly now?: () => Date };

/** How long one answer is shared among rules, and a failure among the rules of one sweep. */
export const MEMO_MS = Object.freeze({ ok: 30_000, failed: 10_000 });
const MEMO_MAX = 500;
/** A read that outlives this is a coded failure; the evaluation goes on without it. Each source also bounds itself: a snapshot answers within 25 s, partial parts named. */
const READ_BUDGET_MS = 15_000, SNAPSHOT_BUDGET_MS = 27_000;
/**
 * The oldest figure a check may use. Prices keep their source's own bound. A chain-read market or balance: 10 minutes. The external yield provider publishes hourly
 * and FloFi may serve its last list a little longer: 3 hours. Its daily history: the newest point at most 2 days old.
 */
export const MAX_AGE_MS = Object.freeze({ chainYield: 10 * 60_000, providerYield: 3 * 3_600_000, history: 48 * 3_600_000, portfolio: 10 * 60_000 });
/** Daily points are half a day away from any instant at worst; one farther than this would compare another span of days. */
const HISTORY_SLACK_MS = 13 * 3_600_000, FUTURE_MS = 60_000, DAY_MS = 86_400_000;
type Failed = Extract<Reading, { ok: false }>;
const failed = (code: string): Failed => ({ ok: false, code: /^[A-Z][A-Z0-9_]{2,60}$/.test(code) ? code : 'READING_FAILED' });
const fresh = (at: string | null, now: Date, maxAgeMs: number) => { const t = at === null ? NaN : Date.parse(at); return Number.isFinite(t) && now.getTime() - t <= maxAgeMs && t - now.getTime() <= FUTURE_MS; };
const older = (...times: readonly string[]): string => times.reduce((a, b) => Date.parse(b) < Date.parse(a) ? b : a);
const joined = (...sources: readonly string[]) => [...new Set(sources)].sort().join('+');
const evidenceOf = (...mocked: readonly boolean[]) => mocked.some(Boolean) ? 'MOCKED' as const : 'PUBLIC_READ_ONLY' as const;
/** A figure that did not come out as a decimal is a failure of the source, never a value. */
const reading = (value: string | null, observedAt: string, source: string, mocked: boolean): Reading => value === null ? failed('READING_INVALID') : { ok: true, value, observedAt, source, evidence: evidenceOf(mocked) };

/** One shared answer per key for a short time; `read` never rejects (`bounded`). */
function memo() {
  const held = new Map<string, { at: number; ttl: number; value: Promise<unknown> }>();
  return <T>(now: number, key: string, read: () => Promise<T>, ok: (value: T) => boolean): Promise<T> => {
    const found = held.get(key);
    if (found && Math.abs(now - found.at) <= found.ttl) return found.value as Promise<T>;
    const entry = { at: now, ttl: MEMO_MS.ok as number, value: read().then(value => { if (!ok(value)) entry.ttl = MEMO_MS.failed; return value; }) };
    held.delete(key);
    held.set(key, entry);
    if (held.size > MEMO_MAX) for (const old of [...held.keys()].slice(0, held.size - MEMO_MAX)) held.delete(old);
    return entry.value;
  };
}
/** `read`, or `late` when it takes longer than the budget or rejects. */
async function bounded<T>(read: () => Promise<T>, late: (code: string) => T, budgetMs = READ_BUDGET_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([read(), new Promise<T>(resolve => { timer = setTimeout(() => resolve(late('SOURCE_TIMEOUT')), budgetMs); })]); }
  catch { return late('SOURCE_ERROR'); }
  finally { clearTimeout(timer); }
}

type Price = { readonly ok: true; readonly usd: string; readonly observedAt: string; readonly source: string; readonly mocked: boolean } | Failed;
type Yields = YieldMarketsResult | Failed;
const PRICE_METRICS: readonly Metric[] = ['PRICE', 'PRICE_CHANGE', 'PRICE_DIFFERENCE'];
const YIELD_METRICS: readonly Metric[] = ['APY', 'APY_BASE', 'APY_REWARD', 'APY_DIFFERENCE', 'TVL'];
const WALLET_METRICS: readonly Metric[] = ['BALANCE', 'BALANCE_USD', 'ASSET_ALLOCATION', 'NETWORK_ALLOCATION', 'IDLE_USD', 'DEFI_USD', 'DEBT_USD', 'NET_USD', 'HEALTH_FACTOR', 'LTV', 'LIQUIDATION_DISTANCE',
  'POSITION_APY', 'POSITION_USD', 'COLLECTABLE_FEES_USD'];

// ── One wallet's snapshot as condition figures ─────────────────────────────────────────────────────────────────────────────────────────────
const HELD: ReadonlySet<SnapshotRow['kind']> = new Set(['LIQUID', 'RECEIPT']), ASSETS: ReadonlySet<SnapshotRow['kind']> = new Set(['LIQUID', 'SUPPLIED', 'LIQUIDITY']),
  IN_POSITIONS: ReadonlySet<SnapshotRow['kind']> = new Set(['SUPPLIED', 'LIQUIDITY']);
/** The exact sum of the rows' USD values; the reason of the first one without a value otherwise. */
function valueOf(rows: readonly SnapshotRow[]): { readonly ok: true; readonly usd: string } | Failed {
  let total = '0';
  for (const row of rows) {
    const next = row.valueUsd === null ? null : subtractDecimals(total, row.valueUsd.startsWith('-') ? row.valueUsd.slice(1) : `-${row.valueUsd}`);
    if (next === null) return failed(row.unpriced ?? 'NO_PRICE');
    total = next;
  }
  return { ok: true, usd: total };
}
/**
 * The registry's receipt and debt tokens (an Aave aToken or variable debt token, a Jupiter Lend share), by `holdingKey`. The balance read and the search for other
 * tokens both leave them out on purpose, because the position they stand for is listed instead: their absence proves nothing, and the position has its own metrics.
 */
const POSITION_TOKENS: ReadonlySet<string> = new Set([...AAVE_V3_MARKETS.flatMap(market => market.reserves.flatMap(reserve => [reserve.aToken, reserve.variableDebtToken]
  .map(token => holdingKey({ network: networkIdentity(market.chain)!.key, address: token.toLowerCase() })))),
...JUPITER_LEND_MAINNET.markets.flatMap(market => market.product === 'JUPITER_EARN' ? [holdingKey({ network: 'solana', address: market.fTokenMint })] : [])]);
/**
 * Whether a holding that the snapshot does not list is proved to be zero: the network was read whole and the asset is one that read always covers (the native asset,
 * a pinned one, one of the loaded catalog), or the search for other tokens was complete too. Otherwise its absence says nothing. On Solana that search leaves out what
 * looks like an NFT (one unit, no decimals), so it proves nothing about an asset without decimals.
 */
function provedAbsent(subject: HoldingSubject, discovery: SnapshotNetworkCoverage['discovery']): boolean {
  if (subject.address === null || discovery === 'COMPLETE' && !(subject.network === 'solana' && subject.decimals === 0)) return true;
  const chain = networkIdentity(subject.network)?.chain;
  if (!chain) return false;
  try { return displayPriceAsset({ chainId: chain, address: subject.address, decimals: subject.decimals }) !== null || exactCatalogSymbol(chain, subject.address, subject.decimals) !== null; } catch { return false; }
}
/**
 * Protocols that can hold a debt. When one was read in part and the snapshot does not say a debt may be missing (`debtUnknown`), it only skipped a class of
 * positions it never searches, which the snapshot's own totals accept too; any other partial read leaves something out.
 */
const LENDING: ReadonlySet<string> = new Set(['Aave V3', 'Kamino Lend', 'Jupiter Lend']);
const readWhole = (scan: SnapshotProtocolCoverage) => scan.status === 'COMPLETE' || scan.status === 'PARTIAL' && LENDING.has(scan.protocol) && !scan.debtUnknown;
/** Whether something on this protocol may be in no total: a scan that failed, or one this deployment does not run on a network it does read. */
const scanGap = (scan: SnapshotProtocolCoverage) => scan.status === 'UNSUPPORTED' ? scan.notServed === true : !readWhole(scan);
/** Whether tokens of a network may be missing from the wallet: it was not read whole, or the search for the ones outside the catalog was tried and did not finish. */
const networkGap = (item: SnapshotNetworkCoverage) => item.status !== 'NOT_ENABLED' && (item.status !== 'COMPLETE' || item.discovery === 'PARTIAL' || item.discovery === 'UNAVAILABLE');
/**
 * Whether a row without a value makes its total a lower bound. A row marked as spam or as too thin a market never counts, and a token outside the catalog that nobody
 * prices (in the wallet, or as one side of a pool) is not money anyone vouches for: neither is a gap. A price that could not be asked for, an amount of a position that
 * was not read, a lending row and any asset of the catalog are.
 */
const valueGap = (row: SnapshotRow) => row.valueUsd === null && !markedRow(row)
  && (row.catalog || row.unpriced === 'PRICES_UNAVAILABLE' || row.kind !== 'LIQUID' && (row.kind !== 'LIQUIDITY' || row.unpriced !== 'NO_PRICE'));
/** A health factor without a debt is above every threshold a condition may name (`Reading.unbounded`). */
const NO_DEBT = 'POSITION_NO_DEBT', ABOVE_ANY_HEALTH_FACTOR = '1000000';
function walletReading(p: Predicate, snapshot: PortfolioSnapshot): Reading {
  const { rows, coverage, totals } = snapshot, networkOf = (network: string) => coverage.networks.find(item => item.network === network);
  const at = (network?: string) => (network ? networkOf(network)?.observedAt : null) ?? snapshot.oldestObservedAt ?? snapshot.observedAt;
  const value = (figure: string | null, network?: string): Reading => reading(figure, at(network), 'FLOFI_PORTFOLIO', snapshot.mocked);
  const inWallet = (row: SnapshotRow) => row.kind === 'LIQUID', inPositions = (row: SnapshotRow) => IN_POSITIONS.has(row.kind), isDebt = (row: SnapshotRow) => row.kind === 'DEBT';
  /**
   * A total of the snapshot, asked only once its parts have no gap. The snapshot withholds a zero beside a row it cannot value; by then such a row can only be one that
   * does not count, so when `counted` adds up to nothing the total is nothing, exactly as the same row leaves any other total as it is. `read`: there was something to read.
   */
  const total = (figure: string | null, counted: (row: SnapshotRow) => boolean, read: boolean): Reading => {
    if (figure !== null) return value(figure);
    const sum = valueOf(rows.filter(row => counted(row) && row.valueUsd !== null));
    return read && sum.ok && compareDecimals(sum.usd, '0') === 0 ? value('0') : failed('PORTFOLIO_TOTAL_WITHHELD');
  };
  const walletRead = coverage.networks.some(item => item.status === 'COMPLETE'), positionsRead = coverage.protocols.some(readWhole);
  /** A total stands on every network: one that failed leaves only a lower bound. A network this deployment does not read is outside the figure, as on the Portfolio page. */
  const walletPart = (): Failed | null => coverage.networks.some(networkGap) || rows.some(row => inWallet(row) && valueGap(row)) ? failed('PORTFOLIO_PARTIAL') : null;
  /** The same for positions, on the protocols that can hold what is counted: only a lending protocol holds a debt. */
  const positionPart = (counted: (row: SnapshotRow) => boolean, debtOnly = false): Failed | null => {
    const scans = coverage.protocols.filter(item => !debtOnly || LENDING.has(item.protocol));
    return scans.some(item => item.status === 'WALLET_UNVERIFIED') ? failed('PORTFOLIO_WALLET_UNVERIFIED') : scans.some(scanGap) || rows.some(row => counted(row) && valueGap(row)) ? failed('PORTFOLIO_PARTIAL') : null;
  };
  /** The wallet's own rows of one exact asset, or why there is none. */
  const holding = (subject: HoldingSubject, kinds: ReadonlySet<SnapshotRow['kind']>): { readonly ok: true; readonly rows: readonly SnapshotRow[] } | Failed => {
    const listed = rows.filter(row => row.asset.key === holdingKey(subject)), found = listed.filter(row => kinds.has(row.kind)), network = networkOf(subject.network);
    if (found.some(row => row.asset.decimals !== subject.decimals)) return failed('ASSET_IDENTITY_MISMATCH');
    if (found.length) return { ok: true, rows: found };
    // The wallet holds it as a receipt, which no total counts and nobody prices: its share is not zero, it is not known.
    if (listed.some(row => row.kind === 'RECEIPT')) return failed('NO_PRICE');
    if (network?.status !== 'COMPLETE') return failed(network?.status === 'NOT_ENABLED' ? 'PORTFOLIO_NETWORK_NOT_ENABLED' : 'PORTFOLIO_NETWORK_UNAVAILABLE');
    return provedAbsent(subject, network.discovery) ? { ok: true, rows: [] } : failed('HOLDING_NOT_FOUND');
  };
  const share = (part: readonly SnapshotRow[], network: string): Reading => {
    const partial = walletPart() ?? positionPart(inPositions), worth = valueOf(part);
    if (partial) return partial;
    if (!worth.ok) return worth;
    return totals.grossUsd === null ? failed('PORTFOLIO_TOTAL_WITHHELD') : compareDecimals(totals.grossUsd, '0') !== 1 ? failed('PORTFOLIO_EMPTY') : value(percentOf(worth.usd, totals.grossUsd), network);
  };
  /** Rows or risks of one position, or of every position of a protocol on a network when none is named. A scan that did not finish proves no absence. */
  const positions = <T extends { readonly network: string; readonly protocol: string | null; readonly positionId: string | null }>(subject: PositionSubject, items: readonly T[]) => {
    const found = items.filter(item => item.network === subject.network && item.protocol === subject.protocol && (subject.positionId === null || item.positionId === subject.positionId));
    const scan = coverage.protocols.find(item => item.network === subject.network && item.protocol === subject.protocol);
    const gap = scan && readWhole(scan) ? null : failed(scan?.status === 'WALLET_UNVERIFIED' ? 'PORTFOLIO_WALLET_UNVERIFIED' : 'POSITIONS_UNAVAILABLE');
    return { found, gap, /** An Aave or Solana lending position is a whole account: rows a scan could not read are part of it, so a figure of the rest is not a figure of it. */ whole: gap === null || !found.some(item => 'kind' in item && item.kind === 'SUPPLIED'), missing: found.length ? subject.positionId === null ? gap : null : gap ?? failed('POSITION_NOT_FOUND'), observedAt: scan?.observedAt ?? snapshot.observedAt };
  };
  /**
   * One figure of one position: with several debts and none named, FloFi does not choose which one the person meant. A snapshot states a risk only beside a debt, so a
   * position that supplies and owes nothing, in a scan that was read whole, has none to state and is not missing: `clear` is its figure. Without it, a rule that warned
   * of a debt would stay as fired after the debt is repaid, and the next dangerous one would say nothing.
   */
  const risk = (subject: PositionSubject, figure: (item: PortfolioSnapshot['risk'][number]) => string | null, clear: (observedAt: string) => Reading): Reading => {
    const { found, missing, observedAt } = positions(subject, snapshot.risk);
    if (found.length) {
      if (missing) return missing;
      if (found.length !== 1) return failed('POSITION_AMBIGUOUS');
      const read = figure(found[0]!);
      return read === null ? failed('POSITION_RISK_NOT_STATED') : reading(read, observedAt, 'FLOFI_PORTFOLIO', snapshot.mocked);
    }
    const held = positions(subject, rows.filter(row => inPositions(row) || isDebt(row)));
    if (!held.found.length || held.gap) return held.gap ?? failed('POSITION_NOT_FOUND');
    const owes = held.found.some(row => isDebt(row) && !(row.units !== null && /^0+$/.test(row.units)));
    return owes || !held.found.some(row => row.kind === 'SUPPLIED') ? failed('POSITION_RISK_NOT_STATED') : clear(observedAt);
  };
  const stated = (figure: string) => (observedAt: string): Reading => reading(figure, observedAt, 'FLOFI_PORTFOLIO', snapshot.mocked);
  switch (p.metric) {
    case 'BALANCE': {
      const held = holding(p.subject, HELD);
      if (!held.ok) return held;
      // The balance a person sees: a Stock Token's or a scaled token's own display amount where it differs from the raw units.
      const units = held.rows.map(row => row.displayUnits === undefined ? row.units : row.displayUnits);
      if (units.some(item => item === null || !/^[0-9]{1,78}$/.test(item))) return failed('BALANCE_UNAVAILABLE');
      return value(formatScaled(units.reduce((sum, item) => sum + BigInt(item!), 0n), p.subject.decimals), p.subject.network);
    }
    case 'BALANCE_USD': {
      const held = holding(p.subject, HELD), worth = held.ok ? valueOf(held.rows) : held;
      return worth.ok ? value(worth.usd, p.subject.network) : worth;
    }
    case 'ASSET_ALLOCATION': { const held = holding(p.subject, ASSETS); return held.ok ? share(held.rows, p.subject.network) : held; }
    // Unpriced rows stay out of both sides, as in the Portfolio's own shares.
    case 'NETWORK_ALLOCATION': return share(rows.filter(row => ASSETS.has(row.kind) && row.network === p.subject.network && row.valueUsd !== null), p.subject.network);
    case 'IDLE_USD': return walletPart() ?? total(totals.walletUsd, inWallet, walletRead);
    case 'DEFI_USD': return positionPart(inPositions) ?? total(totals.defiUsd, inPositions, positionsRead);
    case 'DEBT_USD': return positionPart(isDebt, true) ?? total(totals.debtUsd, isDebt, positionsRead);
    case 'NET_USD': { const counted = (row: SnapshotRow) => inWallet(row) || inPositions(row) || isDebt(row); return walletPart() ?? positionPart(counted) ?? total(totals.netUsd, counted, walletRead && positionsRead); }
    // Aave's own ratio has no limit without a debt. No other protocol states one, so FloFi does not say what theirs would be.
    case 'HEALTH_FACTOR': return risk(p.subject, item => item.healthFactor, observedAt => p.subject.protocol !== 'Aave V3' ? failed('POSITION_RISK_NOT_STATED')
      : { ok: true, value: ABOVE_ANY_HEALTH_FACTOR, unbounded: NO_DEBT, observedAt, source: 'FLOFI_PORTFOLIO', evidence: evidenceOf(snapshot.mocked) });
    case 'LTV': return risk(p.subject, item => item.ltvBps === null ? null : formatScaled(BigInt(item.ltvBps), 2), stated('0'));
    // How far, in percent, the collateral's value can fall before the position reaches its liquidation limit: (limit − LTV) / limit.
    case 'LIQUIDATION_DISTANCE': return risk(p.subject, item => item.ltvBps === null || item.liquidationLtvBps === null ? null : percentOf(String(item.liquidationLtvBps - item.ltvBps), String(item.liquidationLtvBps)), stated('100'));
    case 'POSITION_APY': {
      const { found, missing, gap, whole, observedAt } = positions(p.subject, rows.filter(row => row.kind === 'SUPPLIED'));
      if (missing || !whole) return missing ?? gap!;
      if (found.length !== 1) return failed('POSITION_AMBIGUOUS');
      return found[0]!.apyPercent === null ? failed('YIELD_NOT_STATED') : reading(found[0]!.apyPercent, observedAt, 'FLOFI_PORTFOLIO', snapshot.mocked);
    }
    case 'POSITION_USD': case 'COLLECTABLE_FEES_USD': {
      const all = positions(p.subject, rows.filter(inPositions)), fees = p.metric === 'COLLECTABLE_FEES_USD';
      if (all.missing || !all.whole) return all.missing ?? all.gap!;
      const part = fees ? positions(p.subject, rows.filter(row => row.kind === 'COLLECTABLE_FEE')).found : all.found;
      // A position whose fees were not read is not a position without fees, alone or among the ones a sum is of.
      if (!all.found.every(position => part.some(row => row.positionId === position.positionId))) return failed('POSITION_FEES_NOT_READ');
      const worth = valueOf(part);
      return worth.ok ? reading(worth.usd, all.observedAt, 'FLOFI_PORTFOLIO', snapshot.mocked) : worth;
    }
    default: return failed('CONDITION_METRIC_UNAVAILABLE');
  }
}

export function createConditionObserver(deps: ConditionObserverDeps): ConditionObserver {
  const shared = memo(), once = <T>(now: Date, key: string, read: () => Promise<T>, ok: (value: T) => boolean) => shared((deps.now?.() ?? now).getTime(), key, read, ok);
  const available = new Set<Metric>([...deps.price.assets.length || deps.tokens ? PRICE_METRICS : [], ...deps.price.assets.includes('USDC') || deps.price.assets.includes('USDT') ? ['PEG_DEVIATION' as const] : [],
    ...deps.yields ? YIELD_METRICS : [], ...deps.yields && deps.yieldHistory ? ['TVL_CHANGE' as const] : [], ...deps.portfolio ? WALLET_METRICS : []]);
  const metrics: ReadonlySet<Metric> = new Set(METRICS.filter(metric => available.has(metric)));

  // ── Prices ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  /** Every price the rule needs, tokens in one batch. The bound on age is the source's own (a stablecoin feed's is its heartbeat). */
  async function pricesOf(subjects: readonly PriceSubject[], now: Date): Promise<ReadonlyMap<string, Price>> {
    const wanted = new Map(subjects.map(subject => [priceSubjectKey(subject), subject])), prices = new Map<string, Promise<Price>>();
    const tokens: MarketToken[] = [], asked = (code: string): Failed => failed(`PRICE_${code}`);
    let batch: ReturnType<TokenPriceSource['observe']> | null = null;
    for (const [key, subject] of wanted) {
      if (subject.asset === 'TOKEN') {
        const source = deps.tokens, { token } = subject;
        if (!source) { prices.set(key, Promise.resolve(failed('PRICE_SOURCE_OFF'))); continue; }
        prices.set(key, once<Price>(now, `price:${key}`, () => {
          tokens.push(token);
          return bounded<Price>(async () => {
            // The first token to wait starts the one request, after every other token of this evaluation joined the list.
            await Promise.resolve();
            const result = (await (batch ??= source.observe(tokens, now))).get(marketTokenKey(token));
            if (!result) return failed('PRICE_NOT_STATED');
            if (!result.ok) return failed(result.code);
            const o = result.observation;
            return { ok: true, usd: o.priceUsd, observedAt: o.observedAt, source: o.source, mocked: o.evidence === 'MOCKED' };
          }, asked);
        }, price => price.ok));
      } else {
        const { asset } = subject;
        prices.set(key, deps.price.id === 'off' ? Promise.resolve(failed('PRICE_SOURCE_OFF')) : once<Price>(now, `price:${key}`, () => bounded<Price>(async () => {
          const result = await deps.price.observe(asset, now);
          if (!result.ok) return failed(result.code);
          const o = result.observation;
          return { ok: true, usd: o.priceUsd, observedAt: o.observedAt, source: o.source, mocked: o.evidence === 'MOCKED' };
        }, asked), price => price.ok));
      }
    }
    const read = new Map<string, Price>();
    for (const [key, price] of prices) {
      const value = await price, { asset } = wanted.get(key)!;
      // Judged at this evaluation's instant, not when it was first read.
      const current = value.ok && tokenObservationFresh(value, now, asset === 'TOKEN' ? deps.tokens?.maxAgeMs ?? 0 : feedMaxAgeMs(asset, deps.price.maxAgeMs));
      read.set(key, !value.ok || current ? value : failed('PRICE_STALE'));
    }
    return read;
  }
  const priceSubjects = (p: Predicate): readonly PriceSubject[] => p.metric === 'PRICE' || p.metric === 'PRICE_CHANGE' || p.metric === 'PEG_DEVIATION' ? [p.subject]
    : p.metric === 'PRICE_DIFFERENCE' ? [p.subject, p.right] : [];
  function priceReading(p: Predicate, prices: ReadonlyMap<string, Price>): Reading {
    const [left, right] = priceSubjects(p).map(subject => prices.get(priceSubjectKey(subject)) ?? failed('READING_MISSING'));
    if (!left?.ok) return left ?? failed('READING_MISSING');
    if (right && !right.ok) return right;
    const of = (value: string | null) => reading(value, right?.ok ? older(left.observedAt, right.observedAt) : left.observedAt, right?.ok ? joined(left.source, right.source) : left.source, left.mocked || Boolean(right?.ok && right.mocked));
    const from = (reference: string) => { const change = subtractDecimals(left.usd, reference); return of(change === null ? null : percentOf(change, reference)); };
    switch (p.metric) {
      case 'PRICE': return of(left.usd);
      case 'PRICE_CHANGE': return from(p.reference);
      case 'PRICE_DIFFERENCE': return right?.ok ? from(right.usd) : failed('READING_MISSING');
      case 'PEG_DEVIATION': { const away = subtractDecimals(left.usd, '1'); return of(away === null ? null : percentOf(away.replace('-', ''), '1')); }
      default: return failed('READING_MISSING');
    }
  }

  // ── Yields ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  type Rate = { readonly ok: true; readonly market: YieldMarket; readonly observedAt: string } | Failed;
  /** The market's own time, or when it was retrieved if its source states none; too old for its kind of source is not used. */
  function rated(market: YieldMarket, now: Date): Rate {
    const observedAt = market.observedAt ?? market.retrievedAt;
    return fresh(observedAt, now, market.source === 'FLOFI_ONCHAIN' ? MAX_AGE_MS.chainYield : MAX_AGE_MS.providerYield) ? { ok: true, market, observedAt } : failed('YIELD_STALE');
  }
  /** Why an exact market is absent: its source's own state, never "0%". */
  function absent(id: string, result: YieldMarketsResult): Failed {
    const status = result.sources.find(source => source.source === (id.startsWith('defillama:') ? 'DEFILLAMA' : 'FLOFI_ONCHAIN'));
    const [kind, first = ''] = id.split(':'), group = kind === 'aave-v3' ? { protocol: kind, network: first } : { protocol: solanaLendingMarketById(first)?.profile.protocol, network: 'solana' };
    const state = status?.parts?.find(part => part.network === group.network && part.protocol === group.protocol)?.status ?? status?.status;
    return failed(state === 'DISABLED' ? 'YIELD_SOURCE_DISABLED' : !state || state === 'UNAVAILABLE' || state === 'PARTIAL' ? 'YIELD_SOURCE_UNAVAILABLE' : 'YIELD_MARKET_NOT_FOUND');
  }
  async function ratesOf(subjects: readonly YieldSubject[], now: Date): Promise<ReadonlyMap<string, Rate>> {
    const port = deps.yields, wanted = new Map(subjects.map(subject => [yieldSubjectKey(subject), subject])), rates = new Map<string, Promise<Rate>>();
    const ids: string[] = [], late = (code: string): Failed => failed(`YIELD_${code}`);
    let batch: Promise<YieldMarketsResult> | null = null;
    if (port) for (const [key, subject] of wanted) rates.set(key, subject.kind === 'MARKET'
      ? once<Yields>(now, `yield:${key}`, () => { ids.push(subject.id); return bounded<Yields>(async () => { await Promise.resolve(); return batch ??= port.byId(ids); }, late); },
        result => !('ok' in result) && result.markets.some(market => market.id === subject.id)).then(result => {
          if ('ok' in result) return result;
          const market = result.markets.find(item => item.id === subject.id);
          return market ? rated(market, now) : absent(subject.id, result);
        })
      // Lending only: that is what a deposit compares, and a list cut at its limit must not lose a market to pools that pay more.
      : once<Yields>(now, `yield:${key}`, () => bounded<Yields>(() => port.markets({ asset: { network: null, address: null, symbol: subject.asset }, ...subject.networks.length ? { networks: subject.networks } : {},
        categories: ['LENDING'], executableOnly: true, sort: 'APY', limit: 50 }), late), result => !('ok' in result) && result.sources.every(source => source.source !== 'FLOFI_ONCHAIN' || source.status === 'OK')).then(result => {
        if ('ok' in result) return result;
        // "The best" needs every market it is the best of: one group that could not be read may hold it.
        const chain = result.sources.find(source => source.source === 'FLOFI_ONCHAIN');
        if (chain?.status !== 'OK') return failed(chain?.status === 'DISABLED' ? 'YIELD_SOURCE_DISABLED' : 'YIELD_SOURCE_UNAVAILABLE');
        const offers = result.markets.filter(market => market.execution.kind === 'EXECUTABLE' && market.execution.action === 'supply' && market.execution.asset === subject.asset && !market.outlier
          && market.id !== subject.except && (!subject.networks.length || subject.networks.includes(market.network)));
        // The same holds for one market: FloFi would use it, its rate was not read, and it may be the best one.
        if (offers.some(market => market.apy === null)) return failed('YIELD_SOURCE_UNAVAILABLE');
        const best = offers.reduce<YieldMarket | null>((top, market) => top === null || compareDecimals(market.apy, top.apy) === 1 ? market : top, null);
        return best ? rated(best, now) : failed('YIELD_MARKET_NOT_FOUND');
      }));
    const read = new Map<string, Rate>();
    for (const key of wanted.keys()) read.set(key, port ? await rates.get(key)! : failed('YIELD_SOURCE_UNAVAILABLE'));
    return read;
  }
  const yieldSubjects = (p: Predicate): readonly YieldSubject[] => p.metric === 'APY' || p.metric === 'APY_BASE' || p.metric === 'APY_REWARD' || p.metric === 'TVL' ? [p.subject]
    : p.metric === 'APY_DIFFERENCE' ? [p.subject, p.right] : [];
  function yieldReading(p: Predicate, rates: ReadonlyMap<string, Rate>): Reading {
    const [left, right] = yieldSubjects(p).map(subject => rates.get(yieldSubjectKey(subject)) ?? failed('READING_MISSING'));
    if (!left?.ok) return left ?? failed('READING_MISSING');
    if (right && !right.ok) return right;
    const { market } = left, second = right?.ok ? right.market : null, mocked = Boolean(market.mocked || second?.mocked);
    const of = (value: string | null): Reading => value === null ? failed('YIELD_NOT_STATED')
      : reading(value, right?.ok ? older(left.observedAt, right.observedAt) : left.observedAt, second ? joined(market.source, second.source) : market.source, mocked);
    switch (p.metric) {
      case 'APY': return of(market.apy);
      case 'APY_BASE': return of(market.apyBase);
      // A reward rate, or a size the chain read could not value, is the provider's own figure (`YieldMarket.enrichment`): it carries that name and that age.
      case 'APY_REWARD': return enrichedReading(market, market.apyReward, market.enrichment?.apyReward ?? null, of);
      case 'TVL': return enrichedReading(market, market.tvlUsd, market.enrichment?.tvlUsd ?? null, of);
      case 'APY_DIFFERENCE': return of(market.apy === null || !second || second.apy === null ? null : subtractDecimals(market.apy, second.apy));
      default: return failed('READING_MISSING');
    }
  }
  /** `figure` as the market's own, unless it is exactly the provider's: then it is dated and named as the provider's, and refused when the provider's list is stale. */
  function enrichedReading(market: YieldMarket, figure: string | null, provider: string | null, of: (value: string | null) => Reading): Reading {
    const other = market.enrichment;
    if (figure === null || !other || provider === null || provider !== figure) return of(figure);
    return other.stale ? failed('YIELD_STALE') : reading(figure, other.observedAt ?? other.retrievedAt, 'DEFILLAMA', Boolean(market.mocked));
  }
  /** The signed percent change of a market's TVL over `days`: from the daily point closest to `days` before the newest one (never more than HISTORY_SLACK_MS from it). */
  async function tvlChange(id: string, days: number, now: Date): Promise<Reading> {
    const port = deps.yields;
    if (!port || !deps.yieldHistory) return failed('YIELD_HISTORY_UNAVAILABLE');
    const result = await once<YieldHistoryResult | Failed>(now, `history:${id}:${days}`, () => bounded<YieldHistoryResult | Failed>(() => port.history(id, days + 2), code => failed(`YIELD_${code}`)), value => value.ok);
    if (!result.ok) return failed(result.code === 'HISTORY_UNAVAILABLE' || result.code === 'SOURCE_DISABLED' ? 'YIELD_HISTORY_UNAVAILABLE' : result.code === 'MARKET_UNKNOWN' ? 'YIELD_MARKET_NOT_FOUND'
      : result.code === 'SOURCE_UNAVAILABLE' ? 'YIELD_SOURCE_UNAVAILABLE' : result.code);
    if (result.stale) return failed('YIELD_STALE');
    const points = result.points.filter(point => point.tvlUsd !== null && !Number.isNaN(Date.parse(point.at))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)), last = points.at(-1);
    if (!last || !fresh(last.at, now, MAX_AGE_MS.history)) return failed('YIELD_STALE');
    const target = Date.parse(last.at) - days * DAY_MS, away = (at: string) => Math.abs(Date.parse(at) - target);
    const first = points.slice(0, -1).reduce<(typeof points)[number] | null>((near, point) => near === null || away(point.at) < away(near.at) ? point : near, null);
    if (!first || away(first.at) > HISTORY_SLACK_MS) return failed('YIELD_HISTORY_GAP');
    const change = subtractDecimals(last.tvlUsd, first.tvlUsd);
    return reading(change === null ? null : percentOf(change, first.tvlUsd), last.at, result.source, false);
  }

  // ── The owner's own wallet ───────────────────────────────────────────────────────────────────────────────────────────────────────────
  async function snapshotOf(owner: { readonly namespace: string; readonly address: string }, now: Date): Promise<{ readonly ok: true; readonly snapshot: PortfolioSnapshot } | Failed> {
    const read = deps.portfolio, { namespace, address } = owner;
    if (!read || (namespace !== 'eip155' && namespace !== 'solana')) return failed('PORTFOLIO_UNAVAILABLE');
    const result = await once<PortfolioSnapshotResult>(now, `portfolio:${namespace}:${address}`, () => bounded<PortfolioSnapshotResult>(() => read({ namespace, address }), code => failed(`PORTFOLIO_${code}`), SNAPSHOT_BUDGET_MS), value => value.ok);
    if (!result.ok) return failed(result.code);
    const { snapshot } = result, same = (wallet: PortfolioSnapshot['wallets'][number]) => wallet.namespace === namespace && (namespace === 'eip155' ? wallet.address.toLowerCase() === address.toLowerCase() : wallet.address === address);
    // A rule reads one wallet, its owner's. An answer about anything else is not used.
    if (snapshot.wallets.length !== 1 || !same(snapshot.wallets[0]!)) return failed('PORTFOLIO_WALLET_MISMATCH');
    return fresh(snapshot.observedAt, now, MAX_AGE_MS.portfolio) ? { ok: true, snapshot } : failed('PORTFOLIO_STALE');
  }

  return Object.freeze({
    metrics: () => metrics,
    async observe({ owner, predicates, now }: Parameters<ConditionObserver['observe']>[0]) {
      const wallet = predicates.some(p => WALLET_METRICS.includes(p.metric)) ? snapshotOf(owner, now) : null;
      const [prices, rates, snapshot] = await Promise.all([pricesOf(predicates.flatMap(priceSubjects), now), ratesOf(predicates.flatMap(yieldSubjects), now), wallet]);
      const read = await Promise.all(predicates.map(async (p): Promise<readonly [string, Reading]> => {
        try {
          if (!metrics.has(p.metric)) return [p.id, failed('CONDITION_METRIC_UNAVAILABLE')];
          // Whatever the wallet holds, or whether it was read at all: this comparison cannot be made.
          if ((p.metric === 'BALANCE' || p.metric === 'BALANCE_USD' || p.metric === 'ASSET_ALLOCATION') && POSITION_TOKENS.has(holdingKey(p.subject))) return [p.id, failed('HOLDING_IS_POSITION')];
          if (p.metric === 'TVL_CHANGE') return [p.id, await tvlChange(p.subject.id, p.days, now)];
          if (priceSubjects(p).length) return [p.id, priceReading(p, prices)];
          if (yieldSubjects(p).length) return [p.id, yieldReading(p, rates)];
          return [p.id, !snapshot ? failed('PORTFOLIO_UNAVAILABLE') : snapshot.ok ? walletReading(p, snapshot.snapshot) : snapshot];
        } catch { return [p.id, failed('READING_FAILED')]; }
      }));
      return new Map(read);
    },
  } satisfies ConditionObserver);
}
