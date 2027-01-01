// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): a condition in a person's own words, read into the expression FloFi evaluates (`automations/expression.ts`), in English and Portuguese.
 *
 * This reads where no agent does: with one, the model describes the condition in closed fields (`automation-rules.ts`) and only the resolvers below are shared (`marketFor`, `holdingFor`, ...).
 * Here a model may say that a message is about an automation and what it would trade (`copilot-automation.ts`); every number, unit, asset, market, network, direction,
 * "and", "or" and "not" comes from here, from the words. The rule is that each word is accounted for: it became a part of the condition, it is asked about, or it is named as something
 * FloFi cannot read. While any is left there is no proposal, only one question that names all of it. Nothing is dropped, turned round, rounded or added.
 *
 * A reading is a draft of the condition editor (`condition-draft.ts`): the same missing parts, the same check and the same sentence. What a condition names is exact: a market has
 * one id of the yield service, a token its network and address, an asset or a position of the wallet comes from the owner's own snapshot, in their browser.
 *
 * Pure: no network, wallet or model. What has to be looked up is returned (`ConditionLookup`), and the surface asks again with it.
 */
import { EVM_NETWORKS, SOLANA_LENDING_PROFILES, solanaLendingAssetOf, SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { AUTOMATION_AAVE_MARKETS } from './automation-markets.ts';
import { canonicalMarketId, expressionText, metricUnit, nativeAsset, type Comparison, type Expression, type HoldingSubject, type Metric, type PositionSubject, type YieldSubject } from '../automations/expression.ts';
import { MARKET_NETWORKS, type MarketToken } from '../automations/trigger.ts';
import type { Language } from '../i18n/language.ts';
import { translate } from '../i18n/translate.ts';
import { resolveAssetReference } from './asset-catalogs.ts';
import { automationToken, type TokenNetwork } from './automation-token.ts';
import { checkDraft, draftSentence, holdingChoices, marketLabel, newPredicate, positionChoices, positionMark, positionStates, searchableAsset, subjectKind, unreadPart, type DraftNode, type DraftPredicate, type DraftPrice, type DraftSubject } from './condition-draft.ts';
import { timed, type TimeItem } from './condition-times.ts';
import { foldText, wordsOf, type Quantity, type Word } from './condition-words.ts';
import { percentToBps } from './slippage-policy.ts';
import { solanaYieldMarket } from './yield-execution.ts';
import { aaveYieldId, solanaLendingYieldId } from './yield-market.ts';
import type { CopilotMarketFacts, MarketContext, MarketTokenRef } from './market-intelligence-chat.ts';
import { networkIdentity } from './network-registry.ts';
import { onSeveralNetworks } from './price-assets.ts';
import type { PortfolioSnapshot } from './portfolio-snapshot.ts';
import { ETHER } from '@defi-workflow-engine/workflow-contracts';

export { conditionLanguage } from './condition-words.ts';
/** A yield market as the yield service lists it (`/api/automations/markets`). */
export type MarketOption = { readonly id: string; readonly source: string; readonly protocol: string; readonly protocolName: string; readonly network: string; readonly symbol: string; readonly note: string | null };
export type MarketsRead = { readonly network: string; readonly search: string; readonly markets: readonly MarketOption[]; /** The provider holds more than is listed. */ readonly more: boolean; /** Every source answered. */ readonly complete: boolean };
/** What FloFi has to look up before it can say what a condition names. */
export type ConditionLookup = { readonly markets: readonly { readonly network: string; readonly search: string }[]; readonly portfolio: boolean; readonly tokens: readonly { readonly address: string; readonly chain: string }[] };
export type ConditionFacts = { readonly markets?: readonly MarketsRead[]; readonly portfolio?: { readonly ok: true; readonly snapshot: PortfolioSnapshot } | { readonly ok: false }; readonly research?: CopilotMarketFacts['research'] };
export type ConditionOwner = { readonly namespace: 'eip155' | 'solana'; readonly address: string };
export type ConditionContext = { readonly language: Language; readonly timezone: string; readonly now: number; readonly facts?: ConditionFacts | undefined;
  /** What this surface can look up. A wallet it cannot read is chosen in the Automations form instead, and said so. */ readonly reads: { readonly markets: boolean; readonly portfolio: boolean; readonly tokens: boolean };
  readonly owners: readonly ConditionOwner[]; /** The tokens this conversation listed or studied, by exact address. */ readonly market?: MarketContext | null;
  /** The condition this one continues already compares in US dollars. */ readonly usd?: boolean; /** Wrapped ether is read at ether's price: only for the one price a WETH trade follows. */ readonly wrapped?: boolean; /** Words the person said to leave out. */ readonly skip?: readonly (readonly [number, number])[] };

/** Something the words do not say, or say in two ways. */
export type NeedCode = 'VALUE' | 'READING' | 'USD' | 'CURRENCY' | 'PERCENT' | 'POINTS' | 'UNITS' | 'MISMATCH' | 'DIRECTION' | 'CONFLICT' | 'REFERENCE' | 'DAYS' | 'SUBJECT' | 'METRIC' | 'NETWORK' | 'PROTOCOL' | 'ASSET' | 'TOKEN' | 'DECIMALS'
  | 'MARKET' | 'MARKET_NONE' | 'MARKET_HERE' | 'MARKETS_UNREAD' | 'POSITION' | 'POSITION_PART' | 'POSITION_NONE' | 'HOLDING' | 'HOLDING_PART' | 'HOLDING_NONE' | 'WALLET' | 'WALLET_UNREAD' | 'LEVEL' | 'EACH' | 'ONE_RESULT' | 'CONNECTIVE' | 'GROUPING' | 'SCOPE' | 'SIDE' | 'HOLD' | 'HOURS' | 'TIMES' | 'STAYED' | 'PEG_SIDE';
export type Choice = { readonly label: string; readonly request: string };
export type Need = { readonly code: NeedCode; /** The words it is about. */ readonly at: number; readonly end: number; readonly params: readonly string[]; readonly choices?: readonly Choice[];
  /** The answer takes the place of these words, instead of following them. */ readonly replace?: true };
/** Words FloFi has no use for: a source it does not read (NOREAD), or words it does not understand. */
export type Odd = { readonly kind: 'NOREAD' | 'UNREAD'; /** The part of the message that is left out with it. */ readonly at: number; readonly end: number; /** The words themselves. */ readonly said: readonly [number, number];
  /** Without them the rest would say something else ("not", "half of", "the network fee of"): never offered to be left out. */ readonly fixed?: true };
export type TradeWords = { readonly side: 'BUY' | 'SELL' | null; /** A step no automation prepares on its own (a deposit, a transfer). */ readonly other: boolean; readonly text: string; /** How many steps it asks for: an automation prepares one. */ readonly steps: number;
  /** The slippage limit the person wrote, in basis points. */ readonly slippageBps: number | null; /** Limits over time ("max 200 USDC a week"): set on the Automations page, and said so. */ readonly caps: readonly string[] };
export type ConditionReading = { readonly request: string; readonly language: Language; readonly root: DraftNode | null; readonly needs: readonly Need[]; readonly odd: readonly Odd[]; readonly lookup: ConditionLookup | null;
  readonly every: number | null; readonly zone: string | null; /** The person asked to be told. */ readonly alert: boolean; /** "Do not notify me when ...", "do not buy ...". */ readonly refused: boolean; readonly trade: TradeWords | null;
  /** Assets and positions of the wallet this surface cannot read: chosen in the form. */ readonly choose: readonly string[]; /** How many numbers with something to compare them with the condition states. */ readonly clauses: number };

// ── Small readings of the words ──────────────────────────────────────────────────────────────────────────────────────────────────────────
type K<T extends Word['k']> = Extract<Word, { readonly k: T }>;
const of = <T extends Word['k']>(words: readonly Word[], ...kinds: T[]): K<T>[] => words.filter((w): w is K<T> => (kinds as readonly string[]).includes(w.k));
const has = (words: readonly Word[], ...kinds: Word['k'][]) => words.some(w => kinds.includes(w.k));
/** Words that hold a sentence together and say nothing of their own inside one comparison. */
const QUIET: ReadonlySet<Word['k']> = new Set(['IF', 'THEN', 'STAY', 'EITHER', 'BOTH', 'ONLY', 'COMMA', 'STOP', 'FILLER', 'PRICE']);
const SUBJECT: ReadonlySet<Word['k']> = new Set(['ASSET', 'ADDRESS', 'PROTOCOL', 'METRIC', 'NETWORK', 'MARKET', 'PICK', 'TOKEN', 'SHARE', 'BALANCE', 'POSITION', 'PEG', 'MY', 'BEST', 'DIFF', 'WORTH', 'PRICE']);
const PREDICATE: ReadonlySet<Word['k']> = new Set(['NUM', 'RANGE', 'CMP', 'MOVE', 'REACH', 'FROM', 'CURRENT', 'SPAN', 'HOLD', 'NOT', 'WHEN', 'STAY', 'EITHERWAY']);
const JOINS: ReadonlySet<Word['k']> = new Set(['AND', 'OR', 'NOR', 'ANDOR', 'COMMA', 'STOP']);
const SCOPE: ReadonlySet<Word['k']> = new Set(['HOLD', 'WHEN', 'ONLY', 'BOTH', 'STAY', 'COMMA', 'AND', 'NOT']);
/** "None of them", "only one of them", "except", "without": what is beside it says another thing, or the opposite, once it is left out. */
const TURNS = /(?<![\p{L}\p{N}])(?:none|nenhum\w*|(?:only|just|exactly) one|(?:apenas|so|somente|exatamente) um|except|excluding|exceto|salvo|fora|without|sem|instead|rather|em vez|ao inves|no lugar|outside|against|contra|fails?|failed|stops?|parar|false|falso|opposite|contrario|less|half|metade|senao|otherwise)(?![\p{L}\p{N}])/u;
const NOTHING: ConditionLookup = { markets: [], portfolio: false, tokens: [] };
const MAX_QUOTE = 80, PRICED = ['ETH', 'BTC', 'SOL', 'USDC', 'USDT'] as const, ETHER_NETWORKS: ReadonlySet<string> = new Set(EVM_NETWORKS.profiles.filter(({ native }) => native.slip44 === ETHER.slip44).map(({ key }) => key));
const SOLANA_ONLY = new Set(['kamino lend', 'jupiter lend']);
const plainWords = (text: string) => text.toLowerCase().replace(/[-_]/g, ' ');

/** The markets FloFi reads itself on a network, by the ids of the yield service: what a surface that cannot ask the service still knows. */
export function registeredMarkets(network: string): readonly MarketOption[] {
  if (network === 'solana') return SOLANA_LENDING_PROFILES.flatMap(profile => profile.markets.flatMap(market => { const asset = solanaYieldMarket(market.id) ? solanaLendingAssetOf(market, 'supply') : null;
    return asset ? [{ id: solanaLendingYieldId(market.id), source: 'FLOFI_ONCHAIN', protocol: profile.protocol, protocolName: profile.providerLabel, network, symbol: asset.symbol, note: market.label }] : []; }));
  return AUTOMATION_AAVE_MARKETS.filter(market => networkIdentity(market.chain)?.key === network).flatMap(market => market.reserves.map(reserve => ({ id: aaveYieldId(network, reserve.asset), source: 'FLOFI_ONCHAIN', protocol: 'aave-v3', protocolName: 'Aave V3', network, symbol: reserve.symbol, note: null })));
}

// ── What a comparison names, from its typed parts ───────────────────────────────────────────────────────────────────────────────────────
/**
 * The exact market, token, holding or position a few typed parts mean, or what is missing to say it. The reader of a person's words and the typed rules of a model (`automation-rules.ts`) both
 * resolve here, so neither can name something the other would refuse. A null parameter stands for the words the part came from.
 */
export type Resolved<T> = { readonly kind: 'FOUND'; readonly subject: T } | { readonly kind: 'MARKETS'; readonly read: ConditionLookup['markets'][number] } | { readonly kind: 'TOKEN'; readonly read: ConditionLookup['tokens'][number] }
  | { readonly kind: 'PORTFOLIO' } /** Of the person's wallet, on a surface that cannot read it. */ | { readonly kind: 'CHOOSE' }
  | { readonly kind: 'NEED'; readonly code: NeedCode; readonly params: readonly (string | null)[]; readonly choices: readonly { readonly label: string; readonly subject: T }[] };
type Unsettled = Exclude<Resolved<never>, { readonly kind: 'FOUND' }>;
const found = <T>(subject: T): Resolved<T> => ({ kind: 'FOUND', subject }), missing = (code: NeedCode, params: readonly (string | null)[] = []): Unsettled => ({ kind: 'NEED', code, params, choices: [] });
type Resolving = Pick<ConditionContext, 'facts' | 'reads' | 'owners' | 'market'>;
/** The market of an id a source gave, with the name it was listed under. */
export function marketOfId(id: string, ctx: Pick<ConditionContext, 'facts'>): Extract<YieldSubject, { kind: 'MARKET' }> | null {
  const exact = canonicalMarketId(id), listed = exact && ctx.facts?.markets?.flatMap(read => read.markets).find(market => market.id === exact);
  return exact ? { kind: 'MARKET', id: exact, ...listed && listed.source === 'DEFILLAMA' ? { label: marketLabel(listed) } : {} } : null;
}
const isOf = (market: Pick<MarketOption, 'protocol' | 'protocolName'>, protocol: string) => protocol.split(' ').every(part => plainWords(`${market.protocolName} ${market.protocol}`).split(/\s+/).includes(part));
/** What a market id names: one of the markets FloFi reads itself, or one a read of this conversation listed. */
export const listedMarket = (id: string, ctx: Pick<ConditionContext, 'facts'>): MarketOption | null => [...ctx.facts?.markets?.flatMap(read => read.markets) ?? [], ...MARKET_NETWORKS.flatMap(registeredMarkets)].find(market => market.id === id) ?? null;
/** Whether a market is the one these typed parts are about. Its brand is enough of a protocol's name ("Kamino", "Kamino Lend"); a part nobody said says nothing. */
export const marketIs = (market: MarketOption, { asset, protocol, network }: { readonly asset: string | null; readonly protocol: string | null; readonly network: string | null }): boolean =>
  (!asset || market.symbol.toLowerCase() === asset.toLowerCase()) && (!network || market.network === network) && (!protocol || isOf(market, protocol.split(' ')[0]!));
/** The one network FloFi knows a protocol's markets on; null when it has several, or none FloFi reads itself. */
export function networkOfProtocol(protocol: string): string | null {
  const name = protocolWords(protocol), networks = MARKET_NETWORKS.filter(network => registeredMarkets(network).some(market => isOf(market, name)));
  return networks.length === 1 ? networks[0]! : null;
}
/** A protocol's name as its markets are compared by it: "aave-v3" and "Aave V3" are one. */
export const protocolWords = (protocol: string): string => plainWords(protocol).replace(/\s+/g, ' ').trim();
/** One market by protocol, network and asset, as exactly one id of the yield service. `said`: the protocol as it was written, for a question about one FloFi does not know. */
export function marketFor({ asset, protocol, network, said }: { readonly asset: string; readonly protocol: string; readonly network: string; readonly said: string | null }, ctx: Resolving): Resolved<Extract<YieldSubject, { kind: 'MARKET' }>> {
  const asked = [{ network, search: '' }, { network, search: protocol }], reads = asked.map(ask => ctx.reads.markets ? ctx.facts?.markets?.find(read => read.network === network && read.search === ask.search) : ask.search ? undefined : { network, search: '', markets: registeredMarkets(network), more: true, complete: true });
  const fits = (market: MarketOption) => market.symbol.toLowerCase() === asset.toLowerCase() && isOf(market, protocol), listed = reads[0];
  if (!listed) return { kind: 'MARKETS', read: asked[0]! };
  let markets = listed.markets.filter(fits), complete = listed.complete;
  if (!markets.length && listed.more && ctx.reads.markets) { const longer = reads[1]; if (!longer) return { kind: 'MARKETS', read: asked[1]! }; markets = longer.markets.filter(fits); complete &&= longer.complete; }
  const subject = (market: MarketOption) => ({ kind: 'MARKET' as const, id: market.id, ...market.source === 'DEFILLAMA' ? { label: marketLabel(market) } : {} });
  if (markets.length === 1) return found(subject(markets[0]!));
  const known = listed.markets.find(market => fits({ ...market, symbol: asset })), params = [asset, known?.protocolName ?? said, networkIdentity(network)?.name ?? network];
  // A surface that cannot ask the yield service knows only the markets FloFi reads itself: another protocol's may well exist.
  if (!markets.length) return missing(!ctx.reads.markets && !known ? 'MARKET_HERE' : complete ? 'MARKET_NONE' : 'MARKETS_UNREAD', params);
  return { kind: 'NEED', code: 'MARKET', params, choices: markets.slice(0, 6).map(market => ({ label: `${market.protocolName} · ${market.symbol}${market.note ? ` · ${market.note}` : ''}`, subject: subject(market) })) };
}
/** An exact token by its address. An EVM address says nothing of its network; its decimals come from the official catalog, the conversation or one read. */
export function tokenAtAddress(address: string, network: string | null, ctx: Resolving): Resolved<MarketToken> {
  const on = address.startsWith('0x') ? network : network ?? 'solana', chain = on ? networkIdentity(on)?.chain ?? null : null;
  if (!on || !chain) return missing('NETWORK', [null]);
  if ((on === 'solana') === address.startsWith('0x')) return missing('TOKEN', [null]);
  const known = [...ctx.market?.list ?? [], ...ctx.market?.focus ?? []].find(token => (token.chain ?? SOLANA_MAINNET_CHAIN) === chain && (on === 'solana' ? token.address === address : token.address.toLowerCase() === address.toLowerCase()) && typeof token.decimals === 'number');
  const listed = resolveAssetReference(chain, address), stated = listed.kind === 'FOUND' && listed.asset.address ? { symbol: listed.asset.symbol, decimals: listed.asset.decimals } : known ? { symbol: known.symbol, decimals: known.decimals! } : null;
  const exact = (symbol: string | null, decimals: number): Resolved<MarketToken> => { const token = automationToken(on as TokenNetwork, { address, symbol, decimals }); return token ? found(token) : missing('TOKEN', [null]); };
  if (stated) return exact(stated.symbol, stated.decimals);
  const read = ctx.facts?.research?.find(item => item.address === address && (item.chain ?? SOLANA_MAINNET_CHAIN) === chain), about = read?.view?.research.token ?? null;
  if (!read && ctx.reads.tokens) return { kind: 'TOKEN', read: { address, chain } };
  return about && typeof about.decimals === 'number' ? exact(about.symbol ?? null, about.decimals) : missing('DECIMALS', [null]);
}
/** A symbol names a token only where it is exact: the one the official catalog of a stated network gives it to, or the only one of that name the conversation listed (`ref`). */
export function tokenBySymbol(symbol: string, network: string | null, ctx: Pick<ConditionContext, 'market'>): { readonly token: MarketToken } | { readonly ref: MarketTokenRef } | null {
  const same = [...ctx.market?.list ?? [], ...ctx.market?.focus ?? []].filter(token => token.symbol?.replace(/^\$/, '').toLowerCase() === symbol.toLowerCase() && (!network || networkIdentity(token.chain ?? SOLANA_MAINNET_CHAIN)?.key === network));
  const distinct = [...new Map(same.map(token => [`${token.chain ?? ''}:${token.address}`, token])).values()], listed = network ? resolveAssetReference(networkIdentity(network)?.chain ?? '', symbol) : null;
  if (listed?.kind === 'FOUND' && listed.asset.address) { const token = automationToken(network as TokenNetwork, { address: listed.asset.address, symbol: listed.asset.symbol, decimals: listed.asset.decimals }); if (token) return { token }; }
  return distinct.length === 1 ? { ref: distinct[0]! } : null;
}
/** The snapshot of the connected wallets, read in their owner's browser and never by a model. */
const ownSnapshot = (ctx: Resolving): Unsettled | { readonly kind: 'FOUND'; readonly subject: PortfolioSnapshot } => !ctx.reads.portfolio ? { kind: 'CHOOSE' } : !ctx.owners.length ? missing('WALLET', [null]) : !ctx.facts?.portfolio ? { kind: 'PORTFOLIO' }
  : ctx.facts.portfolio.ok ? { kind: 'FOUND', subject: ctx.facts.portfolio.snapshot } : missing('WALLET_UNREAD');
/** The networks whose balances of the connected wallets were not read whole. A search for unlisted tokens that stopped early is not one: what the catalog lists was read. */
function unreadNetworks(snapshot: PortfolioSnapshot, owners: ConditionContext['owners']): readonly string[] {
  const mine = new Set(snapshot.wallets.flatMap((wallet, i) => owners.some(owner => owner.namespace === wallet.namespace && (owner.namespace === 'eip155' ? owner.address.toLowerCase() === wallet.address.toLowerCase() : owner.address === wallet.address)) ? [i] : []));
  return [...new Set(snapshot.coverage.networks.filter(item => mine.has(item.wallet) && item.status !== 'COMPLETE' && item.status !== 'NOT_ENABLED').map(item => item.network))];
}
/** An asset of the person's own wallet. `address`: the one they picked where several have its symbol. */
export function holdingFor({ asset, network, address = null }: { readonly asset: string; readonly network: string | null; readonly address?: string | null }, ctx: Resolving): Resolved<HoldingSubject> {
  // A network's own coin needs no wallet to be known.
  if (network && ctx.reads.portfolio && nativeAsset(network).symbol === asset.toUpperCase()) return found({ network, address: null, ...nativeAsset(network) });
  const own = ownSnapshot(ctx);
  if (own.kind !== 'FOUND') return own;
  const snapshot = own.subject, held = ctx.owners.flatMap(owner => holdingChoices(snapshot, owner)).filter(choice => choice.subject.symbol.toLowerCase() === asset.toLowerCase() && (!network || choice.subject.network === network));
  // Any contract can call itself USDC and be sent to a wallet: only the one the official catalog of its network lists under that symbol is taken without asking.
  const listed = held.filter(({ subject }) => { if (subject.address === null) return true; const official = resolveAssetReference(networkIdentity(subject.network)?.chain ?? '', subject.address); return official.kind === 'FOUND' && official.asset.symbol.toLowerCase() === subject.symbol.toLowerCase(); });
  const picked = address && held.find(({ subject }) => subject.address !== null && (subject.address.startsWith('0x') ? subject.address.toLowerCase() === address.toLowerCase() : subject.address === address));
  if (picked) return found(picked.subject);
  const unread = unreadNetworks(snapshot, ctx.owners).filter(name => !network || name === network), named = (name: string) => networkIdentity(name)?.name ?? name;
  /** Where the official one may be, unread. */
  const official = unread.filter(name => nativeAsset(name).symbol === asset.toUpperCase() || resolveAssetReference(networkIdentity(name)?.chain ?? '', asset).kind === 'FOUND');
  if (listed.length) {
    // A coin of a network with no balance stated is one this wallet does not hold, or one FloFi could not read there.
    const there = listed.filter(choice => choice.balance !== null || choice.subject.address !== null || unread.includes(choice.subject.network)), shown = there.length ? there : listed;
    const gaps = network ? [] : official.filter(name => !shown.some(choice => choice.subject.network === name));
    if (shown.length === 1 && !gaps.length) return found(shown[0]!.subject);
    const choices = shown.slice(0, 6).map(({ subject }) => ({ label: named(subject.network), subject }));
    return gaps.length ? { kind: 'NEED', code: 'HOLDING_PART', params: [null, gaps.map(named).join(', ')], choices } : { kind: 'NEED', code: 'NETWORK', params: [null], choices };
  }
  if (held.length && !official.length) return { kind: 'NEED', code: 'HOLDING', params: [asset], choices: held.slice(0, 6).map(({ subject }) => ({ label: `${subject.symbol} (${subject.address!.slice(0, 6)}…${subject.address!.slice(-4)}) · ${named(subject.network)}`, subject })) };
  return missing(ctx.owners.some(owner => unreadPart(snapshot, owner, 'ASSETS').networks.some(name => !network || name === network)) ? 'WALLET_UNREAD' : 'HOLDING_NONE', [asset]);
}
/**
 * The asset a total across networks is about, by its symbol alone: one of the few FloFi holds the same issuer's of on several networks. Which network it is named on changes nothing of the total, so
 * nobody is asked. Null: it is on one network, or a wallet of one network asks.
 */
export function totalFor(asset: string, ctx: Pick<Resolving, 'owners'>): HoldingSubject | null {
  const symbol = asset.toUpperCase();
  if (!ctx.owners.some(owner => owner.namespace === 'eip155')) return null;
  for (const network of ['ethereum', 'base']) {
    if (nativeAsset(network).symbol === symbol) return { network, address: null, ...nativeAsset(network) };
    const listed = resolveAssetReference(networkIdentity(network)!.chain, symbol);
    if (listed.kind === 'FOUND' && listed.asset.address && onSeveralNetworks(network, listed.asset.address)) return { network, address: listed.asset.address.toLowerCase(), symbol: listed.asset.symbol, decimals: listed.asset.decimals };
  }
  return null;
}
/** A position of the person's own wallet that states this metric. `protocol`: as `protocolWords` writes it. `mark`: the one they picked. */
export function positionFor(metric: Metric, { protocol, network, assets, mark = null }: { readonly protocol: string | null; readonly network: string | null; readonly assets: readonly string[]; readonly mark?: string | null }, ctx: Resolving): Resolved<PositionSubject> {
  const own = ownSnapshot(ctx);
  if (own.kind !== 'FOUND') return own;
  const snapshot = own.subject, all = ctx.owners.flatMap(owner => positionChoices(snapshot, owner)).filter(choice => positionStates(choice, metric)), wanted = protocol?.split(' ') ?? [];
  const fits = all.filter(choice => wanted.every(part => plainWords(choice.subject.protocol).split(/\s+/).includes(part)) && (!network || choice.subject.network === network) && assets.every(symbol => choice.assets.some(held => held.toLowerCase() === symbol.toLowerCase())));
  const one = mark ? fits.find(choice => positionMark(choice.subject) === mark) : fits.length === 1 ? fits[0]! : undefined, gaps = ctx.owners.map(owner => unreadPart(snapshot, owner, 'POSITIONS'));
  // One position in what was read is not the only one the person has when a part was not.
  const partly = one && !mark && !(protocol && network) && gaps.some(gap => gap.temporary && gap.networks.some(name => !network || name === network));
  if (one && !partly) return found(one.subject);
  if (!fits.length) return missing(gaps.some(gap => gap.networks.some(name => !network || name === network)) ? 'WALLET_UNREAD' : 'POSITION_NONE', [null]);
  return { kind: 'NEED', code: partly ? 'POSITION_PART' : 'POSITION', params: [null], choices: fits.slice(0, 6).map(choice => ({ label: `${choice.subject.protocol} · ${networkIdentity(choice.subject.network)?.name ?? choice.subject.network} · ${choice.assets.join(', ')}`, subject: choice.subject })) };
}

// ── One reading ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Leaf = DraftPredicate;
class Reader {
  readonly text: string;
  readonly ctx: ConditionContext;
  readonly language: Language;
  readonly needs: Need[] = [];
  readonly odd: Odd[] = [];
  readonly choose: string[] = [];
  readonly markets: { network: string; search: string }[] = [];
  readonly tokens: { address: string; chain: string }[] = [];
  portfolio = false;
  usd = false;
  clauses = 0;
  ids = 0;
  /** What the comparison before this one was about, for "its", "or below $2,500" and "or on Arbitrum". Null when that was several things. */
  last: readonly Word[] | null = null;
  constructor(text: string, ctx: ConditionContext, language: Language) { this.text = text; this.ctx = ctx; this.language = language; }

  id() { return `t${++this.ids}`; }
  need(code: NeedCode, words: readonly Word[], params: readonly string[] = [], choices?: readonly Choice[]) { const [at, end] = spanOf(words); this.needs.push({ code, at, end, params, ...choices ? { choices } : {} }); return null; }
  strange(kind: Odd['kind'], words: readonly Word[], said: readonly Word[] = words, fixed = has(words, 'NOT', 'NEITHER', 'UNLESS') || TURNS.test(foldText(this.raw(said)))) { const [at, end] = spanOf(words); if (!this.odd.some(item => item.at === at && item.end === end)) this.odd.push({ kind, at, end, said: spanOf(said), ...fixed ? { fixed } : {} }); return null; }
  /** What typed parts resolved to, back in the words they came from. `again`: the text that stands for a choice, put after them. */
  settled<T>(value: Resolved<T>, given: readonly Word[], again: (subject: T, code: NeedCode) => string = () => ''): T | null {
    if (value.kind === 'FOUND') return value.subject;
    if (value.kind === 'MARKETS') this.ask(value.read); else if (value.kind === 'TOKEN') this.tokens.push(value.read); else if (value.kind === 'PORTFOLIO') this.portfolio = true; else if (value.kind === 'CHOOSE') this.choose.push(this.quote(given));
    if (value.kind !== 'NEED') return null;
    const [, end] = spanOf(given), choices = value.choices.map(({ label, subject }) => ({ label, request: rewritten(this.text, [[end, end, again(subject, value.code)]]) }));
    return this.need(value.code, given, value.params.map(param => param ?? this.quote(given)), choices.length ? choices : undefined);
  }
  raw(words: readonly Word[]) { const [at, end] = spanOf(words); return this.text.slice(at, end).replace(/\s+/g, ' ').trim(); }

  // ── The shape: and, or, unless, brackets ────────────────────────────────────────────────────────────────────────────────────────────
  tree(all: readonly Word[]): DraftNode | null {
    const words = trimmed(all);
    if (!words.length) return null;
    // "A or B, but not both": said of the two, whatever joins it to them.
    if (words.length > 2 && words.at(-1)!.k === 'BOTH' && words.at(-2)!.k === 'NOT' && depths(words).at(-1) === 0 && compared(words.slice(0, -2))) return this.scoped(this.tree(words.slice(0, -2)), words.slice(-2));
    const unless = atDepth(words, 'UNLESS');
    if (unless !== -1) {
      const before = this.tree(words.slice(0, unless)), rest = words.slice(unless + 1);
      // "A unless B, or if C": whether C is inside the exception is not said.
      if (atDepth(rest, 'UNLESS') !== -1 || joints(rest).some(joint => joint.strong && joint.op !== 'LIST')) return this.need('GROUPING', words);
      const after = this.tree(rest), denied = after && this.denied(after);
      return before && denied ? this.group('AND', [before, denied]) : denied ?? before;
    }
    if (words[0]!.k === 'OPEN') {
      const close = closing(words, 0);
      if (close === words.length - 1) return this.tree(words.slice(1, close));
      const rest = words.slice(close + 1);
      if (close > 0 && rest.every(isScope)) return this.scoped(this.tree(words.slice(1, close)), rest);
    }
    if (words[0]!.k === 'NOT' && words[1]?.k === 'OPEN' && closing(words, 1) === words.length - 1) { const inner = this.tree(words.slice(2, -1)); return inner && this.denied(inner); }
    const found = joints(words);
    if (!found.length) return this.atom(words);
    return this.joined(words, found);
  }
  denied(node: DraftNode): DraftNode { return { op: 'NOT', id: this.id(), node }; }
  /** Members with the same connective are one list; a group that is negated or timed stays its own. */
  group(op: 'AND' | 'OR', nodes: readonly DraftNode[]): DraftNode | null {
    const flat = nodes.flatMap(node => node.op === op ? node.nodes : [node]);
    return flat.length > 1 ? { op, id: this.id(), nodes: flat } : flat[0] ?? null;
  }
  /** "... for 2 hours", "..., only on weekdays", "..., but not both", said of everything before it. A word of it that changes nothing here is said to the person. */
  scoped(node: DraftNode | null, scope: readonly Word[]): DraftNode | null {
    const holds = of(scope, 'HOLD'), whens = of(scope, 'WHEN'), window = this.when(whens), denies = of(scope, 'NOT');
    if (holds.length > 1) this.strange('UNREAD', holds);
    if (denies.length) {
      // One of the two and not the other: both parts stay, and so does what "both" leaves out.
      if (has(scope, 'BOTH') && denies.length === 1 && !holds.length && !whens.length && node?.op === 'OR' && node.nodes.length === 2) return { op: 'AND', id: this.id(), nodes: [node, this.denied({ op: 'AND', id: this.id(), nodes: node.nodes })] };
      if (node) this.strange('UNREAD', scope.filter(w => w.k === 'NOT' || w.k === 'BOTH'));
    } else if (node?.op === 'OR' && has(scope, 'BOTH')) this.need('CONNECTIVE', scope);
    const timed = node && holds[0] ? this.held(node, holds[0]) : node;
    return window ? timed ? this.group('AND', [timed, window]) : window : timed;
  }
  held(node: DraftNode, hold: K<'HOLD'>): DraftNode | null {
    if (hold.minutes === null) return this.need('HOLD', [hold]) ?? node;
    return { op: 'SUSTAINED', id: this.id(), minutes: String(hold.minutes), node };
  }
  /** Days and hours as the windows of an expression, with the "not", "and" and "or" said between them. Two windows never become one that nobody wrote. */
  when(words: readonly K<'WHEN'>[]): DraftNode | null {
    if (!words.length) return null;
    const items = words.flatMap((w, i) => w.items.map((item, j) => i && !j ? { ...item, join: 'LIST' as const } : item)), odd = (fixed = true) => this.strange('UNREAD', words, words, fixed);
    if (words.some(w => w.unclear)) return odd();
    if (items.some(item => item.open || item.join === 'MIXED') || items.length === 1 && !items[0]!.not && !items[0]!.hours && items[0]!.days!.length === 7) return odd(false);
    type Span = { days: readonly number[] | null; hours: TimeItem['hours']; not: boolean; item: TimeItem; join: TimeItem['join'] };
    const parts: Span[] = [];
    for (const item of items) {
      const last = parts.at(-1), join = item.join, dayOnly = !item.hours, lastDays = last && !last.hours, union = () => { last!.days = [...new Set([...last!.days!, ...item.days!])].sort((a, b) => a - b); };
      if (last && last.not && !item.not) {
        // "Not on Saturdays or on Sundays" is neither, and so is "except weekends and Mondays"; "not on weekends and after 6pm" can be read in two ways.
        if ((join === 'OR' || join === 'AND') && dayOnly && lastDays) { union(); continue; }
        if (join === 'OR' || join === 'AND') return odd();
      }
      if (last && item.not && join === 'OR') return odd();
      if (last && !last.not && !item.not) {
        if (dayOnly && lastDays && (join === 'AND' || join === 'OR' || join === 'LIST')) { union(); continue; }
        if (dayOnly && lastDays) return odd();
        if (join !== 'OR' && (last.days === null) !== (item.days === null) && (last.hours === null) !== (item.hours === null)) { last.days ??= item.days; last.hours ??= item.hours; continue; }
      }
      parts.push({ days: item.days, hours: item.hours, not: item.not, item, join });
    }
    const make = ({ days, hours }: Span): DraftNode => ({ op: 'DURING', id: this.id(), weekdays: [...days ?? [1, 2, 3, 4, 5, 6, 7]], ...hours ?? { from: '00:00', to: '24:00' } }), inside = parts.filter(part => !part.not), out = parts.filter(part => part.not);
    if (inside.length > 1) {
      const joins = inside.slice(1).map(part => part.join);
      if (!joins.every(join => join === 'OR')) {
        // "Between 9 and 12 and between 14 and 18": both at once never happens, and which of the two is the person's to say.
        if (joins.includes('OR') || out.length || inside.length > 2) return odd();
        const [, second] = inside as [Span, Span], by = second.item.by.at(-1), at = second.item.at;
        return this.need('TIMES', words, [this.quote(words)], [{ label: translate(this.language, 'Either of them (or)'), request: rewritten(this.text, [by ? [by[0], by[1], '||'] : [at, at, '|| ']]) }]);
      }
      // "On Mondays between 9 and 12 or between 14 and 18": on Mondays only, or the second every day?
      const dated = inside.filter(part => part.days && part.hours), bare = inside.filter(part => !part.days);
      if (dated.length && bare.length) {
        const phrase = dated[0]!.item.daysAt!, said = this.text.slice(...phrase), [from, end] = spanOf(words), every = this.language === 'PT' ? 'todos os dias' : 'every day';
        return this.need('SCOPE', [{ ...words[0]!, at: phrase[0], end: phrase[1] }], [], [said, every].map(days => { const edits = bare.map(part => [part.item.at, part.item.at, `${days} `] as Edit), request = rewritten(this.text, edits), extra = edits.reduce((sum, edit) => sum + edit[2].length, 0);
          return { label: request.slice(from, end + extra).replace(/\s+/g, ' ').trim(), request }; }));
      }
    }
    const nodes = [this.group('OR', inside.map(make)), ...out.map(part => this.denied(make(part)))].filter((node): node is DraftNode => node !== null);
    return this.group('AND', nodes);
  }
  joined(words: readonly Word[], found: readonly Joint[]): DraftNode | null {
    const parts = [...found.map((joint, i) => words.slice(i ? found[i - 1]!.to : 0, joint.from)), words.slice(found.at(-1)!.to)].map(part => trimmed(part));
    // "Watch it and tell me when it falls": the first part only says what the rest is about.
    const kept = parts.map((part, i) => ({ part, joint: i ? found[i - 1]! : null })).filter((item, i) => item.part.length && !(i === 0 && item.part.every(w => w.k === 'PRON')));
    if (kept.length < 2) return kept[0] ? this.tree(kept[0].part) : null;
    // A time said once, apart from the comparisons, is about all of them: "..., only on weekdays between 9 and 18", "on weekdays, if ...".
    const last = kept.at(-1)!, first = kept[0]!;
    if (last.part.every(isScope) && (last.joint!.op === 'LIST' || last.joint!.strong || has(last.part, 'ONLY', 'BOTH'))) return this.scoped(this.tree(before(words, last.part)), last.part);
    if (first.part.every(isScope) && kept[1]!.joint!.strong) return this.scoped(this.tree(after(words, first.part)), first.part);
    const stated = new Set(kept.slice(1).map(item => item.joint!.op).filter(op => op !== 'LIST'));
    // "A or, if B, C": C happens under B, and a plain list would say something else.
    if (kept.some(({ joint }, i) => { const prior = kept[i - 1]?.joint; return joint?.op === 'LIST' && !has(joint.words, 'IF') && prior && prior.op !== 'LIST' && has(prior.words, 'IF'); })) { this.each(kept); return this.need('GROUPING', words); }
    if (stated.has('ANDOR') || stated.has('UNSTATED') || !stated.size) {
      // "Watch ETH and tell me when it falls ...": the first part only says what "it" is.
      const known = this.antecedent(kept.map(item => item.part));
      if (known) return known.length > 1 ? this.need('CONNECTIVE', words) : this.tree(known[0]!);
      const open = kept.slice(1).map(item => item.joint!).filter(joint => joint.op === 'ANDOR' || joint.op === 'UNSTATED' || joint.op === 'LIST');
      this.each(kept);
      return this.need('CONNECTIVE', words, [], (['&&', '||'] as const).map(sign => ({ label: translate(this.language, sign === '&&' ? 'All of them (and)' : 'Any of them (or)'),
        request: rewritten(this.text, open.flatMap(joint => [...joint.words.filter(w => w.k === 'AND' || w.k === 'OR' || w.k === 'ANDOR').map(w => [w.at, w.end, ' '] as Edit), [joint.next.at, joint.next.at, `${sign} `] as Edit])) })));
    }
    if (stated.size === 2) {
      const strong = kept.slice(1).filter(item => item.joint!.strong && item.joint!.op !== 'LIST'), ops = new Set(strong.map(item => item.joint!.op));
      if (ops.size === 1 && strong.length < kept.length - 1) {
        // The commas say it: "A and B, or if C".
        const cuts = strong.map(item => item.part[0]!.at), segments = segmentsOf(words, cuts), nodes = segments.map(segment => { const node = this.tree(segment); return node; });
        return nodes.every(node => node) || this.needs.length || this.odd.length ? this.group([...ops][0] as 'AND' | 'OR', nodes.filter((node): node is DraftNode => node !== null)) : null;
      }
      this.each(kept);
      return this.need('GROUPING', words, [], this.groupings(kept));
    }
    const op = [...stated][0] as 'AND' | 'OR';
    if (kept.some(({ part }) => op === 'AND' ? has(part, 'EITHER') : part.some((w, i) => w.k === 'BOTH' && part[i - 1]?.k !== 'NOT'))) return this.need('CONNECTIVE', words);
    return this.list(op, kept, words) as DraftNode | null;
  }
  /** What each part of a list misses, while how they combine is still open. A bare name ("ETH, BTC, SOL below $100") misses nothing of its own: it takes the words of the last. */
  each(kept: readonly Part[]) { const whole = kept.filter(item => !namesOnly(item.part)); for (const item of whole.length ? whole : kept) this.tree(item.part); }
  /** Both ways to put a mixed list together, in the person's own words. */
  groupings(kept: readonly Part[]): readonly Choice[] {
    const ops = kept.map(item => item.joint?.op ?? null).map((op, i, all) => op === 'LIST' ? all.slice(i).find(next => next !== 'LIST') ?? null : op);
    return (['AND', 'OR'] as const).map(tight => {
      const edits: Edit[] = [];
      // "ETH and BTC or SOL below $100": in either reading each name keeps the comparison said once.
      const shared = kept.map((item, i) => { const next = namesOnly(item.part) ? kept.slice(i + 1).find(other => !namesOnly(other.part))?.part : undefined, from = next?.findIndex(w => PREDICATE.has(w.k)) ?? -1; return next && from >= 0 ? ` ${this.raw(next.slice(from))}` : ''; });
      kept.forEach((item, i) => { if (shared[i]) { const [, at] = spanOf(item.part); edits.push([at, at, shared[i]!]); } });
      for (let i = 0; i < kept.length;) { let end = i; while (end + 1 < kept.length && ops[end + 1] === tight) end++;
        if (end > i) edits.push([kept[i]!.part[0]!.at, kept[i]!.part[0]!.at, '('], [spanOf(kept[end]!.part)[1], spanOf(kept[end]!.part)[1], ')']); i = end + 1; }
      const request = rewritten(this.text, edits), [from] = spanOf(kept[0]!.part), extra = edits.reduce((sum, edit) => sum + edit[2].length, 0);
      return { label: request.slice(from, spanOf(kept.at(-1)!.part)[1] + extra).replace(/\s+/g, ' ').trim(), request };
    });
  }
  /** The parts without one that only names what "it" means in the next. */
  antecedent(parts: readonly (readonly Word[])[]): (readonly Word[])[] | null {
    const at = parts.findIndex((part, i) => namesOnly(part) && parts[i + 1] && has(parts[i + 1]!, 'PRON'));
    if (at === -1) return null;
    this.last = parts[at]!.filter(w => SUBJECT.has(w.k));
    return parts.filter((_, i) => i !== at);
  }
  /** "Is not below A or above B": a "not" said once, before parts that do not say it again and name nothing new, may be of the first or of all of them. */
  shared(op: 'AND' | 'OR', kept: readonly Part[]): readonly Choice[] | null {
    const denies = kept.map(({ part }) => nearest(part, 'NOT')), at = denies.findIndex(Boolean), rest = at === -1 ? [] : kept.slice(at + 1);
    if (at === -1 || !rest.length || !rest.some(({ part, joint }, i) => {
      if (denies[at + 1 + i] || joint?.words.some(w => w.k === 'STOP' || w.k === 'IF' || (w.k === 'AND' && w.but))) return false;
      const deny = denies[at]!, own = kept[at]!.part.filter(w => SUBJECT.has(w.k)), led = own.length > 0 && own.every(w => w.at > deny.at);
      // Before the subject ("it is not true that A or B") it may be of everything; after it, of what has no subject of its own.
      return led || !has(part, 'PRON') && !part.some(w => SUBJECT.has(w.k) && w.k !== 'PRICE' && w.k !== 'WORTH');
    })) return null;
    if (at > 0 || rest.some((_, i) => denies[at + 1 + i])) return [];
    const deny = denies[at]!, [from] = spanOf(kept[0]!.part), [, end] = spanOf(kept.at(-1)!.part), no = this.language === 'PT' ? 'não' : 'not';
    const all: Edit[] = [[from, from, `${no} (`], [deny.at, deny.end, ''], [end, end, ')']], own: Edit[] = kept.flatMap(({ part }) => { const [a, b] = spanOf(part); return [[a, a, '('], [b, b, ')']] as Edit[]; });
    return [all, own].map(edits => { const request = rewritten(this.text, edits), extra = edits.reduce((sum, edit) => sum + edit[2].length - (edit[1] - edit[0]), 0); return { label: request.slice(from, end + extra).replace(/\s+/g, ' ').trim(), request }; });
  }
  list(op: 'AND' | 'OR', kept: readonly Part[], words: readonly Word[]): DraftNode | null {
    const given = kept.map(item => item.part), pair = given.findIndex(part => part.some((w, i) => w.k === 'NOT' && part[i + 1]?.k === 'BOTH'));
    if (pair !== -1) {
      const part = given[pair]!, i = part.findIndex((w, at) => w.k === 'NOT' && part[at + 1]?.k === 'BOTH'), before = part.slice(0, i);
      // "ETH and BTC are not both above ...": the two together are denied, not each of them.
      if (op !== 'AND' || !(kept.length === 2 || pair === 0 && !before.some(w => SUBJECT.has(w.k)))) { this.each(kept); return this.need('GROUPING', words); }
      // "... for 2 hours" is how long that has to be so, not how long each was.
      const said = kept.map((item, at) => at === pair ? { ...item, part: [...before, ...part.slice(i + 2)] } : item), late = trailing(said.at(-1)!.part), inner = this.list(op, late.length ? [...said.slice(0, -1), { ...said.at(-1)!, part: said.at(-1)!.part.slice(0, -late.length) }] : said, words);
      return inner && this.scoped(this.denied(inner), late);
    }
    if (given.some(part => { const deny = part.findIndex(w => w.k === 'NOT'); return deny !== -1 && part.slice(deny).some(w => w.k === 'BOTH') && !part.slice(deny).some(w => w.k === 'HOLD' || w.k === 'WHEN'); })) return this.need('GROUPING', words);
    // "Below $3,000 on weekdays and above $4,000 on weekends": both at once never happens, so the "and" is asked, unless the person already chose it.
    if (op === 'AND' && kept.some(({ part }, i) => i > 0 && !kept[i]!.joint?.words.some(w => w.k === 'AND' && w.sign) && kept.slice(0, i).some(other => neverMeet(of(other.part, 'WHEN'), of(part, 'WHEN'))))) {
      this.each(kept);
      return this.need('CONNECTIVE', words, [], (['&&', '||'] as const).map(sign => ({ label: translate(this.language, sign === '&&' ? 'All of them (and)' : 'Any of them (or)'), request: rewritten(this.text, kept.slice(1).flatMap(({ joint }) => (joint?.words ?? []).filter(w => w.k === 'AND').map(w => [w.at, w.end, sign] as Edit))) })));
    }
    const spread = this.shared(op, kept);
    if (spread) { this.each(kept); return this.need('GROUPING', words, [], spread); }
    let parts = this.antecedent(given) ?? [...given];
    if (parts.length === 1) return this.tree(parts[0]!);
    parts = parts.map(part => part[0]!.k === 'NEITHER' ? [{ ...part[0]!, k: 'NOT' as const } as Word, ...part.slice(1)] : part);
    const named = parts.map(namesOnly), shared = named.slice(0, -1).every(Boolean), tail = parts.at(-1)!;
    // "A and B for 2 hours": of both, or of B? Only the person knows.
    const late = trailing(tail);
    if (late.length && !shared && !has(tail, 'OPEN') && !parts.slice(0, -1).some(part => has(part, 'HOLD', 'WHEN')) && tail.slice(0, -late.length).some(w => w.k !== 'NOT' && w.k !== 'PRON')) {
      const tied = has(tail, 'STAY') && !parts.slice(0, -1).some(part => has(part, 'STAY')) && has(late, 'HOLD'), marked = late[0]!.k === 'BOTH' || late[0]!.k === 'ONLY';
      const less = (): readonly Part[] => [...parts.slice(0, -1), tail.slice(0, -late.length)].map((part, i) => ({ part, joint: kept[kept.length - parts.length + i]?.joint ?? null }));
      if (marked) return this.scoped(this.list(op, less(), words), late);
      // A window in a list of "and" is one more condition, wherever it is said.
      if (op === 'AND' && !has(late, 'HOLD')) { const window = this.when(of(late, 'WHEN')), rest = this.list(op, less(), words); return rest && window ? this.group('AND', [rest, window]) : rest ?? window; }
      if (!tied) {
        const start = parts[0]![0]!.at, cut = tail[tail.length - late.length - 1]!.end, until = spanOf(late)[1], own = tail[0]!.at;
        for (const part of parts) this.tree(part);
        return this.need('SCOPE', late, [], ([[[start, start, '('], [cut, cut, ')']], [[own, own, '('], [until, until, ')']]] satisfies Edit[][]).map(edits => { const request = rewritten(this.text, edits); return { label: request.slice(start, until + 2).replace(/\s+/g, ' ').trim(), request }; }));
      }
    }
    // "ETH and BTC below $3,000 and $90,000": which number is whose is not guessed from their order.
    if (parts.some(part => has(part, 'NUM') && part.every(w => w.k === 'NUM' || QUIET.has(w.k)))) return this.need('EACH', words);
    // "ETH or BTC falls below $3,000": each of them, with the same words after it.
    for (let i = parts.length - 2; i >= 0; i--) {
      const own = parts[i]!, next = parts[i + 1]!;
      if (!namesOnly(own) || has(next, 'OPEN') || !next.some(w => PREDICATE.has(w.k))) continue;
      const said = next.filter(w => PREDICATE.has(w.k) && (w.k !== 'NOT' || !has(own, 'NOT'))), more = (['METRIC', 'NETWORK', 'PROTOCOL', 'ASSET', 'SHARE', 'MY'] as const).flatMap(k => !has(own, k) && yields(own) === yields(next) && (yields(next) || k === 'SHARE' || k === 'MY') ? of(next, k) : []);
      parts[i] = [...own, ...said, ...more];
      const back = (['METRIC', 'ASSET', 'PROTOCOL', 'NETWORK'] as const).flatMap(k => yields(own) && !has(next, k) && (k !== 'ASSET' || has(next, 'PROTOCOL', 'NETWORK')) ? of(own, k) : []);
      if (back.length && (yields(next) || !has(next, 'ASSET') || back.some(w => w.k === 'METRIC'))) parts[i + 1] = [...back, ...next];
    }
    const nodes: (DraftNode | null)[] = [], subjects: string[] = [];
    for (const part of parts) { nodes.push(this.tree(part)); subjects.push(this.last ? this.last.map(w => `${w.k}${w.at}`).join() : ''); }
    if (new Set(subjects).size > 1) this.last = null;
    return this.group(op, nodes.filter((node): node is DraftNode => node !== null));
  }

  // ── One comparison ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  atom(given: readonly Word[]): DraftNode | null {
    let words = given.filter(w => !QUIET.has(w.k) || w.k === 'PRICE');
    if (!words.length) return null;
    const refused = [...of(words, 'NOREAD'), ...of(words, 'ELSEWHERE')];
    if (refused.length) { this.last = null; return this.strange('NOREAD', given, refused.slice(0, 1)); }
    // An end FloFi's alerts do not have: said, and the comparison beside it is still understood.
    for (const w of of(words, 'TODAY')) this.strange('NOREAD', [w]);
    words = words.filter(w => w.k !== 'TODAY');
    const strange: readonly Word[] = words.filter(w => w.k === 'UNREAD' || w.k === 'OPEN' || w.k === 'CLOSE' || w.k === 'SLIPPAGE' || w.k === 'ANDOR' || w.k === 'NEITHER');
    // "The ETH network fee is below $1" is not about ETH: a word FloFi does not know beside what is compared changes what that is, so nothing of that comparison is understood.
    // The same between the comparison and its number: "less than half of $3,000".
    const stated = words.filter(w => w.k === 'CMP' || w.k === 'MOVE' || w.k === 'REACH' || w.k === 'NUM' || w.k === 'RANGE').at(-1), naming = strange.filter(w => w.k === 'UNREAD' && stated && w.at < stated.at);
    if (naming.length) { this.last = null; return this.strange('UNREAD', given, runs(naming)[0]!, true); }
    for (const run of runs(strange)) this.strange('UNREAD', run);
    words = words.filter(w => !strange.includes(w));
    // "Not" is read where it says something of the comparison: before "below", "falls" or, without either, the number. Anywhere else nobody can tell what it denies.
    const nots = of(words, 'NOT'), anchor = words.find(w => w.k === 'CMP' || w.k === 'MOVE' || w.k === 'REACH' || w.k === 'PEG') ?? words.find(w => w.k === 'NUM' || w.k === 'RANGE');
    if (nots.length > 1 || nots[0] && anchor && nots[0].at > anchor.at) this.strange('UNREAD', nots);
    const holds = of(words, 'HOLD');
    if (holds.length > 1) this.strange('UNREAD', holds);
    const whens = of(words, 'WHEN'), window = this.when(whens), body = words.filter(w => w.k !== 'HOLD' && w.k !== 'WHEN');
    // "... and it is Saturday": days and hours are compared with nothing.
    if (whens.length && !holds[0] && body.every(w => w.k === 'PRON')) return window;
    // "... and between 14 and 18": hours, or dollars? The words before it had either.
    const pair = body.every(w => w.k === 'RANGE' || w.k === 'NOT' || w.k === 'PRON') ? of(body, 'RANGE')[0] : undefined;
    if (pair?.hours && !pair.a.unit && !pair.b.unit) {
      const said = this.language === 'PT' ? ['entre', 'e'] : ['between', 'and'], price = [pair.a, pair.b].map(n => this.spelled(n.readings[0] ?? '', 'USD'));
      return this.need('HOURS', [pair], [this.quote([pair])], [[pair.hours.from, pair.hours.to], price].map(([a, b]) => ({ label: `${a} – ${b}`, request: rewritten(this.text, [[pair.at, pair.end, `${said[0]} ${a} ${said[1]} ${b}`]]) })));
    }
    // "Does not stay above X for two hours": below it for two hours, or not above it for all of them? The first is a long fall, the second is any dip.
    const stay = of(given, 'STAY')[0], hold = holds[0];
    if (stay && hold && nots[0] && nots[0].at < stay.at) { const said = this.language === 'PT' ? 'nao esta' : 'is not', whole: readonly [number, number, string] = [nots[0].at, stay.end, said];
      return this.need('STAYED', given, [this.quote(given)], [{ label: translate(this.language, 'The whole time'), request: rewritten(this.text, [whole]) }, { label: translate(this.language, 'As soon as it stops'), request: rewritten(this.text, [whole, [hold.at, hold.end, '']]) }]); }
    const about = this.subjectOf(body), core = body.some(w => w.k !== 'NOT') ? this.compare(about, given) : null;
    const said = core && has(body, 'NOT') ? this.denied(core) : core, timed = said && holds[0] ? this.held(said, holds[0]) : said;
    if (!core && (holds[0] || body.length) && !strange.length && !this.needs.length && !this.odd.length) return this.strange('UNREAD', given);
    return window ? timed ? this.group('AND', [timed, window]) : window : timed;
  }
  /** The words of one comparison with what it is about filled in from the one before, where the person said "it", or only what changes. */
  subjectOf(body: readonly Word[]): readonly Word[] {
    const own = body.filter(w => SUBJECT.has(w.k) && w.k !== 'PRICE' && w.k !== 'WORTH'), last = this.last, rest = body.filter(w => w.k !== 'PRON');
    if (!own.length) { if (!last && has(body, 'PRON')) { const focus = this.ctx.market?.focus; if (focus?.length === 1) return rest; } return last ? [...last, ...rest] : rest; }
    if (last && yields(last) && !has(own, 'MARKET', 'PICK', 'SHARE', 'PEG', 'POSITION', 'BALANCE', 'MY') && (yields(own) || percents(body))) {
      const stated = (['ASSET', 'PROTOCOL', 'NETWORK'] as const).filter(k => has(own, k)).length;
      // One thing changes ("or on Arbitrum below 2%"): the rest is what was just said. With two or more changed, what is missing is asked.
      const filled = has(body, 'PRON') || stated <= 1 ? (['METRIC', 'ASSET', 'PROTOCOL', 'NETWORK'] as const).flatMap(k => has(own, k) ? [] : of(last, k)) : [];
      const all = [...filled, ...rest]; this.last = all.filter(w => SUBJECT.has(w.k)); return all;
    }
    this.last = own;
    return rest;
  }
  predicate(metric: Metric, subject: DraftSubject | null, patch: Partial<Leaf> = {}): Leaf { this.clauses++; return { ...newPredicate(this.id(), metric, subject), subject, right: null, ...patch }; }
  compare(words: readonly Word[], given: readonly Word[]): DraftNode | null {
    const metrics = [...new Set(of(words, 'METRIC').map(w => w.metric))], own = metrics.length > 1 ? metrics.filter(m => m !== 'NET_USD') : metrics, my = has(words, 'MY'), pct = percents(words);
    if (own.length > 1) return this.strange('UNREAD', given);
    const base = of(words, 'METRIC').find(w => w.base), networks = of(words, 'NETWORK');
    // "The Aave USDC Base APY" names the network; "the base APY on Arbitrum" the rate without rewards.
    const metric = base && !networks.length ? 'APY' : own[0], all: readonly Word[] = base && !networks.length ? [...words, { k: 'NETWORK', network: 'base', at: base.at, end: base.end }] : words;
    if (has(all, 'SHARE') && (!metric || metric === 'NET_USD')) return this.share(all, given);
    if (metric === 'NET_USD' && has(all, 'BALANCE') && has(all, 'ASSET')) return this.balance(all, given);
    switch (metric) {
      case 'APY': case 'APY_BASE': case 'APY_REWARD': return (has(all, 'POSITION') || my) && !has(all, 'BEST') ? metric === 'APY' ? this.position('POSITION_APY', all, given) : this.strange('UNREAD', given) : this.rate(metric, all, given);
      case 'TVL': return this.tvl(all, given);
      case 'NET_USD': case 'IDLE_USD': case 'DEFI_USD': case 'DEBT_USD':
        // One protocol's debt is a figure FloFi does not compare: the total would be another one.
        return has(all, 'PROTOCOL', 'ASSET', 'ADDRESS', 'NETWORK') ? this.strange('NOREAD', given) : this.level(metric, { wallet: 'OWNER' }, all, given);
      case 'HEALTH_FACTOR': case 'LTV': case 'LIQUIDATION_DISTANCE': case 'COLLECTABLE_FEES_USD': return this.position(metric, all, given);
      default: break;
    }
    if (has(all, 'POSITION') || my && has(all, 'PROTOCOL') && !has(all, 'ASSET')) return this.position('POSITION_USD', all, given);
    if (has(all, 'BALANCE') || my) return this.balance(all, given);
    if (has(all, 'PEG')) return this.peg(all, given);
    const protocols = of(all, 'PROTOCOL'), ticker = !has(all, 'ASSET', 'ADDRESS') && protocols.length === 1 && protocols[0]!.token && !pct;
    if (has(all, 'MARKET') || protocols.length && !ticker) return this.need('METRIC', given, [this.quote(given)]);
    if (has(all, 'ASSET', 'ADDRESS') || ticker || this.focused(all)) return this.price(all, given);
    return this.need('SUBJECT', given, [this.quote(given)]);
  }
  quote(words: readonly Word[]) { const text = this.raw(words); return text.length > MAX_QUOTE ? `${text.slice(0, MAX_QUOTE)}…` : text; }
  focused(words: readonly Word[]) { return this.ctx.market?.focus.length === 1 && !words.some(w => SUBJECT.has(w.k) && w.k !== 'PRICE' && w.k !== 'WORTH'); }

  /** The comparison and the number of a metric that is compared with a level: "below $3,000", "falls to 3%", "between 1 and 2". */
  level(metric: Metric, subject: DraftSubject | null, words: readonly Word[], given: readonly Word[], symbol: string | null = null): DraftNode | null {
    const numbers = numbersOf(words), cmps = of(words, 'CMP'), moves = of(words, 'MOVE'), ranges = of(words, 'RANGE'), extra = [...of(words, 'FROM', 'SPAN', 'EITHERWAY', 'DIFF')], move = moves[0], cmp = cmps[0];
    if (extra.length || cmps.length > 1 || moves.length > 1 || numbers.length > 1 || ranges.length > 1 || ranges.length && (numbers.length || cmp || move)) return this.strange('UNREAD', given);
    // "Falls more than $500" is how much it moved, not where it is: no source keeps the value it moved from.
    if (move && !move.to && (cmp?.size || !cmp && numbers.length && !has(words, 'REACH'))) return this.need('LEVEL', given, [this.quote(given), this.example(metric)]);
    if (ranges[0]) {
      const { a, b, outside } = ranges[0], low = this.amount(metric, a, ranges[0], given, symbol), high = this.amount(metric, b, ranges[0], given, symbol);
      const [from, to] = Number(low) > Number(high) ? [high, low] : [low, high], side = (comparison: Comparison, value: string) => this.predicate(metric, subject, { comparison, value });
      return outside ? this.group('OR', [side('LT', from), side('GT', to)]) : this.group('AND', [side('GTE', from), side('LTE', to)]);
    }
    const number = numbers[0], down = move?.down, named = words.filter(w => SUBJECT.has(w.k) && w.k !== 'PRICE' && w.k !== 'WORTH'), early = Boolean(number && cmp && !move && number.at < cmp.at);
    // "$3,000 is above ETH" (or "above it"): what is compared comes last, so the comparison is read from its side. In any order but that one and "ETH at $3,000 or below", nobody can tell.
    const from = spanOf(given)[0], own = [...named.filter(w => w.at >= from), ...of(given, 'PRON')], turned = early && own.length > 0 && own.every(w => w.at > cmp!.at), loose = early && !turned && !(named.length > 0 && named.every(w => w.at < number!.at) && own.every(w => w.at < number!.at));
    const comparison: Comparison = cmp ? turned ? TURNED[cmp.comparison] : cmp.comparison : move?.to ? down ? 'LTE' : 'GTE' : 'LT', falls = comparison === 'LT' || comparison === 'LTE';
    const open = !cmp && !move?.to || Boolean(move && down !== falls);
    if (!cmp && !move?.to || loose) { if (number || has(words, 'REACH')) this.need('DIRECTION', given, [this.quote(given)]); } else if (open) this.need('CONFLICT', given, [this.quote(given)]);
    if (!number) { this.need('VALUE', given, [this.quote(given)]); return this.predicate(metric, subject, { comparison, value: '' }); }
    const value = this.amount(metric, number.n, number, given, symbol);
    // A direction that is still asked is never shown as if it were known.
    return this.predicate(metric, subject, { comparison, value: open || loose ? '' : value });
  }
  /** The number in the metric's own unit, or a question: nothing is converted and no unit is assumed. */
  amount(metric: Metric, n: Quantity, word: Word, given: readonly Word[], symbol: string | null = null): string {
    const unit = metricUnit(metric), shown = this.quote([word]);
    if (n.unit === 'OTHER') { this.need(unit === 'USD' ? 'CURRENCY' : 'MISMATCH', [word], [shown, this.quote(given)]); return ''; }
    const fits = unit === 'USD' ? n.unit === 'USD' || n.unit === null && (this.usd || this.ctx.usd === true) : unit === 'PERCENT' ? n.unit === 'PERCENT' : unit === 'POINTS' ? n.unit === 'POINTS' : unit === 'ASSET' ? n.unit === 'ASSET' && n.symbol === symbol?.toUpperCase() : n.unit === null;
    if (!fits) { this.need(n.unit === null || unit === 'POINTS' && n.unit === 'PERCENT' ? unit === 'USD' ? 'USD' : unit === 'POINTS' ? 'POINTS' : unit === 'ASSET' ? 'UNITS' : 'PERCENT' : 'MISMATCH', [word], [shown, this.quote(given), symbol ?? '']); return ''; }
    if (n.value === null) { this.need('READING', [word], [shown], n.readings.map(reading => ({ label: this.spelled(reading, n.unit), request: rewritten(this.text, [[word.at, word.end, this.spelled(reading, n.unit)]]) }))); return ''; }
    return n.value;
  }
  /** What a level of this metric looks like, for a question. */
  example(metric: Metric): string { const pt = this.language === 'PT', unit = metricUnit(metric); return `${pt ? 'abaixo de' : 'below'} ${unit === 'USD' ? this.spelled('3000', 'USD') : unit === 'RATIO' ? this.spelled('1.5', null) : '3%'}`; }
  /** A number written so that it has one reading in this language. */
  spelled(value: string, unit: Quantity['unit']): string {
    const [whole = '0', fraction] = value.split('.'), pt = this.language === 'PT', grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, pt ? '.' : ','), text = `${grouped}${fraction ? `${pt ? ',' : '.'}${fraction}` : ''}`;
    return unit === 'USD' ? `$${text}` : unit === 'PERCENT' ? `${text}%` : text;
  }

  // ── Prices ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  price(words: readonly Word[], given: readonly Word[]): DraftNode | null {
    const named = words.filter(w => w.k === 'ASSET' || w.k === 'ADDRESS' || w.k === 'PROTOCOL'), sides = this.sidesOf(named), pct = numbersOf(words).filter(w => w.n.unit === 'PERCENT'), cmps = of(words, 'CMP'), move = of(words, 'MOVE')[0];
    if (sides.length > 2 || of(words, 'PROTOCOL').length && has(words, 'ASSET') || has(words, 'BEST', 'SHARE')) return this.strange('UNREAD', given);
    const networks = of(words, 'NETWORK');
    if (sides.length === 2) return this.difference('PRICE_DIFFERENCE', words, given, sides.map(side => this.priceSubject([side], sides.some(other => other.k !== 'ASSET' || !(PRICED as readonly string[]).includes(other.symbol)) && side.k === 'ASSET' && (PRICED as readonly string[]).includes(side.symbol) ? [] : networks, given)) as [DraftPrice | null, DraftPrice | null], [sides[0]!.at, sides[1]!.at]);
    if (has(words, 'DIFF')) return this.need('SUBJECT', given, [this.quote(given)]);
    const subject = this.priceSubject(sides, networks, given);
    // "Falls from $3,000": how far is not said.
    if (!pct.length && references(words).length === 1 && !numbersOf(words).length) { this.need('PERCENT', given, [this.quote(given), this.quote(given), '']); return this.predicate('PRICE_CHANGE', subject, { value: '' }); }
    if (!pct.length) { const plain = words.filter(w => w.k !== 'CURRENT' && w.k !== 'WORTH'), level = this.level('PRICE', subject, plain, given); return level; }
    // A percentage of a price is a move from another price, and that price is the person's to say.
    if (pct.length > 1 || of(words, 'MOVE').length > 1 || has(words, 'RANGE', 'DIFF') || has(words, 'REACH') && !cmps.length) return this.strange('UNREAD', given);
    const spans = of(words, 'SPAN');
    if (spans.length) this.strange('NOREAD', spans);
    const at = pct[0]!.at, size = cmps.find(w => w.at < at && w.size), over = cmps.find(w => w.at > at), level = cmps.find(w => w.at < at && !w.size);
    if (cmps.length > (size ? 1 : 0) + (over ? 1 : 0) + (level ? 1 : 0) || size && (size.comparison === 'LT' || size.comparison === 'LTE') || over && level) return this.strange('UNREAD', given);
    // "ETH falls below 5%": a price is not a percentage.
    if (level && !over) { this.need('MISMATCH', [pct[0]!], [this.quote([pct[0]!]), this.quote(given), '']); return this.predicate('PRICE', subject, { comparison: level.comparison }); }
    // The price it is measured from is the one said after "from", or the one it is above or below. "Falls 5% to $3,000" says where it goes, or perhaps where it starts: asked.
    const from = references(words)[0] ?? (over && numbersOf(words).find(w => w.n.unit !== 'PERCENT' && w.at > over.at)), others = numbersOf(words).filter(w => w !== pct[0] && w !== from);
    if (others.length > 1 || others[0] && (from || !move || others[0].at < at) || has(words, 'EITHERWAY')) return this.strange('UNREAD', given);
    if (others[0]) {
      const [number] = others, pt = this.language === 'PT', span = this.raw([number]), first = spanOf(given)[0], options: Edit[] = [[pct[0]!.end, number.end, ` ${pt ? 'a partir de' : 'from'} ${span}`], [at, number.end, `${pt ? 'para' : 'to'} ${span}`]];
      this.needs.push({ code: 'REFERENCE', at: pct[0]!.end, end: number.end, params: [this.quote(given)], replace: true, choices: options.map(edit => { const request = rewritten(this.text, [edit]); return { label: request.slice(first, edit[0] + edit[2].length).replace(/\s+/g, ' ').trim(), request }; }) });
      return this.predicate('PRICE_CHANGE', subject, { value: '' });
    }
    const fall = over ? over.comparison === 'LT' || over.comparison === 'LTE' : move?.down;
    if (fall === undefined) this.need('DIRECTION', given, [this.quote(given)]);
    else if (over && move && move.down !== fall) this.need('CONFLICT', given, [this.quote(given)]);
    const reference = from ? this.amount('PRICE', from.n, from, given) : '';
    if (!from) this.need('REFERENCE', given, [this.quote(given)]);
    const known = fall !== undefined && !(over && move && move.down !== fall), value = known ? this.amount('PRICE_CHANGE', pct[0]!.n, pct[0]!, given) : '', strict = size?.comparison === 'GT';
    return this.predicate('PRICE_CHANGE', subject, { comparison: fall ? strict ? 'LT' : 'LTE' : strict ? 'GT' : 'GTE', value: value && fall ? `-${value}` : value, reference });
  }
  /** The names in a price comparison: "the Ethereum price" is one asset, and a network's own name beside another asset is where that one is. */
  sidesOf(named: readonly Word[]): (K<'ASSET'> | K<'ADDRESS'> | K<'PROTOCOL'>)[] {
    const sides: (K<'ASSET'> | K<'ADDRESS'> | K<'PROTOCOL'>)[] = [];
    for (const w of named as (K<'ASSET'> | K<'ADDRESS'> | K<'PROTOCOL'>)[]) if (!sides.some(side => side.k === 'ASSET' && w.k === 'ASSET' && side.symbol === w.symbol)) sides.push(w);
    // A symbol beside its own address ("BONK (Dez...)") is one token.
    return sides.some(w => w.k === 'ADDRESS') && sides.length === 2 && sides.some(w => w.k === 'ASSET' && !(PRICED as readonly string[]).includes(w.symbol)) ? sides.filter(w => w.k === 'ADDRESS') : sides;
  }
  priceSubject(sides: readonly (K<'ASSET'> | K<'ADDRESS'> | K<'PROTOCOL'>)[], networks: readonly K<'NETWORK'>[], given: readonly Word[]): DraftPrice | null {
    const [side] = sides, symbol = side?.k === 'ASSET' ? this.ctx.wrapped && side.symbol.toUpperCase() === 'WETH' ? 'ETH' : side.symbol.toUpperCase() : side?.k === 'PROTOCOL' ? side.token : null;
    if (symbol && (PRICED as readonly string[]).includes(symbol)) {
      const on = networks[0];
      // Ether has one price wherever it is. Bitcoin on another network is a token with a price of its own.
      if (on && !(symbol === 'ETH' ? ETHER_NETWORKS.has(on.network) : symbol === 'SOL' ? on.network === 'solana' : symbol !== 'BTC')) this.strange('UNREAD', [on]);
      return { asset: symbol as (typeof PRICED)[number] };
    }
    if (networks.length > 1) this.strange('UNREAD', networks.slice(1));
    const token = side ? side.k === 'ADDRESS' ? this.tokenAt(side.address, networks[0]?.network ?? null, side) : this.tokenCalled(side.k === 'ASSET' ? side.symbol : side.token!, networks[0]?.network ?? null, side) : this.tokenOf(this.ctx.market!.focus[0]!, given);
    return { asset: 'TOKEN', token } as DraftPrice;
  }
  tokenAt(address: string, network: string | null, word: Word): MarketToken | null { return this.settled(tokenAtAddress(address, network, this.ctx), [word]); }
  tokenCalled(symbol: string, network: string | null, word: Word): MarketToken | null {
    const named = tokenBySymbol(symbol, network, this.ctx);
    return named && 'token' in named ? named.token : named ? this.tokenOf(named.ref, [word]) : this.need('TOKEN', [word], [symbol]);
  }
  tokenOf(ref: NonNullable<ConditionContext['market']>['focus'][number], given: readonly Word[]): MarketToken | null {
    const network = networkIdentity(ref.chain ?? SOLANA_MAINNET_CHAIN)?.key ?? null;
    return network && typeof ref.decimals === 'number' ? this.token(network, ref.address, ref.symbol, ref.decimals) ?? this.need('TOKEN', given, [ref.symbol ?? ref.address]) : network ? this.tokenAt(ref.address, network, given[0]!) : this.need('TOKEN', given, [ref.symbol ?? ref.address]);
  }
  token(network: string, address: string, symbol: string | null, decimals: number): MarketToken | null { return automationToken(network as TokenNetwork, { address, symbol, decimals }); }
  /** "A is 5% above B", "A is above B", "the difference between A and B is above 1%": of prices in percent, of rates in percentage points. */
  difference(metric: 'PRICE_DIFFERENCE' | 'APY_DIFFERENCE', words: readonly Word[], given: readonly Word[], [subject, right]: readonly [DraftSubject | null, DraftPrice | YieldSubject | null], [first, second]: readonly [number, number]): DraftNode | null {
    const numbers = numbersOf(words), cmps = of(words, 'CMP'), number = numbers[0], both = { subject, right }, make = (comparison: Comparison, value: string) => this.predicate(metric, subject, { comparison, value, ...both });
    // "Falls below B" is where A is, said as it gets there. A move the comparison does not say again is another thing.
    const moves = of(words, 'MOVE'), agrees = moves.length === 1 && cmps.length === 1 && !has(words, 'DIFF') && !moves[0]!.to && moves[0]!.down === (cmps[0]!.comparison === 'LT' || cmps[0]!.comparison === 'LTE');
    if (numbers.length > 1 || cmps.length > 2 || moves.length && !agrees || has(words, 'RANGE', 'REACH', 'SPAN', 'FROM', 'CURRENT')) return this.strange('UNREAD', given);
    if (has(words, 'DIFF')) {
      const cmp = cmps[0], value = number ? this.amount(metric, number.n, number, given) : '';
      if (!number) this.need('VALUE', given, [this.quote(given)]);
      if (cmps.length !== 1 || cmp!.comparison === 'LT' || cmp!.comparison === 'LTE') return cmps.length ? this.strange('UNREAD', given) : this.need('DIRECTION', given, [this.quote(given)]);
      const strict = cmp!.comparison === 'GT', up = make(strict ? 'GT' : 'GTE', value);
      if (has(words, 'EITHERWAY')) return this.group('OR', [up, make(strict ? 'LT' : 'LTE', value && `-${value}`)]);
      // A difference has two directions, and only one of them may matter to the person.
      this.need('SIDE', given, [this.quote(given)]);
      return up && up.op === 'IS' ? { ...up, value: '' } : up;
    }
    const size = cmps.find(w => w.size && number && w.at < number.at && cmps.length === 2), side = cmps.find(w => w !== size);
    if (!side || size && (size.comparison === 'LT' || size.comparison === 'LTE')) return side ? this.strange('UNREAD', given) : this.need('DIRECTION', given, [this.quote(given)]);
    const below = side.comparison === 'LT' || side.comparison === 'LTE', inclusive = side.comparison === 'LTE' || side.comparison === 'GTE';
    // "A is above B": anything but A, the comparison and B in that order says something else.
    if (side.at < first || side.at > second || number && (number.at < first || number.at > second)) return this.strange('UNREAD', given);
    if (!number) return make(side.comparison, '0');
    const value = this.amount(metric, number.n, number, given), strict = size ? size.comparison === 'GT' : inclusive;
    return make(below ? strict ? 'LT' : 'LTE' : strict ? 'GT' : 'GTE', value && below ? `-${value}` : value);
  }
  peg(words: readonly Word[], given: readonly Word[]): DraftNode | null {
    const assets = of(words, 'ASSET'), asset = assets[0]?.symbol.toUpperCase(), numbers = numbersOf(words).filter(w => !(w.n.value === '1' && w.n.unit === 'USD')), cmps = of(words, 'CMP'), cmp = cmps[0], stable = asset === 'USDC' || asset === 'USDT';
    if (assets.length !== 1 || !stable) return assets.length ? this.strange('NOREAD', given) : this.need('SUBJECT', given, [this.quote(given)]);
    if (cmps.length > 1 || numbers.length > 1 || has(words, 'RANGE', 'SPAN')) return this.strange('UNREAD', given);
    // "Falls 1% from its peg" names a side. What FloFi compares is how far the price is from $1, whichever side it is on.
    const moved = of(words, 'MOVE')[0];
    if (moved) return this.need('PEG_SIDE', given, [this.quote(given)], [{ label: translate(this.language, 'Both ways'), request: rewritten(this.text, [[moved.at, moved.end, this.language === 'PT' ? 'ficar' : 'moves']]) }]);
    if (!numbers[0]) { this.need('PERCENT', given, [this.quote(given), this.quote(given), '']); return this.predicate('PEG_DEVIATION', { asset }, { comparison: 'GTE', value: '' }); }
    return this.predicate('PEG_DEVIATION', { asset }, { comparison: cmp?.comparison ?? 'GTE', value: this.amount('PEG_DEVIATION', numbers[0].n, numbers[0], given) });
  }

  // ── Yield markets ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  rate(metric: 'APY' | 'APY_BASE' | 'APY_REWARD', words: readonly Word[], given: readonly Word[]): DraftNode | null {
    // "Higher than on Arbitrum" compares two rates without any number; "1 point above ..." with one.
    const number = numbersOf(words).find(w => w.n.unit === 'POINTS' || w.n.unit === 'PERCENT'), side = of(words, 'CMP').find(w => number ? w.at > number.at : !has(words, 'NUM', 'RANGE')), move = of(words, 'MOVE')[0], cmp = of(words, 'CMP')[0];
    const cut = has(words, 'DIFF') ? of(words, 'AND')[0]?.at : side?.at;
    const names = (w: Word): boolean => w.k === 'PROTOCOL' || w.k === 'ASSET' || w.k === 'NETWORK' || w.k === 'BEST' || w.k === 'MARKET', two = cut !== undefined && (has(words, 'DIFF') || words.some(w => w.at > cut && names(w)));
    // "3% is below the Aave USDC APY" has one side and a level: it is not a difference.
    const single = two && !has(words, 'DIFF') && !words.some(w => w.at < cut && names(w));
    if (single && !number) return this.strange('UNREAD', given);
    if (two && !single) {
      if (metric !== 'APY') return this.strange('UNREAD', given);
      const parts = words.filter(w => names(w) || w.k === 'PICK'), left = parts.filter(w => w.at < cut), after = parts.filter(w => w.at > cut);
      // Said once, it is the same on both sides ("the USDC APY on Aave on Base and on Arbitrum").
      const fill = (own: readonly Word[], other: readonly Word[]) => has(own, 'MARKET') ? own : [...own, ...(['ASSET', 'PROTOCOL', 'NETWORK'] as const).flatMap(k => has(own, k) || has(own, 'BEST') && k === 'PROTOCOL' ? [] : of(other, k))];
      return this.difference('APY_DIFFERENCE', words, given, [this.marketOf(fill(left, after), given), this.marketOf(fill(after, left), given)], [spanOf(left)[0], spanOf(after)[0]]);
    }
    // How much a rate moved, and over what time, is not a value any source gives.
    if (has(words, 'SPAN') || move && !move.to && (!cmp || cmp.size) && number || number?.n.unit === 'POINTS') return this.need('LEVEL', given, [this.quote(given), this.example(metric)]);
    return this.level(metric, this.marketOf(words, given), words.filter(w => w.k !== 'AND'), given);
  }
  tvl(words: readonly Word[], given: readonly Word[]): DraftNode | null {
    const pct = numbersOf(words).filter(w => w.n.unit === 'PERCENT'), move = of(words, 'MOVE')[0], cmp = of(words, 'CMP')[0], spans = of(words, 'SPAN');
    const market = has(words, 'BEST') ? this.strange('UNREAD', of(words, 'BEST')) : this.marketOf(words, given);
    const subject = market && 'kind' in market && market.kind === 'MARKET' ? market : null;
    if (!pct.length || !move || cmp && !cmp.size) { if (spans.length) this.strange('UNREAD', spans); return this.level('TVL', subject, words.filter(w => w.k !== 'SPAN'), given); }
    if (pct.length > 1 || of(words, 'CMP').length > 1 || cmp && (cmp.comparison === 'LT' || cmp.comparison === 'LTE') || has(words, 'FROM', 'RANGE') || spans.length > 1) return this.strange('UNREAD', given);
    const days = spans[0]?.minutes ? spans[0].minutes / 1_440 : null, whole = days !== null && Number.isInteger(days) ? String(days) : '', value = this.amount('TVL_CHANGE', pct[0]!.n, pct[0]!, given), strict = cmp?.comparison === 'GT';
    if (!whole) this.need('DAYS', given, [this.quote(given)]);
    return this.predicate('TVL_CHANGE', subject, { comparison: move.down ? strict ? 'LT' : 'LTE' : strict ? 'GT' : 'GTE', value: value && move.down ? `-${value}` : value, days: whole });
  }
  /** One market by protocol, network and asset, as exactly one id of the yield service; or the highest rate FloFi can use for one asset. */
  marketOf(words: readonly Word[], given: readonly Word[]): YieldSubject | null {
    const chosen = of(words, 'MARKET')[0], exact = chosen && marketOfId(chosen.id, this.ctx);
    if (exact) return exact;
    const assets = of(words, 'ASSET'), protocols = of(words, 'PROTOCOL'), networks = of(words, 'NETWORK');
    // "USDC on Solana" may be written "Solana USDC": the network's name beside the asset is the network.
    const place = !networks.length && assets.length === 2 ? assets.find(w => w.network !== null) : undefined, asset = assets.find(w => w !== place), network = networks[0]?.network ?? place?.network ?? (protocols[0] && SOLANA_ONLY.has(protocols[0].name) ? 'solana' : null);
    if (assets.length > (place ? 2 : 1) || protocols.length > 1 || has(words, 'ADDRESS')) return this.strange('UNREAD', [...assets.slice(1), ...protocols.slice(1), ...of(words, 'ADDRESS')]);
    if (has(words, 'BEST')) {
      if (protocols.length) return this.strange('UNREAD', protocols);
      if (!asset || !searchableAsset(asset.symbol)) return this.need('ASSET', given, [this.quote(given)]);
      return { kind: 'BEST_EXECUTABLE', asset: asset.symbol, networks: networks.length ? [...new Set(networks.map(w => w.network))] : network ? [network] : [], except: null };
    }
    if (networks.length > 1) return this.strange('UNREAD', networks.slice(1));
    if (!asset) this.need('ASSET', given, [this.quote(given)]);
    if (!protocols.length) this.need('PROTOCOL', given, [this.quote(given)]);
    if (!network) this.need('NETWORK', given, [this.quote(given)]);
    if (!asset || !protocols.length || !network) return null;
    return this.settled(marketFor({ asset: asset.symbol, protocol: protocols[0]!.name, network, said: this.quote(protocols) }, this.ctx), given, market => ` [market:${market.id}]`);
  }
  ask(read: { readonly network: string; readonly search: string }) { if (!this.markets.some(item => item.network === read.network && item.search === read.search)) this.markets.push(read); }

  // ── The owner's own wallet: read in their browser, never by a model ─────────────────────────────────────────────────────────────────
  holding(words: readonly Word[], given: readonly Word[]): DraftSubject | null {
    const assets = of(words, 'ASSET'), place = assets.length === 2 && !has(words, 'NETWORK') ? assets.find(w => w.network !== null) : undefined, asset = assets.find(w => w !== place), network = of(words, 'NETWORK')[0]?.network ?? place?.network ?? null;
    if (!asset || assets.length > (place ? 2 : 1) || of(words, 'NETWORK').length > 1 || has(words, 'ADDRESS')) return asset ? this.strange('UNREAD', given) : this.need('ASSET', given, [this.quote(given)]);
    return this.settled(holdingFor({ asset: asset.symbol, network, address: of(words, 'TOKEN')[0]?.address ?? null }, this.ctx), given,
      (subject, code) => code === 'HOLDING' ? ` [asset:${subject.address}]` : ` on ${networkIdentity(subject.network)?.name ?? subject.network}`);
  }
  balance(words: readonly Word[], given: readonly Word[]): DraftNode | null {
    const number = numbersOf(words)[0], range = of(words, 'RANGE')[0], unit = number?.n.unit ?? range?.a.unit ?? null, metric: Metric = unit === 'USD' || has(words, 'WORTH') && unit !== 'ASSET' ? 'BALANCE_USD' : 'BALANCE';
    // "20% less than it is now": FloFi keeps no earlier value of a wallet to measure from, and never asks a model for one. The level is the person's to say.
    if (unit === 'PERCENT') return this.need('LEVEL', given, [this.quote(given), this.example('BALANCE_USD')]);
    // "I have more than 100 USDC": the number names what it counts.
    const counted = number?.n.unit === 'ASSET' && number.n.symbol && !has(words, 'ASSET') ? [...words, { k: 'ASSET', symbol: number.n.symbol, network: null, placed: false, at: number.at, end: number.end } as Word] : words;
    const subject = this.holding(counted, given), symbol = of(counted, 'ASSET')[0]?.symbol ?? null;
    return this.level(metric, subject, words.filter(w => w.k !== 'CURRENT'), given, symbol);
  }
  share(words: readonly Word[], given: readonly Word[]): DraftNode | null {
    const plain = words.filter(w => w.k !== 'CURRENT' && w.k !== 'WORTH'), networks = of(words, 'NETWORK'), assets = of(words, 'ASSET');
    if (!assets.length && networks.length === 1) return this.level('NETWORK_ALLOCATION', { network: networks[0]!.network }, plain, given);
    // "Solana is more than half of my portfolio": the coin, or everything on that network?
    if (assets.length === 1 && assets[0]!.network && !networks.length) { this.need('ASSET', given, [this.quote(given)]); return this.level('ASSET_ALLOCATION', null, plain, given); }
    return this.level('ASSET_ALLOCATION', this.holding(words, given), plain, given);
  }
  position(metric: Metric, words: readonly Word[], given: readonly Word[]): DraftNode | null {
    const protocols = of(words, 'PROTOCOL'), networks = of(words, 'NETWORK'), assets = of(words, 'ASSET').map(w => w.symbol.toLowerCase()), plain = words.filter(w => w.k !== 'CURRENT' && w.k !== 'WORTH');
    if (protocols.length > 1 || networks.length > 1 || has(words, 'ADDRESS', 'MARKET')) return this.strange('UNREAD', given);
    const found = positionFor(metric, { protocol: protocols[0]?.name ?? null, network: networks[0]?.network ?? null, assets, mark: of(words, 'PICK').at(-1)?.mark ?? null }, this.ctx);
    return this.level(metric, this.settled(found, given, subject => ` [pick:${positionMark(subject)}]`), plain, given);
  }
}

const TURNED = { LT: 'GT', LTE: 'GTE', GT: 'LT', GTE: 'LTE' } as const satisfies Record<Comparison, Comparison>;
// ── Helpers of the reader ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Edit = readonly [at: number, end: number, text: string];
/** The message with some places rewritten; the person's own words everywhere else. */
function rewritten(text: string, edits: readonly Edit[]): string {
  return [...edits].map((edit, i) => ({ edit, i })).sort((a, b) => b.edit[0] - a.edit[0] || b.i - a.i).reduce((out, { edit: [at, end, insert] }) => `${out.slice(0, at)}${insert}${out.slice(end)}`, text);
}
const spanOf = (words: readonly Word[]): readonly [number, number] => words.length ? [Math.min(...words.map(w => w.at)), Math.max(...words.map(w => w.end))] : [0, 0];
/** Neighbouring words together, so "on Mars" is named once. */
function runs(words: readonly Word[]): Word[][] {
  const out: Word[][] = [];
  for (const w of words) { const last = out.at(-1)?.at(-1); if (last && w.at - last.end <= 2) out.at(-1)!.push(w); else out.push([w]); }
  return out;
}
function trimmed(words: readonly Word[]): readonly Word[] {
  let from = 0, to = words.length;
  while (from < to && ['COMMA', 'STOP', 'IF', 'AND', 'OR', 'THEN'].includes(words[from]!.k)) from++;
  while (to > from && ['COMMA', 'STOP', 'IF', 'AND', 'OR', 'ANDOR', 'NOR', 'THEN'].includes(words[to - 1]!.k)) to--;
  return words.slice(from, to);
}
function closing(words: readonly Word[], open: number): number {
  let depth = 0;
  for (let i = open; i < words.length; i++) { if (words[i]!.k === 'OPEN') depth++; if (words[i]!.k === 'CLOSE' && --depth === 0) return i; }
  return -1;
}
const depths = (words: readonly Word[]): number[] => { let depth = 0; return words.map(w => { if (w.k === 'CLOSE') depth--; const at = depth; if (w.k === 'OPEN') depth++; return at; }); };
const nearest = (words: readonly Word[], k: Word['k']): Word | null => { const at = atDepth(words, k); return at === -1 ? null : words[at]!; };
const atDepth = (words: readonly Word[], k: Word['k']): number => { const depth = depths(words); return words.findIndex((w, i) => w.k === k && depth[i] === 0); };
/** Whether two times never meet: no day or no hour of one is in the other. */
function neverMeet(one: readonly K<'WHEN'>[], other: readonly K<'WHEN'>[]): boolean {
  const [a, b] = [one, other].map(words => words.length === 1 && words[0]!.items.length === 1 && !words[0]!.items[0]!.not && !words[0]!.items[0]!.open ? words[0]!.items[0]! : null);
  if (!a || !b) return false;
  const late = (hours: TimeItem['hours']) => hours !== null && hours.from < hours.to;
  return Boolean(a.days && b.days && !a.days.some(day => b.days!.includes(day)) && late(a.hours ?? { from: '00:00', to: '24:00' }) && late(b.hours ?? { from: '00:00', to: '24:00' })) || Boolean(a.hours && b.hours && late(a.hours) && late(b.hours) && (a.hours.to <= b.hours.from || b.hours.to <= a.hours.from));
}
const isScope = (w: Word) => SCOPE.has(w.k);
const percents = (words: readonly Word[]) => words.some(w => w.k === 'NUM' && (w.n.unit === 'PERCENT' || w.n.unit === 'POINTS') || w.k === 'RANGE' && w.a.unit === 'PERCENT');
const yields = (words: readonly Word[]) => of(words, 'METRIC').some(w => w.metric === 'APY' || w.metric === 'APY_BASE' || w.metric === 'APY_REWARD' || w.metric === 'TVL');
const references = (words: readonly Word[]): K<'NUM'>[] => words.flatMap((w, i) => w.k === 'NUM' && words[i - 1]?.k === 'FROM' ? [w] : []);
const numbersOf = (words: readonly Word[]): K<'NUM'>[] => { const from = references(words); return of(words, 'NUM').filter(w => !from.includes(w)); };
/** Only says what is compared: the comparison is in the next part ("ETH or BTC falls below ..."). */
const namesOnly = (words: readonly Word[]) => words.some(w => SUBJECT.has(w.k)) && !words.some(w => w.k === 'NUM' || w.k === 'RANGE' || w.k === 'CMP' || w.k === 'MOVE' || w.k === 'REACH' || w.k === 'NOREAD' || w.k === 'OPEN' || w.k === 'PEG');
/** The time said at the very end of a part. */
function trailing(words: readonly Word[]): readonly Word[] {
  let from = words.length;
  while (from > 0 && isScope(words[from - 1]!) && words[from - 1]!.k !== 'NOT' && words[from - 1]!.k !== 'STAY') from--;
  const late = words.slice(from);
  return has(late, 'HOLD', 'WHEN') ? late : [];
}
const before = (words: readonly Word[], part: readonly Word[]) => words.filter(w => w.at < part[0]!.at);
const after = (words: readonly Word[], part: readonly Word[]) => words.filter(w => w.at >= part.at(-1)!.end);
const segmentsOf = (words: readonly Word[], cuts: readonly number[]): (readonly Word[])[] => { const edges = [-1, ...cuts, Infinity]; return edges.slice(0, -1).map((from, i) => words.filter(w => w.at >= from && w.at < edges[i + 1]!)); };
/** One part of a list, and what joins it to the one before. */
type Part = { readonly part: readonly Word[]; readonly joint: Joint | null };
type Joint = { /** Where the words that join two parts are. */ readonly from: number; readonly to: number; readonly words: readonly Word[]; readonly next: Word; readonly op: 'AND' | 'OR' | 'ANDOR' | 'LIST' | 'UNSTATED'; /** Set apart by a comma, a new "if" or a new sentence. */ readonly strong: boolean };
/** Where the parts of a list meet. The "and" of "the difference between A and B" joins two sides of one comparison. */
function joints(words: readonly Word[]): Joint[] {
  const depth = depths(words), found: Joint[] = [];
  let difference = false, best = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (w.k === 'DIFF') difference = true;
    if (w.k === 'BEST') best = true; else if (w.k === 'NUM' || w.k === 'IF') best = false;
    if (depth[i] !== 0) continue;
    if (difference && w.k === 'AND') { difference = false; continue; }
    // "The best USDC rate on Base and Arbitrum": the highest over both networks, one comparison.
    if ((w.k === 'AND' || w.k === 'OR' || w.k === 'COMMA') && best && words[i - 1]?.k === 'NETWORK' && words[i + 1]?.k === 'NETWORK') continue;
    // "Notify me when A if B" and "A. If B": two conditions, and nothing says how they go together.
    const again = w.k === 'IF' && i > 0 && compared(words.slice(0, i)) && compared(words.slice(i + 1));
    // "On weekdays if A or B": days said before the "if" are about all that follows it.
    const ahead = w.k === 'IF' && has(words.slice(0, i), 'WHEN') && words.slice(0, i).every(isScope);
    if (!JOINS.has(w.k) && !again && !ahead) continue;
    let to = i;
    while (to < words.length && (JOINS.has(words[to]!.k) || ['IF', 'THEN'].includes(words[to]!.k))) to++;
    if (!words[to]) break;
    const run = words.slice(i, to), said = new Set(run.filter(item => item.k === 'AND' || item.k === 'OR' || item.k === 'ANDOR').map(item => item.k)), nor = run.some(item => item.k === 'NOR');
    const op = nor ? 'AND' : said.size > 1 || said.has('ANDOR') ? 'ANDOR' : said.size ? [...said][0] as 'AND' | 'OR' : w.k === 'IF' && words[i - 1]?.k === 'ONLY' ? 'AND' : run.some(item => item.k === 'STOP') || again ? 'UNSTATED' : 'LIST';
    found.push({ from: i, to, words: run, next: words[to]!, op, strong: run.some(item => item.k === 'COMMA' || item.k === 'STOP' || item.k === 'IF') });
    i = to - 1;
  }
  return found;
}
const compared = (words: readonly Word[]) => has(words, 'NUM', 'RANGE', 'NOREAD', 'PEG', 'CMP', 'MOVE', 'REACH');
/** "Neither A nor B is above ...", "não está acima de X nem abaixo de Y": each part is denied. */
function denials(words: readonly Word[]): Word[] {
  const out: Word[] = [];
  words.forEach((w, i) => {
    // "Nem A nem B": the first one opens the list.
    if (w.k === 'NOR' && !out.some(item => item.k === 'NUM' || item.k === 'ASSET' || item.k === 'METRIC' || item.k === 'ADDRESS')) out.push({ ...w, k: 'NOT' } as Word);
    else if (w.k === 'NOR') out.push({ ...w, k: 'AND' } as Word, { ...w, k: 'NOT' } as Word);
    else if (w.k === 'NEITHER') out.push({ ...w, k: 'NOT' } as Word);
    else if (!(w.k === 'NOT' && words[i - 1]?.k === 'NOR')) out.push(w);
  });
  return out;
}
// ── The trade beside a condition ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const STABLES: ReadonlySet<string> = new Set(['USDC', 'USDT', 'USDG', 'DEVUSDC']);
/** Words a purchase or a sale is said with, that change nothing of it. */
const TRADE_FILLER = /^(?:with|using|use|spend(?:ing)?|pay(?:ing)?|via|into|worth|order|trade|market|swap|out|em|com|usando|use|gast(?:e|ar|ando)|pag(?:ue|ar|ando)|ordem|troca|em troca|no valor)$/;
/** "10 USDC every week", "up to 5 times": said in an answer, it is a limit or a rhythm and never a filler. */
const LIMITS = /^(?:every|each|per|weekly|daily|monthly|hourly|once|twice|thrice|times?|max(?:imum)?|min(?:imum)?|up|only|until|then|after|later|again|repeat\w*|recurring|weeks?|months?|days?|half|about|around|roughly|approximately|cada|tod[ao]s?|semanal\w*|mensal\w*|diari\w*|vez(?:es)?|maximo|minimo|ate|semanas?|mes(?:es)?|depois|metade|cerca|uns|aproximadamente|recorrente\w*|repet\w*)$/;
/** What of a trade's own words nothing takes: a second amount, asset or network, how often, a protocol, a limit FloFi does not know. `answer`: a reply to FloFi's question, where only a limit matters. */
function tradeOdd(region: readonly Word[], said: (w: Word) => string, answer = false): Word[] {
  const amounts = of(region, 'NUM'), paid = amounts[0]?.n.unit === 'ASSET' ? amounts[0].n.symbol : null, assets = of(region, 'ASSET').filter(w => !STABLES.has(w.symbol.toUpperCase()) && w.symbol.toUpperCase() !== paid);
  // A sale names what it sells beside its amount; a purchase, what it buys. A protocol's name may be its token ("buy UNI").
  const others = paid && !STABLES.has(paid) ? assets : assets.filter(w => w.symbol.toUpperCase() !== assets[0]!.symbol.toUpperCase()), traded = assets.length > 0 || paid !== null && !STABLES.has(paid), bitcoin = has(region, 'ASSET') && of(region, 'ASSET').some(w => w.symbol.toUpperCase() === 'BTC') || paid === 'BTC';
  const token = traded ? undefined : of(region, 'PROTOCOL').find(w => w.token !== null), network = region.find(w => w.k === 'NETWORK' || w.k === 'ELSEWHERE');
  return region.filter((w, i) => {
    switch (w.k) {
      case 'UNREAD': return answer ? LIMITS.test(foldText(said(w))) : !TRADE_FILLER.test(foldText(said(w)));
      case 'NUM': return w !== amounts[0];
      case 'ASSET': return others.includes(w);
      // A network automations do not reach is the trade's own to refuse; a second one is another trade.
      case 'NETWORK': return w !== network && !(network?.k === 'NETWORK' && network.network === w.network);
      case 'ELSEWHERE': return w !== network && said(w) !== said(network!);
      case 'PROTOCOL': return w !== token;
      case 'ADDRESS': return traded && !bitcoin;
      // "At most 10 USDC" is the amount of a purchase that never spends more.
      case 'CMP': return !(w.comparison === 'LTE' && region[i + 1]?.k === 'NUM');
      case 'METRIC': return !/^(?:wallet|carteira)/.test(foldText(said(w)));
      case 'WHEN': return w.items.some(item => item.repeats);
      case 'MOVE': case 'REACH': case 'NOREAD': case 'TODAY': case 'SPAN': case 'EVERY': case 'PEG': case 'HOLD': case 'STAY': case 'NOT': case 'OR': case 'ANDOR': case 'SHARE': case 'POSITION': case 'RANGE': return true;
      default: return false;
    }
  });
}
/** The slippage limits written beside a trade, in basis points; null for one that is not a limit FloFi can write. */
const slippageOf = (words: readonly Word[]): readonly (number | null)[] => of(words, 'SLIPPAGE').map(w => { const bps = Number(percentToBps(w.percent) ?? NaN); return Number.isInteger(bps) && bps >= 1 && bps <= 5_000 ? bps : null; });
/** The one slippage limit a text states, or null. */
export const statedSlippage = (text: string, language: Language): number | null => { const limits = text ? slippageOf(wordsOf(text, language).words) : []; return limits.length === 1 ? limits[0]! : null; };
type Regions = { readonly condition: readonly Word[]; readonly trades: readonly (readonly Word[])[]; readonly alert: boolean; readonly refused: boolean; readonly odd: readonly Word[]; /** Two conditions, each with a result of its own. */ readonly several: boolean;
  readonly steps: number; readonly slippageBps: number | null; readonly caps: readonly Word[] };
/**
 * "Monitor my Aave position and tell me if my health factor falls": what is watched is not compared, so the words after "if" never give it their number. It only says where the rest is, for what the
 * condition does not say itself. Null: the two are read together, as in "watch ETH and tell me when it falls".
 */
function watchedOnly(lead: readonly Word[], next: readonly Word[]): readonly Word[] | null {
  const named = trimmed(lead), several = named.some(w => JOINS.has(w.k)), left = (...kinds: readonly ('ASSET' | 'PROTOCOL' | 'NETWORK')[]): readonly Word[] => kinds.flatMap(k => has(next, k) ? [] : of(named, k));
  if (!namesOnly(named) || has(lead, 'IF', 'UNLESS', 'OR', 'NOR', 'ANDOR') || has(next, 'PRON')) return null;
  const rest = !next.some(w => SUBJECT.has(w.k) && w.k !== 'PRICE' && w.k !== 'WORTH') ? named : yields(next) ? left('ASSET', 'PROTOCOL', 'NETWORK') : of(next, 'METRIC').some(w => subjectKind(w.metric) === 'POSITION') ? left('PROTOCOL', 'NETWORK') : [];
  return several && rest.length ? null : rest;
}
/** The message apart: what happens (an alert, a trade) and what has to be true. */
function regions(words: readonly Word[], said: (w: Word) => string): Regions {
  const condition: Word[] = [], trades: (readonly Word[])[] = [], odd: Word[] = [], caps: Word[] = [], spread: Word[] = [], results: { readonly trade: boolean; readonly after: number }[] = [];
  let alert = false, refused = false, watched: readonly Word[] = [];
  /** An outcome was stated since the last condition: an "and" after it does not join two conditions by itself. */
  let apart = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    // Said of the trade wherever it stands in the message; without a trade there is nothing it limits.
    if (w.k === 'CAP' || w.k === 'SLIPPAGE') { (!has(words, 'ACTION') ? odd : w.k === 'CAP' ? caps : spread).push(w); continue; }
    if (w.k === 'ALERT') {
      const lead = alert && words[i + 1]?.k === 'IF' ? watchedOnly(condition, clause(words, i + 1)) : null;
      if (lead) { condition.length = 0; watched = lead; }
      alert = true;
      if (words[i - 1]?.k === 'NOT') { refused = true; condition.pop(); }
      // "... and notify me if B": asked twice, so the "and" joins two alerts and not two conditions. The sign FloFi writes for a person's own answer does join them.
      const joined = condition.at(-1);
      if (joined?.k === 'AND' && !joined.sign && words[i + 1]?.k === 'IF' && compared(condition)) condition[condition.length - 1] = { k: 'STOP', at: joined.at, end: joined.end };
      apart = compared(condition); results.push({ trade: false, after: condition.length }); continue;
    }
    // "Buy ETH if it falls below $3,000 with 10 USDC": the amount of the trade, said at the end.
    const paid = has(words, 'ACTION') && (w.k === 'UNREAD' && TRADE_FILLER.test(foldText(said(w))) && spends(words[i + 1]) || spends(w) && (i === 0 || words[i - 1]!.k === 'STOP') && !compared(clause(words, i).slice(1)));
    if (w.k === 'ACTION' || paid) {
      let to = i + (paid && !spends(w) ? 2 : 1);
      while ((!paid || spends(w)) && to < words.length && !['IF', 'UNLESS', 'ALERT', 'STOP'].includes(words[to]!.k) && !(['COMMA', 'AND', 'OR'].includes(words[to]!.k) && ends(words, to))) to++;
      const region = words.slice(i, to), scope = of(region, 'WHEN').filter(item => !item.items.some(time => time.repeats));
      // "Do not buy ...": what the person does not want is never prepared.
      if (words[i - 1]?.k === 'NOT') { refused = true; condition.pop(); }
      trades.push(region);
      // Days said after the trade are still about when the condition counts. Anything else that compares is not part of a trade.
      if (scope.length) condition.push({ k: 'COMMA', at: scope[0]!.at, end: scope[0]!.at }, { k: 'ONLY', at: scope[0]!.at, end: scope[0]!.at }, ...scope);
      if (!paid) { apart = compared(condition); results.push({ trade: true, after: condition.length }); }
      i = to - 1; continue;
    }
    // "Notify me once if ...", "by email when ...", "today if ...": said of the alert, not a condition of its own.
    if ((w.k === 'NOREAD' || w.k === 'UNREAD' || w.k === 'TODAY') && words[i + 1]?.k === 'IF' && !condition.some(item => !QUIET.has(item.k))) { odd.push(w); continue; }
    // "If A, notify me, and if B ...": two rules, or one with both? "Or" says it; "and" does not.
    if (w.k === 'AND' && apart && words[i + 1]?.k === 'IF' && !w.sign) { condition.push({ k: 'STOP', at: w.at, end: w.end }); continue; }
    if (!JOINS.has(w.k) && w.k !== 'IF') apart = false;
    condition.push(w);
    if (w.k === 'IF' && watched.length) { condition.push(...watched.map(item => ({ ...item, at: w.end, end: w.end }))); watched = []; }
  }
  // Results with nothing compared between them are one result; two with a condition each are two automations, whichever comes first.
  const edges = [0, ...results.map(result => result.after), condition.length], stated = edges.slice(1).map((edge, i) => compared(condition.slice(edges[i], edge))), units = results.filter((_, i) => i === 0 || stated[i]).length;
  // One step of a trade is a purchase, a sale, a swap or anything else that moves funds: a second one is another, even of the same kind, unless it only says the first again.
  const steps = trades.filter(region => region[0]!.k === 'ACTION' && of(region, 'ACTION').some(w => w.trade !== 'PREPARE')), kind = (region: readonly Word[]) => of(region, 'ACTION').find(w => w.trade !== 'PREPARE')!.trade;
  const distinct = steps.filter((region, i) => i === 0 || kind(region) !== kind(steps[0]!) || has(region, 'NUM', 'ASSET', 'PROTOCOL', 'NETWORK', 'ADDRESS'));
  spread.push(...of(trades.flat(), 'SLIPPAGE'));
  const limits = slippageOf(spread);
  // Two steps are refused whole, so what each of them says is not looked for.
  if (distinct.length < 2) odd.push(...tradeOdd(trades.flat(), said), ...limits.length > 1 || limits[0] === null ? spread : []);
  caps.push(...of(trades.flat(), 'CAP'));
  return { condition, trades, alert, refused, odd, caps, several: units > 1 && stated.filter(Boolean).length > 1 && results.some(result => result.trade), steps: distinct.length, slippageBps: limits.length === 1 ? limits[0]! : null };
}
/** An amount of an asset ("10 USDC"), which is what a trade spends. */
const spends = (w: Word | undefined): boolean => w?.k === 'NUM' && w.n.unit === 'ASSET';
/** The words from one up to the next connective, comma or "if". */
const clause = (words: readonly Word[], at: number): readonly Word[] => { const end = words.findIndex((w, i) => i > at && (JOINS.has(w.k) || w.k === 'IF' || w.k === 'UNLESS')); return words.slice(at, end === -1 ? undefined : end); };
/** Whether the trade ends at this comma or connective: what follows is a condition, a time or another result. */
function ends(words: readonly Word[], at: number): boolean {
  const next = words.slice(at).find(w => !['COMMA', 'AND', 'OR', 'THEN'].includes(w.k));
  return Boolean(next && (['IF', 'UNLESS', 'ALERT', 'ACTION', 'ONLY', 'HOLD', 'NOT'].includes(next.k) || next.k === 'WHEN' && !next.items.some(item => item.repeats)));
}
/** Whether a message only answers FloFi's question about the trade ("10 USDC", "on Base", "use 10 USDC please"), and the words of it nothing takes ("every week"). Null when it says anything of a condition. */
export function tradeAnswer(text: string, language: Language): { readonly odd: readonly string[]; readonly caps: readonly string[] } | null {
  const words = timed(conditionWords(text, language)), limits = slippageOf(words), said = (w: Word) => text.slice(w.at, w.end);
  if (words.some(w => ['CMP', 'MOVE', 'REACH', 'RANGE', 'PEG', 'NOREAD', 'TODAY', 'SPAN', 'HOLD', 'WHEN', 'DIFF', 'IF', 'UNLESS', 'NOT', 'NOR', 'NEITHER', 'SHARE', 'BEST', 'ALERT', 'MARKET', 'PICK', 'TOKEN'].includes(w.k) || w.k === 'NUM' && !(w.n.unit === 'ASSET' || w.n.unit === null))) return null;
  // "... and send it to my wallet", "... then sell it": a step after the trade, which no automation prepares.
  const more = words.filter((w, i) => w.k === 'ACTION' && (w.trade === 'OTHER' || i > 1 && ['AND', 'THEN', 'OR'].includes(words[i - 1]!.k)));
  return { odd: runs([...tradeOdd(words, said, true), ...more, ...limits.length > 1 || limits[0] === null ? of(words, 'SLIPPAGE') : []].sort((a, b) => a.at - b.at)).map(run => { const [at, end] = spanOf(run); return text.slice(at, end).trim(); }), caps: of(words, 'CAP').map(said) };
}

/** Ids in reading order (g, c, n, s and w), so the same words always give the same expression. */
export function numbered(root: DraftNode): DraftNode {
  const count: Record<string, number> = {}, next = (prefix: string) => `${prefix}${count[prefix] = (count[prefix] ?? 0) + 1}`;
  const walk = (node: DraftNode): DraftNode => node.op === 'IS' ? { ...node, id: next('c') } : node.op === 'DURING' ? { ...node, id: next('w') } : node.op === 'NOT' ? { ...node, id: next('n'), node: walk(node.node) }
    : node.op === 'SUSTAINED' ? { ...node, id: next('s'), node: walk(node.node) } : { ...node, id: next('g'), nodes: node.nodes.map(walk) };
  return walk(root);
}
/** The message without what the person said to leave out, in the same places. */
const without = (words: readonly Word[], skip: ConditionContext['skip']) => skip?.length ? words.filter(w => !skip.some(([at, end]) => w.at >= at && w.end <= end)) : words;

/** The typed words of a message, for a change to a condition already shown (`condition-edit.ts`). */
export const conditionWords = (text: string, language: Language): readonly Word[] => denials(wordsOf(text, language).words);
/** Reads a whole message. What it returns is complete only when `needs`, `odd`, `choose` and `lookup` are empty and `root` is not null. */
export function readCondition(request: string, ctx: ConditionContext): ConditionReading {
  const { words: read, language } = wordsOf(request, ctx.language), all = denials(without(read, ctx.skip)), every = of(all, 'EVERY'), zones = of(all, 'ZONE'), { condition, trades, alert, refused, odd, several, steps, slippageBps, caps } = regions(timed(all.filter(w => w.k !== 'EVERY' && w.k !== 'ZONE')), w => request.slice(w.at, w.end));
  const reader = new Reader(request, ctx, language);
  reader.usd = all.some(w => w.k === 'NUM' && w.n.unit === 'USD' || w.k === 'RANGE' && w.a.unit === 'USD');
  for (const run of runs(odd)) reader.strange(run.some(w => w.k === 'NOREAD' || w.k === 'TODAY') ? 'NOREAD' : 'UNREAD', run);
  if (every.length > 1 || every[0]?.minutes === null) reader.strange('UNREAD', every);
  if (zones.length > 1) reader.strange('UNREAD', zones.slice(1));
  // An asset named only to be watched ("watch ETH") states no condition: without a comparison nothing is read.
  const root = condition.some(w => PREDICATE.has(w.k) || w.k === 'NOREAD' || w.k === 'TODAY' || w.k === 'PEG') ? reader.tree(condition) : null;
  if (several) { reader.needs.length = 0; reader.need('ONE_RESULT', all); }
  const sides = new Set(trades.flatMap(region => of(region, 'ACTION').map(w => w.trade))), side = sides.has('BUY') ? 'BUY' as const : sides.has('SELL') ? 'SELL' as const : null, other = sides.has('OTHER');
  const lookup = reader.markets.length || reader.tokens.length || reader.portfolio ? { ...NOTHING, markets: reader.markets, tokens: reader.tokens, portfolio: reader.portfolio } : null;
  return { request, language, root: root && numbered(root), needs: reader.needs, odd: reader.odd, lookup, every: every[0]?.minutes ?? null, zone: zones[0] ? zones[0].zone ?? ctx.timezone : null, alert, refused, choose: reader.choose, clauses: reader.clauses,
    trade: trades.length ? { side, other, steps, slippageBps, caps: caps.map(w => request.slice(w.at, w.end)), text: trades.map(region => { const [at, end] = spanOf(region); return request.slice(at, end); }).join('\n') } : null };
}

// ── A reading as a proposal or a question ────────────────────────────────────────────────────────────────────────────────────────────────
export const DEFAULT_CHECK_MINUTES = 15;
/** A time shorter than the usual interval is checked more often; nothing else changes the interval but the person. */
export function intervalOf(reading: Pick<ConditionReading, 'every' | 'root'>): number {
  const holds = (node: DraftNode): number[] => node.op === 'SUSTAINED' ? [Number(node.minutes), ...holds(node.node)] : node.op === 'NOT' ? holds(node.node) : node.op === 'AND' || node.op === 'OR' ? node.nodes.flatMap(holds) : [];
  return reading.every ?? (reading.root && holds(reading.root).some(minutes => minutes < DEFAULT_CHECK_MINUTES) ? 5 : DEFAULT_CHECK_MINUTES);
}
export type ReadyCondition = { readonly expression: Expression; readonly timezone: string };
/** The expression of a reading that left nothing open, or what the editor's own check still finds in it. */
export function readyCondition(reading: ConditionReading, ctx: ConditionContext, namespace?: string): { readonly ok: true; readonly value: ReadyCondition } | { readonly ok: false; readonly message: string | null } {
  if (!reading.root || reading.needs.length || reading.odd.length || reading.choose.length || reading.lookup) return { ok: false, message: null };
  const timezone = reading.zone ?? ctx.timezone, check = checkDraft(reading.root, intervalOf(reading), timezone, ctx.now, namespace);
  return check.ok ? { ok: true, value: { expression: check.expression, timezone } } : { ok: false, message: [...check.issues.values()][0]?.text ?? check.message };
}
/** The whole sentence of a complete condition, as every other surface writes it. */
export const conditionSentence = (expression: Expression, language: Language, timezone: string): string => `${language === 'PT' ? 'Se' : 'If'} ${expressionText(expression, language, timezone)}.`;

const NEED_TEXT: Readonly<Record<NeedCode, string>> = Object.freeze({
  VALUE: 'the number for “{0}”', READING: 'which number {0} is', USD: 'whether {0} is in US dollars', CURRENCY: 'the amount in US dollars in place of {0}',
  PERCENT: 'the percentage for “{1}”', POINTS: 'whether {0} means percentage points', UNITS: 'whether {0} counts {2} or US dollars', MISMATCH: 'a number in the right unit for “{1}”, not {0}',
  DIRECTION: 'whether “{0}” means above or below that value', CONFLICT: 'the direction of “{0}”, which says two opposite things', REFERENCE: 'the US dollar price that “{0}” is measured from',
  STAYED: 'whether “{0}” means the whole time, or as soon as it stops', PEG_SIDE: 'whether “{0}” counts both ways: FloFi watches the distance from $1, up or down', LEVEL: 'the level in “{0}”, for example “{1}”', EACH: 'each comparison whole, for example “ETH below $3,000 and BTC below $90,000”', ONE_RESULT: 'one result at a time: one alert, or one trade',
  DAYS: 'over how many days “{0}” is measured', SUBJECT: 'what “{0}” is about: an asset, a market, or something in your wallet', METRIC: 'whether “{0}” is about the APY or the TVL', NETWORK: 'the network of “{0}”',
  PROTOCOL: 'the protocol of “{0}”, for example Aave', ASSET: 'the asset of “{0}”', TOKEN: 'the address and the network of {0}', DECIMALS: 'another token, because FloFi could not read {0} on its network',
  MARKET: 'which {0} market of {1} on {2} you mean', MARKET_NONE: 'another market, because FloFi finds no {0} market of {1} on {2}', MARKET_HERE: 'another market, because this chat only has Aave, Kamino Lend and Jupiter Lend. For {0} of {1} on {2}, use the Automations page', MARKETS_UNREAD: 'this again in a moment, because FloFi could not read the markets of {2} now',
  POSITION: 'which of your positions “{0}” is about', POSITION_PART: 'whether “{0}” is about this position, because FloFi could not read all of your positions now', POSITION_NONE: 'another position, because FloFi finds none in your connected wallets for “{0}”', HOLDING: 'which token “{0}” is: it is in no official list. Check the address', HOLDING_PART: 'the network of “{0}”, because FloFi could not read your balances on {1} now', HOLDING_NONE: 'another asset, because FloFi finds no {0} in your connected wallets', WALLET: 'a connected wallet, because “{0}” is about what you hold',
  WALLET_UNREAD: 'this again in a moment, because FloFi could not read your whole wallet now', CONNECTIVE: 'whether all of these must be true (and), or any one of them is enough (or)', GROUPING: 'which parts go together', SCOPE: 'what “{0}” applies to',
  HOURS: 'whether “{0}” is a time of day or a price', TIMES: 'whether either of the times in “{0}” is enough', SIDE: 'which of the two in “{0}” has to be higher. Write it as “A is 1% above B”, or say “in either direction”', HOLD: 'a whole number of minutes, hours or days for “{0}”' });
const LEAVE_OUT = 'Go on without that';
export type ConditionQuestion = { readonly text: string; readonly options: readonly string[]; /** What each option means as a new request. */ readonly choices: readonly Choice[]; /** What to leave out when the person says so. */ readonly drop: readonly (readonly [number, number])[] };
/** One question that says what FloFi understood and names everything that is missing. Null when nothing is. */
export function conditionQuestion(reading: ConditionReading, ctx: ConditionContext): ConditionQuestion | null {
  const { language } = ctx, t = (text: string, ...params: string[]) => translate(language, text, ...params), quote = (at: number, end: number) => { const text = reading.request.slice(at, end).replace(/\[(?:market|pick|asset):[^\]]*\]/g, '').replace(/\s+/g, ' ').trim(); return text.length > MAX_QUOTE ? `${text.slice(0, MAX_QUOTE)}…` : text; };
  if (!reading.needs.length && !reading.odd.length) return null;
  const lines: string[] = [], understood = reading.root ? draftSentence(reading.root, intervalOf(reading), language, reading.zone ?? ctx.timezone).text : null;
  const unavailable = reading.odd.filter(item => item.kind === 'NOREAD').map(item => `“${quote(...item.said)}”`), unread = reading.odd.filter(item => item.kind === 'UNREAD').map(item => item.said);
  // The words themselves say more than the whole sentence around them.
  const unknown = unread.filter(([at, end]) => !unread.some(([from, to]) => from >= at && to <= end && to - from < end - at)).map(said => `“${quote(...said)}”`);
  const needs = reading.needs.filter((item, i, all) => all.findIndex(other => other.code === item.code && other.at === item.at && other.end === item.end) === i), chosen = needs.find(item => item.choices?.length);
  // Nothing but open places is nothing understood; neither is what is left when a word that turns the rest round ("none of") was not.
  if (understood && !reading.odd.some(item => item.fixed) && /\d/.test(understood)) lines.push(t('FloFi understood: {0}.', understood));
  if (unavailable.length) lines.push(t('FloFi cannot check {0}.', unavailable.join(', ')));
  if (unavailable.length && !understood && !needs.length) lines.push(t('It watches prices, yield markets, your balances and positions, and times.'));
  if (unknown.length) lines.push(t('FloFi did not understand {0}. Say that part in other words.', unknown.join(', ')));
  if (needs.length) lines.push(t(needs.length === 1 ? 'FloFi still needs one thing:' : 'FloFi still needs:'), ...needs.map(item => `• ${t(NEED_TEXT[item.code], ...item.params.length ? item.params : [quote(item.at, item.end)])}.`));
  // The one thing asked most: a price without a currency. One press answers it for every number.
  const dollars = needs.length && needs.every(item => item.code === 'USD') ? units(reading.request, needs) : null;
  const choices = chosen?.choices ?? (dollars ? [{ label: t('In US dollars'), request: dollars.request }] : []), named = chosen && chosen.code !== 'CONNECTIVE' && !['NETWORK', 'READING', 'HOLDING_PART', 'HOURS', 'TIMES', 'STAYED', 'PEG_SIDE'].includes(chosen.code), options = named ? choices.map((_, i) => String(i + 1)) : choices.map(choice => choice.label);
  if (named) lines.push(...choices.map((choice, i) => `${i + 1}. ${choice.label}`));
  const drop = !needs.length && reading.root && !reading.odd.some(item => item.fixed) ? reading.odd.map(item => [item.at, item.end] as const) : [];
  return { text: lines.join('\n'), options: drop.length ? [t(LEAVE_OUT)] : options, choices: choices.map((choice, i) => ({ label: options[i]!, request: choice.request })), drop };
}
const LEAVES_OUT = /^(?:ok(?:ay)?|yes|sim|pode|certo|then|entao|so|just|only)?[,\s]*(?:go on|continue|proceed|carry on|do it|segu?[ae]r?|continu[ae]r?|pode seguir|faca|faz|deixa|so isso|just that)?[,\s]*(?:without|sem|leave|tir[ae]|remov[ea]|drop|ignor[ea])\s*(?:it|that|this|them|isso|ele|ela|essa parte|that part|out)?(?:\s+out)?\s*$/;
/** The person's answer, put where it was missing, or null when it is not one. The request stays in their words. */
export function answeredRequest(asked: Pick<ConditionQuestion, 'choices' | 'drop'> & { readonly request: string; readonly needs: readonly Need[] }, answer: string, ctx: ConditionContext): { readonly request: string; readonly drop?: true } | null {
  const said = answer.trim().replace(/[.!]+$/, ''), folded = said.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (asked.drop.length && (said === translate(ctx.language, LEAVE_OUT) || said === LEAVE_OUT || LEAVES_OUT.test(folded))) return { request: asked.request, drop: true };
  const order = ['first|primeir[oa]|1|um|one', 'second|segund[oa]|2|dois|two', 'third|terceir[oa]|3|tres|three', 'fourth|quart[oa]|4', 'fifth|quint[oa]|5', 'sixth|sext[oa]|6'].findIndex(words => new RegExp(`^(?:the |a |o |option |opcao |number |numero )?(?:${words})(?: one| opcao)?$`).test(folded));
  const picked = asked.choices.find(choice => choice.label.toLowerCase() === said.toLowerCase()) ?? (order >= 0 ? asked.choices[order] : undefined);
  if (picked) return { request: picked.request };
  // "Yes" to the one thing FloFi offers.
  if (asked.choices.length === 1 && !asked.needs.some(item => item.code === 'USD') && /^(?:yes|sim|yeah|yep|isso|correct|right|exato|ok(?:ay)?|esse|essa|that one|this one)$/.test(folded)) return { request: asked.choices[0]!.request };
  const words = denials(wordsOf(said, ctx.language).words).filter(w => !QUIET.has(w.k) && w.k !== 'AND'), needs = asked.needs;
  const alike = needs.length > 0 && needs.every(item => item.code === needs[0]!.code);
  if (!words.length && alike && /^(?:yes|sim|yeah|yep|isso|correct|right|exato|dollars?|dolar(?:es)?|em dolar(?:es)?|in dollars|usd|percent|por cento)$/.test(folded)) return units(asked.request, needs);
  // "Dollars", "all of them", "any one": the words that settle one open point.
  if (needs.some(item => item.code === 'CONNECTIVE') && asked.choices.length === 2) {
    if (/^(?:and|all|all of them|both|e|todas?|todos|ambas|ambos|as duas|os dois|tudo)$/.test(folded)) return { request: asked.choices[0]!.request };
    if (/^(?:or|any|either|any one|any of them|either one|ou|qualquer um|qualquer uma|uma delas|um deles)$/.test(folded)) return { request: asked.choices[1]!.request };
  }
  if (alike && /^(?:yes|sim|yeah|isso|dollars?|dolar(?:es)?|em dolar(?:es)?|in (?:us )?dollars|(?:us )?dollars|usd|us\$|\$|%|percent|por cento|(?:percentage )?points|pontos(?: percentuais)?)$/.test(folded)) return units(asked.request, needs, folded);
  if (!words.length || words.some(w => w.k === 'UNREAD' || w.k === 'NOREAD' || w.k === 'ALERT' || w.k === 'ACTION')) return null;
  const pt = wordsOf(asked.request, ctx.language).language === 'PT', edits: Edit[] = [], open = [...needs];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!, raw = said.slice(w.at, w.end), takes = (code: NeedCode) => w.k === 'NUM' || w.k === 'RANGE' ? ['VALUE', 'USD', 'CURRENCY', 'PERCENT', 'POINTS', 'UNITS', 'MISMATCH', 'REFERENCE', 'READING'].includes(code) : w.k === 'CMP' ? code === 'DIRECTION' || code === 'CONFLICT' || code === 'SIDE' : w.k === 'NETWORK' ? code === 'NETWORK' || code === 'HOLDING_PART' || code === 'TOKEN' : w.k === 'PROTOCOL' ? code === 'PROTOCOL'
      : w.k === 'ASSET' ? code === 'ASSET' || code === 'SUBJECT' : w.k === 'ADDRESS' ? code === 'TOKEN' || code === 'DECIMALS' : w.k === 'METRIC' ? code === 'METRIC' || code === 'SUBJECT' : w.k === 'SPAN' || w.k === 'HOLD' ? code === 'DAYS' || code === 'HOLD' : w.k === 'EITHERWAY' ? code === 'SIDE' : false;
    // "Above $3,000" answers the direction and the number of one comparison.
    if (w.k === 'CMP' && words[i + 1]?.k === 'NUM' && !open.some(item => takes(item.code)) && open.some(item => item.code === 'VALUE')) continue;
    if (w.k === 'FROM') continue;
    const fitting = open.filter(item => takes(item.code)), same = words.filter(other => other.k === w.k).length;
    // One value for two open places does not say which.
    if (!fitting.length || fitting.length > 1 && same < new Set(fitting.map(item => item.at)).size) return null;
    const item = fitting[0]!, inPlace = ['USD', 'CURRENCY', 'POINTS', 'UNITS', 'MISMATCH', 'READING'].includes(item.code) || item.code === 'PERCENT' && item.end - item.at < 12 && /^\W*\d/.test(asked.request.slice(item.at, item.end)) || item.code === 'HOLD' || item.code === 'DECIMALS';
    // "Falls 5% to $3,000" answered with "$3,150": the price it is measured from takes the place of the words that could be read in two ways.
    if (item.replace) { edits.push([item.at, item.end, ` ${pt ? 'a partir de' : 'from'} ${raw.replace(/^(?:from|a partir de|de)\s+/i, '')}`]); open.splice(open.indexOf(item), 1); continue; }
    edits.push(inPlace ? [item.at, item.end, raw] : [item.end, item.end, ` ${item.code === 'REFERENCE' ? pt ? 'a partir de ' : 'from ' : item.code === 'NETWORK' || item.code === 'HOLDING_PART' || item.code === 'PROTOCOL' || item.code === 'TOKEN' && w.k === 'NETWORK' ? pt ? 'na ' : 'on ' : ''}${raw.replace(/^(?:on|in|na|no|em)\s+/i, '')}`]);
    // A token is its address and its network: the same question takes both.
    if (item.code !== 'TOKEN' || !words.slice(i + 1).some(other => other.k === 'NETWORK' || other.k === 'ADDRESS')) open.splice(open.indexOf(item), 1);
  }
  return edits.length ? { request: rewritten(asked.request, edits) } : null;
}
/** "Yes, dollars": each number keeps its place and gets the unit that was asked about. */
function units(request: string, needs: readonly Need[], said = ''): { readonly request: string } | null {
  const percent = /%|percent|cento/.test(said), points = /point|ponto/.test(said), dollars = /dol|usd|\$/.test(said), plain = !percent && !points && !dollars;
  const edits = needs.map((need): Edit | null => {
    const number = request.slice(need.at, need.end);
    if (need.code === 'USD' && (plain || dollars) || need.code === 'UNITS' && dollars) return [need.at, need.end, `$${number}`];
    if (need.code === 'POINTS' && (plain || points)) return [need.at, need.end, `${number.replace(/\s*(?:%|percent|por cento)$/i, '')} pp`];
    return need.code === 'PERCENT' && (plain || percent) && /\d/.test(number) && need.end - need.at < 12 ? [need.at, need.end, `${number}%`] : null;
  });
  return edits.every(edit => edit !== null) ? { request: rewritten(request, edits) } : null;
}
/** Whether a kind of subject is one of the owner's wallet: chosen from their snapshot, never put in a link or a text a model may read. */
export const walletSubject = (metric: Metric): boolean => ['HOLDING', 'POSITION'].includes(subjectKind(metric));
