// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-005: how the network fee of one step can be paid from this wallet, and what the steps of a plan cost, before anything is simulated.
 *
 * `feeWay` answers for one step on one network: the wallet's own coin, or the one token-paid mechanism that network has (`gas-abstraction/mechanism.ts`, whose policy decides here too: the own coin first,
 * another way only when it falls short). Why a mechanism does not serve is told apart, because each is a different thing to do about it:
 *
 *   NOT_COMPATIBLE   it does not carry this operation (a bridge by Kora, a swap of ETH by 0x)
 *   NOT_CONFIGURED   it does, and this deployment has it switched off
 *   NEEDS_PLAN       it does, only where the wallet signs a group of steps, and this step runs alone
 *   NO_BALANCE       it does, and the wallet does not have the token that pays it, beside what the step spends
 *
 * Two things cannot be known here and are never claimed: whether the provider answers now, and whether this wallet can sign for Circle's paymaster or for 0x (`depends`). Simulate and the Review decide both.
 *
 * A fee is an ESTIMATE of an ordinary step at the network's gas price now, never a quote. Without a gas price it is UNKNOWN, and never zero. Money is counted in millionths of a dollar, rounded up.
 *
 * A network's coin, its decimals and its price come from `nativeCoinOf`: no network is taken to pay in ETH. A coin without a price leaves the dollars unknown and the coin's own figure standing.
 *
 * Pure: no read, no clock, no provider call, and nothing here authorizes, reserves or pays a fee.
 */
import { TOKEN_GAS_BY_CHAIN, selectGasMechanism, type TokenGasMechanism } from '../gas-abstraction/mechanism';
import { nativeReserveOf } from './native-reserve';
import { EVM_NETWORKS } from '@defi-workflow-engine/action-registry';
import { nativeCoinOf, type NativeCoin, type NetworkIdentity } from './network-registry';
import { canonicalStablecoin } from './price-assets';
import type { SequenceAsset } from './workflow-sequence';

/** What this deployment offers, with nothing secret in it (`server/network-fee-facts.ts`). A network without a gas price was not read. */
export type NetworkFeeFacts = { /** Wei, by CAIP-2 chain. */ readonly gasPrice: Readonly<Record<string, string>>; /** Where Circle's paymaster is on. */ readonly circle: readonly string[]; /** The tokens Kora takes. Empty: off. */ readonly kora: readonly string[];
  /** Where 0x Gasless is on. */ readonly gasless: readonly string[]; /** Bridges a group of steps can carry, `source>destination`. */ readonly bridges: readonly string[] };
/** Dollars of one coin, by the coin's own symbol (one symbol is one coin in the registry). A coin that is not here has no price. */
export type FeePrices = Readonly<Partial<Record<string, string | undefined>>>;
export type FeeAction = 'TRANSFER' | 'SWAP' | 'BRIDGE' | 'SUPPLY';
export type FeeStep = { readonly action: FeeAction; readonly network: NetworkIdentity; readonly spends: SequenceAsset; readonly amount: bigint; /** The chain it ends on, when that is another one. */ readonly to?: string | undefined;
  /** That bridge is one a group of steps can carry. */ readonly grouped?: boolean | undefined;
  /** It runs in a plan whose steps the wallet can sign in groups. */ readonly inPlan: boolean; /** What the route asks for in the network's coin, outside its quote. */ readonly asks?: bigint | undefined; /** The token a swap brings. Absent: not known, so nothing that depends on it is promised. */ readonly brings?: SequenceAsset | undefined; /** The wallet has no account for it (Solana): opening it costs rent. */ readonly opensAccount?: boolean | undefined;
  /** What it spends is brought to it first, so its balance is not there yet. */ readonly gathered?: boolean | undefined;
  /** BUILD-FLOFI-UFA-006: how much of it surely arrives, and what its owner agreed to set aside of a token for its fee. */ readonly arrives?: bigint | undefined; readonly agreed?: bigint | undefined };
/** What the wallet has on that network. `native` null: not read. Of each dollar token, what is certain to be free. */
export type FeeWallet = { readonly native: bigint | null; readonly tokens: readonly { readonly address: string; readonly symbol: string; readonly decimals: number; readonly free: bigint }[] };
export type FeeRefusal = 'NOT_COMPATIBLE' | 'NOT_CONFIGURED' | 'NEEDS_PLAN' | 'NO_BALANCE';
type Cost = { /** In the network's coin. Null: unknown. */ readonly native: bigint | null; /** In millionths of a dollar. Null: unknown. */ readonly usd: bigint | null;
  /** BUILD-FLOFI-UFA-006: the most of the coin a wallet is asked to allow for it: the gas of the batch around the step, its limit above that, and twice the gas price (`user-funded/groups.ts`). */ readonly most: bigint | null; /** What a route charges of the coin beside its gas, already in the two above. */ readonly asks: bigint };
export type FeeWay = Cost & { /** The symbol of the network's own coin. */ readonly coin: string; readonly network: string } & (
  /** `sure`: more than an ordinary fee is there. Otherwise there is some, and it may fall short. */
  | { readonly kind: 'NATIVE'; readonly sure: boolean }
  /** `keep`: what is set aside of that token for the fee, beside what the step spends. Null: it comes out of the trade itself. `depends`: only some wallets can sign it. */
  | { readonly kind: 'TOKEN'; readonly mechanism: TokenGasMechanism; readonly symbol: string | null; readonly address: string | null; readonly keep: bigint | null; readonly depends: boolean; /** Signatures always asked beside the step's own. */ readonly more: number }
  /** The wallet has none of the coin and nothing else pays. */
  | { readonly kind: 'NONE'; readonly reason: FeeRefusal }
  /** `empty`: there is none of the coin, and whether something else pays is not known: what this deployment offers, or a price, was not read. Otherwise the coin was not. */
  | { readonly kind: 'UNKNOWN'; readonly empty: boolean });

/** Gas of an ordinary step with its token approval, from what these operations use on chain. Only an estimate: the Review has the simulated figure. */
const GAS: Readonly<Record<FeeAction, bigint>> = Object.freeze({ TRANSFER: 65_000n, SWAP: 235_000n, BRIDGE: 255_000n, SUPPLY: 305_000n });
const NATIVE_TRANSFER_GAS = 21_000n;
/** Whether posting to Ethereum adds to its fee: Arbitrum and Robinhood Chain count it as gas, Base charges it beside. Half as much gas again is left for it, and when Ethereum is busy it can be more. */
const posts = (chain: string): boolean => { const model = EVM_NETWORKS.of(chain)?.fees.model; return model !== undefined && model !== 'L1'; };
/** A signature and an ordinary priority fee, and the rent of a new token account. */
const SOLANA_FEE = 105_000n, SOLANA_RENT = 2_039_280n;
/** What an account on Solana must keep to exist: no fee can be paid out of it. */
const SOLANA_KEPT = 890_880n;
/** That rent in millionths of a dollar, which whoever sends a token pays when the recipient has no account for it. */
export const accountRent = (prices: FeePrices): bigint | null => usdOf(SOLANA_RENT, 9, prices.SOL);
/** Set aside for a fee Kora fronts: what it fronts plus its margin. Never under half a dollar, whoever fronts it. */
const KORA_ROOM = 3n, LEAST_KEPT = 500_000n;
/**
 * BUILD-FLOFI-UFA-006: what a Circle permit is asked to cover (`user-funded/circle-gas.ts`): its fixed limits for the account, the paymaster and a first use, 1.8 times the gas of the calls, all at twice the gas
 * price, with Circle's surcharge, FloFi's margin over the price and 15% for the priority fee. Less than that is set aside for nothing: the preparation would refuse it.
 */
const CIRCLE_GAS = Object.freeze({ fixed: 755_000n, calls: 18n, price: 304n });
/** The call and the allowance a batch adds around its steps, and how far its gas limit goes above the estimate. */
const BATCH_GAS = 60_000n;
/** The coin of a step's network. A network without one is refused where it is registered, so it never reaches a fee. */
const coinOf = (network: NetworkIdentity): NativeCoin => { const coin = nativeCoinOf(network.chain); if (!coin) throw new Error('NETWORK_COIN_UNREGISTERED'); return coin; };

/** Units of a token in millionths of a dollar, rounded up: a cost is never said to be less than it is. */
export function usdOf(units: bigint, decimals: number, price: string | undefined): bigint | null {
  const match = price === undefined ? null : /^(\d{1,30})(?:\.(\d{1,18}))?$/.exec(price);
  if (!match) return null;
  const at = BigInt(match[1]! + (match[2] ?? '')), scale = 10n ** BigInt(decimals + (match[2] ?? '').length);
  return at <= 0n ? null : (units * at * 1_000_000n + scale - 1n) / scale;
}
/** What an ordinary step costs its network now. */
export function networkFee(step: FeeStep, facts: NetworkFeeFacts | null, prices: FeePrices): Cost {
  const solana = step.network.chain.startsWith('solana:'), coin = coinOf(step.network), price = facts?.gasPrice[step.network.chain];
  const at = price !== undefined && /^[1-9]\d{0,20}$/.test(price) ? BigInt(price) : null, own = solana ? SOLANA_FEE + (step.opensAccount ? SOLANA_RENT : 0n) : at === null ? null : gasOf(step) * at;
  const native = own === null ? null : own + (step.asks ?? 0n), most = own === null ? null : (solana ? own + SOLANA_FEE + rentAllowed(step) : (gasOf(step) + BATCH_GAS) * 3n * at!) + (step.asks ?? 0n);
  return { native, most, asks: step.asks ?? 0n, usd: native === null ? null : usdOf(native, coin.decimals, prices[coin.symbol]) };
}
/** What that most is worth, in millionths of a dollar. */
export const mostUsd = ({ native, usd, most }: Pick<Cost, 'native' | 'usd' | 'most'>): bigint | null => native === null || usd === null || most === null || native === 0n ? null : (usd * most + native - 1n) / native;
/** Gas of an ordinary step on its network, with what posting it to Ethereum adds. */
const gasOf = (step: FeeStep): bigint => (step.action === 'TRANSFER' && step.spends.address === null ? NATIVE_TRANSFER_GAS : GAS[step.action]) * (posts(step.network.chain) ? 3n : 2n) / 2n;
/** The part of a token that must be there for this step's fee now. Null: no price. */
function setAside(step: FeeStep, mechanism: 'CIRCLE_USDC_PAYMASTER' | 'PIMLICO_KORA_SPL_FEE', cost: Cost, price: string | undefined, prices: FeePrices): bigint | null {
  const needs = mechanism === 'PIMLICO_KORA_SPL_FEE' ? cost.usd === null ? null : cost.usd * KORA_ROOM : cost.native === null || price === undefined ? null : usdOf((CIRCLE_GAS.fixed + gasOf(step) * CIRCLE_GAS.calls / 10n) * CIRCLE_GAS.price / 100n * BigInt(price), coinOf(step.network).decimals, prices[coinOf(step.network).symbol]);
  const keep = needs === null ? null : needs > LEAST_KEPT ? needs : LEAST_KEPT;
  // What was agreed to is set aside while it is at least four fifths of that: gas moves between the review and the claim, and there is room for that much in it.
  return keep !== null && step.agreed !== undefined && step.agreed * 5n >= keep * 4n ? step.agreed : keep;
}
/** The part of the cost that is an exact figure: a route's own charge, and the rent of an account it opens. */
const exact = (step: FeeStep): bigint => (step.asks ?? 0n) + (step.opensAccount && step.network.chain.startsWith('solana:') ? SOLANA_RENT : 0n);
/** What must be in the wallet in full beside the fee: that, what a Solana account keeps, and the rent a payment of a token there must be able to pay even when the recipient has an account (`solana-transfer.ts`). */
const whole = (step: FeeStep): bigint => !step.network.chain.startsWith('solana:') ? exact(step) : SOLANA_KEPT + rentAllowed(step) + exact(step);
/** The rent a payment of a token on Solana is prepared with, whether or not the recipient has an account. */
const rentAllowed = (step: FeeStep): bigint => step.network.chain.startsWith('solana:') && step.action === 'TRANSFER' && step.spends.address !== null && !step.opensAccount ? SOLANA_RENT : 0n;
/** The least of the coin that surely pays this step: twice an ordinary fee, because a wallet asks for the most it could cost, and what must be there in full. Null: no gas price. */
export const surely = (step: FeeStep, cost: Cost): bigint | null => cost.native === null ? null : (cost.native - exact(step)) * 2n + whole(step);
const sameToken = (a: string, b: string | null) => b !== null && (a.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b);

/** Whether the network's token-paid mechanism serves this step, and with which token. */
function tokenWay(step: FeeStep, wallet: FeeWallet, facts: NetworkFeeFacts, cost: Cost, prices: FeePrices): { readonly mechanism: TokenGasMechanism; /** NO_PRICE: a token is there, and nobody can say how much of it to set aside. */ readonly refused: FeeRefusal | 'NO_PRICE' } | { readonly mechanism: TokenGasMechanism; readonly refused: null; readonly symbol: string | null; readonly address: string | null; readonly keep: bigint | null; readonly depends: boolean; readonly more: number } | null {
  const { chain } = step.network, mechanism = Object.hasOwn(TOKEN_GAS_BY_CHAIN, chain) ? TOKEN_GAS_BY_CHAIN[chain]! : null;
  if (!mechanism) return null;
  const no = (refused: FeeRefusal | 'NO_PRICE') => ({ mechanism, refused });
  // What the step sends in the network's coin nobody fronts.
  if (step.spends.address === null || (step.asks ?? 0n) > 0n) return no('NOT_COMPATIBLE');
  // 0x takes a token for a token, never the coin, and only from an address with no code (`zeroex-gasless/swap.ts`), which nobody has looked at here.
  if (mechanism === 'ZEROX_GASLESS_SWAP') return step.action !== 'SWAP' || step.to !== undefined || !step.brings?.address ? no('NOT_COMPATIBLE') : !facts.gasless.includes(chain) ? no('NOT_CONFIGURED') : { mechanism, refused: null, symbol: null, address: null, keep: null, depends: true, more: 0 };
  const circle = mechanism === 'CIRCLE_USDC_PAYMASTER';
  if (circle ? step.action === 'BRIDGE' && (!step.grouped || !facts.bridges.includes(`${chain}>${step.to}`)) : step.action !== 'SWAP' && step.action !== 'TRANSFER' || step.to !== undefined) return no('NOT_COMPATIBLE');
  if (circle ? !facts.circle.includes(chain) : !facts.kora.length) return no('NOT_CONFIGURED');
  if (circle && !step.inPlan) return no('NEEDS_PLAN');
  const keep = setAside(step, mechanism, cost, facts.gasPrice[chain], prices);
  const spent = (address: string) => sameToken(address, step.spends.address), pays = wallet.tokens.flatMap(token => { const known = canonicalStablecoin(chain, token.address, token.decimals); return known && token.decimals === 6 && (circle ? known === 'USDC' : facts.kora.includes(known)) ? [token] : []; })
    // Another token first: what the step spends stays whole. What is still being gathered is gathered with its fee, because the other token may be what is gathered from.
    .toSorted((a, b) => (Number(spent(a.address)) - Number(spent(b.address))) * (step.gathered ? -1 : 1));
  const least = keep ?? 1n, from = pays.find(token => spent(token.address) ? step.gathered || token.free >= step.amount + least : token.free >= least);
  // What is still to arrive can pay the fee of the step it arrives for, when it is a token that pays fees.
  const arrives = !from && step.gathered ? canonicalStablecoin(chain, step.spends.address, step.spends.decimals) : null, token = from ?? (arrives && step.spends.decimals === 6 && (circle ? arrives === 'USDC' : facts.kora.includes(arrives)) ? { address: step.spends.address, symbol: arrives } : null);
  if (token && keep === null) return no('NO_PRICE');
  return token ? { mechanism, refused: null, symbol: token.symbol, address: token.address, keep, depends: circle, more: circle ? 1 : 0 } : no('NO_BALANCE');
}

/** The way this step's network fee is paid, from what the wallet has now. What another step is to bring to this network is never counted on for it, except the token the step itself is given. */
export function feeWay(step: FeeStep, wallet: FeeWallet, facts: NetworkFeeFacts | null, prices: FeePrices): FeeWay {
  const { chain } = step.network, cost = networkFee(step, facts, prices), base = { ...cost, coin: coinOf(step.network).symbol, network: step.network.name };
  if (wallet.native === null) return { ...base, kind: 'UNKNOWN', empty: false };
  // Without a gas price, the reserve FloFi leaves for fees there.
  const enough = surely(step, cost) ?? nativeReserveOf(step.network.key), sure = enough !== null && wallet.native >= enough;
  const token = sure || !facts ? null : tokenWay(step, wallet, facts, cost, prices);
  const chosen = selectGasMechanism({ chain, nativeCovers: sure, candidate: !token ? null : token.refused === null ? { mechanism: token.mechanism, eligible: true } : { mechanism: token.mechanism, eligible: false, code: token.refused } });
  if (chosen.mechanism !== 'NATIVE_WALLET_GAS' && token?.refused === null) return { ...base, kind: 'TOKEN', mechanism: chosen.mechanism, symbol: token.symbol, address: token.address, keep: token.keep, depends: token.depends, more: token.more };
  // A leftover far below an ordinary fee pays nothing, and an exact figure has no margin.
  if (wallet.native > whole(step) + (cost.native === null ? 0n : (cost.native - exact(step)) / 4n)) return { ...base, kind: 'NATIVE', sure };
  return !facts && Object.hasOwn(TOKEN_GAS_BY_CHAIN, chain) || token?.refused === 'NO_PRICE' ? { ...base, kind: 'UNKNOWN', empty: true } : { ...base, kind: 'NONE', reason: token?.refused ?? 'NOT_COMPATIBLE' };
}
/** What of this token is set aside for the fee. */
export const keptOf = (way: FeeWay, asset: Pick<SequenceAsset, 'address'>): bigint => way.kind === 'TOKEN' && way.keep !== null && sameToken(way.address!, asset.address) ? way.keep : 0n;
const positive = (units: bigint) => units > 0n ? units : 0n;
/** The way of each step after the ones before it took what they spend and what their fees cost: two steps on one network do not count on the same coin. `delivered`: what the legs bring the last one, at the least. `short`: the dollar token it spends does not hold that and the fees paid out of it so far. */
export function feesInOrder(steps: readonly FeeStep[], walletOn: (network: NetworkIdentity) => FeeWallet, facts: NetworkFeeFacts | null, prices: FeePrices, delivered = 0n): readonly { readonly way: FeeWay; readonly short: boolean }[] {
  const left = new Map<string, FeeWallet>(), dollar = ({ chain }: NetworkIdentity, { address, decimals }: SequenceAsset) => address === null ? null : canonicalStablecoin(chain, address, decimals);
  return steps.map(step => {
    const { key } = step.network, coin = step.spends.address === null, had = left.get(key) ?? walletOn(step.network), brought = step.gathered ? step.arrives ?? delivered : 0n, takes = step.amount, spends = (contract: string) => sameToken(contract, step.spends.address), known = dollar(step.network, step.spends);
    // By its turn, what was gathered for it is there: from here its fee is paid out of a balance like any other.
    const there = coin || had.tokens.some(token => spends(token.address)) ? had.tokens : [...had.tokens, ...known ? [{ address: step.spends.address!, symbol: known, decimals: step.spends.decimals, free: 0n }] : []];
    const wallet: FeeWallet = { native: had.native !== null && coin ? had.native + brought : had.native, tokens: there.map(token => spends(token.address) ? { ...token, free: token.free + brought } : token) };
    const at: FeeWallet = coin && wallet.native !== null ? { ...wallet, native: positive(wallet.native - takes) } : wallet, way = feeWay({ ...step, gathered: false }, at, facts, prices), paid = way.kind === 'NATIVE' ? way.native ?? 0n : 0n;
    const from = at.tokens.find(token => spends(token.address)), short = from !== undefined && from.free < takes + keptOf(way, step.spends);
    left.set(key, { native: at.native === null ? null : positive(at.native - paid), tokens: at.tokens.map(token => ({ ...token, free: positive(token.free - (spends(token.address) ? takes : 0n) - keptOf(way, token)) })) });
    return { way, short };
  });
}
/** Whether the step has a way that can be counted on, from the surest: a plan takes the first of these it can. */
export const wayRank = (way: FeeWay): number => way.kind === 'NATIVE' ? way.sure ? 0 : 3 : way.kind === 'TOKEN' ? way.depends ? 2 : 1 : way.kind === 'UNKNOWN' ? 4 : 5;

/**
 * What a plan costs, each cost once. CONFIRMED is what a quote already keeps; ESTIMATED is this module's; UNKNOWN is said and never added as nothing. `inside`: it is taken out of what arrives, so it is no
 * second charge.
 */
export type FeeLine = { readonly kind: 'ROUTE' | 'NETWORK'; readonly certainty: 'QUOTED' | 'ESTIMATED' | 'UNKNOWN'; readonly usd: bigint | null; readonly inside: boolean; /** What it is paid in, and where. Null: out of the trade. */ readonly paid: { readonly symbol: string; readonly network: string } | null };
export const networkLines = (ways: readonly FeeWay[]): readonly FeeLine[] => ways.map(way => { const inTrade = way.kind === 'TOKEN' && way.keep === null, usd = inTrade ? null : way.usd;
  return { kind: 'NETWORK', certainty: usd === null ? 'UNKNOWN' : 'ESTIMATED', usd, inside: inTrade, paid: inTrade ? null : { symbol: way.kind === 'TOKEN' ? way.symbol! : way.coin, network: way.network } }; });
/** Every line together, in millionths of a dollar. Null when one of them is unknown: a part is never shown as the whole. */
export const totalOf = (lines: readonly FeeLine[]): bigint | null => lines.reduce<bigint | null>((sum, line) => sum === null || line.usd === null ? null : sum + line.usd, 0n);
