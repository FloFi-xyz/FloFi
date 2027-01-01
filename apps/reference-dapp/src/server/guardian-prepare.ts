// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: the workflow a Guardian's recipe asks for, built when its owner opens it and never before. A caller names a recipe and one position,
 * deposit or token of the wallet, and nothing else: every figure is read here, now, from that wallet (`guardian-prepare-reads.ts`), computed by the exact arithmetic of
 * `domain/lending-restore.ts` and `domain/liquidity-rebalance.ts`, put in steps by `domain/guardian-workflow.ts`, and built and checked in every part by
 * `guardian-prepare-build.ts`. Pools are in `guardian-prepare-pools.ts`; loans, deposits, coins and idle balances are here.
 *
 * What comes back is ONE authoring command for a NEW workflow, or a closed code that says which part is missing: never a part of a workflow shown as a whole. Nothing is
 * stored, approved, signed or sent. Simulate, Review and the wallet's own signature follow as for any other workflow.
 *
 * It picks nothing for its owner. A loan with several debts, an account with several deposits and a token whose other markets are on other networks are answered with the
 * choices and what each one takes, unless only one of them can do it. When a wallet cannot pay, what is missing is a figure, and no step is invented to find the money.
 */
import { aaveReserveProfile, solanaLendingAssetOf, solanaLendingMarketById, SOLANA_MAINNET_CHAIN, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { AUTOMATION_AAVE_MARKETS } from '../domain/automation-markets.ts';
import type { AaveMarketCatalog } from '@defi-workflow-engine/reference-compiler';
import type { Rate } from '../automations/condition-observer.ts';
import { compareDecimals } from '../automations/decimal.ts';
import { yieldSubjectKey } from '../automations/expression.ts';
import { assetOfKey, highestOffer, suppliableMarkets } from '../automations/guardian-assets.ts';
import type { AllocationSwap, GuardianRecipe, MarketChoice } from '../automations/guardian.ts';
import type { GuardianPrepareDetail, PreparedWorkflowView } from '../automations/views.ts';
import { resolveNetworkAsset } from '../domain/asset-catalogs.ts';
import type { PositionProtocol, PositionWallet } from '../domain/defi-positions.ts';
import { amountWords, decimalWords, isGuardianPrepareCode, preparedFigure, type BothLanguages, type GuardianLimitCode, type PreparedFigure } from '../domain/guardian-prepare-text.ts';
import { bridgeStep, chained, EVM_NATIVE_ADDRESS, freeOf, fundedBy, grossOf, lendingStep, swapStep, withdrawOptions, type Draft, type DraftStep, type DraftToken, type LendingPlace,
  type WithdrawOption } from '../domain/guardian-workflow.ts';
import { aaveLoan, aaveRoom, atGoal, measured, restoreOptions, solanaLoan, type LoanAsset, type LoanView, type RestoreOption } from '../domain/lending-restore.ts';
import { nativeReserveOf } from '../domain/native-reserve.ts';
import { nativeUnitOf, networkIdentity } from '../domain/network-registry.ts';
import { peggedAsset } from '../domain/pegged-assets.ts';
import { lendingPositionKey, type LendingPositionView } from '../domain/solana-lending-positions.ts';
import { crossNetworkAsset } from '../domain/yield-comparison.ts';
import { aaveYieldId, decimalUnits, parseYieldMarketId, solanaLendingYieldId, yieldAssetKey, type YieldMarket } from '../domain/yield-market.ts';
import { built, listTokens, networkName, recipeOf, shortOf, supplyFeeBps, unitsOf, type GuardianPrepareTarget, type Preparation } from './guardian-prepare-build.ts';
import { collectOrExit, rebalance, slippageWords } from './guardian-prepare-pools.ts';
import { collectBridge } from './guardian-prepare-send.ts';
import { isNativeSol, prepareReads, Refusal, refuse, tokenAt, type GuardianPrepareSeams, type PrepareChoice } from './guardian-prepare-reads.ts';

export type { GuardianPrepareTarget } from './guardian-prepare-build.ts';
export type { GuardianPrepareSeams, PrepareChoice } from './guardian-prepare-reads.ts';
export { runHistory } from './guardian-prepare-runs.ts';
export type GuardianPrepareInput = { readonly owner: PositionWallet; readonly recipe: GuardianRecipe; readonly target: GuardianPrepareTarget; readonly now: Date;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** A yield market's id (`domain/yield-market.ts`), for MIGRATE and SUPPLY. Absent: the highest rate FloFi can use on the asset's own network. */ readonly market?: string;
  /** The markets each comparison of the owner's condition counts (its networks, its minimum size): a deposit goes to no other. Absent: no condition names any. */
  readonly markets?: readonly MarketChoice[]; /** ALLOCATE: exactly what is swapped, by the assets' keys. */ readonly swaps?: readonly AllocationSwap[];
  /** COLLECT_BRIDGE: only its second half may be built. */ readonly second?: boolean };
/** What a refusal says beside its code is the owner's own, for their screen only: what is missing, and what can be picked. */
export type GuardianPrepareResult = { readonly ok: true; readonly value: PreparedWorkflowView } | { readonly ok: false; readonly code: string } & GuardianPrepareDetail;

const RECIPES: Readonly<Record<GuardianRecipe['kind'], (context: Preparation) => Promise<PreparedWorkflowView>>> = Object.freeze({ REPAY: restore, ADD_COLLATERAL: restore,
  WITHDRAW: withdraw, COLLECT: collectOrExit, EXIT: collectOrExit, REBALANCE: rebalance, CONVERT: convert, MIGRATE: migrate, SUPPLY: supply, COLLECT_BRIDGE: collectBridge, ALLOCATE: allocate });
/** Prepares one recipe for one thing of one verified wallet. It never throws and logs nothing: a refusal is a closed code of `domain/guardian-prepare-text.ts`. */
export async function prepareGuardianWorkflow(input: GuardianPrepareInput, seams: GuardianPrepareSeams = {}): Promise<GuardianPrepareResult> {
  try {
    const { recipe, target, now, env, market = null, markets = [], swaps = [], second = false } = input, network = networkIdentity(target.network);
    const owner: PositionWallet = input.owner.namespace === 'eip155' ? { ...input.owner, address: input.owner.address.toLowerCase() } : input.owner;
    if (!network || network.key !== target.network || !network.chain.startsWith(`${owner.namespace}:`)) return refuse('GUARDIAN_PREPARE_TARGET_INVALID');
    return { ok: true, value: await RECIPES[recipe.kind]({ owner, recipe, target, market, markets, swaps, second, now, chain: network.chain, reads: prepareReads(owner, now, env, seams) }) };
  } catch (cause) {
    const code = cause instanceof Error && isGuardianPrepareCode(cause.message) ? cause.message : 'GUARDIAN_PREPARE_UNAVAILABLE';
    return { ok: false, code, ...cause instanceof Refusal ? cause.detail : {} };
  }
}

const percent = (value: string): BothLanguages => decimalWords(value, '%');
const COSTS = 'GUARDIAN_LIMIT_COSTS_AT_SIMULATE' as const;

// ── Loans and deposits ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Lending = { readonly view: LoanView; readonly observedAt: string; readonly tokenOf: (item: LoanAsset) => DraftToken; readonly placeOf: (item: LoanAsset) => LendingPlace;
  /** What the wallet holds of the asset now and can spend; null when it was not read. */ readonly held: (item: LoanAsset) => Promise<bigint | null>;
  readonly aave: AaveMarketCatalog | null; readonly solana: LendingPositionView | null };
const PROTOCOLS: Readonly<Record<string, 'kamino-lend' | 'jupiter-lend'>> = Object.freeze({ 'Kamino Lend': 'kamino-lend', 'Jupiter Lend': 'jupiter-lend' });
const aavePlace = (chain: string): LendingPlace => ({ protocol: 'aave-v3', label: `Aave V3 (${networkName(chain)})` });
/** A reserve by the label the registry gives its address, which is what a lending step names it by. */
function reserveToken(chain: string, address: string): DraftToken {
  const { symbol, asset, decimals } = aaveReserveProfile(chain, address);
  return tokenAt(chain, { symbol, address: asset, decimals });
}
const readLending = (context: Preparation): Promise<Lending> => context.target.protocol === 'Aave V3' ? readAave(context) : readSolana(context);
async function readAave({ reads, target, chain }: Preparation): Promise<Lending> {
  // A wallet has one Aave account on each network.
  if (target.positionId !== `${chain}:Aave V3` || !AUTOMATION_AAVE_MARKETS.some(market => market.chain === chain)) return refuse('GUARDIAN_PREPARE_TARGET_INVALID');
  const aave = await reads.aave(chain), loan = aaveLoan(aave), view = loan.ok ? loan.view : refuse(loan.code);
  if (!view.debts.length && !view.collateral.length && !view.idle.length) return refuse('GUARDIAN_PREPARE_POSITION_NOT_FOUND');
  return { view, observedAt: aave.observedAt, aave, solana: null, tokenOf: item => reserveToken(chain, item.address), placeOf: () => aavePlace(chain),
    held: async item => unitsOf(aave.reserves.find(reserve => reserve.asset === item.address)?.wallet?.balance) };
}
async function readSolana({ reads, target, chain, now }: Preparation): Promise<Lending> {
  const { protocol: name, positionId } = target, protocol = PROTOCOLS[name ?? ''] ?? refuse('GUARDIAN_PREPARE_TARGET_INVALID'), scan = await reads.scan(name as PositionProtocol, chain);
  const solana = scan.positions.find(item => item.lending && lendingPositionKey(item.lending.ref) === positionId)?.lending;
  if (!solana) return refuse(positionId !== null && scan.liquidated?.includes(positionId) ? 'GUARDIAN_PREPARE_POSITION_LIQUIDATED'
    : scan.status === 'COMPLETE' ? 'GUARDIAN_PREPARE_POSITION_NOT_FOUND' : 'GUARDIAN_PREPARE_POSITION_UNREADABLE');
  if (!solana.manageable) return refuse('GUARDIAN_PREPARE_POSITION_READ_ONLY');
  const loan = solanaLoan(solana, await reads.solanaMarkets(protocol)), view = loan.ok ? loan.view : refuse(loan.code), tokenOf = (item: LoanAsset) => tokenAt(chain, item);
  // An Earn deposit is the wallet's own share of its market: there is no position to name.
  const position = solana.ref.kind === 'JUPITER_EARN' ? null : solana.ref.positionId;
  return { view, observedAt: scan.observedAt ?? now.toISOString(), aave: null, solana, tokenOf,
    placeOf: item => ({ protocol, market: item.market ?? refuse('GUARDIAN_PREPARE_MARKET_UNSUPPORTED'), position, label: solana.label }),
    held: async item => {
      const token = tokenOf(item), native = isNativeSol(token), balance = await reads.held(token, native);
      return balance === null || !native ? balance : freeOf(balance, { keep: 0n, reserve: nativeReserveOf('solana') ?? refuse('GUARDIAN_PREPARE_UNAVAILABLE'), committed: 0n });
    } };
}
/** One asset of a position, as its snapshot row keys it. */
const keyOf = (token: DraftToken): string => `${token.network}:${token.address}`;
/** SOL inside a market is its wrapped mint to some readers and the native coin to others: one key for both. */
const plainKey = (key: string): string => { const { network, address } = assetOfKey(key); return `${network}:${yieldAssetKey(network, address)}`; };
/** The ones that are the asset the owner chose; all of them when none was named. */
const chosen = <T extends { readonly item: LoanAsset }>({ target: { asset } }: Preparation, { tokenOf }: Lending, options: readonly T[]): readonly T[] =>
  asset === null ? options : options.filter(option => plainKey(keyOf(tokenOf(option.item))) === plainKey(asset));
const choicesOf = ({ tokenOf }: Lending, options: readonly { readonly item: LoanAsset; readonly units: bigint }[]): readonly PrepareChoice[] => options.map(({ item, units }) => {
  const token = tokenOf(item);
  return { asset: keyOf(token), market: null, label: { EN: token.symbol, PT: token.symbol }, detail: amountWords(units, token) };
});

const MEASURES = Object.freeze({ HEALTH_FACTOR: { now: 'HEALTH_NOW', after: 'HEALTH_AFTER', unit: '' }, LTV: { now: 'LTV_NOW', after: 'LTV_AFTER', unit: '%' } } as const);
/** REPAY and ADD_COLLATERAL: the least of one debt, or of one collateral, that takes the loan to its owner's own target. */
async function restore(context: Preparation): Promise<PreparedWorkflowView> {
  const { kind, target: goal } = recipeOf(context, 'REPAY', 'ADD_COLLATERAL'), repaying = kind === 'REPAY', lending = await readLending(context), { view, tokenOf } = lending;
  if (view.loan.debt === 0n) return refuse('GUARDIAN_PREPARE_NO_DEBT');
  // A health factor is Aave's own. FloFi does not work one out for another protocol.
  if (goal.metric === 'HEALTH_FACTOR' && !lending.aave) return refuse('GUARDIAN_PREPARE_METRIC_UNSUPPORTED');
  if (atGoal(view.loan, goal)) return refuse('GUARDIAN_PREPARE_TARGET_REACHED');
  // Where FloFi's fee is taken out of what is supplied, what has to arrive decides what is handed over. A repayment has none, and neither has a Solana market.
  const handed = (option: RestoreOption): RestoreOption => repaying ? option : { ...option, units: grossOf(option.units, supplyFeeBps(context, lending.placeOf(option.item).protocol)) };
  const { item, units, after } = await paidOption(lending, chosen(context, lending, restoreOptions(view, kind, goal)).map(handed)), token = tokenOf(item);
  const { now, after: then, unit } = MEASURES[goal.metric];
  const said = (label: typeof now | typeof then, value: string | null, sort: PreparedFigure['kind']) => value === null ? [] : [preparedFigure(label, decimalWords(value, unit), sort)];
  return built(context, chained([lendingStep(repaying ? 'repay' : 'collateral', lending.placeOf(item), { token, units }, context.owner.address)]), { observedAt: lending.observedAt,
    figures: [...said(now, measured(view.loan, goal.metric), 'EXACT'), ...said(then, measured(after, goal.metric), 'ESTIMATE'), preparedFigure('AMOUNT', amountWords(units, token), 'EXACT'),
      ...repaying ? [preparedFigure('DEBT_LEFT', amountWords(item.leg.units - units, token), 'ESTIMATE')] : []],
    limits: [...repaying ? ['GUARDIAN_LIMIT_DEBT_LEFT' as const] : [], COSTS] });
}
/** The one way this wallet can pay for, or a refusal with the ways there are and what each one needs. */
async function paidOption(lending: Lending, options: readonly RestoreOption[]): Promise<RestoreOption> {
  if (!options.length) return refuse('GUARDIAN_PREPARE_TARGET_UNREACHABLE');
  const balances = new Map(await Promise.all(options.map(async ({ item }) => [item, await lending.held(item)] as const)));
  const funding = fundedBy(options, option => balances.get(option.item) ?? null);
  switch (funding.kind) {
    case 'ONE': return funding.option;
    case 'UNREAD': return refuse('GUARDIAN_PREPARE_BALANCE_UNREADABLE');
    case 'CHOOSE': return refuse('GUARDIAN_PREPARE_CHOOSE_ASSET', { choices: choicesOf(lending, funding.options) });
    case 'SHORT': return refuse('GUARDIAN_PREPARE_WALLET_SHORT', { ...options.length > 1 ? { choices: choicesOf(lending, options) } : {},
      figures: options.flatMap(({ item, units }) => shortOf(lending.tokenOf(item), units, balances.get(item) ?? 0n)) });
  }
}
/** The one deposit that can leave a position now and how much of it, or why none can. */
function leaving(context: Preparation, lending: Lending): WithdrawOption {
  const { view } = lending, deposits = chosen(context, lending, [...view.collateral, ...view.idle].map(item => ({ item })));
  const options = chosen(context, lending, withdrawOptions(view, lending.aave !== null)), [only] = options;
  if (!deposits.length) return refuse('GUARDIAN_PREPARE_NOTHING_TO_WITHDRAW');
  if (!only) return refuse(deposits.every(({ item }) => item.gives === 0n) ? 'GUARDIAN_PREPARE_MARKET_EMPTY'
    : view.loan.debt > 0n ? 'GUARDIAN_PREPARE_WITHDRAW_MARGIN' : 'GUARDIAN_PREPARE_NOTHING_TO_WITHDRAW');
  return options.length === 1 ? only : refuse('GUARDIAN_PREPARE_CHOOSE_ASSET', { choices: choicesOf(lending, options) });
}
/** WITHDRAW: all of a deposit, or what the loan it backs can do without and still keep FloFi's own margin. */
async function withdraw(context: Preparation): Promise<PreparedWorkflowView> {
  const lending = await readLending(context), { item, units, whole, limits } = leaving(context, lending), token = lending.tokenOf(item), left = item.leg.units - units;
  return built(context, chained([lendingStep('withdraw', lending.placeOf(item), { token, units }, context.owner.address, whole)]), { observedAt: lending.observedAt, limits: [...limits, COSTS],
    figures: [preparedFigure('AMOUNT', amountWords(units, token), 'EXACT'),
      ...left > 0n && !limits.includes('GUARDIAN_LIMIT_DUST') ? [preparedFigure('DEPOSIT_LEFT', amountWords(left, token), 'ESTIMATE')] : []] });
}

// ── The market a deposit goes to ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A yield market as a lending step names it: its network, the exact asset it takes, and its own id. */
type MarketPlace = { readonly chain: string; readonly token: DraftToken; readonly place: LendingPlace };
type Destination = MarketPlace & { readonly market: YieldMarket };
/** Every network a deposit could go to, by the registry alone. */
const LENDING_NETWORKS: readonly string[] = [...AUTOMATION_AAVE_MARKETS.flatMap(market => networkIdentity(market.chain)?.key ?? []), 'solana'];
function placeOf(id: string): MarketPlace | null {
  const ref = parseYieldMarketId(id);
  if (ref?.kind === 'AAVE') {
    const chain = networkIdentity(ref.network)?.chain;
    try { return chain ? { chain, token: reserveToken(chain, ref.asset), place: aavePlace(chain) } : null; } catch { return null; }
  }
  const found = ref?.kind === 'SOLANA_LENDING' ? solanaLendingMarketById(ref.marketId) : null, asset = found ? solanaLendingAssetOf(found.market, 'supply') : null;
  return found && asset ? { chain: SOLANA_MAINNET_CHAIN, token: tokenAt(SOLANA_MAINNET_CHAIN, { ...asset, address: asset.mint }),
    place: { protocol: found.profile.protocol, market: found.market.id, position: null, label: found.market.label } } : null;
}
async function ratesOf({ reads, now }: Preparation, ids: readonly string[]): Promise<readonly { readonly id: string; readonly rate: Rate | undefined }[]> {
  const rates = ids.length ? await reads.rates(ids.map(id => ({ kind: 'MARKET' as const, id })), now) : new Map<string, Rate>();
  return ids.map(id => ({ id, rate: rates.get(yieldSubjectKey({ kind: 'MARKET', id })) }));
}
/** What `highestOffer` says when every market was read and none of them is an offer. Any other code is a rate nobody read. */
const NONE_HERE: ReadonlySet<string> = new Set(['NO_OTHER_MARKET', 'NO_LENDING_MARKET', 'NO_QUALIFYING_MARKET', 'YIELD_MARKET_NOT_FOUND']);
/** What the owner's condition counts as a market for an asset of this network: of several comparisons, every network one of them names, and the largest minimum. Null: it names none. */
function allowedBy({ markets }: Preparation, network: string): MarketChoice | null {
  const largest = markets.reduce<string | null>((most, { minTvlUsd: next }) => next !== null && (most === null || compareDecimals(next, most) === 1) ? next : most, null);
  return markets.length ? { networks: [...new Set(markets.flatMap(item => item.networks.length ? item.networks : [network]))], minTvlUsd: largest } : null;
}
/**
 * Where a deposit of this asset goes: the market its owner named, or the highest rate FloFi can use among the ones their condition counts, by the same rule the condition is judged
 * by (`highestOffer`); without a condition, among the ones on the asset's own network. When that one is on another network, or there is none, the markets it could go to are named
 * and none is taken: going there needs a bridge, and that is the owner's to decide. `from`: the market it is in now.
 */
async function destination(context: Preparation, asset: string, from: string | null): Promise<Destination> {
  const { reads, market, now, owner } = context, wanted = assetOfKey(asset), own = (id: string) => placeOf(id)?.chain.startsWith(`${owner.namespace}:`) === true;
  const allowed = allowedBy(context, wanted.network), { networks, minTvlUsd } = allowed ?? { networks: [], minTvlUsd: null };
  const every = suppliableMarkets(wanted, allowed ? networks : LENDING_NETWORKS).filter(id => id !== from), large = ({ tvlUsd }: YieldMarket) => minTvlUsd === null || (compareDecimals(tvlUsd, minTvlUsd) ?? -1) >= 0;
  const taken = (found: YieldMarket): Destination => found.execution.kind === 'CLOSED_NOW' ? refuse('GUARDIAN_PREPARE_MARKET_CLOSED')
    : { market: found, ...(found.execution.kind === 'EXECUTABLE' ? placeOf(found.id) : null) ?? refuse('GUARDIAN_PREPARE_MARKET_UNSUPPORTED') };
  if (market !== null) {
    if (!every.includes(market)) return refuse('GUARDIAN_PREPARE_MARKET_UNSUPPORTED');
    if (!own(market)) return refuse('GUARDIAN_PREPARE_OTHER_WALLET_NEEDED');
    const rate = (await ratesOf(context, [market]))[0]?.rate;
    if (!rate?.ok) return refuse(rate?.code === 'YIELD_SOURCE_DISABLED' ? 'GUARDIAN_PREPARE_STEP_NOT_ENABLED' : 'GUARDIAN_PREPARE_RATES_UNREADABLE');
    return large(rate.market) ? taken(rate.market) : refuse('GUARDIAN_PREPARE_MARKET_UNSUPPORTED');
  }
  const offer = await highestOffer(wanted, { networks, minTvlUsd }, from, { rates: reads.rates }, now), here = (id: string) => placeOf(id)?.token.network === wanted.network;
  if (offer.ok && here(offer.market.id)) return taken(offer.market);
  if (!offer.ok && !NONE_HERE.has(offer.code)) return refuse('GUARDIAN_PREPARE_RATES_UNREADABLE');
  const choices = (await ratesOf(context, every.filter(id => own(id) && (offer.ok || !here(id))))).flatMap(({ id, rate }): PrepareChoice[] => {
    const label = placeOf(id)?.place.label, apy = rate?.ok && rate.market.execution.kind === 'EXECUTABLE' && large(rate.market) ? rate.market.apy : null;
    return label && apy !== null ? [{ asset: null, market: id, label: { EN: label, PT: label }, detail: percent(apy) }] : [];
  });
  if (choices.length) return refuse('GUARDIAN_PREPARE_CHOOSE_MARKET', { choices });
  return refuse(offer.ok ? 'GUARDIAN_PREPARE_OTHER_WALLET_NEEDED' : from === null ? 'GUARDIAN_PREPARE_NO_MARKET' : 'GUARDIAN_PREPARE_NO_OTHER_MARKET');
}
type Arrival = { readonly place: LendingPlace; readonly limits: readonly GuardianLimitCode[] };
/** Whether the market takes this amount now, which position of the wallet it joins there, and whether that position has a loan the deposit would also stand behind. */
async function arrival({ reads }: Preparation, { chain, token, place }: Destination, amount: bigint): Promise<Arrival> {
  const backs = (owes: boolean): Arrival['limits'] => owes ? ['GUARDIAN_LIMIT_BACKS_LOAN'] : [];
  if (place.protocol === 'aave-v3') {
    const { reserves, account } = await reads.aave(chain), reserve = reserves.find(item => item.asset === token.address);
    const room = reserve?.verified && reserve.complete !== false ? aaveRoom(reserve) : 0n;
    if (room !== null && room < amount) return refuse('GUARDIAN_PREPARE_MARKET_CLOSED');
    if (account?.eMode !== '0') return refuse(account?.eMode ? 'GUARDIAN_PREPARE_EMODE' : 'GUARDIAN_PREPARE_POSITION_UNREADABLE');
    return { place, limits: backs((unitsOf(account.debtBase) ?? 0n) > 0n) };
  }
  const market = (await reads.solanaMarkets(place.protocol)).find(item => item.marketId === place.market), room = market?.depositCapRemaining ?? null;
  if (market?.status !== 'ACTIVE' || room !== null && (unitsOf(room) ?? 0n) < amount) return refuse('GUARDIAN_PREPARE_MARKET_CLOSED');
  if (place.protocol !== 'kamino-lend') return { place, limits: [] };
  // A Kamino deposit joins the one ordinary obligation the wallet has in the market. A wallet with several would have to say which, one FloFi cannot manage takes none, and
  // a Multiply or Leverage obligation is of another kind and never the one.
  const scan = await reads.scan('Kamino Lend', chain), all = new Map<string, LendingPositionView>();
  for (const { lending } of scan.positions) if (lending && lending.readOnly !== 'OBLIGATION_TYPE') all.set(lending.ref.positionId, lending);
  const [one] = all.values();
  if (all.size > 1) return refuse('GUARDIAN_PREPARE_SEVERAL_POSITIONS');
  if (one ? !one.manageable : scan.status !== 'COMPLETE') return refuse(one ? 'GUARDIAN_PREPARE_MARKET_UNSUPPORTED' : 'GUARDIAN_PREPARE_POSITION_UNREADABLE');
  return { place: { ...place, position: one?.ref.positionId ?? null }, limits: backs(one?.borrowed.some(debt => unitsOf(debt.units) !== 0n) === true) };
}
/** The steps that take an amount from the wallet, or from the withdrawal before it, into a market: across a bridge when the market is on another network. */
function deposited({ owner }: Preparation, first: DraftStep | null, token: DraftToken, units: bigint, to: Destination, place: LendingPlace): Draft {
  const before = first ? [first] : [], last = lendingStep('supply', place, { token: to.token, units }, owner.address);
  if (to.chain === token.chain) return chained([...before, last]);
  // On another network it is the same issuer's coin, or nothing.
  const issuer = crossNetworkAsset(token.network, token.address), same = issuer !== null && issuer === crossNetworkAsset(to.token.network, to.token.address);
  if (!same || token.decimals !== to.token.decimals) return refuse('GUARDIAN_PREPARE_MARKET_UNSUPPORTED');
  return chained([...before, bridgeStep({ token, units }, to.token, [networkName(token.chain), networkName(to.chain)]), last]);
}
const rateFigure = (label: 'RATE_NOW' | 'RATE_THERE', apy: string | null | undefined): readonly PreparedFigure[] => apy ? [preparedFigure(label, percent(apy), 'EXACT')] : [];
const crossing = (from: DraftToken, to: Destination): readonly GuardianLimitCode[] => from.chain === to.chain ? [] : ['GUARDIAN_LIMIT_BRIDGE'];

/** MIGRATE: a whole deposit out of one market and into another. One that backs a loan is not a yield to be moved, so it is refused. */
async function migrate(context: Preparation): Promise<PreparedWorkflowView> {
  const lending = await readLending(context), { solana } = lending;
  if (lending.view.loan.debt > 0n) return refuse('GUARDIAN_PREPARE_DEPOSIT_BACKS_DEBT');
  // What a vault holds as collateral earns another rate, and is in no market a yield is offered in.
  if (solana?.ref.kind === 'JUPITER_VAULT') return refuse('GUARDIAN_PREPARE_MARKET_UNSUPPORTED');
  const { item, units, whole, limits } = leaving(context, lending), token = lending.tokenOf(item);
  const from = solana ? solanaLendingYieldId(item.market ?? '') : aaveYieldId(token.network, token.address), to = await destination(context, keyOf(token), from);
  const { place, limits: there } = await arrival(context, to, units), here = (await ratesOf(context, [from]))[0]?.rate;
  const out = lendingStep('withdraw', lending.placeOf(item), { token, units }, context.owner.address, whole);
  return built(context, deposited(context, out, token, units, to, place), { observedAt: lending.observedAt,
    limits: [...limits, ...crossing(token, to), ...there, 'GUARDIAN_LIMIT_RATE_CHANGES', COSTS],
    figures: [preparedFigure('AMOUNT', amountWords(units, token), 'EXACT'), ...rateFigure('RATE_NOW', here?.ok ? here.market.apy : null), ...rateFigure('RATE_THERE', to.market.apy)] });
}

// ── Coins and idle balances ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * A token of the wallet by a Guardian's own key, with the symbol and decimals a registry gives that exact address. One that no registry of FloFi's knows cannot be named in a
 * workflow, and neither can wrapped SOL that sits in its own account: the engine spends the native coin when it is told SOL.
 */
function tokenOfKey({ chain, target }: Preparation, key: string): { readonly token: DraftToken; readonly native: boolean } {
  const { network, address } = assetOfKey(key), sol = SOLANA_MAINNET_TOKENS.SOL, solana = chain === SOLANA_MAINNET_CHAIN;
  if (network !== target.network) return refuse('GUARDIAN_PREPARE_TARGET_INVALID');
  if (address === null && solana) return { token: tokenAt(chain, { ...sol, address: sol.mint }), native: true };
  if (address === null || address === sol.mint) return refuse('GUARDIAN_PREPARE_ASSET_UNSUPPORTED');
  const known = solana ? Object.values(SOLANA_MAINNET_TOKENS).find(item => item.mint === address) : resolveNetworkAsset(chain, { address }) ?? peggedAsset(network, address);
  return known ? { token: tokenAt(chain, { symbol: known.symbol, address, decimals: known.decimals }), native: false } : refuse('GUARDIAN_PREPARE_ASSET_UNSUPPORTED');
}
/** The asset a coin or a balance recipe is about. */
const assetAsked = ({ target }: Preparation): string => target.asset ?? refuse('GUARDIAN_PREPARE_TARGET_INVALID');
/** CONVERT: everything the wallet itself has of the coin, in one swap to its owner's coin on the same network. */
async function convert(context: Preparation): Promise<PreparedWorkflowView> {
  const { reads, target, now } = context, { to, slippageBps } = recipeOf(context, 'CONVERT'), key = assetAsked(context);
  const wanted = to[target.network] ?? refuse('GUARDIAN_PREPARE_DESTINATION_MISSING');
  if (plainKey(wanted) === plainKey(key)) return refuse('GUARDIAN_PREPARE_SAME_ASSET');
  await listTokens(context);
  const { token, native } = tokenOfKey(context, key), { token: into } = tokenOfKey(context, wanted);
  // What pays for the network is not a coin with a peg, and swapping all of it would leave nothing to pay with.
  if (native) return refuse('GUARDIAN_PREPARE_ASSET_UNSUPPORTED');
  const units = await reads.held(token, false) ?? refuse('GUARDIAN_PREPARE_BALANCE_UNREADABLE');
  if (units === 0n) return refuse('GUARDIAN_PREPARE_NOTHING_HELD');
  return built(context, chained([swapStep({ token, units }, into, slippageBps)]), { observedAt: now.toISOString(),
    figures: [preparedFigure('AMOUNT', amountWords(units, token), 'EXACT'), preparedFigure('SLIPPAGE', slippageWords(slippageBps), 'EXACT')],
    limits: ['GUARDIAN_LIMIT_SWAP_AT_SIMULATE', 'GUARDIAN_LIMIT_OTHER_POSITION_ASSETS', COSTS] });
}
/** SUPPLY: what is free of a balance after what its owner keeps, what the network needs for fees and what open work needs, into one market. */
async function supply(context: Preparation): Promise<PreparedWorkflowView> {
  const { reads, target, now } = context, { keep } = recipeOf(context, 'SUPPLY'), key = assetAsked(context);
  await listTokens(context);
  // The coin of an EVM network is in no lending market. Its wrapped token is, and wrapping is not a step here.
  if (assetOfKey(key).address === null && target.network !== 'solana') return refuse('GUARDIAN_PREPARE_NO_MARKET');
  const { token, native } = tokenOfKey(context, key), to = await destination(context, key, null);
  const balance = await reads.held(token, native) ?? refuse('GUARDIAN_PREPARE_BALANCE_UNREADABLE'), needed = await reads.committed(key);
  const reserve = !native ? 0n : nativeReserveOf(target.network) ?? refuse('GUARDIAN_PREPARE_UNAVAILABLE'), stays = keptUnits(keep, token.decimals);
  const units = freeOf(balance, { keep: stays, reserve, committed: needed ?? 0n });
  if (units === 0n) return refuse('GUARDIAN_PREPARE_NOTHING_AVAILABLE');
  const { place, limits } = await arrival(context, to, units);
  const part = (label: 'KEPT' | 'KEPT_FOR_FEES' | 'COMMITTED', taken: bigint) => taken > 0n ? [preparedFigure(label, amountWords(taken, token), 'EXACT')] : [];
  return built(context, deposited(context, null, token, units, to, place), { observedAt: now.toISOString(),
    figures: [preparedFigure('HELD', amountWords(balance, token), 'EXACT'), ...part('KEPT', stays), ...part('KEPT_FOR_FEES', reserve), ...part('COMMITTED', needed ?? 0n),
      preparedFigure('AMOUNT', amountWords(units, token), 'EXACT'), ...rateFigure('RATE_THERE', to.market.apy)],
    limits: [...needed === null ? ['GUARDIAN_LIMIT_OPEN_WORK_NOT_READ' as const] : [], ...crossing(token, to), ...limits, 'GUARDIAN_LIMIT_RATE_CHANGES', COSTS] });
}
/**
 * ALLOCATE (BUILD-FLOFI-STRATEGY-INTELLIGENCE-002): the swaps that bring a portfolio to its target, in this wallet on this network, as they were shown. Nothing is resized here: when the wallet cannot free one of the
 * amounts now, after what its network needs for fees and what open workflows need, nothing is built and what is missing is said.
 */
async function allocate(context: Preparation): Promise<PreparedWorkflowView> {
  const { reads, now, swaps, chain, target } = context, { slippageBps } = recipeOf(context, 'ALLOCATE');
  if (!swaps.length) return refuse('GUARDIAN_PREPARE_NO_SWAP');
  await listTokens(context);
  const assetOf = (key: string) => assetOfKey(key).address === null && target.network !== 'solana' ? { token: tokenAt(chain, { ...nativeUnitOf(chain), address: EVM_NATIVE_ADDRESS }), native: true } : tokenOfKey(context, key);
  const sold = new Map<string, bigint>(), limits = new Set<GuardianLimitCode>(['GUARDIAN_LIMIT_ONE_NETWORK', 'GUARDIAN_LIMIT_SWAP_AT_SIMULATE', COSTS]);
  for (const { sell, units } of swaps) sold.set(sell, (sold.get(sell) ?? 0n) + BigInt(units));
  for (const [key, units] of sold) {
    const { token, native } = assetOf(key), balance = await reads.held(token, native) ?? refuse('GUARDIAN_PREPARE_BALANCE_UNREADABLE'), needed = await reads.committed(key);
    if (needed === null) limits.add('GUARDIAN_LIMIT_OPEN_WORK_NOT_READ');
    const reserve = !native ? 0n : nativeReserveOf(target.network) ?? refuse('GUARDIAN_PREPARE_UNAVAILABLE'), free = freeOf(balance, { keep: 0n, reserve, committed: needed ?? 0n });
    if (free < units) return refuse('GUARDIAN_PREPARE_WALLET_SHORT', { figures: shortOf(token, units, balance, { KEPT_FOR_FEES: reserve, COMMITTED: needed ?? 0n }) });
  }
  const steps = swaps.map(({ sell, buy, units }) => swapStep({ token: assetOf(sell).token, units: BigInt(units) }, assetOf(buy).token, slippageBps));
  return built(context, { steps, bindings: [] }, { observedAt: now.toISOString(), figures: [preparedFigure('SLIPPAGE', slippageWords(slippageBps), 'EXACT')], limits: [...limits] });
}
/** What the owner keeps, in base units. An amount finer than the token has is rounded up, so nothing that was to stay is supplied. */
function keptUnits(keep: string, decimals: number): bigint {
  const exact = decimalUnits(keep, 18) ?? refuse('GUARDIAN_PREPARE_TARGET_INVALID');
  if (decimals >= 18) return exact * 10n ** BigInt(decimals - 18);
  const step = 10n ** BigInt(18 - decimals);
  return (exact + step - 1n) / step;
}
