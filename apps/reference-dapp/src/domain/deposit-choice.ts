// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-008 (P01): where a deposit goes when the person said what and how much and not the network, the protocol or either. It joins three things FloFi already had and decides nothing new about any:
 *
 *   markets    the registered lending markets of this exact asset, read by `server/yield-service.ts`. Research, closed and unread ones are not options, and neither is a pool: that is another exposure
 *   the way    `fundSpend`: the balance where the market is, or the bridges and swaps that complete it, with every network fee, under the one quote budget of the turn
 *   the choice `bestRoute` with the profiles of UFA-007. What a deposit earns over the time it is left is part of its result, so a higher rate wins only when it pays for getting there
 *
 * Eligibility comes first: a market that does not take the amount, could not give it back today, has an unusual rate, or whose way cannot be paid is never scored. What was said is kept: a network, a protocol or the
 * network the money is on narrow the options and are never traded for a better figure.
 *
 * A rate is today's and it changes: what it would earn is an estimate, never a promise, and rewards inside it are left out of the conservative side. Without a time, the options are compared over every length from
 * `SHORTEST_DAYS` to `LONGEST_DAYS`. When one wins all of them it is taken. When the answer changes with the time, the time is what is asked.
 *
 * Pure but for the quotes its caller reads. It moves, reserves and approves nothing, and no figure of it is told to a model.
 */
import { AAVE_V3_MARKETS, SOLANA_LENDING_PROFILES, solanaLendingAssetOf } from '@defi-workflow-engine/action-registry';
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import { shortcutAnswer } from './amount-shortcuts';
import { parseLocalCommand, type Command } from './commands';
import type { CopilotLendingProtocol } from './copilot-intent';
import { unitsWorth, type FinancialAmount, type Signers } from './financial-intent';
import { fundingSignatures, fundingSpend, fundSpend, quoteSession, routeSeconds, spendPrice, stepFeeIn, worthOf, type FeeContext, type FundingOutcome, type FundingPlan, type FundingReader, type FundingSpend } from './funding-plan';
import { initialWorkflow } from './initial-workflow';
import { lookupAsset } from './intelligence/asset-resolution';
import { bestRoute, type RouteMetrics, type RouteProfile } from './intelligence/route-policy';
import { networkLines, totalOf, wayRank, type FeeWay } from './network-fees';
import { networkIdentity } from './network-registry';
import { platformFeeAmount } from '../platform-fee/policy';
import type { PortfolioSnapshot } from './portfolio-snapshot';
import { amountUnits, assetIdentity } from './spendable-balance';
import { formatUsdMillionths } from './usd-estimate';
import { kaminoDepositIn } from './kamino-account';
import { yieldFlags } from './yield-comparison';
import { aaveSupplyExecution, solanaSupplyExecution, solanaYieldMarket, yieldRequestWithAmounts } from './yield-execution';
import { ratePercent, YIELD_FLAG_WORDS } from './yield-text';
import { aaveYieldId, APY_DIGITS, decimalUnits, solanaLendingYieldId, yieldAssetKey, type YieldMarket } from './yield-market';

export type DepositAsk = { /** As the person named it. */ readonly asset: string; readonly amount: Exclude<FinancialAmount, { readonly kind: 'SHARE' }>;
  /** Where the deposit was said to be, by registry key. Null: not said. */ readonly network: string | null; readonly protocol: CopilotLendingProtocol | null;
  /** The network the money was said to be on: no other balance pays for it. */ readonly from: string | null; /** How long it is to stay. Null: not said. */ readonly days: number | null; readonly profile: RouteProfile };
export type DepositOption = { readonly market: YieldMarket; /** The deposit alone, as FloFi's own grammar writes it. */ readonly command: Command; /** Null: the balance there covers it. */ readonly plan: FundingPlan | null; readonly ways: readonly FeeWay[];
  /** Getting in and out: what the routes keep and every network fee, the later withdrawal's included, in millionths of a dollar. */ readonly cost: bigint; /** The same with the least each route guarantees. */ readonly most: bigint;
  readonly signatures: number; readonly seconds: number | null; /** What it earns in a year at today's rate, in millionths of a dollar. */ readonly yearly: bigint };
export type DepositChoice = { readonly kind: 'CHOSEN'; readonly pick: DepositOption; /** The market with the highest rate of those that could be used, when it is another. */ readonly higher: DepositOption | null; readonly compared: number; readonly days: number | null; /** Some markets or ways were not read. */ readonly partial: boolean; readonly principal: bigint }
  /** Which one is best changes on this day. */ | { readonly kind: 'HORIZON'; readonly at: number; readonly short: DepositOption; readonly long: DepositOption; /** The best of the longest time, when it is a third one. */ readonly last: DepositOption; readonly principal: bigint };

export const SHORTEST_DAYS = 30, LONGEST_DAYS = 365;
/** Markets that need quotes in one turn, the highest rate first. The quotes themselves are bounded by the session (`quoteSession`). */
const QUOTED_MARKETS = 3;
/** A rate read longer ago than this is not today's. */
const RATE_MS = 5 * 60_000;
const YEAR = 365n * 10n ** BigInt(APY_DIGITS + 2);

/** The registered markets a deposit of this asset can go to, by identity: the asset the name means on each network, never the name itself. */
export function depositMarketIds({ asset, network, protocol }: Pick<DepositAsk, 'asset' | 'network' | 'protocol'>): readonly string[] {
  const keyOn = (on: string): string | null => { const found = lookupAsset(on, asset); return found.kind === 'FOUND' ? yieldAssetKey(on, found.identity.address) : null; }, there = (on: string) => network === null || network === on;
  const aave = protocol !== null && protocol !== 'AAVE_V3' ? [] : AAVE_V3_MARKETS.flatMap(market => { const on = networkIdentity(market.chain)?.key, key = on && there(on) ? keyOn(on) : null;
    return on && key ? market.reserves.filter(reserve => yieldAssetKey(on, reserve.asset) === key && aaveSupplyExecution(on, reserve.asset).kind === 'EXECUTABLE').map(reserve => aaveYieldId(on, reserve.asset)) : []; });
  const key = protocol !== 'AAVE_V3' && there('solana') ? keyOn('solana') : null, named = protocol === 'KAMINO_LEND' ? 'kamino-lend' : protocol === 'JUPITER_LEND' ? 'jupiter-lend' : null;
  return [...aave, ...key ? SOLANA_LENDING_PROFILES.filter(profile => !named || profile.protocol === named).flatMap(profile => profile.markets.flatMap(market => solanaYieldMarket(market.id) && yieldAssetKey('solana', solanaLendingAssetOf(market, 'supply')!.mint) === key && solanaSupplyExecution(market.id).kind === 'EXECUTABLE' ? [solanaLendingYieldId(market.id)] : [])) : []];
}
const rateOf = (value: string | null | undefined): bigint => decimalUnits(value, APY_DIGITS) ?? 0n;
/** What `principal` earns in that many days at one rate, cut. FloFi's fee comes out of the amount, so it earns nothing. A year is 365 days, and nothing is added for what the earnings themselves would earn. */
const earned = (principal: bigint, rate: bigint, days: number): bigint => (principal - platformFeeAmount(principal)) * rate * BigInt(days) / YEAR;
/** Whether the market takes this deposit now, with evidence that is today's. */
function takes(market: YieldMarket, spend: FundingSpend, principal: bigint, now: number): boolean {
  const read = Date.parse(market.observedAt ?? market.retrievedAt), free = market.availableUsd == null ? null : decimalUnits(market.availableUsd, 6);
  return market.execution.kind === 'EXECUTABLE' && market.execution.action === 'supply' && !market.mocked && !market.outlier && rateOf(market.apy) > 0n && now - read <= RATE_MS && read - now <= RATE_MS
    && (market.depositRoom === undefined || BigInt(market.depositRoom) >= spend.amount)
    // What it could not pay back today is not a place for money somebody may want back.
    && (free === null || free >= principal);
}
/** The portfolio with the asset only where the person said their money is. Everything else stays, coins for fees among it. */
export function only(snapshot: PortfolioSnapshot, from: string | null, spend: FundingSpend): PortfolioSnapshot {
  if (from === null) return snapshot;
  const same = assetIdentity({ network: spend.network.key, asset: { key: `${spend.network.key}:${spend.asset.address ?? 'native'}`, address: spend.asset.address } });
  return { ...snapshot, rows: snapshot.rows.filter(row => row.kind !== 'LIQUID' || row.network === from || assetIdentity(row) !== same) };
}
type Way = Extract<FundingOutcome, { readonly kind: 'PLAN' | 'ENOUGH' }>;
type Entry = { readonly market: YieldMarket; readonly command: Command; readonly spend: FundingSpend; readonly principal: bigint; readonly snapshot: PortfolioSnapshot };

/** The withdrawal pays its network as the deposit does, less the accounts the deposit opened. Null: that fee is not known. */
const leaving = (way: FeeWay | null | undefined): bigint | null => !way || way.usd === null || way.native === null || way.native === 0n ? null : way.usd * (way.native - way.asks) / way.native;
/** The option a way makes of a market. Null: a cost of it is unknown, so nobody can say it is worth it. */
function optionOf({ market, command, spend, principal, snapshot }: Entry, way: Way, context: ReviewContext, signers: Signers, fees: FeeContext): DepositOption | null {
  const plan = way.kind === 'PLAN' ? way.plan : null, own = stepFeeIn(command, context, snapshot, signers, fees), ways = plan ? plan.ways : own ? [own] : [], enters = plan ? totalOf(plan.fees) : totalOf(networkLines(ways)), leaves = leaving(ways.at(-1));
  if (enters === null || leaves === null || ways.some(item => wayRank(item) >= 3)) return null;
  // FloFi's fee is of the money that enters, once, whatever the way: the most it can be, because a page does not know whether this deployment charges it.
  const fee = platformFeeAmount(principal), slack = plan ? worthOf(plan.legs.reduce((sum, leg) => sum + leg.expected.units - leg.minimum, 0n), spend, snapshot) : 0n;
  return slack === null ? null : { market, command, plan, ways, cost: enters + leaves + fee, most: enters + leaves + fee + slack, signatures: fundingSignatures(ways), seconds: plan ? routeSeconds(plan.legs) : 0, yearly: earned(principal, rateOf(market.apy), 365) };
}
/** One option as the policy of UFA-007 reads it, for a deposit left that many days. */
function metricsOf(option: DepositOption, principal: bigint, days: number, profile: RouteProfile): RouteMetrics & { readonly option: DepositOption } {
  const gain = earned(principal, rateOf(option.market.apy), days), sure = earned(principal, rateOf(option.market.apyBase ?? option.market.apy), days), flags = yieldFlags(option.market);
  return { option, key: option.market.id, priced: true, loss: profile === 'LOWEST_COST' ? option.cost : option.cost - gain, conservative: option.most - (sure < gain ? sure : gain), received: gain - option.cost,
    reliabilityLoss: Math.max(...option.ways.map(wayRank)) + Number(flags.includes('LOW_TVL') || flags.includes('TVL_UNKNOWN')), seconds: option.seconds, signatures: option.signatures, complexity: option.plan ? option.plan.steps.length + option.plan.legs.length : 1 };
}
export const bestDeposit = (options: readonly DepositOption[], principal: bigint, days: number, profile: RouteProfile): DepositOption | null =>
  bestRoute(options.map(option => metricsOf(option, principal, days, profile)), principal, profile)?.option ?? null;
/** The days after which what a deposit earns has paid for what it costs. Null: never at this rate. */
export const paidBackDays = ({ cost, yearly }: Pick<DepositOption, 'cost' | 'yearly'>): number | null => yearly > 0n ? Number((cost * 365n + yearly - 1n) / yearly) : null;
/** The days after which the higher rate has made up for what more it costs. Null: it never does. */
export const catchUpDays = (from: DepositOption, to: DepositOption): number | null => to.yearly <= from.yearly ? null : to.cost <= from.cost ? 0 : Number(((to.cost - from.cost) * 365n + to.yearly - from.yearly - 1n) / (to.yearly - from.yearly));

/**
 * The market for this deposit, or the one thing it depends on. Null: nothing here can be chosen on evidence (no market takes it, no way pays for it, a cost is unknown), and the request goes on as it always did.
 * `partial`: a source of markets failed, which the caller knows.
 */
export async function chooseDeposit(ask: DepositAsk, markets: readonly YieldMarket[], context: ReviewContext, snapshot: PortfolioSnapshot, signers: Signers, read: FundingReader, fees: FeeContext, partial = false): Promise<DepositChoice | null> {
  if (snapshot.mocked) return null;
  const ids = new Set(depositMarketIds(ask)), now = Date.now(), covered: FeeContext = { ...fees, requireCoverage: true };
  const entries = markets.filter(market => ids.has(market.id)).flatMap((market): Entry[] => {
    const execution = market.execution, address = market.tokens[0]?.address ?? null, decimals = (() => { const found = lookupAsset(market.network, ask.asset); return found.kind === 'FOUND' ? found.identity.decimals : null; })();
    const units = decimals === null ? null : ask.amount.kind === 'TOKEN' ? amountUnits(ask.amount.value, decimals) : unitsWorth(ask.amount.value, spendPrice(snapshot, market.network, address) ?? '', decimals), amount = units === null ? null : ask.amount.kind === 'TOKEN' ? ask.amount.value : shortcutAnswer(units, decimals!);
    const sentence = amount === null ? null : yieldRequestWithAmounts(execution, [amount]);
    if (!sentence) return [];
    let command: Command;
    try { command = parseLocalCommand(sentence, initialWorkflow(), context, signers.evm); } catch { return []; }
    const spend = fundingSpend(command, context), principal = spend && worthOf(spend.amount, spend, snapshot);
    return spend?.goal === 'EARN' && spend.network.key === market.network && principal && takes(market, spend, principal, now) && !(market.protocol === 'kamino-lend' && kaminoDepositIn(snapshot, snapshot.wallets.findIndex(item => item.address === signers.solana)).kind !== 'READY') ? [{ market, command, spend, principal, snapshot: only(snapshot, ask.from, spend) }] : [];
  }).toSorted((a, b) => { const [x, y] = [rateOf(a.market.apy), rateOf(b.market.apy)]; return x === y ? a.market.id < b.market.id ? -1 : 1 : x > y ? -1 : 1; });
  if (!entries.length) return null;
  // Where the balance already covers it, nothing has to be quoted.
  const nothing = quoteSession(() => Promise.resolve(null)), first = await Promise.all(entries.map(entry => fundSpend(entry.command, context, entry.snapshot, signers, nothing.read, covered, ask.profile, nothing)));
  const settled = entries.map((entry, at) => { const outcome = first[at]; return outcome?.kind === 'ENOUGH' ? optionOf(entry, outcome, context, signers, covered) : null; }), here = settled.filter(option => option !== null);
  const open = entries.filter((entry, at) => { const outcome = first[at], fee = outcome?.kind === 'NO_ROUTE' ? stepFeeIn(entry.command, context, entry.snapshot, signers, covered) : null, back = leaving(fee);
    // One that pays no more than a market the balance is already at, and costs no less before any bridge, cannot be the answer.
    return outcome?.kind === 'NO_ROUTE' && !here.some(option => rateOf(option.market.apy) >= rateOf(entry.market.apy) && fee?.usd != null && back !== null && option.cost <= fee.usd + back + platformFeeAmount(entry.principal)); });
  const quoted = open.slice(0, QUOTED_MARKETS), session = quoteSession(read), found = await Promise.all(quoted.map(async entry => {
    const outcome = await fundSpend(entry.command, context, entry.snapshot, signers, session.read, covered, ask.profile, session).catch(() => null);
    return outcome?.kind === 'PLAN' ? optionOf(entry, outcome, context, signers, covered) : null; }));
  const options = [...here, ...found.filter(option => option !== null)].filter(option => !option.plan || option.plan.expiresAt > Date.now()), principal = entries[0]!.principal, unread = partial || open.length > quoted.length || found.includes(null);
  if (!options.length) return null;
  const at = (days: number) => bestDeposit(options, principal, days, ask.profile)!, pick = at(ask.days ?? SHORTEST_DAYS);
  if (ask.days === null) for (let days = SHORTEST_DAYS + 1; days <= LONGEST_DAYS; days += 1) { const other = at(days); if (other !== pick) return { kind: 'HORIZON', at: days, short: pick, long: other, last: at(LONGEST_DAYS), principal }; }
  const top = options.reduce((best, option) => option.yearly > best.yearly ? option : best, pick);
  return { kind: 'CHOSEN', pick, higher: top === pick ? null : top, compared: options.length, days: ask.days, partial: unread, principal };
}

// ── In words ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Language = 'EN' | 'PT';
const placeOf = ({ market }: DepositOption) => `${market.protocolName} · ${networkIdentity(market.network)!.name}`;
/** A cost is rounded up by the one format of the chat, and what is earned is cut to the cent before it. */
const dollars = (value: bigint, language: Language) => formatUsdMillionths(value, language), earnings = (value: bigint, language: Language) => dollars(value - value % 10_000n, language);
/** The time as a person says it: a year is not "365 days", and five thousand days are years. */
const timeOf = (days: number, language: Language): string => days >= 730 ? `${Math.ceil(days / 365)} ${language === 'PT' ? 'anos' : 'years'}` : days === 365 ? language === 'PT' ? '1 ano' : '1 year' : language === 'PT' ? `${days} ${days === 1 ? 'dia' : 'dias'}` : `${days} ${days === 1 ? 'day' : 'days'}`;
/** What the owner is told of the choice: where, at which rate, what it costs against what it earns, and why not the one that pays more. A label and its value, or one short sentence. */
export function depositNotes(choice: Extract<DepositChoice, { readonly kind: 'CHOSEN' }>, language: Language): readonly string[] {
  const { pick, higher, compared, days, partial, principal } = choice, pt = language === 'PT', rate = (option: DepositOption) => ratePercent(option.market.apy, language)!, paid = paidBackDays(pick), cost = dollars(pick.cost, language);
  const flags = yieldFlags(pick.market).flatMap(flag => YIELD_FLAG_WORDS[flag]?.[language] ?? []), gain = days === null ? null : earned(principal, rateOf(pick.market.apy), days);
  const result = gain !== null ? [pt ? `Em ${timeOf(days!, language)}: rende ${earnings(gain, language)}, com ${cost} de custos para entrar e sair, já com a taxa FloFi` : `In ${timeOf(days!, language)}: earns ${earnings(gain, language)}, with ${cost} of costs to get in and out, FloFi's fee included`,
      ...gain <= pick.cost ? [pt ? 'Nesse prazo, o rendimento não paga os custos.' : 'In that time, what it earns does not pay for the costs.'] : []]
    : paid === null ? [] : [pt ? `Custos para entrar e sair, já com a taxa FloFi: ${cost}, pagos em ≈ ${timeOf(paid, language)} de rendimento` : `Costs to get in and out, FloFi's fee included: ${cost}, paid back in ≈ ${timeOf(paid, language)} of yield`];
  return [`${pt ? 'Onde' : 'Where'}: ${placeOf(pick)} · ${rate(pick)} ${pt ? 'ao ano hoje, variável' : 'a year today, variable'}${flags.length ? ` (${flags.join(', ')})` : ''}`, ...result, ...higher ? [whyNot(pick, higher, days, rate(higher), language)]
    : compared > 1 ? [pt ? `Entre ${compared} mercados comparados, tem a maior taxa.` : `Of ${compared} markets compared, it has the highest rate.`] : [],
    ...partial ? [pt ? 'Nem todos os mercados e rotas puderam ser comparados agora.' : 'Not every market and route could be compared now.'] : []];
}
function whyNot(pick: DepositOption, higher: DepositOption, days: number | null, rate: string, language: Language): string {
  const pt = language === 'PT', after = catchUpDays(pick, higher), more = higher.cost - pick.cost, place = placeOf(higher);
  if (more > 0n && (after === null || after > (days ?? LONGEST_DAYS))) return pt ? `${place} paga ${rate}, mas custa ${dollars(more, language)} a mais e só compensa depois de ≈ ${timeOf(after!, language)}.` : `${place} pays ${rate}, but costs ${dollars(more, language)} more and only makes up for it after ≈ ${timeOf(after!, language)}.`;
  const reason = higher.signatures > pick.signatures ? pt ? 'pede mais assinaturas' : 'asks for more signatures' : (higher.seconds ?? Infinity) > (pick.seconds ?? Infinity) ? pt ? 'demora mais' : 'takes longer'
    : Math.max(...higher.ways.map(wayRank)) > Math.max(...pick.ways.map(wayRank)) ? pt ? 'depende de a carteira aceitar outra forma de taxa' : 'depends on the wallet accepting another way to pay the fee' : pt ? 'tem mais etapas ou menos evidência' : 'has more steps or less evidence';
  // What the higher rate would leave after its own costs: the person sees the size of the difference, not a word for it.
  const within = days ?? LONGEST_DAYS, left = (higher.yearly - pick.yearly) * BigInt(within) / 365n - more, time = timeOf(within, language), extra = left < 10_000n ? pt ? 'menos de um centavo' : 'less than a cent' : earnings(left, language);
  return pt ? `${place} paga ${rate}, mas ${reason} por ${extra} a mais em ${time}.` : `${place} pays ${rate}, but it ${reason} for ${extra} more in ${time}.`;
}
const TIMES = [30, 90, 180, 365] as const;
/** The one thing the choice depends on, with the answers that lead to each side of it. */
export function depositQuestion({ at, short, long, last }: Extract<DepositChoice, { readonly kind: 'HORIZON' }>, language: Language): { readonly text: string; readonly options: readonly { readonly label: string; readonly days: number }[] } {
  const before = TIMES.findLast(days => days < at) ?? SHORTEST_DAYS, after = TIMES.find(days => days >= at) ?? LONGEST_DAYS, pt = language === 'PT';
  return { text: pt ? `Por quanto tempo você quer deixar? Por menos de ≈ ${at} dias, compensa mais ${placeOf(short)}. ${last === long ? `Por mais tempo, ${placeOf(long)}` : `Depois disso, ${placeOf(long)} e, em prazos ainda maiores, ${placeOf(last)}`}.` : `How long will you leave it? For less than ≈ ${at} days, ${placeOf(short)} comes out ahead. ${last === long ? `For longer, ${placeOf(long)}` : `After that, ${placeOf(long)} and, for longer still, ${placeOf(last)}`}.`,
    options: [...new Set([before, after, LONGEST_DAYS])].map(days => ({ label: timeOf(days, language), days })) };
}
