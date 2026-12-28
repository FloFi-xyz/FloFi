// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-004: one request paid from several balances of the person. `fundSpend` takes the single step the chat already authored, and when the balance it leaves from is too small it adds the steps
 * that complete it, out of the operations FloFi has: a swap on the same network, a bridge, or a bridge that converts on its way.
 *
 *   SEND, EARN      what is missing is brought to the network the step runs on, and the step itself stays exactly as it was asked. It takes its exact amount from the wallet (`exactLast`), never the
 *                   smaller of that and one delivery. The goal is a NET amount: each leg is sized so that the least its quote guarantees covers its part
 *   CONVERT, MOVE   each balance goes straight to what is wanted, so there is nothing to gather first. The goal is a BUDGET: the legs together spend exactly what was asked
 *
 * What is counted on is `least` of each source (`spendable-balance.ts`), so nothing reserved, in transit, frozen or not read is used. A source is the same issuer's token as the one that is needed, or, for a
 * verified dollar token, another verified dollar token. Anything else would be selling something the person did not say to sell. A token is known by its contract, never by its name.
 *
 * BUILD-FLOFI-UFA-005: every step needs a way to pay its network fee from what its wallet has NOW (`network-fees.ts`), so a balance whose fee cannot be paid is not used, and one step is never counted on to
 * bring the coin that another needs. A fee paid in a token is set aside beside what the step spends. What a quote already keeps is counted once, in what arrives.
 *
 * Deterministic: no model and no clock, and the only read is the quote its caller passes in. It moves, reserves and approves nothing. The balance is reserved when the run is created
 * (`workflow-runs/funding-reservation.ts`), and Simulate, Review and the wallet have the last word on each step.
 */
import { lintWorkflow, type ReviewContext } from '@defi-workflow-engine/reference-linter';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { termKey, type ShownPlan, type TermFee } from './authorization-terms';
import { bridgeOffers, copilotNetworksFor } from './authoring-capabilities';
import type { BuildEstimate } from './build-estimate';
import { parseLocalCommand, type Command } from './commands';
import { editorReducer } from './editor';
import { candidates, isDollar, needed, placesOf, type FinancialGoal, type FinancialIntent, type FundingSource, type Signers } from './financial-intent';
import { initialWorkflow, type Workflow } from './initial-workflow';
import { lookupAsset } from './intelligence/asset-resolution';
import { parseTokenAmount } from './jupiter-authoring';
import { accountRent, feesInOrder, feeWay, keptOf, mostUsd, networkFee, networkLines, surely, totalOf, usdOf, wayRank, type FeeLine, type FeePrices, type FeeStep, type FeeWallet, type FeeWay, type NetworkFeeFacts } from './network-fees';
import { networkIdentity, networkOfCopilot, type NetworkIdentity } from './network-registry';
import type { PortfolioSnapshot } from './portfolio-snapshot';
import { canonicalStablecoin } from './price-assets';
import { assetIdentity, balanceSources, type BalanceSource } from './spendable-balance';
import { sameSequenceAsset, stepAssets, stepProjection, type SequenceAsset } from './workflow-sequence';
import { decimalOf } from '../engine/workflow-bindings';
import { platformFeeAmount } from '../platform-fee/policy';
import { feeOnTopCapacity } from './amount-shortcuts';
import { nativeReserveOf } from './native-reserve';

/** One quote of one step alone, as the draft cards ask for it (`state/build-estimate.ts`). Null: no route, or no answer. */
export type FundingReader = (workflow: SemanticWorkflow, owner: string, destinationWallet: string, signal: AbortSignal) => Promise<BuildEstimate | null>;
/** An amount of one token on one network, for a person to read. */
export type FundingAmount = { readonly units: bigint; readonly symbol: string; readonly decimals: number; readonly network: string };
export type FundingLeg = { readonly from: FundingAmount; readonly command: Command; readonly sentence: string; readonly provider: string; /** What it brings, and the least it does. */ readonly expected: FundingAmount; readonly minimum: bigint;
  readonly expiresAt: number };
export type FundingPlan = { readonly goal: FinancialGoal; /** In the order they run. */ readonly steps: readonly Command[]; readonly sentences: readonly string[]; /** The person's own step is the last one, and what is gathered is for it. */ readonly gathered: boolean;
  /** What the first balance gives without moving. */ readonly direct: FundingAmount | null; readonly legs: readonly FundingLeg[];
  /** What the routes keep, in the token that is needed: null where the token changes, and the rate says it. */ readonly cost: FundingAmount | null;
  /** How each step pays its network, in the order they run. */ readonly ways: readonly FeeWay[]; /** Every cost beside the amount, each once: what the routes keep, when it can be said, and the network fees. */ readonly fees: readonly FeeLine[]; readonly expiresAt: number };
/** BUILD-FLOFI-UFA-006: the figures of a plan as its review shows them, step by step. Where the coin pays a fee, the most a wallet is asked to allow for it, which is what `spendWithin` counts; where a token does, what is set aside of it. */
export const shownOf = ({ legs, ways, cost, fees, gathered }: FundingPlan): ShownPlan => ({ brings: [...legs.map(leg => ({ expected: leg.expected.units.toString(), least: leg.minimum.toString() })), ...gathered ? [null] : []], fees: ways.map(feeTerm),
  more: ways.map(way => way.kind === 'TOKEN' ? way.more : 0), routes: cost?.units.toString() ?? null, cost: totalOf(fees)?.toString() ?? null });
function feeTerm(way: FeeWay): TermFee {
  const network = networkIdentity(way.network)!.key, usd = way.kind === 'TOKEN' && way.keep === null ? null : way.usd?.toString() ?? null, asks = way.asks > 0n ? way.asks.toString() : null;
  if (way.kind === 'NATIVE') return { way: 'NATIVE', asset: termKey(network, null), symbol: way.coin, most: way.most?.toString() ?? null, usd, asks };
  return way.kind === 'TOKEN' && way.address ? { way: 'TOKEN', asset: termKey(network, way.address), symbol: way.symbol, most: way.keep?.toString() ?? null, usd, asks } : { way: way.kind, asset: null, symbol: null, most: null, usd, asks };
}
/** What a caller knows of network fees: null facts were not read. Prices of the coins that pay networks, for a wallet that holds none of them. */
export type FeeContext = { readonly facts: NetworkFeeFacts | null; readonly prices: FeePrices };
/** A network where a step cannot pay its fee. */
export type BlockedFee = { readonly network: string; readonly symbol: string };
export type FundingOutcome = { readonly kind: 'PLAN'; readonly plan: FundingPlan }
  /** The balance it leaves from covers it. */ | { readonly kind: 'ENOUGH' }
  /** Every balance together does not. */ | { readonly kind: 'SHORT'; readonly from: readonly FundingAmount[] }
  /** Together they do, and no route brings them there now. */ | { readonly kind: 'NO_ROUTE'; readonly from: readonly FundingAmount[] }
  /** They would, and a step of it has nothing to pay its network with. */ | { readonly kind: 'NO_GAS'; readonly from: readonly FundingAmount[]; readonly blocked: readonly BlockedFee[] }
  /** Its amount is a limit with the fees inside, and they leave nothing that fits in it. */ | { readonly kind: 'NO_FIT' }
  /** Something it depends on was not read or is not settled. */ | { readonly kind: 'UNKNOWN' };
/** Legs of one plan. A run has eight steps at most, and every leg is one more signature and one more thing that can stop. */
export const MAX_FUNDING_LEGS = 4;
/** Balances that could do it alone and are compared by price before one is taken. */
const COMPARED = 3, ATTEMPTS = 3, QUOTES_MS = 12_000, BPS = 10_000n;

type Node = Workflow['nodes'][number];
/** The one step a request became: what it takes, from where and for what. Null: not a step that takes one token from a wallet, or one that pays somebody through a bridge. */
export type FundingSpend = { readonly goal: FinancialGoal; readonly network: NetworkIdentity; readonly asset: SequenceAsset; readonly symbol: string; readonly amount: bigint; /** With FloFi's fee where it is paid on top. */ readonly total: bigint;
  /** What a conversion or a bridge brings, and where. */ readonly output: { readonly network: NetworkIdentity; readonly asset: SequenceAsset; readonly symbol: string } | null; readonly slippage: string };
const GOALS: Readonly<Record<string, FinancialGoal>> = { 'asset.transfer': 'SEND', supply: 'EARN', 'asset.swap.exact-input': 'CONVERT', 'asset.bridge': 'MOVE' };
const symbolOf = (network: NetworkIdentity, asset: SequenceAsset): string | null => { const found = lookupAsset(network.key, asset.address ? network.catalog ? asset.address : `${asset.address}@${asset.decimals}` : network.chain.startsWith('solana:') ? 'SOL' : 'ETH'); return found.kind === 'FOUND' ? found.identity.symbol : null; };
const inputOf = (command: Command): Readonly<Record<string, unknown>> => ('input' in command && command.input && typeof command.input === 'object' ? command.input : command) as Readonly<Record<string, unknown>>;
/** The step alone, as its card would be. Null: it cannot be authored here. */
function authored(command: Command, context: ReviewContext): { readonly workflow: Workflow; readonly node: Node } | null {
  try {
    const made = editorReducer({ workflow: initialWorkflow(), error: null }, { ...command, baseRevision: 0 } as Command, context), nodes = made.workflow.nodes.filter(node => !node.actionType.startsWith('mock-'));
    if (made.error || nodes.length !== 1) return null;
    const workflow = stepProjection(made.workflow, nodes[0]!); lintWorkflow(workflow, context);
    return { workflow, node: nodes[0]! };
  } catch { return null; }
}
export function fundingSpend(command: Command, context: ReviewContext): FundingSpend | null {
  if (command.type === 'ADD_SEQUENCE' || !command.type.startsWith('ADD_')) return null;
  const step = authored(command, context), goal = step && GOALS[step.node.actionType], input = inputOf(command);
  if (!step || !goal) return null;
  const { input: spent, output, ownerReceives } = stepAssets(step.node), network = spent && networkIdentity(spent.chainId), symbol = spent && network && symbolOf(network, spent);
  if (!spent || !network || !symbol || network.environment !== 'MAINNET' || !network.copilot) return null;
  // A deposit on Solana runs through its own flow and not in a workflow run, which is what holds the balances (`editor/workflow-strategy.ts`).
  if (goal === 'EARN' && network.chain.startsWith('solana:')) return null;
  // A route the person chose is not joined by others of FloFi's choosing.
  if (goal === 'MOVE' && !['BEST', 'AUTO'].includes(String(input.routing))) return null;
  const converts = goal === 'CONVERT' || goal === 'MOVE', where = output && networkIdentity(output.chainId), brings = output && where ? symbolOf(where, output) : null;
  if (converts && (!output || !where || !brings || !ownerReceives)) return null;
  const amount = BigInt(spent.amount);
  return { goal, network, asset: spent, symbol, amount, total: goal === 'SEND' ? amount + platformFeeAmount(amount) : amount, output: converts ? { network: where!, asset: output!, symbol: brings! } : null,
    slippage: typeof input.slippage === 'string' && input.slippage ? input.slippage : '100' };
}
/** The same step for another amount. */
const withAmount = (command: Command, amount: string): Command => ('input' in command ? { ...command, input: { ...command.input as object, amount } } : { ...command, amount }) as Command;

type Purse = { readonly source: BalanceSource; readonly network: NetworkIdentity; readonly symbol: string; readonly asset: SequenceAsset };
/** A balance a leg can leave from: how its fee is paid, and the most the leg can take beside it. */
type Source = Purse & { readonly way: FeeWay; readonly most: bigint };
const address = (a: string, b: string | null | undefined) => Boolean(b) && (a.startsWith('0x') ? a.toLowerCase() === b!.toLowerCase() : a === b);
const keyOf = (network: string, asset: SequenceAsset) => `${network}:${asset.address ?? 'native'}`;
const scaled = (units: bigint, from: number, to: number, up = false): bigint => { if (to >= from) return units * 10n ** BigInt(to - from); const step = 10n ** BigInt(from - to); return units / step + (up && units % step > 0n ? 1n : 0n); };
const least = (a: bigint, b: bigint) => a < b ? a : b;
/** An amount FloFi works out is one a person can read: cents of a dollar token, six decimals of any other. Up to cover what is needed, down to stay inside a balance. */
const tidy = (units: bigint, { network, asset }: Pick<Purse, 'network' | 'asset'>, up = false): bigint => { const step = 10n ** BigInt(Math.max(0, asset.decimals - (dollar(network, asset) ? 2 : 6))), left = units % step; return units - left + (up && left > 0n ? step : 0n); };
const amountOf = (units: bigint, { symbol, asset, network }: Pick<Purse, 'symbol' | 'asset' | 'network'>): FundingAmount => ({ units, symbol, decimals: asset.decimals, network: network.name });
const dollar = (network: NetworkIdentity, asset: SequenceAsset) => asset.address !== null && canonicalStablecoin(network.chain, asset.address, asset.decimals) !== null;
/** Whether FloFi has a route of the certified Router for this token between the two networks: its bridges can be grouped in one approval, so they are asked first. */
const certified = (from: Purse, to: NetworkIdentity) => bridgeOffers().some(route => route.source.key === from.network.key && route.destination.key === to.key && route.asset.toUpperCase() === from.symbol.toUpperCase());

/** What the wallets that can sign here hold of any token, by wallet of the snapshot. */
function purses(snapshot: PortfolioSnapshot, signers: Signers): readonly Purse[] {
  return balanceSources(snapshot).flatMap((source): Purse[] => {
    const wallet = snapshot.wallets[source.wallet]!, network = networkIdentity(source.network), { symbol, address: contract, decimals } = source.asset;
    if (!network?.copilot || network.environment !== 'MAINNET' || source.held.unusable > 0n || source.units === null || !address(wallet.address, wallet.namespace === 'solana' ? signers.solana : wallet.namespace === 'eip155' ? signers.evm : null)) return [];
    const asset: SequenceAsset = { chainId: network.chain, address: contract === null ? null : contract.startsWith('0x') ? contract.toLowerCase() : contract, decimals };
    // The step is written with the token's name, so that name must mean this very token there.
    return symbolOf(network, asset) === symbol ? [{ source, network, symbol, asset }] : [];
  });
}

/** A bridge can have a fixed provider or a third-party recipient even when it cannot be replanned. */
export function bridgeSource(command: Command, context: ReviewContext) {
  return command.type === 'ADD_UNIVERSAL_BRIDGE' ? authored(command, context)?.node ?? null : null;
}

/** Only an exact source can be displayed as available. Other purses remain eligible for a separately quoted plan. */
export function bridgeBalance(node: Node, snapshot: PortfolioSnapshot | null, signers: Signers) {
  const { input } = stepAssets(node), network = input && networkIdentity(input.chainId);
  if (!input || !network || !snapshot || snapshot.mocked) return null;
  const namespace = network.chain.startsWith('solana:') ? 'solana' : 'eip155';
  const wallet = snapshot.wallets.findIndex(item => item.namespace === namespace && address(item.address, namespace === 'solana' ? signers.solana : signers.evm));
  if (wallet < 0 || !complete(snapshot, wallet, network.key)) return null;
  const here = purses(snapshot, signers).find(item => item.source.wallet === wallet && item.network.key === network.key &&
    item.source.asset.key === keyOf(network.key, input) && sameSequenceAsset(item.asset, input) && item.asset.decimals === input.decimals);
  if (!here || here.source.gap || here.source.most !== here.source.least) return null;
  return { available: amountOf(here.source.least, here), enough: here.source.least >= BigInt(input.amount) };
}

/**
 * The plan that lets one step be paid from several balances, or why there is none. `omitted`: wallets of the person that are not in the snapshot do not matter here, because only the ones that can sign are used.
 */
export async function fundSpend(command: Command, context: ReviewContext, snapshot: PortfolioSnapshot, signers: Signers, read: FundingReader, fees: FeeContext = NO_FEES): Promise<FundingOutcome | null> {
  const spend = fundingSpend(command, context);
  if (!spend || snapshot.mocked) return null;
  const namespace = spend.network.chain.startsWith('solana:') ? 'solana' : 'eip155', signer = namespace === 'solana' ? signers.solana : signers.evm, wallet = snapshot.wallets.findIndex(item => item.namespace === namespace && address(item.address, signer));
  if (wallet < 0) return null;
  const all = purses(snapshot, signers), key = keyOf(spend.network.key, spend.asset), here = all.find(item => item.source.wallet === wallet && item.source.asset.key === key), converts = spend.output !== null;
  if ((here?.source.least ?? 0n) >= spend.total) return { kind: 'ENOUGH' };
  // Money that may already have left, or that nobody read, is neither there nor missing.
  if (!complete(snapshot, wallet, spend.network.key) || snapshot.rows.some(row => row.wallet === wallet && row.asset.key === key && row.units === null) || here && (here.source.most === null || here.source.most > here.source.least)) return { kind: 'UNKNOWN' };
  const book: Book = { fees: { facts: fees.facts, prices: feePrices(snapshot, fees.prices) }, wallet: network => feeWallet(network, snapshot, signers, all), holds: (network, asset) => all.some(item => item.network.key === network.key && sameSequenceAsset(item.asset, asset)) };
  // Where a conversion runs, the balance there is one leg like the others: with nothing to pay its fee it is not used.
  const ownWay = converts && here ? purseWay(here, spend.output!, book) : null, have = !here ? 0n : !ownWay ? here.source.least : ownWay.kind === 'NONE' ? 0n : tidy(positive(here.source.least - keptOf(ownWay, here.asset)), here);
  const place = here ?? { network: spend.network, symbol: spend.symbol, asset: spend.asset };
  const identity = here ? assetIdentity(here.source) : assetIdentity({ network: spend.network.key, asset: { key, address: spend.asset.address } });
  const others = all.filter(item => item !== here && item.source.least > 0n && (assetIdentity(item.source) === identity && (!converts || item.asset.decimals === spend.asset.decimals) || !converts && dollar(item.network, item.asset) && dollar(spend.network, spend.asset))
    // Money already where a bridge ends does not cross.
    && !(spend.output && spend.output.network === item.network && sameSequenceAsset(spend.output.asset, item.asset)));
  // The step what is gathered is for pays its own fee: out of its token, which is then gathered too, or out of the coin it sends, of which the wallet must be left with some.
  const coin = spend.asset.address === null, last = converts || coin ? null : feeWay(finalStep(spend), book.wallet(spend.network), book.fees.facts, book.fees.prices), room = last ? keptOf(last, spend.asset) : converts || !coin ? 0n : positive(headroom(spend, book) - (here?.source.held.networkFees ?? 0n));
  const missing = spend.total + room - have, value = (item: Purse, units: bigint) => scaled(units, item.asset.decimals, spend.asset.decimals);
  const from = [...here && here.source.least > 0n ? [amountOf(here.source.least, here)] : [], ...others.map(item => amountOf(item.source.least, item))];
  const shortfall = (): FundingOutcome => {
    if (spend.goal !== 'MOVE') return { kind: 'SHORT', from };
    const node = bridgeSource(command, context), balance = node && bridgeBalance(node, snapshot, signers);
    return balance ? { kind: 'SHORT', from: [balance.available] } : { kind: 'UNKNOWN' };
  };
  if (others.reduce((sum, item) => sum + value(item, item.source.least), 0n) + (here?.source.least ?? 0n) < spend.total) return shortfall();
  // A balance is used only where its own step can pay its fee, and what pays it is set aside.
  const to: Destination = spend.output ?? spend, sources = others.map((item): Source => { const way = purseWay(item, to, book, !converts); return { ...item, way, most: positive(item.source.least - keptOf(way, item.asset)) }; });
  const open = sources.filter(item => item.way.kind !== 'NONE' && item.most > 0n), stuck = [...sources.filter(item => item.way.kind === 'NONE').map(item => item.way), ...ownWay?.kind === 'NONE' ? [ownWay] : [], ...last?.kind === 'NONE' ? [last] : []];
  const noGas = (list: readonly FeeWay[]): FundingOutcome => ({ kind: 'NO_GAS', from, blocked: [...new Map(list.map(way => [way.network, { network: way.network, symbol: way.coin }])).values()] });
  if (last?.kind === 'NONE') return noGas([last]);
  if (missing > 0n && open.reduce((sum, item) => sum + positive(value(item, item.most) - toll(item, spend)), 0n) < missing) return stuck.length ? noGas(stuck) : shortfall();
  const signal = AbortSignal.timeout(QUOTES_MS), desk: Desk = { context, signers, read, signal, book }, legs = converts ? await budget(spend, open, missing, desk) : await gather(spend, open, missing, desk);
  // What the first balance gives by itself is a leg too where the token changes or moves: it is quoted with the others, or the plan would promise it unseen.
  const own = converts && have > 0n && legs ? await quoted(withAmount(command, decimalOf(have, spend.asset.decimals)), { ...place, source: here!.source }, have, spend.output!, desk) : null;
  if (!legs || converts && have > 0n && !own) return { kind: 'NO_ROUTE', from };
  // A swap goes first: the last step of a plan is the one whose amount is locked, and that is a payment, a deposit or a bridge.
  const list = (own ? [own, ...legs] : [...legs]).toSorted((a, b) => Number(b.at === spend.output?.network) - Number(a.at === spend.output?.network)), steps = converts ? list.map(leg => leg.command) : [...legs.map(leg => leg.command), command];
  const paid = feesInOrder([...list.map(leg => leg.step), ...converts ? [] : [finalStep(spend)]], book.wallet, book.fees.facts, book.fees.prices, converts ? 0n : list.reduce((sum, leg) => sum + leg.minimum, 0n)), ways = paid.map(({ way }) => way);
  // Where a token does not hold both what a step takes and the fees paid out of it, it is the coin that is missing.
  const short = new Set(paid.flatMap(({ way, short }) => short ? [way.network] : [])), unpaid = ways.filter(way => way.kind === 'NONE' || way.kind === 'TOKEN' && short.has(way.network));
  // Each could be paid alone and all of them cannot.
  if (unpaid.length) return noGas(unpaid);
  const kept = !converts || spend.goal === 'MOVE' && spend.output && assetIdentity({ network: spend.output.network.key, asset: { key: keyOf(spend.output.network.key, spend.output.asset), address: spend.output.asset.address } }) === identity
    ? positive(list.reduce((sum, leg) => sum + scaled(leg.from.units, leg.from.decimals, spend.asset.decimals) - scaled(leg.expected.units, leg.expected.decimals, spend.asset.decimals), 0n)) : null;
  const route: readonly FeeLine[] = kept === null ? [] : [{ kind: 'ROUTE', certainty: 'QUOTED', usd: worthOf(kept, spend, snapshot), inside: true, paid: { symbol: spend.symbol, network: spend.network.name } }];
  return { kind: 'PLAN', plan: { goal: spend.goal, steps, sentences: list.map(leg => leg.sentence), gathered: !converts, direct: !converts && have > 0n ? amountOf(have, place) : null, legs: list.map(({ at: _at, step: _step, ...leg }) => { void _at; void _step; return leg; }),
    cost: kept === null ? null : amountOf(tidy(kept, spend, true), place), ways, fees: [...route, ...networkLines(ways)], expiresAt: Math.min(...list.map(leg => leg.expiresAt)) } };
}

// ── What each step pays its network with ──────────────────────────────────────────────────────────────────────────────────────────────────────
const NO_FEES: FeeContext = Object.freeze({ facts: null, prices: Object.freeze({}) });
type Book = { readonly fees: FeeContext; readonly wallet: (network: NetworkIdentity) => FeeWallet; readonly holds: (network: NetworkIdentity, asset: SequenceAsset) => boolean };
const positive = (units: bigint) => units > 0n ? units : 0n;
const complete = (snapshot: PortfolioSnapshot, wallet: number, network: string) => snapshot.coverage.networks.some(item => item.wallet === wallet && item.network === network && item.status === 'COMPLETE');
/** The coins' own prices in this reading, and what the caller has where nobody holds the coin. */
function feePrices(snapshot: PortfolioSnapshot, known: FeePrices): FeePrices {
  const seen = (solana: boolean) => snapshot.rows.find(row => row.asset.address === null && row.price !== null && networkIdentity(row.network)?.chain.startsWith(solana ? 'solana:' : 'eip155:'))?.price?.usd;
  return { ETH: seen(false) ?? known.ETH, SOL: seen(true) ?? known.SOL };
}
/** What the wallet that signs there has to pay a fee with: the coin with the part FloFi leaves for fees, and its dollar tokens. */
function feeWallet(network: NetworkIdentity, snapshot: PortfolioSnapshot, signers: Signers, held: readonly Purse[] = purses(snapshot, signers)): FeeWallet {
  const wallet = snapshot.wallets.findIndex(item => address(item.address, network.chain.startsWith('solana:') ? signers.solana : signers.evm)), there = held.filter(item => item.network.key === network.key), coin = there.find(item => item.asset.address === null)?.source;
  const unread = !complete(snapshot, wallet, network.key) || snapshot.rows.some(row => row.wallet === wallet && row.network === network.key && row.asset.address === null && row.units === null);
  return { native: unread ? null : coin ? coin.least + coin.held.networkFees : 0n, tokens: there.filter(item => dollar(item.network, item.asset)).map(item => ({ address: item.asset.address!, symbol: item.symbol, decimals: item.asset.decimals, free: item.source.least })) };
}
const ACTIONS = { SEND: 'TRANSFER', EARN: 'SUPPLY', CONVERT: 'SWAP', MOVE: 'BRIDGE' } as const satisfies Record<FinancialGoal, FeeStep['action']>;
/** The fee of a leg on the network of the step it is for, paid in the very token it brings there: that much more has to come. */
const toll = (item: Source, spend: FundingSpend): bigint => item.network.key === spend.network.key ? keptOf(item.way, spend.asset) : 0n;
const finalStep = (spend: FundingSpend): FeeStep => ({ action: ACTIONS[spend.goal], network: spend.network, spends: spend.asset, amount: spend.total, inPlan: true, gathered: true });
const legStep = (from: Purse, units: bigint, to: Destination, book: Book, asks = 0n): FeeStep => { const same = from.network.key === to.network.key;
  return { action: same ? 'SWAP' : 'BRIDGE', network: from.network, spends: from.asset, amount: units, inPlan: true, asks, ...same ? { brings: to.asset, opensAccount: from.network.chain.startsWith('solana:') && to.asset.address !== null && !book.holds(to.network, to.asset) } : { to: to.network.chain, grouped: groupable(from, to) } }; };
/** Whether FloFi has, for this very token, the bridge that a group of steps can carry. */
const groupable = (from: Purse, to: Destination) => certified(from, to.network) && from.symbol === to.symbol;
/** A leg of this balance, before its amount is known. The coin itself pays out of the part left for fees. A trade that pays its fee out of what it brings promises no other step how much that is (`exact`). */
function purseWay(from: Purse, to: Destination, book: Book, exact = false): FeeWay {
  const wallet = book.wallet(from.network), way = feeWay(legStep(from, 0n, to, book), from.asset.address === null ? { ...wallet, native: wallet.native === null ? null : from.source.held.networkFees } : wallet, book.fees.facts, book.fees.prices);
  return exact && way.kind === 'TOKEN' && way.keep === null ? { native: way.native, usd: way.usd, most: way.most, asks: way.asks, coin: way.coin, network: way.network, kind: 'NONE', reason: 'NOT_COMPATIBLE' } : way;
}
/** What must be left of the coin that is sent, for the step that sends it. */
function headroom(spend: FundingSpend, book: Book): bigint { const step = finalStep(spend); return surely(step, networkFee(step, book.fees.facts, book.fees.prices)) ?? nativeReserveOf(spend.network.key) ?? 0n; }
/** Units of the token of a step in millionths of a dollar, at the price of this reading. Null: no price. */
const worthOf = (units: bigint, spend: FundingSpend, snapshot: PortfolioSnapshot): bigint | null => { const identity = assetIdentity({ network: spend.network.key, asset: { key: keyOf(spend.network.key, spend.asset), address: spend.asset.address } });
  return usdOf(units, spend.asset.decimals, snapshot.rows.find(row => row.price !== null && assetIdentity(row) === identity)?.price?.usd ?? (dollar(spend.network, spend.asset) ? '1' : undefined)); };
/** The network fee of a step that needs no plan, from what its wallet has on its network. `opensAccount`: it brings a token the wallet has no account for. */
export const stepFee = (spend: FundingSpend, wallet: FeeWallet, fees: FeeContext, opensAccount = false): FeeWay => feeWay({ action: ACTIONS[spend.goal], network: spend.network, spends: spend.asset, amount: spend.total, inPlan: false,
  ...spend.output && spend.output.network !== spend.network ? { to: spend.output.network.chain } : { ...spend.output ? { brings: spend.output.asset } : {}, opensAccount: opensAccount && spend.network.chain.startsWith('solana:') && spend.output !== null && spend.output.asset.address !== null } },
spend.asset.address === null && wallet.native !== null ? { ...wallet, native: positive(wallet.native - spend.total) } : wallet, fees.facts, fees.prices);
/** The same from a reading of the portfolio. Null: its wallet is not in it. */
export function stepFeeIn(command: Command, context: ReviewContext, snapshot: PortfolioSnapshot, signers: Signers, fees: FeeContext): FeeWay | null {
  const spend = fundingSpend(command, context);
  if (!spend || snapshot.mocked) return null;
  const held = purses(snapshot, signers), brings = spend.output;
  return stepFee(spend, feeWallet(spend.network, snapshot, signers, held), { facts: fees.facts, prices: feePrices(snapshot, fees.prices) }, brings !== null && !held.some(item => item.network.key === brings.network.key && sameSequenceAsset(item.asset, brings.asset)));
}

/** A request whose amount is the most to spend, fees included: the step for what is left of it, and what completes it when one balance does not. */
export type InclusiveSpend = { readonly command: Command; /** Null: one balance covers it. */ readonly plan: FundingPlan | null; readonly way: FeeWay | null; /** What the person gave, and the most this can take from them. */ readonly limit: FundingAmount; readonly most: bigint; /** The amount of the step. */ readonly net: bigint };
/**
 * The largest step that, with FloFi's fee where it is paid on top, what the routes may keep at the least they guarantee, and the network fees with room (what is set aside of a token that pays them, the most a
 * wallet is asked to allow where the coin does), stays inside the amount the person gave. An estimate: the Review has what it costs.
 * Null: a cost is unknown, so nobody can say it fits. NO_FIT: every cost is known and nothing that fits is left.
 */
export async function spendWithin(command: Command, context: ReviewContext, snapshot: PortfolioSnapshot, signers: Signers, read: FundingReader, fees: FeeContext): Promise<InclusiveSpend | FundingOutcome | null> {
  const asked = fundingSpend(command, context);
  if (!asked || snapshot.mocked) return null;
  const limit = asked.amount, known: FeeContext = { facts: fees.facts, prices: feePrices(snapshot, fees.prices) }, one = worthOf(10n ** BigInt(asked.asset.decimals), asked, snapshot);
  const dollars = (usd: bigint | null): bigint | null => usd === null || !one ? null : (usd * 10n ** BigInt(asked.asset.decimals) + one - 1n) / one;
  // A payment of a token on Solana opens the recipient's account when there is none, and nobody has looked. Where the coin pays the fee, the most of it has that already.
  const opens = asked.goal === 'SEND' && asked.asset.address !== null && asked.network.chain.startsWith('solana:') ? dollars(accountRent(known.prices)) : 0n;
  // What is set aside where a token pays the fee; the most a wallet is asked to allow where the coin does. A fee out of the trade is not known.
  const inToken = (list: readonly FeeWay[]): bigint | null => list.reduce<bigint | null>((sum, way) => { const cost = way.kind === 'TOKEN' ? dollars(way.keep)
    : asked.asset.address === null && way.kind === 'NATIVE' && way.network === asked.network.name ? way.most : dollars(mostUsd(way));
    return sum === null || cost === null ? null : sum + cost; }, list.at(-1)?.kind === 'NATIVE' ? 0n : opens);
  const first = stepFeeIn(command, context, snapshot, signers, fees), start = first && inToken([first]);
  if (start === null) return null;
  const net = (units: bigint) => tidy(asked.goal === 'SEND' ? feeOnTopCapacity(units) : units, asked);
  let amount = net(limit - start);
  for (let attempt = 0; attempt < ATTEMPTS && amount > 0n; attempt += 1) {
    const step = withAmount(command, decimalOf(amount, asked.asset.decimals)), spend = fundingSpend(step, context), outcome = spend && await fundSpend(step, context, snapshot, signers, read, known);
    if (!outcome || outcome.kind !== 'ENOUGH' && outcome.kind !== 'PLAN') return outcome;
    const plan = outcome.kind === 'PLAN' ? outcome.plan : null, way = plan ? null : stepFeeIn(step, context, snapshot, signers, fees), network = inToken(plan ? plan.ways : way ? [way] : []);
    if (network === null || !plan && !way) return null;
    const most = spend.total + network + (plan?.gathered ? positive(plan.legs.reduce((sum, leg) => sum + scaled(leg.from.units, leg.from.decimals, asked.asset.decimals) - leg.minimum, 0n)) : 0n);
    if (most <= limit) return { command: step, plan, way, limit: amountOf(limit, asked), most, net: amount };
    amount = tidy(positive(amount - (most - limit)), asked);
  }
  return { kind: 'NO_FIT' };
}

type Leg = FundingLeg & { readonly at: NetworkIdentity; readonly step: FeeStep };
type Destination = { readonly network: NetworkIdentity; readonly asset: SequenceAsset; readonly symbol: string };
/** What every quote of one plan is asked with. */
type Desk = { readonly context: ReviewContext; readonly signers: Signers; readonly read: FundingReader; readonly signal: AbortSignal; readonly book: Book };
/** The step that turns this balance into what is needed, by each way FloFi has, the preferred one first. A bridge whose fee is paid in a token is the one a group carries, and no other. */
function ways(from: Source, to: Destination, amount: string, slippage: string, { context, signers }: Desk): readonly { readonly command: Command; readonly sentence: string }[] {
  const same = from.network.key === to.network.key, able = (action: 'swap' | 'bridge', network: NetworkIdentity) => copilotNetworksFor(action).includes(network.copilot!);
  if (!able(same ? 'swap' : 'bridge', from.network)) return [];
  const sentences = same ? [`swap ${amount} ${from.symbol} to ${to.symbol} on ${from.network.name} slippage ${slippage} bps`]
    : [...certified(from, to.network) ? [`bridge ${amount} ${from.symbol} from ${from.network.name} to ${to.network.name} via auto slippage ${slippage} bps`] : [],
      ...from.way.kind === 'TOKEN' ? [] : [`bridge ${amount} ${from.symbol} from ${from.network.name} to ${to.network.name} receive ${to.symbol} via best slippage ${slippage} bps`]];
  return sentences.flatMap(sentence => { try { return [{ command: parseLocalCommand(sentence, initialWorkflow(), context, signers.evm), sentence }]; } catch { return []; } });
}
/** What the chosen route asks for in the network's coin beside its quote. The provider's own estimate of the network fee is not one of them: that is counted once, here. */
const asksOf = (quote: BuildEstimate, from: NetworkIdentity): bigint => (quote.bridge?.discovery.candidates?.[quote.bridge.selected]?.fees ?? []).reduce((sum, fee) =>
  !fee.included && fee.chainId === from.chain && fee.symbol === (from.chain.startsWith('solana:') ? 'SOL' : 'ETH') && !fee.label.endsWith('network fee (estimate)') && /^\d{1,30}$/.test(fee.amount) ? sum + BigInt(fee.amount) : sum, 0n);
/** One step with its live quote, checked against the exact tokens it was meant for. Null: it is not that step, it cannot run here, nobody quotes it, or its route asks for more of the network's coin than there is. */
async function quoted(command: Command, from: Purse, units: bigint, to: Destination, { context, signers, read, signal, book }: Desk, sentence?: string): Promise<Leg | null> {
  const step = authored(command, context), assets = step && stepAssets(step.node);
  if (!step || !assets?.input || !assets.output || !assets.ownerReceives || !sameSequenceAsset(assets.input, from.asset) || !sameSequenceAsset(assets.output, to.asset) || BigInt(assets.input.amount) !== units) return null;
  const walletOn = (network: NetworkIdentity) => network.chain.startsWith('solana:') ? signers.solana : signers.evm?.toLowerCase() ?? null, owner = walletOn(from.network), receives = walletOn(to.network);
  if (!owner || !receives || signal.aborted) return null;
  try {
    const quote = await read(step.workflow as SemanticWorkflow, owner, receives, signal);
    if (!quote?.minimum || step.node.actionType === 'asset.bridge' && quote.bridge?.execution !== 'SIMULATION_AND_REVIEW_REQUIRED') return null;
    const expected = BigInt(parseTokenAmount(quote.expected, to.asset.decimals)), minimum = BigInt(parseTokenAmount(quote.minimum, to.asset.decimals)), expiresAt = Date.parse(quote.expiresAt), pays = legStep(from, units, to, book, asksOf(quote, from.network));
    if (minimum <= 0n || minimum > expected || !Number.isFinite(expiresAt) || feesInOrder([pays], book.wallet, book.fees.facts, book.fees.prices)[0]!.way.kind === 'NONE') return null;
    return { at: from.network, step: pays, from: amountOf(units, from), command, sentence: sentence ?? '', provider: quote.provider, expected: amountOf(expected, to), minimum, expiresAt };
  } catch { return null; }
}
async function route(from: Source, units: bigint, to: Destination, slippage: string, desk: Desk): Promise<Leg | null> {
  for (const { command, sentence } of ways(from, to, decimalOf(units, from.asset.decimals), slippage, desk)) { const leg = await quoted(command, from, units, to, desk, sentence); if (leg) return leg; }
  return null;
}
/** A leg whose guaranteed minimum covers `needed`, or all this balance can give when that is less. */
async function sized(from: Source, needed: bigint, spend: FundingSpend, desk: Desk): Promise<Leg | null> {
  const to: Destination = spend, most = tidy(from.most, from), room = BPS + BigInt(spend.slippage) + 40n;
  let units = least(most, tidy(scaled(needed * room / BPS + 1n, spend.asset.decimals, from.asset.decimals, true), from, true));
  if (units <= 0n) return null;
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const leg = await route(from, units, to, spend.slippage, desk);
    if (!leg || leg.minimum >= needed || units === most) return leg;
    // The least it brings falls short: by that proportion, and a little more, because a quote is not a straight line.
    units = least(most, tidy(units * needed / leg.minimum * (BPS + 10n) / BPS + 1n, from, true));
  }
  return null;
}
/** Balances whose fee is surely covered come before the ones where it may fall short or was not read. */
const risky = (item: Source) => wayRank(item.way) >= 3 ? 1 : 0;
/** SEND, EARN: what is missing, brought to the network of the step. One balance that does it alone is taken before several, the one that costs least; then the largest ones, as few as possible. */
async function gather(spend: FundingSpend, others: readonly Source[], missing: bigint, desk: Desk): Promise<readonly Leg[] | null> {
  const { decimals } = spend.asset, worth = (item: Source) => scaled(item.most, item.asset.decimals, decimals), rank = (item: Purse) => item.network.key === spend.network.key ? 0 : assetIdentity(item.source) === assetIdentity({ network: spend.network.key, asset: { key: '', address: spend.asset.address } }) ? 1 : 2;
  const alone = others.filter(item => worth(item) >= missing + toll(item, spend)).toSorted((a, b) => risky(a) - risky(b) || rank(a) - rank(b) || (worth(a) > worth(b) ? -1 : 1)).slice(0, COMPARED);
  const whole = (await Promise.all(alone.map(async item => { const all = missing + toll(item, spend), leg = await sized(item, all, spend, desk); return leg && leg.minimum >= all ? [{ leg, item }] : []; }))).flat();
  if (whole.length) {
    // What the route keeps and what its network costs, when both are dollars and every fee is known. Otherwise what the route keeps, alone.
    const { book } = desk, priced = dollar(spend.network, spend.asset), feeOf = (leg: Leg) => networkFee(leg.step, book.fees.facts, book.fees.prices).usd, known = priced && whole.every(({ leg }) => feeOf(leg) !== null);
    const costs = ({ leg }: { readonly leg: Leg }) => lost(leg, decimals) + (known ? scaled(feeOf(leg)!, 6, decimals, true) : 0n);
    return [whole.reduce((best, one) => risky(one.item) < risky(best.item) || risky(one.item) === risky(best.item) && costs(one) < costs(best) ? one : best).leg];
  }
  const legs: Leg[] = []; let rest = missing;
  for (const item of others.toSorted((a, b) => risky(a) - risky(b) || (worth(a) === worth(b) ? rank(a) - rank(b) : worth(a) > worth(b) ? -1 : 1))) {
    if (rest <= 0n || legs.length === MAX_FUNDING_LEGS) break;
    const own = toll(item, spend), leg = await sized(item, rest + own, spend, desk);
    // One that brings less than its own fee takes there completes nothing.
    if (leg && leg.minimum > own) { legs.push(leg); rest -= leg.minimum - own; }
  }
  return rest <= 0n ? legs : null;
}
const lost = (leg: Leg, decimals: number) => scaled(leg.from.units, leg.from.decimals, decimals) - scaled(leg.expected.units, leg.expected.decimals, decimals);
/** CONVERT, MOVE: what is left of the budget, each balance straight to what is wanted, the largest first. */
async function budget(spend: FundingSpend, others: readonly Source[], missing: bigint, desk: Desk): Promise<readonly Leg[] | null> {
  const legs: Leg[] = []; let rest = missing;
  for (const item of others.toSorted((a, b) => risky(a) - risky(b) || (a.most === b.most ? 0 : a.most > b.most ? -1 : 1))) {
    if (rest <= 0n || legs.length === MAX_FUNDING_LEGS) break;
    const units = least(tidy(item.most, item), rest), leg = units > 0n ? await route(item, units, spend.output!, spend.slippage, desk) : null;
    if (leg) { legs.push(leg); rest -= units; }
  }
  return rest <= 0n ? legs : null;
}

/**
 * The balances a request could be gathered in when no single one covers it: where a payment leaves from, or where a conversion runs. Only the ones that, with what can be brought to them, have enough. A
 * token on a network the person named is one of them also when they hold none of it there.
 */
export function fundingPlaces(intent: FinancialIntent, snapshot: PortfolioSnapshot, signers: Signers): readonly FundingSource[] {
  if (!intent.amount || intent.amount.kind === 'SHARE' || snapshot.mocked) return [];
  const held = purses(snapshot, signers), mine = new Set(held.map(item => `${item.source.wallet}|${item.source.asset.key}`)), at = intent.goal === 'EARN' ? intent.destination ?? intent.network : intent.network;
  const open = candidates(intent, snapshot).filter(item => mine.has(`${item.source.wallet}|${item.source.asset.key}`) && (intent.spends !== null || isDollar(item)) && (at === null || item.network === at));
  const empty = at !== null && intent.spends !== null && !open.length && intent.goal !== 'MOVE' ? emptyPlace(at, intent.spends, held, snapshot, signers) : null, list = empty ? [empty] : open;
  const reached = list.filter(item => {
    const need = needed(intent, item), network = networkIdentity(item.source.network)!, ends = intent.goal === 'MOVE' && intent.destination !== null ? networkOfCopilot(intent.destination).key : null, asset: SequenceAsset = { chainId: network.chain, address: item.source.asset.address, decimals: item.source.asset.decimals };
    if (!need) return false;
    const converts = intent.goal === 'CONVERT' || intent.goal === 'MOVE', identity = assetIdentity(item.source);
    // Money already where a bridge ends does not cross.
    return held.filter(other => other.network.key !== ends).reduce((sum, other) => sum + (assetIdentity(other.source) === identity && (!converts || other.asset.decimals === asset.decimals) || !converts && dollar(other.network, other.asset) && dollar(network, asset) ? scaled(other.source.least, other.asset.decimals, asset.decimals) : 0n), 0n) >= need.total;
  });
  // A bridge ends where it was asked to, whichever balance it is written from.
  return intent.goal === 'MOVE' ? placesOf(reached).filter(item => item.network !== intent.destination).slice(0, 1) : placesOf(reached);
}
/** A token the person holds none of on that network, at the price of the same issuer's token elsewhere. */
function emptyPlace(at: FundingSource['network'], reference: string, held: readonly Purse[], snapshot: PortfolioSnapshot, signers: Signers): FundingSource | null {
  const network = held.find(item => item.network.copilot === at)?.network ?? networkOfCopilot(at), found = lookupAsset(network.key, reference), solana = network.chain.startsWith('solana:');
  const wallet = snapshot.wallets.findIndex(item => item.namespace === (solana ? 'solana' : 'eip155') && address(item.address, solana ? signers.solana : signers.evm));
  if (found.kind !== 'FOUND' || wallet < 0 || !snapshot.coverage.networks.some(item => item.wallet === wallet && item.network === network.key && item.status === 'COMPLETE')) return null;
  const { symbol, address: contract, decimals } = found.identity, asset = { key: keyOf(network.key, { chainId: network.chain, address: contract, decimals }), address: contract, symbol, decimals } as BalanceSource['asset'];
  const like = held.find(item => assetIdentity(item.source) === assetIdentity({ network: network.key, asset })), price = like ? snapshot.rows.find(row => row.asset.key === like.source.asset.key && row.price !== null)?.price ?? null : null;
  const none = { reserved: 0n, networkFees: 0n, frozen: 0n, protected: 0n, unusable: 0n, unknown: 0n };
  return like ? { network: at, symbol, price, source: { wallet, network: network.key, asset, units: 0n, free: 0n, held: none, least: 0n, most: 0n, gap: null, operations: 0, valueCents: 0n, freeCents: 0n, heldCents: none, discovery: 'CATALOG', observedAt: null } } : null;
}
