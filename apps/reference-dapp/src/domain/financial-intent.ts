// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-003: what a person wants done with their money, apart from the network, the wallet and the token it takes, and where it can come from.
 *
 * The model reads the request into the workflow intent there already is (`copilot-intent-v2.ts`) and says beside it when the amount is a value in dollars or a share of a balance (`agent-typed.ts`).
 * `FinancialIntent` is that request with every field told apart: what was said, and what was not. `resolveSource` then looks for one balance that covers it, in the sources of the portfolio snapshot
 * (`spendable-balance.ts`), and answers with what it found, never with a guess:
 *
 *   RESOLVED      one place is enough, of everything that was read. `sure`: nothing that was not read could be another
 *   CHOICES       several are, or the only ones hold a token the person did not name: theirs to say
 *   DISTRIBUTED   only several together are. One operation takes from one of them, so this is said and kept for the build that funds from several (`FundingNeed`)
 *   ELSEWHERE     a wallet of theirs that cannot sign here has it
 *   SHORT         the balances that could pay it are all too small, and nothing unread could hide more
 *   UNKNOWN       something was not read, or is not settled. It is never taken for a zero, and never for enough
 *
 * Pure: no read, no model, no money moved. `least` is the only amount counted on. The network fee, the route and the last word stay with Simulate, Review and the wallet.
 */
import { copilotNetworksFor, lendingOffers, solanaLendingOffers } from './authoring-capabilities';
import { lookupAsset } from './intelligence/asset-resolution';
import { networkIdentity, networkOfCopilot, type CopilotNetworkId } from './network-registry';
import type { PortfolioSnapshot, SnapshotRow } from './portfolio-snapshot';
import { canonicalStablecoin } from './price-assets';
import { amountUnits, assetIdentity, balanceSources, type BalanceSource } from './spendable-balance';
import { feeOnTopCapacity, shortcutAnswer } from './amount-shortcuts';
import { feeless, feeOnTopOf } from '../platform-fee/networks';

export const FINANCIAL_GOALS = ['SEND', 'CONVERT', 'MOVE', 'EARN'] as const;
export type FinancialGoal = (typeof FINANCIAL_GOALS)[number];
/** An amount of the token, a value in dollars, or a share of a balance. The three are never one another: a value becomes an amount only at an observed price. */
export type FinancialAmount = { readonly kind: 'TOKEN'; readonly value: string } | { readonly kind: 'USD'; readonly value: string } | { readonly kind: 'SHARE' };
export type FinancialIntent = { readonly routeProfile?: import('./intelligence/route-policy').RouteProfile; readonly goal: FinancialGoal;
  /** The token it takes and the one it ends in, as the request names them. Null: not said. */ readonly spends: string | null; readonly receives: string | null;
  readonly amount: FinancialAmount | null; /** Where it is taken from, and where it goes when that is another network. Null: not said. */ readonly network: CopilotNetworkId | null; readonly destination: CopilotNetworkId | null; /** A bridge, asked for as one: it never ends where it starts. */ readonly crosses?: true;
  /** The kind of address it pays, when it is known: an address of one never receives on the other. */ readonly pays: 'EVM' | 'SOLANA' | null; readonly protocol: string | null;
  /** What nobody said yet, in the order it is asked. */ readonly unresolved: readonly ('amount' | 'spends' | 'network' | 'receives' | 'recipient')[] };

/** One place the money can come from: one token in one wallet on one network, as the chat names it. */
export type FundingSource = { readonly source: BalanceSource; readonly network: CopilotNetworkId; readonly symbol: string; readonly price: SnapshotRow['price'] };
/**
 * What a later build needs to fund one request from several places. It plans nothing: no route, fee or order is in it, `least` was true at `observedAt` alone, and every source must be read again before
 * anything is signed.
 */
export type FundingNeed = { readonly format: 'flofi.funding-need.v1'; readonly goal: FinancialGoal; readonly amount: Exclude<FinancialAmount, { kind: 'SHARE' }>; readonly network: CopilotNetworkId | null; readonly receives: string | null;
  readonly observedAt: string; readonly sources: readonly { readonly namespace: string; readonly address: string; readonly network: string; readonly asset: string; readonly symbol: string; readonly decimals: number; readonly least: string; readonly signsHere: boolean }[] };
export type SourceResolution = { readonly kind: 'RESOLVED'; readonly from: FundingSource; /** Only one wallet that can sign has it. False: which one is still the person's to say, where they sign. */ readonly only: boolean; readonly sure: boolean; /** The value in dollars as an amount of the token. Null: the request gave an amount or a share itself. */ readonly amount: string | null }
  | { readonly kind: 'CHOICES'; readonly from: readonly FundingSource[] } | { readonly kind: 'ELSEWHERE'; readonly from: readonly FundingSource[] }
  | { readonly kind: 'DISTRIBUTED'; readonly from: readonly FundingSource[]; readonly need: FundingNeed } | { readonly kind: 'SHORT'; readonly best: FundingSource | null } | { readonly kind: 'UNKNOWN' };
/** The addresses that can sign where the person is. `any`: every wallet of the snapshot can, by a link its owner opens (Telegram). */
export type Signers = { readonly evm: string | null; readonly solana: string | null; readonly any?: true };

const ACTION = { SEND: 'transfer', CONVERT: 'swap', MOVE: 'bridge', EARN: 'supply' } as const satisfies Record<FinancialGoal, string>;
const DECIMAL = /^(\d{1,30})(?:\.(\d{1,30}))?$/;
const scaled = (value: string): { readonly units: bigint; readonly scale: number } | null => { const match = DECIMAL.exec(value); return match ? { units: BigInt(match[1]! + (match[2] ?? '')), scale: (match[2] ?? '').length } : null; };
/**
 * A value in dollars as base units of a token at one observed price, rounded down and never up, to a figure a person can read: six decimals, or six significant digits of a token worth a lot.
 * Null: no price, or less than the token can express.
 */
export function unitsWorth(usd: string, price: string, decimals: number): bigint | null {
  const value = scaled(usd), at = scaled(price);
  if (!value || !at || value.units <= 0n || at.units <= 0n || !Number.isInteger(decimals) || decimals < 0 || decimals > 36) return null;
  const units = value.units * 10n ** BigInt(at.scale + decimals) / (at.units * 10n ** BigInt(value.scale));
  const step = 10n ** BigInt(Math.max(0, Math.min(decimals - 6, units.toString().length - 6))), cut = units - units % step;
  return cut > 0n ? cut : null;
}

const sameAddress = (a: string, b: string | null) => b !== null && (a.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b);
export const isDollar = ({ source }: FundingSource): boolean => { const chain = networkIdentity(source.network)?.chain;
  return Boolean(chain && source.asset.address && canonicalStablecoin(chain, source.asset.address, source.asset.decimals)); };
/** Whether a name means exactly this token on its network: by the registry's own identity, never by the letters. */
const names = (network: string, reference: string, address: string | null): boolean => { const found = lookupAsset(network, reference);
  return found.kind === 'FOUND' && (found.identity.address === null ? address === null : address !== null && sameAddress(found.identity.address, address)); };

/** Where FloFi deposits what, in the protocol that was named or in any. */
const lent = (protocol: string | null) => [...protocol === null || protocol === 'AAVE_V3' ? lendingOffers('supply').map(offer => ({ network: offer.network.copilot, asset: offer.asset })) : [],
  ...protocol === 'AAVE_V3' ? [] : solanaLendingOffers('supply').filter(offer => protocol === null || (offer.protocol === 'kamino') === (protocol === 'KAMINO_LEND')).map(offer => ({ network: offer.network.copilot, asset: offer.asset }))];
/** Whether FloFi has the operation there, for what was said of the network and of who is paid. */
function reaches(intent: FinancialIntent, key: string): boolean {
  const identity = networkIdentity(key), network = identity?.copilot;
  return Boolean(identity && network) && identity!.environment === 'MAINNET' && copilotNetworksFor(ACTION[intent.goal]).includes(network!) && (!intent.network || network === intent.network)
    && !(intent.goal === 'SEND' && intent.pays && (intent.pays === 'SOLANA') !== identity!.chain.startsWith('solana:'));
}
/** Every balance the request could take from, of what it says: right token, right network, and an operation FloFi has there. In any wallet of the person. */
export function candidates(intent: FinancialIntent, snapshot: PortfolioSnapshot): readonly FundingSource[] {
  return balanceSources(snapshot).flatMap((source): FundingSource[] => {
    const identity = networkIdentity(source.network), network = identity?.copilot ?? null, { symbol, address, key } = source.asset;
    if (!identity || !network || !reaches(intent, source.network) || source.units === 0n || source.held.unusable > 0n) return [];
    // The request is written again with the token's name, so that name must mean this very token there.
    if (!names(source.network, symbol, address) || intent.spends !== null && !names(source.network, intent.spends, address)) return [];
    // Money already where it is to go does not move there.
    if (intent.goal === 'MOVE' && network === intent.destination && (intent.crosses || intent.receives === null || names(source.network, intent.receives, address))) return [];
    // Converting happens on one network: the other side must exist there, and be another token.
    if (intent.goal === 'CONVERT' && intent.receives !== null) { const other = lookupAsset(source.network, intent.receives); if (other.kind !== 'FOUND' || names(source.network, intent.receives, address)) return []; }
    if (intent.goal === 'EARN' && !lent(intent.protocol).some(offer => offer.network === (intent.destination ?? network) && offer.asset.toLowerCase() === (intent.receives ?? symbol).toLowerCase())) return [];
    const row = snapshot.rows.find(item => item.wallet === source.wallet && item.asset.key === key && item.price !== null);
    return [{ source, network, symbol, price: row?.price ?? null }];
  });
}
/** What the request takes from this source, in its base units, with FloFi's fee when it is paid on top. Null: it cannot be said of this one. */
export function needed(intent: FinancialIntent, { source, price }: FundingSource): { readonly amount: bigint; readonly total: bigint } | null {
  const { amount: asked } = intent, { decimals } = source.asset;
  const amount = asked?.kind === 'TOKEN' ? amountUnits(asked.value, decimals) : asked?.kind === 'USD' && price ? unitsWorth(asked.value, price.usd, decimals) : null;
  return amount === null || amount <= 0n ? null : { amount, total: intent.goal === 'SEND' ? amount + feeOnTopOf(amount, networkIdentity(source.network)?.chain ?? '') : amount };
}
const byValue = (a: FundingSource, b: FundingSource) => { const [x, y] = [a.source.freeCents ?? -1n, b.source.freeCents ?? -1n]; return x === y ? 0 : x > y ? -1 : 1; };
/** One entry for each token and network: two wallets with the same one are the same answer to "from where?". */
export const placesOf = (list: readonly FundingSource[]): readonly FundingSource[] => [...new Map(list.map(item => [`${item.network}|${item.source.asset.key}`, item])).values()].toSorted(byValue);

/** Whether there is anything a balance can settle: without an amount or a token there is nothing to look for. */
export const looksForSource = (intent: FinancialIntent | null): intent is FinancialIntent => intent !== null
  && (intent.unresolved.includes('network') && intent.spends !== null || intent.amount?.kind === 'USD');

/**
 * Where the money of one request can come from. `omitted`: wallets of the person are not in the snapshot. Null: the request does not say enough to look, or no balance could pay it here for a reason that is
 * not how much there is (another network, another kind of address, an amount the token cannot express). That is not said as a balance.
 */
export function resolveSource(intent: FinancialIntent, snapshot: PortfolioSnapshot, signers: Signers, omitted = false): SourceResolution | null {
  if (!looksForSource(intent)) return null;
  const all = candidates(intent, snapshot), signs = ({ source }: FundingSource) => { const wallet = snapshot.wallets[source.wallet]!;
    return Boolean(signers.any) || sameAddress(wallet.address, wallet.namespace === 'solana' ? signers.solana : wallet.namespace === 'eip155' ? signers.evm : null); };
  // Every network it could be on, in every wallet: a balance that is not here was looked for there.
  const unread = omitted || snapshot.coverage.networks.some(item => item.status !== 'COMPLETE' && item.status !== 'NOT_ENABLED' && reaches(intent, item.network));
  const unsure = unread || all.some(({ source }) => source.gap !== null && source.gap !== 'OPERATION_UNSETTLED');
  const only = (list: readonly FundingSource[], from: FundingSource) => list.filter(item => signs(item) && item.network === from.network && item.source.asset.key === from.source.asset.key).length === 1;
  if (intent.amount === null || intent.amount.kind === 'SHARE') {
    // Only where: how much is another question, or a share of the one balance found.
    const holding = placesOf(all.filter(item => signs(item) && item.source.least > 0n)), elsewhere = placesOf(all.filter(item => !signs(item) && item.source.least > 0n));
    return unsure ? { kind: 'UNKNOWN' } : holding.length === 1 ? { kind: 'RESOLVED', from: holding[0]!, only: only(all.filter(item => item.source.least > 0n), holding[0]!), sure: true, amount: null } : holding.length ? { kind: 'CHOICES', from: holding } : elsewhere.length ? { kind: 'ELSEWHERE', from: elsewhere } : null;
  }
  const { amount } = intent, dollars = amount.kind === 'USD', fits = (item: FundingSource) => { const need = needed(intent, item); return need !== null && item.source.least >= need.total; };
  // A token nobody named for a value in dollars is offered and never taken, also when it is the only one: a dollar one first, and any other when there is none.
  const unnamed = intent.spends === null, offered = unnamed ? all.filter(isDollar) : all, enough = placesOf(offered.filter(item => signs(item) && fits(item)));
  if (enough.length === 1 && !unnamed) {
    const from = enough[0]!, need = needed(intent, from)!, written = dollars ? shortcutAnswer(need.amount, from.source.asset.decimals) : null;
    return dollars && written === null ? { kind: 'UNKNOWN' } : { kind: 'RESOLVED', from, only: !unsure && only(offered.filter(fits), from), sure: !unsure, amount: written };
  }
  if (enough.length) return { kind: 'CHOICES', from: enough };
  const others = unnamed ? placesOf(all.filter(item => !isDollar(item) && signs(item) && fits(item))) : [];
  if (others.length) return { kind: 'CHOICES', from: others };
  const elsewhere = placesOf(offered.filter(item => !signs(item) && fits(item)));
  if (elsewhere.length) return { kind: 'ELSEWHERE', from: elsewhere };
  const together = togetherEnough(intent, offered);
  if (together) return { kind: 'DISTRIBUTED', from: together, need: fundingNeed(intent, amount, together, snapshot, signs) };
  if (unsure || offered.some(({ source }) => source.most === null || source.most > source.least) || dollars && offered.some(item => item.price === null)) return { kind: 'UNKNOWN' };
  if (!offered.some(item => signs(item) && needed(intent, item) !== null)) return null;
  return { kind: 'SHORT', best: placesOf(offered.filter(item => signs(item) && item.source.least > 0n))[0] ?? null };
}
/** The sources that have it only together, largest first, each counted for what is certain. An amount is added over one proven asset, a value over any of them at its own price. */
function togetherEnough(intent: FinancialIntent, list: readonly FundingSource[]): readonly FundingSource[] | null {
  const funded = list.filter(item => item.source.least > 0n && needed(intent, item) !== null), groups = new Map<string, FundingSource[]>();
  for (const item of funded) { const id = intent.amount?.kind === 'USD' ? 'USD' : `${assetIdentity(item.source)}|${item.source.asset.decimals}`; groups.set(id, [...groups.get(id) ?? [], item]); }
  // Each holds this part of what it would need alone. The parts are added as one fraction, so nothing is rounded into enough.
  const covers = (items: readonly FundingSource[]) => { let numerator = 0n, denominator = 1n; for (const item of items) { const { total } = needed(intent, item)!; numerator = numerator * total + item.source.least * denominator; denominator *= total; } return numerator >= denominator; };
  return [...groups.values()].filter(items => items.length > 1 && covers(items)).map(items => items.toSorted(byValue))[0] ?? null;
}
function fundingNeed(intent: FinancialIntent, amount: Exclude<FinancialAmount, { kind: 'SHARE' }>, from: readonly FundingSource[], snapshot: PortfolioSnapshot, signs: (item: FundingSource) => boolean): FundingNeed {
  return { format: 'flofi.funding-need.v1', goal: intent.goal, amount, network: intent.destination ?? intent.network, receives: intent.receives, observedAt: snapshot.oldestObservedAt ?? snapshot.observedAt,
    sources: from.map(item => { const { source } = item, wallet = snapshot.wallets[source.wallet]!; return { namespace: wallet.namespace, address: wallet.address, network: source.network, asset: source.asset.key, symbol: source.asset.symbol, decimals: source.asset.decimals, least: source.least.toString(), signsHere: signs(item) }; }) };
}
/** The most of a source the request can name: FloFi's fee on top of a payment leaves room for itself. */
export const mostOf = (intent: FinancialIntent, { source }: FundingSource): bigint => intent.goal === 'SEND' && !feeless(networkIdentity(source.network)?.chain ?? '') ? feeOnTopCapacity(source.least) : source.least;
/** The network of a source as the request writes it. */
export const placeName = ({ network }: Pick<FundingSource, 'network'>): string => networkOfCopilot(network).name;
/** Short on purpose: a label and its value, and a sentence only where the person has something to decide. */
export const SOURCE_COPY = Object.freeze({
  EN: { from: 'From', available: 'Available', dollars: (value: string) => `US$ ${value}`, which: 'Which balance should it come from?', several: 'No single balance covers this, and each operation uses one. Another amount?',
    elsewhere: 'The wallet that has it is not connected here.', short: 'Not enough balance. Another amount?', empty: 'Not enough balance.', unread: 'Balance not checked.', partial: 'Other balances not checked.',
    gather: 'Which balance should the others join?', gatherTo: 'Which network should it arrive on?', noRoute: 'No route covers this amount now.', arrives: 'You receive', least: 'at least', routes: 'Route cost', networkFees: 'Network fees: in the simulation', signatures: (count: number) => `Signatures: at least ${count}`, noGas: (coins: string) => `Nothing to pay the network fee with: ${coins}`,
    networkCost: (cost: string, coins: string) => `Network fees: ${cost} · ${coins}`, total: 'Estimated total cost', mayLack: (coins: string) => `May not cover the network fee: ${coins}`, unreadFee: (coins: string) => `Not checked, for the network fee: ${coins}`,
    inTrade: (network: string, coin: string) => `Network fee on ${network}: taken from the swap if the quote and your wallet allow it. Otherwise it needs ${coin}.`, depends: (token: string, coin: string) => `${token} pays the network fee only if your wallet accepts it. Otherwise it needs ${coin}.`,
    blocked: 'This cannot run: there is nothing to pay the network fee with.', feesApart: 'Fees are on top of this amount. The simulation shows them.', feesInside: (most: string, limit: string) => `With the estimated fees: up to ${most} of your ${limit}`, noCoin: (coins: string) => `No balance for the network fee: ${coins}. Whether another token can pay it was not checked.`, noFit: 'The estimated fees do not fit in this limit now.',
    limitUnknown: 'FloFi could not work out the fees, so this limit cannot be guaranteed. Add the fees on top of the amount?', feesOnTop: 'Add the fees on top' },
  PT: { from: 'Sai de', available: 'Disponível', dollars: (value: string) => `US$ ${value.replace('.', ',')}`, which: 'De qual saldo sai?', several: 'Nenhum saldo sozinho cobre isso, e cada operação usa um só. Outro valor?',
    elsewhere: 'A carteira que tem esse saldo não está conectada aqui.', short: 'Saldo insuficiente. Outro valor?', empty: 'Saldo insuficiente.', unread: 'Saldo não conferido.', partial: 'Outros saldos não conferidos.',
    gather: 'Em qual saldo juntar os outros?', gatherTo: 'Em qual rede você quer receber?', noRoute: 'Nenhuma rota cobre esse valor agora.', arrives: 'Você recebe', least: 'mínimo', routes: 'Custo das rotas', networkFees: 'Taxas de rede: na simulação', signatures: (count: number) => `Assinaturas: pelo menos ${count}`, noGas: (coins: string) => `Falta para a taxa de rede: ${coins}`,
    networkCost: (cost: string, coins: string) => `Taxas de rede: ${cost} · ${coins}`, total: 'Custo total estimado', mayLack: (coins: string) => `Pode não cobrir a taxa de rede: ${coins}`, unreadFee: (coins: string) => `Não conferido, para a taxa de rede: ${coins}`,
    inTrade: (network: string, coin: string) => `Taxa de rede na ${network}: sai do próprio swap se a cotação e a sua carteira permitirem. Se não, precisa de ${coin}.`, depends: (token: string, coin: string) => `${token} paga a taxa de rede só se a sua carteira aceitar. Se não, precisa de ${coin}.`,
    blocked: 'Não dá para executar: falta saldo para a taxa de rede.', feesApart: 'As taxas são somadas a esse valor. A simulação mostra quanto.', feesInside: (most: string, limit: string) => `Com as taxas estimadas: até ${most} dos seus ${limit}`, noCoin: (coins: string) => `Sem saldo para a taxa de rede: ${coins}. Não conferido se outro token pode pagar.`, noFit: 'As taxas estimadas agora não cabem nesse limite.',
    limitUnknown: 'O FloFi não conseguiu calcular as taxas, então esse limite não está garantido. Somar as taxas ao valor?', feesOnTop: 'Somar as taxas' },
});
