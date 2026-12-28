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
 * Deterministic: no model and no clock, and the only read is the quote its caller passes in. It moves, reserves and approves nothing. The balance is reserved when the run is created
 * (`workflow-runs/funding-reservation.ts`), and Simulate, Review and the wallet have the last word on each step.
 */
import { lintWorkflow, type ReviewContext } from '@defi-workflow-engine/reference-linter';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { bridgeOffers, copilotNetworksFor } from './authoring-capabilities';
import type { BuildEstimate } from './build-estimate';
import { parseLocalCommand, type Command } from './commands';
import { editorReducer } from './editor';
import { candidates, isDollar, needed, placesOf, type FinancialGoal, type FinancialIntent, type FundingSource, type Signers } from './financial-intent';
import { initialWorkflow, type Workflow } from './initial-workflow';
import { lookupAsset } from './intelligence/asset-resolution';
import { parseTokenAmount } from './jupiter-authoring';
import { networkIdentity, networkOfCopilot, type NetworkIdentity } from './network-registry';
import type { PortfolioSnapshot } from './portfolio-snapshot';
import { canonicalStablecoin } from './price-assets';
import { assetIdentity, balanceSources, type BalanceSource } from './spendable-balance';
import { sameSequenceAsset, stepAssets, stepProjection, type SequenceAsset } from './workflow-sequence';
import { decimalOf } from '../engine/workflow-bindings';
import { platformFeeAmount } from '../platform-fee/policy';

/** One quote of one step alone, as the draft cards ask for it (`state/build-estimate.ts`). Null: no route, or no answer. */
export type FundingReader = (workflow: SemanticWorkflow, owner: string, destinationWallet: string, signal: AbortSignal) => Promise<BuildEstimate | null>;
/** An amount of one token on one network, for a person to read. */
export type FundingAmount = { readonly units: bigint; readonly symbol: string; readonly decimals: number; readonly network: string };
export type FundingLeg = { readonly from: FundingAmount; readonly command: Command; readonly sentence: string; readonly provider: string; /** What it brings, and the least it does. */ readonly expected: FundingAmount; readonly minimum: bigint;
  readonly expiresAt: number };
export type FundingPlan = { readonly goal: FinancialGoal; /** In the order they run. */ readonly steps: readonly Command[]; readonly sentences: readonly string[]; /** The person's own step is the last one, and what is gathered is for it. */ readonly gathered: boolean;
  /** What the first balance gives without moving. */ readonly direct: FundingAmount | null; readonly legs: readonly FundingLeg[];
  /** What the routes keep, in the token that is needed: null where the token changes, and the rate says it. */ readonly cost: FundingAmount | null;
  /** Networks where a step runs and the wallet has none of the coin that pays the network. */ readonly withoutGas: readonly { readonly network: string; readonly symbol: string }[]; readonly expiresAt: number };
export type FundingOutcome = { readonly kind: 'PLAN'; readonly plan: FundingPlan }
  /** The balance it leaves from covers it. */ | { readonly kind: 'ENOUGH' }
  /** Every balance together does not. */ | { readonly kind: 'SHORT'; readonly from: readonly FundingAmount[] }
  /** Together they do, and no route brings them there now. */ | { readonly kind: 'NO_ROUTE'; readonly from: readonly FundingAmount[] }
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

/**
 * The plan that lets one step be paid from several balances, or why there is none. `omitted`: wallets of the person that are not in the snapshot do not matter here, because only the ones that can sign are used.
 */
export async function fundSpend(command: Command, context: ReviewContext, snapshot: PortfolioSnapshot, signers: Signers, read: FundingReader): Promise<FundingOutcome | null> {
  const spend = fundingSpend(command, context);
  if (!spend || snapshot.mocked) return null;
  const namespace = spend.network.chain.startsWith('solana:') ? 'solana' : 'eip155', signer = namespace === 'solana' ? signers.solana : signers.evm, wallet = snapshot.wallets.findIndex(item => item.namespace === namespace && address(item.address, signer));
  if (wallet < 0) return null;
  const complete = (index: number, network: string) => snapshot.coverage.networks.some(item => item.wallet === index && item.network === network && item.status === 'COMPLETE');
  const all = purses(snapshot, signers), key = keyOf(spend.network.key, spend.asset), here = all.find(item => item.source.wallet === wallet && item.source.asset.key === key), converts = spend.output !== null;
  if ((here?.source.least ?? 0n) >= spend.total) return { kind: 'ENOUGH' };
  const have = converts ? tidy(here?.source.least ?? 0n, spend) : here?.source.least ?? 0n;
  // Money that may already have left, or that nobody read, is neither there nor missing.
  if (!complete(wallet, spend.network.key) || snapshot.rows.some(row => row.wallet === wallet && row.asset.key === key && row.units === null) || here && (here.source.most === null || here.source.most > here.source.least)) return { kind: 'UNKNOWN' };
  const place = here ?? { network: spend.network, symbol: spend.symbol, asset: spend.asset };
  const identity = here ? assetIdentity(here.source) : assetIdentity({ network: spend.network.key, asset: { key, address: spend.asset.address } });
  const others = all.filter(item => item !== here && item.source.least > 0n && (assetIdentity(item.source) === identity && (!converts || item.asset.decimals === spend.asset.decimals) || !converts && dollar(item.network, item.asset) && dollar(spend.network, spend.asset))
    // Money already where a bridge ends does not cross.
    && !(spend.output && spend.output.network === item.network && sameSequenceAsset(spend.output.asset, item.asset)));
  const missing = spend.total - have, value = (item: Purse, units: bigint) => scaled(units, item.asset.decimals, spend.asset.decimals);
  const from = [...here && have > 0n ? [amountOf(have, here)] : [], ...others.map(item => amountOf(item.source.least, item))];
  if (others.reduce((sum, item) => sum + value(item, item.source.least), 0n) < missing) return { kind: 'SHORT', from };
  const signal = AbortSignal.timeout(QUOTES_MS), legs = converts ? await budget(spend, others, missing, context, signers, read, signal) : await gather(spend, others, missing, context, signers, read, signal);
  // What the first balance gives by itself is a leg too where the token changes or moves: it is quoted with the others, or the plan would promise it unseen.
  const own = converts && have > 0n && legs ? await quoted(withAmount(command, decimalOf(have, spend.asset.decimals)), { ...place, source: here!.source }, have, spend.output!, context, signers, read, signal) : null;
  if (!legs || converts && have > 0n && !own) return { kind: 'NO_ROUTE', from };
  // A swap goes first: the last step of a plan is the one whose amount is locked, and that is a payment, a deposit or a bridge.
  const list = (own ? [own, ...legs] : [...legs]).toSorted((a, b) => Number(b.at === spend.output?.network) - Number(a.at === spend.output?.network)), steps = converts ? list.map(leg => leg.command) : [...legs.map(leg => leg.command), command];
  const networks = [...new Set([...list.map(leg => leg.at), ...converts ? [] : [spend.network]])];
  const withoutGas = networks.flatMap(network => { const index = snapshot.wallets.findIndex(item => address(item.address, network.chain.startsWith('solana:') ? signers.solana : signers.evm)), native = snapshot.rows.some(row => row.wallet === index && row.network === network.key && row.asset.address === null && row.units !== null && BigInt(row.units) > 0n);
    return native || !complete(index, network.key) ? [] : [{ network: network.name, symbol: network.chain.startsWith('solana:') ? 'SOL' : 'ETH' }]; });
  const kept = !converts || spend.goal === 'MOVE' && spend.output && assetIdentity({ network: spend.output.network.key, asset: { key: keyOf(spend.output.network.key, spend.output.asset), address: spend.output.asset.address } }) === identity
    ? list.reduce((sum, leg) => sum + scaled(leg.from.units, leg.from.decimals, spend.asset.decimals) - scaled(leg.expected.units, leg.expected.decimals, spend.asset.decimals), 0n) : null;
  return { kind: 'PLAN', plan: { goal: spend.goal, steps, sentences: list.map(leg => leg.sentence), gathered: !converts, direct: !converts && have > 0n ? amountOf(have, place) : null, legs: list,
    cost: kept === null ? null : amountOf(kept > 0n ? tidy(kept, spend, true) : 0n, place), withoutGas, expiresAt: Math.min(...list.map(leg => leg.expiresAt)) } };
}

type Leg = FundingLeg & { readonly at: NetworkIdentity };
type Destination = { readonly network: NetworkIdentity; readonly asset: SequenceAsset; readonly symbol: string };
/** The step that turns this balance into what is needed, by each way FloFi has, the preferred one first. */
function ways(from: Purse, to: Destination, amount: string, slippage: string, context: ReviewContext, signers: Signers): readonly { readonly command: Command; readonly sentence: string }[] {
  const same = from.network.key === to.network.key, able = (action: 'swap' | 'bridge', network: NetworkIdentity) => copilotNetworksFor(action).includes(network.copilot!);
  if (!able(same ? 'swap' : 'bridge', from.network)) return [];
  const sentences = same ? [`swap ${amount} ${from.symbol} to ${to.symbol} on ${from.network.name} slippage ${slippage} bps`]
    : [...certified(from, to.network) ? [`bridge ${amount} ${from.symbol} from ${from.network.name} to ${to.network.name} via auto slippage ${slippage} bps`] : [],
      `bridge ${amount} ${from.symbol} from ${from.network.name} to ${to.network.name} receive ${to.symbol} via best slippage ${slippage} bps`];
  return sentences.flatMap(sentence => { try { return [{ command: parseLocalCommand(sentence, initialWorkflow(), context, signers.evm), sentence }]; } catch { return []; } });
}
/** One step with its live quote, checked against the exact tokens it was meant for. Null: it is not that step, it cannot run here, or nobody quotes it. */
async function quoted(command: Command, from: Purse, units: bigint, to: Destination, context: ReviewContext, signers: Signers, read: FundingReader, signal: AbortSignal, sentence?: string): Promise<Leg | null> {
  const step = authored(command, context), assets = step && stepAssets(step.node);
  if (!step || !assets?.input || !assets.output || !assets.ownerReceives || !sameSequenceAsset(assets.input, from.asset) || !sameSequenceAsset(assets.output, to.asset) || BigInt(assets.input.amount) !== units) return null;
  const walletOn = (network: NetworkIdentity) => network.chain.startsWith('solana:') ? signers.solana : signers.evm?.toLowerCase() ?? null, owner = walletOn(from.network), receives = walletOn(to.network);
  if (!owner || !receives || signal.aborted) return null;
  try {
    const quote = await read(step.workflow as SemanticWorkflow, owner, receives, signal);
    if (!quote?.minimum || step.node.actionType === 'asset.bridge' && quote.bridge?.execution !== 'SIMULATION_AND_REVIEW_REQUIRED') return null;
    const expected = BigInt(parseTokenAmount(quote.expected, to.asset.decimals)), minimum = BigInt(parseTokenAmount(quote.minimum, to.asset.decimals)), expiresAt = Date.parse(quote.expiresAt);
    return minimum > 0n && minimum <= expected && Number.isFinite(expiresAt) ? { at: from.network, from: amountOf(units, from), command, sentence: sentence ?? '', provider: quote.provider, expected: amountOf(expected, to), minimum, expiresAt } : null;
  } catch { return null; }
}
async function route(from: Purse, units: bigint, to: Destination, slippage: string, context: ReviewContext, signers: Signers, read: FundingReader, signal: AbortSignal): Promise<Leg | null> {
  for (const { command, sentence } of ways(from, to, decimalOf(units, from.asset.decimals), slippage, context, signers)) { const leg = await quoted(command, from, units, to, context, signers, read, signal, sentence); if (leg) return leg; }
  return null;
}
/** A leg whose guaranteed minimum covers `needed`, or all this balance can give when that is less. */
async function sized(from: Purse, needed: bigint, spend: FundingSpend, context: ReviewContext, signers: Signers, read: FundingReader, signal: AbortSignal): Promise<Leg | null> {
  const to: Destination = spend, most = tidy(from.source.least, from), room = BPS + BigInt(spend.slippage) + 40n;
  let units = least(most, tidy(scaled(needed * room / BPS + 1n, spend.asset.decimals, from.asset.decimals, true), from, true));
  if (units <= 0n) return null;
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const leg = await route(from, units, to, spend.slippage, context, signers, read, signal);
    if (!leg || leg.minimum >= needed || units === most) return leg;
    // The least it brings falls short: by that proportion, and a little more, because a quote is not a straight line.
    units = least(most, tidy(units * needed / leg.minimum * (BPS + 10n) / BPS + 1n, from, true));
  }
  return null;
}
const lost = (leg: Leg, decimals: number) => scaled(leg.from.units, leg.from.decimals, decimals) - scaled(leg.expected.units, leg.expected.decimals, decimals);
/** SEND, EARN: what is missing, brought to the network of the step. One balance that does it alone is taken before several, the one that costs least; then the largest ones, as few as possible. */
async function gather(spend: FundingSpend, others: readonly Purse[], missing: bigint, context: ReviewContext, signers: Signers, read: FundingReader, signal: AbortSignal): Promise<readonly Leg[] | null> {
  const { decimals } = spend.asset, worth = (item: Purse) => scaled(item.source.least, item.asset.decimals, decimals), rank = (item: Purse) => item.network.key === spend.network.key ? 0 : assetIdentity(item.source) === assetIdentity({ network: spend.network.key, asset: { key: '', address: spend.asset.address } }) ? 1 : 2;
  const alone = others.filter(item => worth(item) >= missing).toSorted((a, b) => rank(a) - rank(b) || (worth(a) > worth(b) ? -1 : 1)).slice(0, COMPARED);
  const whole = (await Promise.all(alone.map(item => sized(item, missing, spend, context, signers, read, signal)))).filter(leg => leg !== null && leg.minimum >= missing) as Leg[];
  if (whole.length) return [whole.reduce((best, leg) => lost(leg, decimals) < lost(best, decimals) ? leg : best)];
  const legs: Leg[] = []; let rest = missing;
  for (const item of others.toSorted((a, b) => worth(a) === worth(b) ? rank(a) - rank(b) : worth(a) > worth(b) ? -1 : 1)) {
    if (rest <= 0n || legs.length === MAX_FUNDING_LEGS) break;
    const leg = await sized(item, rest, spend, context, signers, read, signal);
    if (leg) { legs.push(leg); rest -= leg.minimum; }
  }
  return rest <= 0n ? legs : null;
}
/** CONVERT, MOVE: what is left of the budget, each balance straight to what is wanted, the largest first. */
async function budget(spend: FundingSpend, others: readonly Purse[], missing: bigint, context: ReviewContext, signers: Signers, read: FundingReader, signal: AbortSignal): Promise<readonly Leg[] | null> {
  const legs: Leg[] = []; let rest = missing;
  for (const item of others.toSorted((a, b) => a.source.least === b.source.least ? 0 : a.source.least > b.source.least ? -1 : 1)) {
    if (rest <= 0n || legs.length === MAX_FUNDING_LEGS) break;
    const units = least(tidy(item.source.least, item), rest), leg = units > 0n ? await route(item, units, spend.output!, spend.slippage, context, signers, read, signal) : null;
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
