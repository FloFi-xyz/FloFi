// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-008 (P03): which debt is paid, which deposit is withdrawn, or which collateral a loan is taken against, when the person said what and not where. It is answered from their own positions, as the
 * portfolio snapshot reads them, and never from a list of protocols.
 *
 *   REPAY      the debts of that exact asset. One is that one. Several are asked about: nobody is guessed to owe one before another
 *   WITHDRAW   the deposits of that exact asset, the same way. It takes nothing from a wallet and from no other position, so nothing funds it
 *   BORROW     the positions that hold collateral already. None is opened and no collateral is moved. One fits when the debt with this loan stays at half of what liquidates it, which is the margin every Review of FloFi
 *              asks (health factor 2.0), and the market has the amount. Several that fit are compared by what the loan costs over time (`bestRoute`); when that depends on how long, or a rate was not read, they are asked about
 *
 * A figure that was not read is never taken for a zero. The limit of a position without a debt is one: it is refused when even its whole value could not back the loan, is never compared with another, is said not to have
 * been read, and the simulation has it. Everything is read again there and in the Review.
 *
 * Pure: no read, no quote and no authority. What it says of a position is for its owner alone.
 */
import { SOLANA_LENDING_PROFILES, solanaLendingAssetOf } from '@defi-workflow-engine/action-registry';
import { lendingOffers } from './authoring-capabilities';
import type { CopilotLendingProtocol } from './copilot-intent';
import type { Signers } from './financial-intent';
import { feePrices, feeWalletIn, spendPrice, type FeeContext } from './funding-plan';
import { LONGEST_DAYS, SHORTEST_DAYS } from './deposit-choice';
import { lookupAsset } from './intelligence/asset-resolution';
import { bestRoute, type RouteProfile } from './intelligence/route-policy';
import { displayTokenAmount } from './token-amount-display';
import { formatTokenAmount } from './jupiter-authoring';
import { feeWay, usdOf, wayRank } from './network-fees';
import { networkIdentity } from './network-registry';
import type { PortfolioSnapshot, SnapshotRow } from './portfolio-snapshot';
import { canonicalStablecoin } from './price-assets';
import { lendingCopy } from './solana-lending-copilot';
import type { SolanaLendingProtocolId } from './solana-lending-authoring';
import { amountUnits } from './spendable-balance';
import { protocolKey } from './yield-comparison';
import { ratePercent } from './yield-text';
import { aaveYieldId, APY_DIGITS, decimalUnits, solanaLendingYieldId, yieldAssetKey, type YieldMarket } from './yield-market';

export type LoanAction = 'BORROW' | 'REPAY' | 'WITHDRAW';
export type LoanAsk = { readonly action: LoanAction; /** As the person named it. */ readonly asset: string; /** Null: a share of the position, or not said yet. */ readonly amount: string | null; /** By registry key. Null: not said. */ readonly network: string | null;
  readonly protocol: CopilotLendingProtocol | null; readonly profile: RouteProfile };
/** One position the request can be about. */
export type LoanPlace = { readonly network: string; readonly protocol: 'aave-v3' | SolanaLendingProtocolId; readonly protocolName: string; /** The market of the step, on Solana. Null: Aave, or one the engine asks about. */ readonly marketId: string | null; readonly position: string | null;
  readonly symbol: string; readonly decimals: number; /** What tells it from another with the same name. */ readonly id: string | null; /** What is owed or deposited of the asset. Null for a loan. */ readonly units: bigint | null; /** It also owes something, which this deposit backs. */ readonly backsDebt: boolean;
  /** For a loan: the debt with it over what liquidates the position, in basis points. Null: the limit was not read, which is so of every position without a debt. */ readonly use: number | null; /** The same if everything it holds counted whole, which no market allows: what it cannot be under. */ readonly floor: number | null; /** The market whose loan rate this is, when a source reads it. */ readonly rateId: string | null };
export type LoanChoice = { readonly kind: 'ONE'; readonly place: LoanPlace; /** How many were compared. */ readonly compared: number; /** It costs less than the others at every length. Without it, how its fee is paid counted too. */ readonly cheapest?: boolean; readonly rate: string | null; /** What can be taken from the market now, in dollars, when it is less than what was asked. */ readonly short: string | null; readonly partial: boolean }
  | { readonly kind: 'SEVERAL'; readonly places: readonly (LoanPlace & { readonly rate: string | null })[]; readonly partial: boolean } | { readonly kind: 'NONE'; readonly why: 'NO_DEBT' | 'NO_DEPOSIT' | 'NO_COLLATERAL' | 'COLLATERAL_SHORT'; readonly over?: undefined } | { readonly kind: 'NONE'; readonly why: 'OVER'; /** The largest it could be, which the amount is more than. */ readonly over: LoanPlace };
const NAMES: Readonly<Record<string, LoanPlace['protocol']>> = { 'aave-v3': 'aave-v3', 'kamino-lend': 'kamino-lend', 'jupiter-lend': 'jupiter-lend' };
const ASKED: Readonly<Record<CopilotLendingProtocol, LoanPlace['protocol']>> = { AAVE_V3: 'aave-v3', KAMINO_LEND: 'kamino-lend', JUPITER_LEND: 'jupiter-lend' };
/** FloFi's own margin: a loan stays at or under half of what liquidates it. */
const LIMIT_BPS = 5_000n;
const positive = (units: string | null): units is string => units !== null && /[1-9]/.test(units);
const refOf = (row: Pick<SnapshotRow, 'positionId'>) => (row.positionId ?? '').split(':').slice(-2) as [string, string];

/** The asset the name means on one network, by its contract. Null: no such asset there. */
const meant = (network: string, asset: string) => { const found = lookupAsset(network, asset); return found.kind === 'FOUND' ? { key: yieldAssetKey(network, found.identity.address), address: found.identity.address, symbol: found.identity.symbol, decimals: found.identity.decimals } : null; };
/** The market of a Solana position for one asset: a Kamino reserve, a deposit of Earn, or the vault its debt or its collateral names. */
function solanaMarket(protocol: SolanaLendingProtocolId, kind: string, id: string, asset: string, action: LoanAction, debt: string | null): string | null {
  const operation = action === 'BORROW' ? 'borrow' : action === 'REPAY' ? 'repay' : 'withdraw', markets = SOLANA_LENDING_PROFILES.find(profile => profile.protocol === protocol)!.markets.filter(market => { const moved = solanaLendingAssetOf(market, operation); return moved !== null && yieldAssetKey('solana', moved.mint) === asset; });
  const found = markets.filter(market => kind === 'KAMINO_OBLIGATION' ? market.product === 'KAMINO_RESERVE' : kind === 'JUPITER_EARN' ? market.product === 'JUPITER_EARN' && market.fTokenMint === id : market.product === 'JUPITER_VAULT' && (debt === null || yieldAssetKey('solana', market.debt.mint) === debt));
  return found.length === 1 ? found[0]!.id : null;
}
type Position = { readonly wallet: number; readonly network: string; readonly protocol: LoanPlace['protocol']; readonly name: string; readonly id: string | null; readonly rows: readonly SnapshotRow[] };
/** Whether the wallet at this place of the snapshot is one that signs here. */
const signsHere = (snapshot: PortfolioSnapshot, at: number, signers: Signers): boolean => { const wallet = snapshot.wallets[at]; return wallet?.namespace === 'solana' ? wallet.address === signers.solana : wallet?.namespace === 'eip155' && signers.evm !== null && wallet.address.toLowerCase() === signers.evm.toLowerCase(); };
/** The lending positions of the wallets that sign here, each with its own rows. One FloFi only shows is not among them: no step of it could run. */
function positionsOf({ network, protocol }: LoanAsk, snapshot: PortfolioSnapshot, signers: Signers): readonly Position[] {
  const groups = new Map<string, Position>();
  for (const row of snapshot.rows) {
    const name = NAMES[protocolKey(row.protocol ?? '')];
    if (!name || row.readOnly || !signsHere(snapshot, row.wallet, signers) || row.kind !== 'SUPPLIED' && row.kind !== 'DEBT' || network !== null && row.network !== network || protocol !== null && ASKED[protocol] !== name) continue;
    const key = `${row.wallet}|${row.network}|${name}|${row.positionId}`, held = groups.get(key);
    groups.set(key, { wallet: row.wallet, network: row.network, protocol: name, name: row.protocol!, id: row.positionId, rows: [...held?.rows ?? [], row] });
  }
  return [...groups.values()];
}
const cents = (value: string | null): bigint | null => decimalUnits(value, 6);
/** The dollar value of an amount, in millionths, at a price this reading has. Null: none. */
const worth = (units: bigint, decimals: number, network: string, address: string | null, snapshot: PortfolioSnapshot): bigint | null =>
  usdOf(units, decimals, spendPrice(snapshot, network, address) ?? (address !== null && canonicalStablecoin(networkIdentity(network)!.chain, address, decimals) ? '1' : undefined));

/** Every position the request can be about, before any market is read. For a loan: the ones with collateral that this asset can be borrowed against, with how close it would bring them to their limit. */
export function loanPlaces(ask: LoanAsk, snapshot: PortfolioSnapshot, signers: Signers): readonly LoanPlace[] {
  return positionsOf(ask, snapshot, signers).flatMap((position): LoanPlace[] => {
    const { network, protocol, rows } = position, asset = meant(network, ask.asset);
    if (!asset) return [];
    const [kind, id] = refOf(rows[0]!), debts = rows.filter(row => row.kind === 'DEBT' && positive(row.units)), solana = protocol !== 'aave-v3', keyed = (row: SnapshotRow) => yieldAssetKey(network, row.asset.address), base = { network, protocol, protocolName: position.name, id: solana ? id : null, symbol: asset.symbol, decimals: asset.decimals, position: solana && kind !== 'JUPITER_EARN' ? id : null };
    // A vault names the asset it lends even while nothing is owed, and that is which vault it is.
    const owes = debts[0] ?? rows.find(row => row.kind === 'DEBT'), debt = owes ? keyed(owes) : null, rateId = (market: string | null) => solana ? market && solanaLendingYieldId(market) : asset.address && aaveYieldId(network, asset.address);
    if (ask.action !== 'BORROW') {
      const row = rows.find(item => item.kind === (ask.action === 'REPAY' ? 'DEBT' : 'SUPPLIED') && keyed(item) === asset.key && positive(item.units));
      if (!row) return [];
      const marketId = solana ? solanaMarket(protocol, kind, id, asset.key, ask.action, ask.action === 'REPAY' ? asset.key : debt) : null;
      return [{ ...base, marketId, units: BigInt(row.units!), backsDebt: ask.action === 'WITHDRAW' && row.collateral !== false && debts.length > 0, use: null, floor: null, rateId: rateId(marketId) }];
    }
    // A deposit that is no collateral, or whose use as one was not read, backs no loan here.
    const collateral = kind === 'JUPITER_EARN' ? [] : rows.filter(row => row.kind === 'SUPPLIED' && positive(row.units) && row.collateral === undefined), marketId = solana ? solanaMarket(protocol, kind, id, asset.key, 'BORROW', debt) : null;
    const offered = solana ? marketId !== null : lendingOffers('borrow').some(offer => offer.network.key === network && offer.asset.toLowerCase() === asset.symbol.toLowerCase());
    if (!collateral.length || !offered) return [];
    const limit = snapshot.risk.find(item => item.wallet === position.wallet && item.network === network && item.positionId === position.id && protocolKey(item.protocol) === protocol)?.liquidationLtvBps ?? null, units = ask.amount === null ? null : amountUnits(ask.amount, asset.decimals), more = units === null ? null : worth(units, asset.decimals, network, asset.address, snapshot);
    const sum = (list: readonly SnapshotRow[]) => list.reduce<bigint | null>((total, row) => { const value = cents(row.valueUsd); return total === null || value === null ? null : total + value; }, 0n), backed = sum(collateral), owed = sum(rows.filter(row => row.kind === 'DEBT'));
    const over = (bps: number | null) => bps === null || !backed || owed === null || more === null || bps <= 0 ? null : Number(((owed + more) * 100_000_000n + backed * BigInt(bps) - 1n) / (backed * BigInt(bps)));
    return [{ ...base, marketId, units: null, backsDebt: false, use: over(limit), floor: over(10_000), rateId: rateId(marketId) }];
  });
}
/** The markets whose rate or liquidity decides something. */
export const loanMarketIds = (ask: LoanAsk, places: readonly LoanPlace[]): readonly string[] => ask.action === 'REPAY' ? [] : [...new Set(places.flatMap(place => place.rateId?.startsWith('solana-lending:jupiter-lend-vault') ? [] : place.rateId ?? []))];

/** Whether another position can be there than the ones that are places: a lending protocol of these wallets was not read whole, or has one FloFi cannot act on. */
const unread = (snapshot: PortfolioSnapshot, { network, protocol }: LoanAsk, signers: Signers): boolean => { const about = (item: { readonly wallet: number; readonly network: string; readonly protocol: string | null }) => signsHere(snapshot, item.wallet, signers) && NAMES[protocolKey(item.protocol ?? '')] !== undefined && (network === null || item.network === network) && (protocol === null || ASKED[protocol] === protocolKey(item.protocol ?? ''));
  return snapshot.coverage.protocols.some(item => about(item) && (item.status === 'UNAVAILABLE' || item.status === 'WALLET_UNVERIFIED' || item.notServed || item.debtUnknown || item.status === 'PARTIAL' && !item.accounted))
    // One that was liquidated may have a part left, and one FloFi only shows is there: neither is a place, and neither is nothing.
    || snapshot.liquidated?.some(about) || snapshot.rows.some(row => row.readOnly && about(row)); };

/** Whether the market lends nothing now. A cap on deposits, or a market that takes none, says nothing of a loan. */
const shut = (market: YieldMarket | null): boolean => market?.execution.kind === 'CLOSED_NOW' && !market.execution.reason.startsWith('SUPPLY_CAP') && market.execution.reason !== 'OPERATION_UNSUPPORTED';

/** The position the request is about, or the question that is left. Null: it cannot be told from what was read, and the engine's own question stands. */
export function chooseLoan(ask: LoanAsk, places: readonly LoanPlace[], markets: readonly YieldMarket[], snapshot: PortfolioSnapshot, signers: Signers, fees: FeeContext): LoanChoice | null {
  const partial = unread(snapshot, ask, signers);
  if (!places.length) return partial ? null : { kind: 'NONE', why: ask.action === 'REPAY' ? 'NO_DEBT' : ask.action === 'WITHDRAW' ? 'NO_DEPOSIT' : 'NO_COLLATERAL' };
  const marketOf = (place: LoanPlace) => markets.find(market => market.id === place.rateId && !market.mocked) ?? null, free = (place: LoanPlace) => cents(marketOf(place)?.availableUsd ?? null), address = (place: LoanPlace) => meant(place.network, ask.asset)!.address;
  const asked = (place: LoanPlace) => { const units = ask.amount === null ? null : amountUnits(ask.amount, place.decimals); return units === null ? null : worth(units, place.decimals, place.network, address(place), snapshot); };
  /** The market could not give the amount now. */
  const short = (place: LoanPlace) => { const [has, wants] = [free(place), asked(place)]; return has !== null && wants !== null && has < wants ? marketOf(place)!.availableUsd! : null; };
  const one = (place: LoanPlace, compared = 1): LoanChoice => ({ kind: 'ONE', place, compared, rate: ask.action === 'BORROW' ? marketOf(place)?.borrowApy ?? null : null, short: short(place), partial }), several = (list: readonly LoanPlace[]): LoanChoice => ({ kind: 'SEVERAL', places: list.map(place => ({ ...place, rate: ask.action === 'BORROW' ? marketOf(place)?.borrowApy ?? null : null })), partial });
  if (ask.action !== 'BORROW') {
    // More than is owed, or all of it where only a part can be repaid, is refused by the protocol: said now, before anything is brought for it.
    const takes = places.filter(place => { const units = ask.amount === null ? null : amountUnits(ask.amount, place.decimals); return units === null || (ask.action === 'REPAY' && place.protocol === 'aave-v3' ? units < place.units! : units <= place.units!); });
    if (!takes.length) return partial ? null : { kind: 'NONE', why: 'OVER', over: places.reduce((most, place) => place.units! > most.units! ? place : most) };
    return takes.length === 1 ? one(takes[0]!) : several(takes);
  }
  if (ask.amount === null) return places.length === 1 ? one(places[0]!) : several(places);
  // Without the limit it can still be known to be past it: a market never counts collateral for more than it is worth.
  const backs = places.filter(place => BigInt(place.use ?? place.floor ?? 0) <= LIMIT_BPS), fits = backs.filter(place => short(place) === null && !shut(marketOf(place)));
  if (!fits.length) return backs.length || partial ? null : { kind: 'NONE', why: 'COLLATERAL_SHORT' };
  if (fits.length === 1) return one(fits[0]!);
  const prices = feePrices(snapshot, fees.prices), options = fits.flatMap(place => {
    const network = networkIdentity(place.network)!, way = feeWay({ action: 'SUPPLY', network, spends: { chainId: network.chain, address: address(place), decimals: place.decimals }, amount: 0n, inPlan: false }, feeWalletIn(network, snapshot, signers), fees.facts, prices), rate = decimalUnits(marketOf(place)?.borrowApy ?? null, APY_DIGITS), value = asked(place);
    // Taking it and paying it back are two transactions there.
    return place.use === null || rate === null || value === null || way.usd === null || wayRank(way) >= 3 ? [] : [{ place, rank: wayRank(way), cost: (days: number) => value * rate * BigInt(days) / (365n * 10n ** BigInt(APY_DIGITS + 2)) + way.usd! * 2n, value }]; });
  // One of them has no rate, limit or fee to compare, so no figure says which costs less.
  if (options.length !== fits.length) return several(fits);
  const at = (days: number) => bestRoute(options.map(({ place, rank, cost }) => ({ place, key: `${place.network}|${place.protocol}|${place.position}`, loss: cost(days), conservative: cost(days), received: -cost(days), priced: true, reliabilityLoss: rank, seconds: 0, signatures: 1, complexity: 1 })), options[0]!.value, ask.profile)!.place, first = at(SHORTEST_DAYS);
  for (let days = SHORTEST_DAYS + 1; days <= LONGEST_DAYS; days += 1) if (at(days) !== first) return several(fits);
  // The same cost is no reason to take one: which collateral it is matters to its owner.
  const [best] = options.filter(option => option.place === first); if (options.some(option => option !== best && option.rank === best!.rank && option.cost(LONGEST_DAYS) === best!.cost(LONGEST_DAYS))) return several(fits);
  return { ...one(first, fits.length), cheapest: options.every(option => option.cost(SHORTEST_DAYS) >= best!.cost(SHORTEST_DAYS) && option.cost(LONGEST_DAYS) >= best!.cost(LONGEST_DAYS)) } as LoanChoice;
}

// ── In words ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Language = 'EN' | 'PT';
const whereOf = ({ network, protocolName }: LoanPlace) => `${protocolName} · ${networkIdentity(network)!.name}`;
const amountOf = (units: bigint, { decimals, symbol }: LoanPlace, language: Language) => `${displayTokenAmount(formatTokenAmount(units.toString(), decimals), { rounding: 'down', language })?.text ?? formatTokenAmount(units.toString(), decimals)} ${symbol}`;
/** The end of an address, for one that has the same words as another. */
const tail = (id: string | null) => id ? ` · …${id.slice(-4)}` : '';
/**
 * The choices, with what is owed or deposited there, in the words the other lending choices have. The history keeps none of them (`optionChosen`). Each is a different text, because the text is what a press sends:
 * two that would read the same say which position they are.
 */
export function loanOptions(places: readonly (LoanPlace & { readonly rate: string | null })[], action: LoanAction, language: Language): readonly string[] {
  const label = (place: LoanPlace & { readonly rate: string | null }, id: string) => action === 'BORROW'
    ? `${language === 'PT' ? 'Garantia' : 'Collateral'}: ${whereOf(place)}${id}${place.rate ? ` · ${ratePercent(place.rate, language)} ${language === 'PT' ? 'ao ano' : 'a year'}` : ''}`
    : lendingCopy(language, action === 'REPAY' ? '{0} owed on {1} ({2})' : '{0} supplied on {1} ({2})', `${formatTokenAmount(place.units!.toString(), place.decimals)} ${place.symbol}`, networkIdentity(place.network)!.name, `${place.protocolName}${id}`);
  const plain = places.map(place => label(place, '')); return places.map((place, at) => plain.indexOf(plain[at]!) === plain.lastIndexOf(plain[at]!) ? plain[at]! : label(place, tail(place.id)));
}
export const loanQuestion = (action: LoanAction, language: Language): string => language === 'PT' ? { REPAY: 'Qual dívida você quer pagar?', WITHDRAW: 'De qual depósito sai?', BORROW: 'Qual posição garante esse empréstimo?' }[action]
  : { REPAY: 'Which debt do you want to repay?', WITHDRAW: 'Which deposit should it come from?', BORROW: 'Which position should back this loan?' }[action];
export function loanNotes(choice: Extract<LoanChoice, { readonly kind: 'ONE' }>, action: LoanAction, language: Language): readonly string[] {
  const { place, compared, rate, short, partial } = choice, pt = language === 'PT', used = place.use === null ? null : `${ratePercent((place.use / 100).toFixed(2), language)}`;
  return [...action === 'REPAY' ? [`${pt ? 'Dívida' : 'Debt'}: ${amountOf(place.units!, place, language)} · ${whereOf(place)}`] : action === 'WITHDRAW' ? [`${pt ? 'Depositado' : 'Deposited'}: ${amountOf(place.units!, place, language)} · ${whereOf(place)}`]
    : [`${pt ? 'Garantia' : 'Collateral'}: ${whereOf(place)}${rate ? ` · ${ratePercent(rate, language)} ${pt ? 'ao ano hoje, variável' : 'a year today, variable'}` : ''}`, ...used ? [pt ? `Dívida depois: ≈ ${used} do limite de liquidação` : `Debt afterwards: ≈ ${used} of the liquidation limit`] : [pt ? 'Não deu para comparar com o limite de liquidação agora: a simulação confere antes de você assinar.' : 'It could not be compared with the liquidation limit now: the simulation checks it before you sign.'],
      ...compared > 1 && !choice.cheapest ? [pt ? `Entre ${compared} posições com garantia suficiente, foi a melhor somando o custo e a forma de pagar a taxa de rede.` : `Of ${compared} positions with enough collateral, it was the best on cost and on how the network fee is paid.`] : compared > 1 ? [pt ? `Entre ${compared} posições com garantia suficiente, tem o menor custo estimado.` : `Of ${compared} positions with enough collateral, it has the lowest estimated cost.`] : []],
    ...place.backsDebt ? [pt ? 'Este depósito garante uma dívida: a simulação confere o limite antes de você assinar.' : 'This deposit backs a debt: the simulation checks the limit before you sign.'] : [],
    ...short ? [pt ? `O mercado só tem ≈ US$ ${short.replace('.', ',')} disponíveis agora.` : `The market only has ≈ US$ ${short} available now.`] : [], ...partial ? [pt ? 'Outras posições não foram conferidas.' : 'Other positions were not checked.'] : []];
}
/** More than there is of it: how much there is, and what can be asked instead. */
export const overText = (action: LoanAction, amount: string, where: string, partial: boolean, language: Language): string => language === 'PT'
  ? action === 'WITHDRAW' ? `Você tem ${amount} depositados: ${where}. Quanto quer sacar?` : `Sua dívida é de ${amount}: ${where}. ${partial ? 'Ali o FloFi paga só uma parte, então o valor precisa ser menor que ela' : 'O valor não pode passar dela'}. Quanto quer pagar?`
  : action === 'WITHDRAW' ? `You have ${amount} deposited: ${where}. How much do you want to withdraw?` : `You owe ${amount}: ${where}. ${partial ? 'There FloFi repays only a part, so the amount has to be less than that' : 'The amount cannot be more than that'}. How much do you want to repay?`;
export const loanRefusal = ({ why, over }: Extract<LoanChoice, { readonly kind: 'NONE' }>, action: LoanAction, asset: string, language: Language): string => why === 'OVER' ? overText(action, amountOf(over.units!, over, language), whereOf(over), over.protocol === 'aave-v3', language) : language === 'PT'
  ? { NO_DEBT: `Não encontrei dívida em ${asset} nas carteiras conectadas aqui.`, NO_DEPOSIT: `Não encontrei depósito em ${asset} nas carteiras conectadas aqui.`, NO_COLLATERAL: `Nenhum depósito seu serve de garantia para pegar ${asset} emprestado. Para isso, deposite primeiro uma garantia.`, COLLATERAL_SHORT: 'Suas garantias não cobrem esse empréstimo com a margem que o FloFi exige (metade do limite de liquidação). Outro valor?' }[why]
  : { NO_DEBT: `No ${asset} debt was found in the wallets connected here.`, NO_DEPOSIT: `No ${asset} deposit was found in the wallets connected here.`, NO_COLLATERAL: `None of your deposits can back a ${asset} loan. Deposit collateral first.`, COLLATERAL_SHORT: 'Your collateral does not cover this loan with the margin FloFi asks for (half of the liquidation limit). Another amount?' }[why];
