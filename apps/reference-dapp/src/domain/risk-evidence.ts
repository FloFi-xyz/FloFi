// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-RISK-INTELLIGENCE-001 (P01): what is known of the risks of an asset, an order or a loan, from the readers FloFi already has. It is evidence, one item for each thing, and never a verdict: no score, no
 * class, no "safe", and nothing here refuses or limits an operation.
 *
 *   FACT         what a source states, or arithmetic on past prices alone. With its source, and the time it was read
 *   ESTIMATE     FloFi's own arithmetic on such facts about something that did not happen: an order of this size against a pool, a price that falls to a liquidation
 *   UNAVAILABLE  what no source stated or could be read. It is said, and it never means that the risk is not there
 *
 * The same items stand in the answer to "what are the risks" (`server/copilot-risk-tool.ts`) and beside a tested strategy (`backtest-text.ts`). Pure: no read, clock, wallet or model.
 */
import type { AaveReserveStatus } from '@defi-workflow-engine/reference-compiler';
import type { OnchainTokenMarket, OnchainTokenMetadata } from './onchain-market.ts';
import { DAY_MS, seriesFigure, type DailyClose } from './price-series.ts';
import { roundedDecimal } from './backtest.ts';
import { valueCurve } from './value-curve.ts';
import { AMOUNT_SCALE, decimalFromNumber, parseScaled } from '../automations/decimal.ts';
import { EVM_NETWORKS } from '@defi-workflow-engine/action-registry';
import { ETHER } from '@defi-workflow-engine/workflow-contracts';

/** The tool that answers with it (`server/copilot-risk-tool.ts`). Its name is here because the agent, which passes it the conversation, loads none of the readers behind it. */
export const COPILOT_RISK_TOOL_NAME = 'check_risks';
export const RISK_CODES = ['NO_ISSUER', 'MINT_AUTHORITY', 'FREEZE_AUTHORITY', 'ISSUER_POWERS', 'HONEYPOT_FLAG', 'TOP_HOLDERS', 'DEVELOPER_HOLDING', 'LAUNCHPAD', 'POOL_LIQUIDITY', 'ORDER_SHARE', 'LARGEST_FALL', 'VOLATILITY', 'LENDING_LIMITS', 'LIQUIDATION_FALL', 'PRICE_HISTORY', 'TOKEN_DATA'] as const;
export type RiskCode = (typeof RISK_CODES)[number];
export type RiskKind = 'FACT' | 'ESTIMATE' | 'UNAVAILABLE';
export type RiskEvidence = { readonly kind: RiskKind; readonly code: RiskCode; readonly values: Readonly<Record<string, number | string | boolean>>; readonly source: string | null; /** ISO time of the reading, or the UTC date of the newest close. */ readonly asOf: string | null; /** The source did not answer now: this is its last answer, of that time. */ readonly stale?: true };
/** A reading and when its source gave it; null when it did not. */
export type RiskRead<T> = { readonly data: T; readonly retrievedAt: string; readonly stale?: boolean } | null;
/** What CoinGecko states of one token. `unknown`: it answered, and does not know the token. */
export type TokenRisk = { readonly metadata: RiskRead<OnchainTokenMetadata>; readonly market: RiskRead<OnchainTokenMarket>; readonly unknown?: true };
export const UNREAD: TokenRisk = Object.freeze({ metadata: null, market: null });

const SOURCE = 'CoinGecko', HISTORY = 'CoinGecko, daily closes';
const none = (code: RiskCode): RiskEvidence => ({ kind: 'UNAVAILABLE', code, values: {}, source: null, asOf: null });
/** The figures of an answer of the risk tool, each as what it is. */
export function riskFigures(output: Readonly<Record<string, unknown>>): readonly ({ readonly percent: number } | { readonly amount: number })[] {
  const items = Array.isArray(output.evidence) ? output.evidence as readonly { readonly values?: Readonly<Record<string, unknown>> }[] : [];
  return items.flatMap(({ values = {} }) => Object.entries(values).flatMap(([name, value]) => typeof value !== 'number' ? [] : [/percent/i.test(name) ? { percent: value } : { amount: value }]));
}
/** Where what was said of a risk comes from and when it was read, one line for each source, whatever the words beside it say. */
export function riskSourceLines(outputs: readonly Readonly<Record<string, unknown>>[], language: 'EN' | 'PT'): readonly string[] {
  const found = new Map<string, string>();
  // The oldest reading of each source: a newer one beside it would make the others look as new.
  const old = new Set<string>();
  for (const { evidence } of outputs) if (Array.isArray(evidence)) for (const { source, asOf, stale } of evidence as readonly RiskEvidence[]) if (source && asOf) { if (!found.has(source) || asOf < found.get(source)!) found.set(source, asOf); if (stale) old.add(source); }
  return [...found].map(([source, asOf]) => `${language === 'PT' ? 'Fonte' : 'Source'}: ${language === 'PT' ? source.replace('daily closes', 'fechamentos diários').replace('read on chain', 'lido na rede') : source}, ${asOf.length > 10 ? `${asOf.slice(0, 16).replace('T', ' ')} UTC` : asOf}${old.has(source) ? language === 'PT' ? ', última resposta da fonte' : ', the last answer of the source' : ''}.`);
}
const share = (part: number, whole: number): number => { const percent = part / whole * 100; return percent >= 0.01 ? Math.round(percent * 100) / 100 : Number(percent.toPrecision(1)); };

/** Where each coin is the network's own. Anywhere else a balance under its name is a token somebody issued. */
const HOME: Readonly<Record<string, readonly string[]>> = Object.freeze({ ETH: EVM_NETWORKS.profiles.filter(({ native }) => native.slip44 === ETHER.slip44).map(({ key }) => key), SOL: ['solana'], BTC: [] });
/** A coin of its own network: nobody issues it by a contract that could mint more or freeze a balance. `network`: the one that was asked about, when one was. */
export const nativeEvidence = (coin: string, network: string | null = null): RiskEvidence => !HOME[coin] || network !== null && !HOME[coin].includes(network) ? none('ISSUER_POWERS') : { kind: 'FACT', code: 'NO_ISSUER', values: { coin }, source: null, asOf: null };
/**
 * What CoinGecko states of a token by its exact address: who can still mint or freeze it, its flag for tokens that cannot be sold, how much its largest holders have, and the liquidity there is. `orderUsd`: what one operation would
 * use, held against the largest pool. Who can mint or freeze is stated for Solana alone: on another network an answer about it says nothing of the contract.
 */
export function tokenEvidence({ metadata, market, unknown }: TokenRisk, { network, orderUsd }: { readonly network: string; readonly orderUsd: number | null }): readonly RiskEvidence[] {
  if (!metadata && !market) return [unknown ? { kind: 'FACT', code: 'TOKEN_DATA', values: { known: false }, source: null, asOf: null } : none('TOKEN_DATA')];
  const items: RiskEvidence[] = [], fact = (code: RiskCode, values: RiskEvidence['values'], read: RiskRead<unknown>, asOf: string | null = null) => items.push({ kind: 'FACT', code, values, source: SOURCE, asOf: asOf ?? read!.retrievedAt, ...read!.stale ? { stale: true } : {} });
  const { mintAuthority = null, freezeAuthority = null, honeypot = null, holderDistribution = null, developerHoldingPercentage = null, launchpad = null, holdersUpdatedAt = null } = metadata?.data ?? {};
  if (network !== 'solana' || mintAuthority === null && freezeAuthority === null) items.push(none('ISSUER_POWERS'));
  else for (const [code, present] of [['MINT_AUTHORITY', mintAuthority], ['FREEZE_AUTHORITY', freezeAuthority]] as const) if (present === null) items.push(none(code)); else fact(code, { present }, metadata);
  if (honeypot === 'yes' || honeypot === 'no') fact('HONEYPOT_FLAG', { flagged: honeypot === 'yes' }, metadata); else items.push(none('HONEYPOT_FLAG'));
  const top = holderDistribution?.find(({ bucket }) => bucket === 'top_10')?.percentage ?? null;
  if (top === null) items.push(none('TOP_HOLDERS')); else fact('TOP_HOLDERS', { percent: Math.round(top * 100) / 100 }, metadata, holdersUpdatedAt);
  if (developerHoldingPercentage !== null) fact('DEVELOPER_HOLDING', { percent: Math.round(developerHoldingPercentage * 100) / 100 }, metadata);
  if (launchpad?.completed === false) fact('LAUNCHPAD', { completed: false }, metadata);
  const stated = (market?.data.topPools ?? []).flatMap(({ liquidityUsd }) => liquidityUsd ?? []), largest = Math.max(0, ...stated);
  if (!stated.length) items.push(none('POOL_LIQUIDITY'));
  else {
    fact('POOL_LIQUIDITY', { largestPoolUsd: Math.round(largest) }, market);
    if (orderUsd !== null && largest > 0) items.push({ kind: 'ESTIMATE', code: 'ORDER_SHARE', values: { orderUsd, largestPoolUsd: Math.round(largest), percent: share(orderUsd, largest) }, source: SOURCE, asOf: market!.retrievedAt, ...market!.stale ? { stale: true } : {} });
  }
  return items;
}
/** How long the volatility of an asset is measured over here. It is said with the figure. */
export const RISK_DAYS = 30;
/** What the price did over the closes there are. It is past, and says nothing of what comes. */
export function priceEvidence(closes: readonly DailyClose[], now: number): readonly RiskEvidence[] {
  const curve = valueCurve(), priced = closes.flatMap(({ day, price }) => { const text = decimalFromNumber(price, AMOUNT_SCALE); return text === null ? [] : [{ day, value: parseScaled(text, AMOUNT_SCALE)! }]; });
  if (priced.length < 2) return [none('PRICE_HISTORY')];
  for (const { day, value } of priced) curve.add(day, value);
  const date = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10), { fall } = curve.figures(), asOf = date(priced.at(-1)!.day), period = { from: date(priced[0]!.day), to: asOf }, moved = seriesFigure('VOLATILITY', RISK_DAYS, now, closes);
  return [{ kind: 'FACT', code: 'LARGEST_FALL', values: { percent: Number(roundedDecimal(fall?.percent ?? '0', 2)), ...period, ...fall ? { high: date(fall.from), low: date(fall.to) } : {} }, source: HISTORY, asOf },
    moved.ok ? { kind: 'FACT', code: 'VOLATILITY', values: { percentPerYear: Number(roundedDecimal(moved.value, 2)), days: RISK_DAYS }, source: HISTORY, asOf: date(moved.day) } : none('VOLATILITY')];
}
/** The reserve of a lending market as its pool states it now. */
type Reserve = Pick<AaveReserveStatus, 'ltvBps' | 'liquidationThresholdBps' | 'complete' | 'collateralEligible' | 'listed' | 'verified' | 'active' | 'frozen' | 'paused' | 'isolated'>;
/** What a lending market lets this asset back, and how far its price has to fall for a loan at that limit, in dollars, to be liquidated. A loan below the limit has more room, and one of the person's own is in their own report. */
export function lendingEvidence(read: 'NOT_LISTED' | { readonly reserve: Reserve; readonly observedAt: string; /** The reserve that stands for the asset, when it has another name: ether is lent as WETH. */ readonly as?: string } | null): readonly RiskEvidence[] {
  if (read === 'NOT_LISTED') return [{ kind: 'FACT', code: 'LENDING_LIMITS', values: { listed: false }, source: 'Aave V3, read on chain', asOf: null }];
  if (!read || read.reserve.complete === false || !read.reserve.listed || !read.reserve.verified) return [none('LENDING_LIMITS')];
  const { ltvBps, liquidationThresholdBps, active, frozen, paused, isolated } = read.reserve, open = active && !frozen && !paused, collateralEligible = read.reserve.collateralEligible && open, about = { source: 'Aave V3, read on chain', asOf: read.observedAt };
  return [{ kind: 'FACT', code: 'LENDING_LIMITS', values: { collateral: collateralEligible && ltvBps > 0, maxLtvPercent: ltvBps / 100, liquidationThresholdPercent: liquidationThresholdBps / 100, open, isolated, ...read.as ? { reserve: read.as } : {} }, ...about },
    ...collateralEligible && ltvBps > 0 && liquidationThresholdBps > ltvBps ? [{ kind: 'ESTIMATE' as const, code: 'LIQUIDATION_FALL' as const, values: { atMaxLtvPercent: Math.floor((1 - ltvBps / liquidationThresholdBps) * 10_000) / 100 }, ...about }] : []];
}
/** What a person has to know before they rely on a tested strategy: what somebody else can do to the token, and what could not be read. The rest is there for who asks. */
export const materialEvidence = (items: readonly RiskEvidence[]): readonly RiskEvidence[] => items.filter(({ kind, code, values }) => kind === 'UNAVAILABLE' || code === 'TOKEN_DATA' || code === 'POOL_LIQUIDITY' && values.largestPoolUsd === 0 ? code === 'TOKEN_DATA' || code === 'ISSUER_POWERS' || code === 'POOL_LIQUIDITY'
  : (code === 'MINT_AUTHORITY' || code === 'FREEZE_AUTHORITY') && values.present === true || code === 'HONEYPOT_FLAG' && values.flagged === true || code === 'LAUNCHPAD' || code === 'TOP_HOLDERS' || code === 'ORDER_SHARE');
