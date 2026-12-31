// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-004: Market Intelligence in the V2 chat, deterministically (as BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 does for lending rates):
 *
 *  - Words: a market question FloFi answers itself — trending or new mainnet pools, a pool search, pools that meet the filters the person wrote
 *    (liquidity, volume, market cap, FDV, price change, pool age, an order), research on one token, a side-by-side comparison — or a follow-up
 *    about the tokens FloFi listed ("research the 2nd", "compare 1 and 3", "only those with liquidity above 100k"). A model never reads these.
 *  - Identity: a token is its chain and exact contract or mint. A symbol or a name is never resolved to a mint: FloFi lists the tokens CoinGecko matches and the
 *    person picks one, by its position or its mint. The listed mints stay in the conversation (`MarketContext`) for the follow-ups.
 *  - Reads FloFi makes on request (`CopilotMarketRead`): the surface calls the server's Market Discovery (CG-002) and Token Intelligence (CG-003)
 *    through `app/market-intelligence-action.ts` and answers the same message again with what it read. Nothing is estimated or filled in.
 *  - Answers: CoinGecko's figures, pool-level and token-level kept apart, with source, retrieval time, coverage and what was not available. Names,
 *    symbols and labels come from CoinGecko and are shown as data only (bidirectional and invisible characters removed); a model reads them only as
 *    sanitized data of FloFi's market memory (BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001, `market-agent-context.ts`), never as instructions.
 *    No ranking, score, safety verdict or recommendation; a request to trade is not read here (the person's financial routing is unchanged).
 *
 * Pure: no network, wallet, clock or model. Copy is English with its Portuguese in `i18n/pt-market-intelligence-chat.ts` (`translate`).
 */
import { SOLANA_MAINNET_CHAIN as SOLANA } from '@defi-workflow-engine/action-registry';
import { translate } from '../i18n/translate';
import { activeCriteria, discoveryCriteria, discoverySort, type DiscoveryCriteria, type DiscoveryCoverage, type DiscoveryCounts, type DiscoveryMode,
  type DiscoveryResult, type DiscoverySort, type DiscoverySortField } from './market-discovery';
import { nativeCoinOf, copilotNetworksMentioned, networkIdentity, networkOfCopilot } from './network-registry';
import { resolveAssetReference } from './asset-catalogs';
import { onchainNetwork, onchainTokenIdentity, type OnchainPool, type OnchainToken, type OnchainWindow } from './onchain-market';
import { marketProviderNames, marketProviders, type MarketProvider } from './market-provider';
import { sectionProvider, type ResearchSection, type TokenResearch } from './token-intelligence';
import type { PortfolioContext, PortfolioFact } from './portfolio-intelligence-chat';
import { visualFence, visualLabel, type Visual, type VisualAsset, type VisualFormat } from './copilot-visuals';
import type { MintProgram } from './market-token-program';

type Language = 'EN' | 'PT';

// ---------------------------------------------------------------------------------------------------------------- contracts
/**
 * A token by its exact mint, with the name and symbol CoinGecko stated for that mint (display only). CG-005: and the decimals CoinGecko stated
 * (absent or null when not stated); a workflow step may carry them as `mint@decimals`, which Simulate verifies on chain.
 */
export type MarketTokenRef = { readonly chain?: string; readonly address: string; readonly symbol: string | null; readonly name: string | null; readonly decimals?: number | null;
  /** BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001 (P05): a Solana mint's token program as FloFi read it on chain; absent when not read (never inferred). */
  readonly program?: MintProgram | null };
export type MarketDiscoveryAsk = { readonly chain?: string; readonly chains?: readonly string[]; readonly stocks?: true; readonly mode: DiscoveryMode; readonly query?: string; readonly criteria?: DiscoveryCriteria; readonly sort?: DiscoverySort };
/**
 * The reads one message may make. One answers a market message; an automation that names its token by name or symbol needs two: the search, then the
 * current price of the exact token found. FloFi never asks for the same read twice.
 */
export const MARKET_READS_PER_TURN = 2;
/**
 * A read FloFi asks the surface to make (read-only) before it answers the same message again. CG-006: `PORTFOLIO`, the connected Solana wallet's
 * Portfolio Intelligence over a period of `days` (`domain/portfolio-intelligence-chat.ts`).
 */
export type CopilotMarketRead =
  /** `catalogs`: an automation names one of the tokens found, so the surface also loads the official swap catalogs of their networks. */
  | { readonly kind: 'DISCOVER'; readonly ask: MarketDiscoveryAsk; readonly catalogs?: true }
  | { readonly kind: 'RESEARCH'; readonly chains?: readonly string[]; readonly days?: number; readonly addresses: readonly string[] }
  | { readonly kind: 'PORTFOLIO'; readonly scope?: import('./portfolio-intelligence').PortfolioScope; readonly owner: string; readonly days: number };
/**
 * The tokens FloFi listed last (what ordinals refer to), the discovery that listed them, and the token(s) it researched or compared last. CG-006:
 * `portfolio` when the list is the holdings of a portfolio answer (for that owner only).
 */
export type MarketContext = { readonly list: readonly MarketTokenRef[]; readonly ask: MarketDiscoveryAsk | null; readonly focus: readonly MarketTokenRef[];
  readonly portfolio?: PortfolioContext | null };
export type MarketPoolRow = {
  readonly token: MarketTokenRef; readonly pool: { readonly address: string; readonly name: string | null; readonly dex: string | null };
  readonly liquidityUsd: number | null; readonly volume24hUsd: number | null; readonly priceChange24h: number | null;
  readonly fdvUsd: number | null; readonly marketCapUsd: number | null; readonly ageHours: number | null;
};
/** What the chat shows of a discovery: one row per distinct token (its first pool in the result order), coverage and freshness. */
export type MarketDiscoveryView = {
  readonly mode: DiscoveryMode; readonly outcome: 'OK' | 'EMPTY'; readonly rows: readonly MarketPoolRow[];
  readonly coverage: DiscoveryCoverage; readonly counts: DiscoveryCounts; readonly retrievedAt: string; readonly stale: boolean; readonly degraded: boolean;
  /** Who produced the pools, when it was not CoinGecko alone. */ readonly providers?: readonly MarketProvider[];
};
/** What the chat shows of a research: CG-003's research without candles, trade lists and the holders past the first. */
export type MarketResearchView = { readonly kind: 'OK' | 'PARTIAL'; readonly research: TokenResearch;
  /** P05: the researched Solana mint's token program as FloFi read it on chain; absent when not read. */
  readonly program?: MintProgram | null };
export type CopilotMarketFacts = {
  readonly discoveries?: readonly { readonly key: string; readonly view?: MarketDiscoveryView; readonly unavailable?: string }[];
  readonly research?: readonly { readonly chain?: string; readonly address: string; readonly view?: MarketResearchView; readonly native?: import('./market-asset').MarketAsset; readonly unavailable?: string }[];
  /** CG-006: portfolio reads of this message, each for one owner and period. */
  readonly portfolio?: readonly PortfolioFact[];
};
export const MARKET_ROWS = 10;
export const MAX_COMPARED = 4;
export const marketAskKey = (ask: MarketDiscoveryAsk): string => JSON.stringify(ask);

// ---------------------------------------------------------------------------------------------------------------- views (server side)
const QUOTES = new Set(['So11111111111111111111111111111111111111112', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
const refOf = (token: OnchainToken): MarketTokenRef => ({ ...token.chain !== SOLANA ? { chain: token.chain } : {}, address: token.address, symbol: token.symbol, name: token.name, decimals: token.decimals });
/** The quote assets of a network: SOL, USDC and USDT on Solana; on an EVM network its catalog's WETH, USDC, USDT, USDG and DAI (pinned ones always). */
export function quotesOf(chain: string): ReadonlySet<string> {
  if (chain === SOLANA) return QUOTES;
  return new Set(['WETH', 'USDC', 'USDT', 'USDG', 'DAI'].flatMap(symbol => {
    const found = resolveAssetReference(chain, symbol);
    return found.kind === 'FOUND' && found.asset.address ? [found.asset.address.toLowerCase()] : [];
  }));
}
/** The token a pool row is about: its base token, unless that is one of the network's quote assets and the quote is not. */
function subject(pool: OnchainPool, quotes: ReadonlySet<string>): OnchainToken | null {
  const { baseToken: base, quoteToken: quote } = pool;
  if (base && quotes.has(base.address) && quote && !quotes.has(quote.address)) return quote;
  return base ?? quote;
}
export function discoveryView(result: DiscoveryResult, outcome: 'OK' | 'EMPTY', stocks: ReadonlySet<string> | null = null): MarketDiscoveryView {
  const seen = new Set<string>(), rows: MarketPoolRow[] = [], quotes = quotesOf(result.chain);
  for (const pool of result.pools) {
    const token = stocks ? [pool.baseToken, pool.quoteToken].find(asset => asset && stocks.has(asset.address)) : subject(pool, quotes);
    if (!token || token.chain !== result.chain || seen.has(token.address) || rows.length >= MARKET_ROWS) continue;
    seen.add(token.address);
    rows.push({ token: refOf(token), pool: { address: pool.address, name: pool.name, dex: pool.dex?.name ?? pool.dex?.id ?? null }, liquidityUsd: pool.liquidityUsd,
      volume24hUsd: pool.volumeUsd.h24, priceChange24h: pool.priceChangePercentage.h24, fdvUsd: pool.fdvUsd, marketCapUsd: pool.marketCapUsd, ageHours: pool.ageHours });
  }
  return { mode: result.mode, outcome, rows, coverage: stocks ? { ...result.coverage, comprehensive: false, kind: 'LOCAL_SAMPLE' } : result.coverage, counts: result.counts, retrievedAt: result.retrievedAt, stale: result.stale, degraded: result.degraded, ...result.providers ? { providers: result.providers } : {} };
}
/**
 * Why a token's price, name or decimals could not be read (`MARKET_DATA_<reason>`), or null when CoinGecko answered for them: "not stated" and "not
 * found" are said only of an answer, never of a read that failed while another part of the same research answered.
 */
export function unreadIdentity(research: Pick<TokenResearch, 'sections'>): string | null {
  const failed = research.sections.find(section => (section.section === 'market' || section.section === 'metadata') && section.outcome === 'UNAVAILABLE');
  return !failed ? null : /^[A-Z][A-Z0-9_]{0,60}$/.test(failed.reason ?? '') ? `MARKET_DATA_${failed.reason}` : 'MARKET_DATA_UNAVAILABLE';
}
/** The research without what the chat never shows (candles, the trade list, holders past the first), so the answer stays small. */
export function researchView(kind: 'OK' | 'PARTIAL', research: TokenResearch): MarketResearchView {
  return { kind, research: { ...research,
    pools: research.pools && { ...research.pools, pools: research.pools.pools.slice(0, 5), dexDistribution: research.pools.dexDistribution.slice(0, 5) },
    holders: research.holders && { ...research.holders, top: research.holders.top && { ...research.holders.top, holders: research.holders.top.holders.slice(0, 1) } },
    history: research.history && { ...research.history, candles: [] }, trades: research.trades && { ...research.trades, trades: [] } } };
}

// ---------------------------------------------------------------------------------------------------------------- words
const word = (source: string) => new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${source})(?![\p{L}\p{N}])`, 'iu');
const SUBJECTS = String.raw`(?:solana\s+)?(?:tokens?|coins?|memecoins?|meme\s*coins?|pools?|pairs?|pares|moedas?|criptos?|cryptos?|criptomoedas?)`;
const SUBJECT = word(SUBJECTS);
const TRENDING = word(String.raw`trending|em\s+alta|em\s+tend[êe]ncia|bombando|hot\s+${SUBJECTS}|${SUBJECTS}\s+(?:mais\s+negociad[oa]s|populares)`);
// "New" only next to what is new ("new pools", "tokens novos", "pools created in the last 24 hours"): "I got new tokens" is not a market question.
const NEW = word(String.raw`(?:new(?:est)?|newly\s+(?:created|launched|listed)|recently\s+(?:created|launched|listed)|just\s+launched|latest)\s+${SUBJECTS}|${SUBJECTS}\s+(?:nov[oa]s?|rec[ée]m[\s-]+(?:criad|lan[çc]ad)[oa]s?|(?:created|launched|listed)\s+(?:recently|today|in\s+the\s+(?:last|past))|criad[oa]s\s+(?:hoje|recentemente|n[ao]s?\s+[úu]ltim[oa]s))|nov[oa]s\s+${SUBJECTS}|lan[çc]amentos\s+(?:na|da)\s+solana`);
const SEARCH = word(String.raw`search(?:\s+for)?|find|look\s+(?:for|up)|busc(?:a|ar)|busque|procur(?:a|ar|e)|encontr(?:a|ar|e)|pesquis(?:a|ar|e)\s+(?:por\s+)?(?:pools|tokens|pares)`);
// Research words. A name alone is looked up only after a strong one ("research WOJAK"); "tell me about X" may be a concept question.
const STRONG = word(String.raw`research|analy[sz]e|analysis|deep\s*dive|look\s+into|investigate|pesquis(?:a|ar|e)|analis(?:a|ar|e)|an[áa]lise|investig(?:a|ar|ue)`);
// CG-009: a price question is research only about a token of this conversation ("the price of the second token", "quanto vale esse token?"):
// "the price of gas on Base", "o preço do Ethereum" and "quanto custa essa transação?" keep their routing.
const PRICE_ASK = word(String.raw`price\s+of|pre[çc]o\s+d(?:[oae]s?|ess[ea]|est[ea]|el[ea])|quanto\s+(?:custa|vale|est[áa])`);
const IT_NAMED = word(String.raw`it|this\s+(?:one|token|coin)|that\s+(?:one|token|coin)|ele|ela|dele|dela|ess[ea]\s+(?:token|moeda)|est[ea]\s+(?:token|moeda)`);
const IT_LAST = /(?<![\p{L}\p{N}])(?:esse|este|essa|esta)\s*[?.!]*\s*$/iu;
const CONDITION_WORD = word(String.raw`when|once|if|quando|se|caso|notify|alert\w*|avis\w*|notifi\w*`);
const RESEARCH = word(String.raw`${STRONG.source}|tell\s+me\s+(?:more\s+)?about|more\s+about|details?\s+(?:on|about|of|for)|info(?:rmation)?\s+(?:on|about)|detalhes\s+(?:d[oae]|sobre)|fal(?:a|e)\s+(?:mais\s+)?(?:d[oae]|sobre)|me\s+conte\s+sobre|mais\s+sobre`);
const COMPARE = word(String.raw`compare|comparison|versus|vs\.?|compar(?:a|ar|e)|compara[çc][ãa]o`);
// A request to act on funds stays with FloFi's financial routing (unchanged): never read as market research here.
const EXECUTION = word(String.raw`swap|buy|sell|trade|bridge|send|transfer|supply|borrow|lend|stake|deposit|withdraw|repay|ape(?:\s+into)?|compr(?:a|ar|e)|vend(?:a|er|e)|troc(?:a|ar|que)|envi(?:a|ar|e)|transfer(?:ir|e)|deposit(?:a|ar|e)|sac(?:a|ar|ar)|aplic(?:a|ar|que)|invist(?:a|o)|investir|empr[ée]st\w*`);
export const UNSUPPORTED_MARKET_NETWORK = word(String.raw`optimism|polygon|bsc|bnb\s+chain|avalanche|sui|tron|zksync|linea|scroll|bitcoin\s+network|sepolia|devnet|testnet`);
/**
 * Portuguese idioms that contain the word "base" without naming Base ("com base no volume", "em base diária") are blanked
 * (same length, so positions keep their meaning) before a market reading looks for networks.
 */
export const withoutNetworkIdioms = (text: string): string => text.replace(/(?<![\p{L}])(?:com\s+base\s+(?:em|no|na|nos|nas)|em\s+base\s+(?:di[áa]ria|semanal|mensal|anual|regular))(?![\p{L}])/giu,
  match => ' '.repeat(match.length));
/** The registry networks a market message names (`copilotNetworksMentioned`, without those idioms). */
export const marketNetworksMentioned = (text: string) => copilotNetworksMentioned(withoutNetworkIdioms(text));
const chainsIn = (text: string) => marketNetworksMentioned(text).map(id => networkOfCopilot(id).chain);
const chainOf = (token: { readonly chain?: string }) => token.chain ?? SOLANA;
const chainName = (chain?: string) => networkIdentity(chain ?? SOLANA)?.name ?? chain ?? 'Solana';
export const sameToken = (a: { chain?: string; address: string }, b: { chain?: string; address: string }) =>
  a.address === b.address && chainOf(a) === chainOf(b);
export function discoveryAsks(ask: MarketDiscoveryAsk): MarketDiscoveryAsk[] {
  const { chains, ...single } = ask;
  return chains ? chains.map(chain => ({ ...single, chain })) : [single];
}
const STOCKS = /\b(?:tokeni[sz]ed stocks?|stock tokens?|stocks?)\b|a[çc][õo]es tokenizadas/i;
// Providing or removing liquidity is a request to act on funds ("add liquidity between 150 and 200 ..."), never a screen of pools.
const PROVISION = word(String.raw`(?:add|provide|open|remove|close|put|increase|decrease|adicion\w*|forne[çc]\w*|remov\w*|retir\w*|coloc\w*|abr(?:a|ir)|fech(?:e|ar)|aument\w*|reduz\w*)\s+(?:\S+\s+)?(?:liquidity|liquidez|position|posi[çc][ãa]o|lp)`);
// What a person looks for in their own activity or in routing, never a token's name.
const HISTORY = word(String.raw`history|transactions?|transfers?|swaps|activity|routes?|hist[óo]rico|transa[çc](?:[ãa]o|[õo]es)|transfer[êe]ncias?|atividade|rotas?`);
const REFINE = word(String.raw`only|just|filter|those|these|só|somente|apenas|filtr(?:a|ar|e)|desses|destes|dessas|destas|deles|delas`);
const THEM = word(String.raw`them|these|those|all\s+of\s+them|the\s+list|eles|elas|esses|essas|estes|estas|todos|todas|a\s+lista`);
const IT = word(String.raw`it|this\s+(?:one|token)|that\s+(?:one|token)|ele|ela|esse\s+token|este\s+token|esse|este|essa|esta`);
// A Solana address as a whole word: never the tail of an EVM address ("0x2222…") or of a longer string.
const MINT = /(?<![A-Za-z0-9])(?:0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})(?![A-Za-z0-9])/g;
// Asking to see something: "show", "list", "find", "what are", "quais", "mostre", a question mark. "I received new tokens" is not a question.
const ASKING = word(String.raw`show|list|find|give\s+me|get\s+me|what(?:'s|\s+are|\s+is)?|which|any|top|looking\s+for|me\s+(?:mostr[ae]|d[êe]|passe?|traga|lista)|mostr(?:a|e|ar)|list(?:a|e|ar)|quais|quero|ver|veja|traga|busc\w*|procur\w*|tem\s+algu\w*|h[áa]\s+algu\w*|existe\w*|on\s+solana|na\s+solana|da\s+solana`);

export const ORDINAL_WORDS: readonly (readonly [string, number])[] = [['first|1st|primeir[oa]', 0], ['second|2nd|segund[oa]', 1], ['third|3rd|terceir[oa]', 2],
  ['fourth|4th|quart[oa]', 3], ['fifth|5th|quint[oa]', 4], ['sixth|6th|sext[oa]', 5], ['seventh|7th|s[ée]tim[oa]', 6], ['eighth|8th|oitav[oa]', 7],
  ['ninth|9th|non[oa]', 8], ['tenth|10th|d[ée]cim[oa]', 9]];
const LAST = word(String.raw`last|[úu]ltim[oa]`);
const TOP_N = /(?<![\p{L}\p{N}])(?:top|first|primeir[oa]s|(?:os|as)\s+(?:\d{1,2})\s+primeir[oa]s)\s*(\d{1,2})?(?![\p{L}\p{N}])/iu;
/** Positions the words name in a list (0-based), in the order written; "top 3" / "os 3 primeiros" is the first three. */
function positions(text: string, length: number): number[] {
  const out: number[] = [];
  const top = TOP_N.exec(text), count = top ? Number(top[1] ?? /(\d{1,2})/.exec(top[0])?.[1] ?? NaN) : NaN;
  if (top && Number.isInteger(count) && count >= 1) return Array.from({ length: Math.min(count, length) }, (_, index) => index);
  const found: { at: number; index: number }[] = [];
  for (const [pattern, index] of ORDINAL_WORDS) for (const match of text.matchAll(new RegExp(word(pattern).source, 'giu'))) found.push({ at: match.index, index });
  for (const match of text.matchAll(/(?:#|n[ºo°.]\s*|number\s+|n[úu]mero\s+|item\s+|token\s+)(\d{1,2})(?![\p{N}])/giu)) found.push({ at: match.index, index: Number(match[1]) - 1 });
  const last = LAST.exec(text);
  if (last && length) found.push({ at: last.index, index: length - 1 });
  // "compare 1 and 3" / "compare 1, 2 e 4": bare positions, only alongside a comparison word.
  if (!found.length && COMPARE.test(text)) for (const match of text.matchAll(/(?<![\p{L}\p{N}.,$])(\d{1,2})(?![\p{L}\p{N}%]|[.,]\d)/gu)) found.push({ at: match.index, index: Number(match[1]) - 1 });
  for (const item of found.sort((a, b) => a.at - b.at)) if (item.index >= 0 && !out.includes(item.index)) out.push(item.index);
  return out;
}
export const mintsIn = (text: string): string[] => [...new Set([...text.matchAll(MINT)].map(match => match[0].startsWith('0x') ? match[0].toLowerCase() : match[0]))];

// Amounts as people write them: "$100k", "100 mil", "1,5 mi", "2.5M", "1,000,000", "20%".
const AMOUNT = String.raw`(?:us\$|\$)?\s*(\d+(?:[.,]\d+)*)\s*(k|m|b|mil|mi|milh(?:ão|ao|ões|oes)|bi|bilh(?:ão|ao|ões|oes)|thousand|million|billion|%)?(?![\p{L}])`;
const SCALE: Readonly<Record<string, number>> = { k: 1e3, mil: 1e3, thousand: 1e3, m: 1e6, mi: 1e6, million: 1e6, b: 1e9, bi: 1e9, billion: 1e9 };
function amount(digits: string, unit: string | undefined): number | null {
  const plain = digits.replace(/[.,](?=\d{3}(?:[.,]|$))/g, '').replace(',', '.');
  const value = Number(plain), key = (unit ?? '').toLowerCase();
  const scale = SCALE[key] ?? (/^milh/.test(key) ? 1e6 : /^bilh/.test(key) ? 1e9 : 1);
  return Number.isFinite(value) ? value * scale : null;
}
const MIN = String.raw`above|over|more\s+than|greater\s+than|higher\s+than|at\s+least|min(?:imum)?(?:\s+of)?|>=?|acima\s+de|mais\s+de|maior(?:es)?\s+(?:que|do\s+que)|pelo\s+menos|no\s+m[íi]nimo|m[íi]nim[oa]\s+de|superior(?:es)?\s+a`;
const MAX = String.raw`below|under|less\s+than|lower\s+than|at\s+most|max(?:imum)?(?:\s+of)?|<=?|abaixo\s+de|menos\s+de|menor(?:es)?\s+(?:que|do\s+que)|no\s+m[áa]ximo|at[ée]|m[áa]xim[oa]\s+de|inferior(?:es)?\s+a`;
type Metric = 'liquidityUsd' | 'volumeUsd' | 'marketCapUsd' | 'fdvUsd' | 'priceChangePercentage';
const METRICS: readonly (readonly [Metric, string])[] = [['liquidityUsd', String.raw`liquidity|liquidez|reserves?|tvl`],
  ['volumeUsd', String.raw`(?:(?:5m|1h|6h|24h)\s+)?volume(?:\s+(?:5m|1h|6h|24h))?(?:\s+(?:de|in|em)\s+24h)?`],
  ['marketCapUsd', String.raw`market\s*cap(?:italization)?|mcap|mkt\s*cap|capitaliza[çc][ãa]o(?:\s+de\s+mercado)?|valor\s+de\s+mercado`], ['fdvUsd', String.raw`fdv`],
  ['priceChangePercentage', String.raw`(?:(?:5m|1h|6h|24h)\s+)?(?:price\s+change|change|varia[çc][ãa]o(?:\s+de\s+pre[çc]o)?)(?:\s+(?:5m|1h|6h|24h))?`]];
const WINDOWS: Readonly<Record<string, OnchainWindow>> = { '5m': 'm5', '1h': 'h1', '6h': 'h6', '24h': 'h24' };
const windowIn = (text: string): OnchainWindow | undefined => WINDOWS[/\b(5m|1h|6h|24h)\b/i.exec(text)?.[1]?.toLowerCase() ?? ''];
/** The criteria the person wrote (range per metric, pool age, direction of a price change); empty when none. */
export function marketCriteriaWritten(text: string): DiscoveryCriteria {
  const out: Record<string, { min?: number; max?: number; window?: OnchainWindow }> = {};
  const set = (metric: string, side: 'min' | 'max', value: number, window?: OnchainWindow) => {
    out[metric] = { ...out[metric], [side]: value, ...window && (metric === 'volumeUsd' || metric === 'priceChangePercentage') && window !== 'h24' ? { window } : {} };
  };
  for (const [metric, names] of METRICS) {
    const between = new RegExp(String.raw`(${names})\s+(?:(?:is|of|de|entre|between)\s+)?(?:between|entre)\s+${AMOUNT}\s+(?:and|e)\s+${AMOUNT}`, 'iu').exec(text);
    if (between) {
      const low = amount(between[2]!, between[3]), high = amount(between[4]!, between[5]);
      if (low !== null && high !== null) { set(metric, 'min', Math.min(low, high), windowIn(between[1]!)); set(metric, 'max', Math.max(low, high), windowIn(between[1]!)); continue; }
    }
    for (const [side, comparators] of [['min', MIN], ['max', MAX]] as const) {
      const after = new RegExp(String.raw`(${names})\s+(?:(?:is|of|de|com|with)\s+)?(?:${comparators})\s+${AMOUNT}`, 'iu').exec(text);
      const before = new RegExp(String.raw`(?:${comparators})\s+${AMOUNT}\s+(?:(?:in|of|de|em|of\s+the)\s+)?(${names})`, 'iu').exec(text);
      const value = after ? amount(after[2]!, after[3]) : before ? amount(before[1]!, before[2]) : null;
      if (value !== null) set(metric, side, value, windowIn((after ?? before)![0]));
    }
  }
  // "up more than 20%" / "subiu mais de 20%": a rise; "down more than 10%" / "caiu mais de 10%": a fall (a price change at most -10%).
  const moved = /(?<![\p{L}])(up|gained|rose|pumped|subiu|subiram|alta\s+de|valorizou|valorizaram|down|fell|dropped|dumped|caiu|ca[íi]ram|queda\s+de|desvalorizou)\s+(?:(?:by|de|em)\s+)?(?:(?:more\s+than|over|at\s+least|mais\s+de|pelo\s+menos|acima\s+de)\s+)?(\d+(?:[.,]\d+)?)\s*%/iu.exec(text);
  if (moved && !out.priceChangePercentage) {
    const value = amount(moved[2]!, undefined)!, falling = /^(?:down|fell|dropped|dumped|caiu|ca[íi]ram|queda|desvalorizou)/i.test(moved[1]!);
    set('priceChangePercentage', falling ? 'max' : 'min', falling ? -value : value, windowIn(text));
  }
  const age = /(?<![\p{L}])(?:(?:in\s+the\s+|over\s+the\s+)?(?:last|past)|(?:n[ao]s?\s+)?[úu]ltim[oa]s|younger\s+than|newer\s+than|less\s+than|under|menos\s+de|h[áa]\s+menos\s+de)\s+(\d{1,3})\s*(h|hours?|horas?|d|days?|dias?)(?![\p{L}])/iu.exec(text);
  if (age && (NEW.test(text) || /created|launched|criad|lan[çc]ad|old|age|idade|young|new/i.test(text))) out.poolAgeHours = { max: Number(age[1]) * (/^d/i.test(age[2]!) ? 24 : 1) };
  const older = /(?<![\p{L}])(?:older\s+than|more\s+than|mais\s+de)\s+(\d{1,3})\s*(h|hours?|horas?|d|days?|dias?)\s+(?:old|de\s+idade|de\s+exist[êe]ncia)/iu.exec(text);
  if (older) out.poolAgeHours = { ...out.poolAgeHours, min: Number(older[1]) * (/^d/i.test(older[2]!) ? 24 : 1) };
  return discoveryCriteria(out) ?? {};
}
const SORT_FIELDS: readonly (readonly [DiscoverySortField, RegExp])[] = [['liquidityUsd', /liquidity|liquidez|liquid/i], ['volumeUsd', /volume/i],
  ['marketCapUsd', /market\s*cap|mcap|capitaliza|valor\s+de\s+mercado/i], ['fdvUsd', /fdv/i], ['priceChangePercentage', /change|varia[çc]|gain|alta|ganho/i],
  ['poolCreatedAt', /newest|age|created|mais\s+nov|idade|cria[çc][ãa]o/i]];
/** The order the person asked for ("sorted by volume", "ordenados por liquidez", "highest market cap first", "mais líquidos"), or undefined. */
export function marketSortWritten(text: string): DiscoverySort | undefined {
  const phrase = /(?:sort(?:ed)?|order(?:ed)?|rank(?:ed)?)\s+by\s+(.{0,40})|ordenad[oa]s?\s+(?:pel[oa]|por)\s+(.{0,40})|classificad[oa]s?\s+por\s+(.{0,40})|(?<!at\s{1,3})(?<![\p{L}])(highest|lowest|largest|smallest|biggest|most|least)\s+(.{0,30})|(?:com\s+)?(?<![\p{L}])(maior(?:es)?|menor(?:es)?)(?!\s+(?:que|do\s+que))\s+(.{0,30})|mais\s+(l[íi]quid[oa]s)/iu.exec(text);
  if (!phrase) return undefined;
  const subjectText = phrase.slice(1).filter(Boolean).join(' ');
  const field = SORT_FIELDS.find(([, pattern]) => pattern.test(subjectText))?.[0];
  if (!field) return undefined;
  const ascending = /\b(?:lowest|smallest|least|asc(?:ending)?|menor(?:es)?|crescente)\b/iu.test(phrase[0]) || /(?:^|\s)(?:lowest|menor)/iu.test(subjectText);
  const window = field === 'volumeUsd' || field === 'priceChangePercentage' ? windowIn(phrase[0]) : undefined;
  return discoverySort({ by: field, direction: field === 'poolCreatedAt' ? 'desc' : ascending ? 'asc' : 'desc', ...window && window !== 'h24' ? { window } : {} }) ?? undefined;
}
const STOP = new Set(['the', 'a', 'an', 'o', 'a', 'os', 'as', 'um', 'uma', 'token', 'tokens', 'coin', 'moeda', 'on', 'in', 'na', 'no', 'em', 'solana', 'sol', 'about', 'sobre',
  'me', 'tell', 'more', 'mais', 'research', 'analyze', 'analyse', 'pesquise', 'pesquisa', 'pesquisar', 'analise', 'analisa', 'analisar', 'do', 'da', 'de', 'please', 'por', 'favor',
  'for', 'pools', 'pool', 'named', 'called', 'chamado', 'chamada', 'search', 'find', 'busque', 'procure', 'it', 'this', 'that', 'is', 'what', 'qual', 'quem', 'and', 'e', 'pairs', 'pares',
  'my', 'our', 'your', 'all', 'any', 'some', 'meu', 'meus', 'minha', 'minhas', 'todos', 'todas']);
// Words after a search word that describe what is searched ("find new tokens", "find memecoins with ..."), never its name.
const DESCRIBES = new Set(['new', 'newest', 'latest', 'trending', 'hot', 'top', 'best', 'novo', 'novos', 'nova', 'novas', 'with', 'com', 'coins', 'moedas', 'memecoin', 'memecoins',
  'cripto', 'criptos', 'crypto', 'cryptos', 'criptomoedas', 'pair', 'something', 'anything', 'algo', 'out', 'where', 'how', 'why', 'onde', 'como', 'if', 'se', 'when', 'quando']);
const SEARCHED = /(?<![\p{L}\p{N}])(?:search(?:\s+for)?|find|look\s+(?:for|up)|busc(?:a|ar)(?:\s+por)?|busque(?:\s+por)?|procur(?:a|ar|e)(?:\s+por)?|encontr(?:a|ar|e))\s+(?:(?:the|o|a|os|as|um|uma)\s+)?\$?([\p{L}\p{N}][\p{L}\p{N}._-]{0,29})/iu;
/** CG-009: the name written directly after a search word ("search for wojak", "busque o wojak"), or null ("find new tokens", "find my transfers"). */
function searchedName(text: string): string | null {
  const name = SEARCHED.exec(text)?.[1] ?? null;
  return name && !STOP.has(name.toLowerCase()) && !DESCRIBES.has(name.toLowerCase()) && !/^\d+$/.test(name) ? name : null;
}
/** A token named by its symbol or name ("$WOJAK", "WOJAK", "token bonk", "pools for wojak"), or null. Never resolved to a mint here. */
function nameWritten(text: string): string | null {
  const dollar = /(?<![\p{L}\p{N}])\$([A-Za-z][A-Za-z0-9]{0,14})(?![\p{L}\p{N}])/u.exec(text);
  if (dollar) return dollar[1]!;
  // Quoted text is a token name only when it looks like one (token-name characters, at most 30, no long digit run): never an e-mail, a phone
  // number or a sentence sent to the provider or kept in the conversation.
  const quoted = /["“'‘]([^"”'’]{1,40})["”'’]/u.exec(text), name = quoted?.[1]!.trim();
  if (name && /^[\p{L}\p{N} .$_-]{1,30}$/u.test(name) && !/\d{5,}/.test(name)) return name;
  const after = /(?:token|coin|moeda|for|named|called|chamad[oa]s?|about|sobre|research|analy[sz]e|pesquis(?:a|ar|e)|analis(?:a|ar|e)|de|do|da)\s+([\p{L}\p{N}][\p{L}\p{N}._-]{0,29})/giu;
  for (const match of text.matchAll(after)) if (!STOP.has(match[1]!.toLowerCase()) && !/^\d+$/.test(match[1]!)) return match[1]!;
  const caps = [...text.matchAll(/(?<![\p{L}\p{N}])([A-Z][A-Z0-9]{1,11})(?![\p{L}\p{N}])/gu)].map(match => match[1]!).filter(value => !STOP.has(value.toLowerCase()) && !/^(?:FDV|TVL|USD|APY|APR|PT|EN)$/.test(value));
  return caps[0] ?? null;
}

export type MarketLocalTurn =
  | { readonly kind: 'DISCOVER'; readonly ask: MarketDiscoveryAsk; readonly pick?: true;
    /** BUILD-FLOFI-UX-AUTOMATION-001: how many results the person asked for ("os 5 tokens", "top 3"); absent: the usual list. */
    readonly limit?: number }
  | { readonly kind: 'RESEARCH'; readonly days?: number; readonly token: MarketTokenRef }
  | { readonly kind: 'COMPARE'; readonly tokens: readonly MarketTokenRef[] }
  | { readonly kind: 'AMBIGUOUS'; readonly name: string; readonly candidates: readonly { readonly position: number; readonly token: MarketTokenRef }[] }
  | { readonly kind: 'UNSUPPORTED'; readonly reason: 'NETWORK' | 'NO_LIST' | 'POSITION' | 'TOO_FEW' };
const bare = (address: string): MarketTokenRef => ({ address, symbol: null, name: null });
/** The listed tokens a name matches exactly (symbol, or name), each with its position. */
/** The listed symbols a message names as whole words, in the order written, each with the listed tokens that carry it. */
function listedSymbols(text: string, list: readonly MarketTokenRef[]) {
  const found: { at: number; symbol: string; candidates: { position: number; token: MarketTokenRef }[] }[] = [];
  for (const [position, token] of list.entries()) {
    const symbol = shownText(token.symbol, 20);
    if (!symbol || !/^[\p{L}\p{N}]{2,20}$/u.test(symbol) || STOP.has(symbol.toLowerCase())) continue;
    const existing = found.find(item => item.symbol.toLowerCase() === symbol.toLowerCase());
    if (existing) { existing.candidates.push({ position, token }); continue; }
    const match = word(symbol).exec(text);
    if (match) found.push({ at: match.index, symbol, candidates: [{ position, token }] });
  }
  return found.sort((a, b) => a.at - b.at);
}
const named = (context: MarketContext | null, name: string) => (context?.list ?? []).map((token, position) => ({ position, token }))
  .filter(({ token }) => token.symbol?.toLowerCase() === name.toLowerCase() || token.name?.toLowerCase() === name.toLowerCase());

/**
 * A market question FloFi answers itself, a market request it cannot serve (another network, a position no list has), or null (not a market
 * question: the message keeps its current routing). `draftOpen`: FloFi's own question is open, so a bare address or position answers it instead.
 */
// "um", "uma" and "one" are articles more often than counts ("pesquise um token chamado BONK"): only digits say one.
const COUNT_WORDS: Readonly<Record<string, number>> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  dois: 2, duas: 2, tres: 3, 'três': 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10 };
// A number that is a time, a share or a span is no count ("as 12:00", "top 3%", "the 24 hours", "5m").
const COUNT = String.raw`(\d{1,3}|${Object.keys(COUNT_WORDS).join('|')})(?![:.,]\d|\s*%|\s*(?:h|hours?|horas?|m|min\w*|d|days?|dias?)(?![\p{L}\p{N}]))`;
// "os 5 tokens", "top 5", "the 3 newest pools", "5 maiores tokens", "cinco moedas": a count next to what is listed (never a filter's number).
// A number after a comparison is a filter's ("more than 3 pools", "acima de 5 tokens"), never how many to show.
const COUNTED = word(String.raw`(?:top|first|primeir[oa]s|(?:the|os|as)(?:\s+(?:top|first|primeir[oa]s))?)\s+${COUNT}|(?<!(?:than|over|under|above|below|de|que|least|most)\s+)${COUNT}\s+(?:(?:biggest|largest|top|first|best|newest|new|hottest|trending|maiores|melhores|primeir[oa]s|nov[oa]s|mais\s+\p{L}+)\s+)?${SUBJECTS}`);
/** BUILD-FLOFI-UX-AUTOMATION-001: the number of results the person asked for, or null; FloFi shows at most `MARKET_ROWS`. */
export function requestedCount(text: string): number | null {
  const match = COUNTED.exec(text);
  const value = match ? match[1] ?? match[2] : undefined;
  if (!value) return null;
  const count = /^\d+$/.test(value) ? Number(value) : COUNT_WORDS[value.toLowerCase()] ?? NaN;
  return Number.isInteger(count) && count >= 1 ? count : null;
}
export function marketLocalTurn(text: string, context: MarketContext | null, draftOpen = false): MarketLocalTurn | null {
  // A list of the tokens a name matches (a search, or a pick to research one) is never shortened: tokens can share a name or a symbol, and
  // the person picks one by its position or mint, never FloFi by CoinGecko's ranking.
  const chains = chainsIn(text);
  let turn = marketTurnOf(text, context, draftOpen);
  if (!turn) return null;
  if (UNSUPPORTED_MARKET_NETWORK.test(text) || chains.some(chain => !onchainNetwork(chain))) return { kind: 'UNSUPPORTED', reason: 'NETWORK' };
  if (turn.kind === 'RESEARCH' && chains.length && (chains.length !== 1 || chains[0] !== chainOf(turn.token)))
    return { kind: 'UNSUPPORTED', reason: 'NETWORK' };
  if (turn.kind === 'DISCOVER') {
    const chain = chains[0] ?? turn.ask.chain ?? context?.ask?.chain;
    const stocks = STOCKS.test(text) || turn.ask.stocks;
    if (stocks && (chains.length > 1 || networkIdentity(chain)?.key !== 'robinhood')) return { kind: 'UNSUPPORTED', reason: 'NETWORK' };
    const { chain: old, chains: previous, ...ask } = turn.ask;
    const selected = chains.length > 1 ? { chains } : !chains.length && previous ? { chains: previous }
      : (chain ?? old) && chain !== SOLANA ? { chain: chain! } : {};
    turn = { ...turn, ask: { ...ask, ...selected, ...stocks ? { stocks: true } : {} } };
  }
  const count = turn?.kind === 'DISCOVER' && !turn.pick && turn.ask.mode !== 'search' ? requestedCount(text) : null;
  return turn?.kind === 'DISCOVER' && count !== null ? { ...turn, limit: count } : turn;
}
function marketTurnOf(text: string, context: MarketContext | null, draftOpen: boolean): MarketLocalTurn | null {
  // News is not market data FloFi reads (its own answer stays); a request to act on funds keeps its routing.
  if (EXECUTION.test(text) || PROVISION.test(text) || /(?<![\p{L}])(?:news|not[íi]cias?|headlines?|manchetes?)(?![\p{L}])/iu.test(text)) return null;
  const chains = chainsIn(text), mints = mintsIn(text), compare = COMPARE.test(text);
  const unsupported = { kind: 'UNSUPPORTED', reason: 'NETWORK' } as const;
  if (CONDITION_WORD.test(text) && !TRENDING.test(text)) return null;
  if (context?.ask && /similar opportunities|oportunidades semelhantes/i.test(text) && chains.length)
    return { kind: 'DISCOVER', ask: context.ask };
  if (context?.focus.length && /(?:its|this token.s|seu|dele).{0,16}(?:performance|desempenho)|(?:performance|desempenho).{0,12}(?:dele|desse token)/i.test(text)) {
    const days = /(\d+|seven|sete)\s*(?:days?|dias?)/i.exec(text)?.[1];
    if (context.focus.length !== 1) return { kind: 'UNSUPPORTED', reason: 'POSITION' };
    return { kind: 'RESEARCH', token: context.focus[0]!, ...days ? { days: Number(days) || 7 } : {} };
  }
  if (context && THEM.test(text) && /more liquidity|most liquidity|mais liquidez/i.test(text)) {
    const tokens = context.focus.length > 1 ? context.focus : context.list;
    return tokens.length >= 2 ? { kind: 'COMPARE', tokens: tokens.slice(0, MAX_COMPARED) } : { kind: 'UNSUPPORTED', reason: 'TOO_FEW' };
  }
  if ((compare || STRONG.test(text)) && /\bETH\b/i.test(text) && !mints.length && chains.length === 1 && nativeCoinOf(chains[0]!)?.symbol === 'ETH') {
    const native = { chain: chains[0]!, address: 'native', decimals: 18, symbol: 'ETH', name: 'Ether' };
    if (compare) return context?.focus.length === 1 && IT.test(text) && !sameToken(context.focus[0]!, native)
      ? { kind: 'COMPARE', tokens: [context.focus[0]!, native] } : { kind: 'UNSUPPORTED', reason: 'TOO_FEW' };
    return { kind: 'RESEARCH', token: native };
  }
  if (mints.length && (compare || RESEARCH.test(text) || SEARCH.test(text) || (!draftOpen && text.trim().toLowerCase() === mints[0]!.toLowerCase()))) {
    const tokens: MarketTokenRef[] = [];
    // Bind each pasted contract to its own clause. The same bytes may name two different contracts.
    for (const clause of text.split(/\s+(?:and|with|vs\.?|versus|to|against|e|com|contra)\s+|\s*[,;]\s*/i)) for (const address of mintsIn(clause)) {
      const explicit = chainsIn(clause);
      const known = [...context?.list ?? [], ...context?.focus ?? []].filter(token => token.address === address);
      // A Solana mint is a Solana token unless its own clause names another network (refused then); a contract takes its clause's network, the
      // message's single network, or the one network the conversation holds it on.
      const chain = explicit.length === 1 ? explicit[0] : !address.startsWith('0x') ? SOLANA : chains.length === 1 ? chains[0]
        : new Set(known.map(chainOf)).size === 1 ? chainOf(known[0]!) : undefined;
      if (!chain || !onchainTokenIdentity(chain, address) || explicit.length > 1) return unsupported;
      const token = known.find(item => chainOf(item) === chain) ?? { ...bare(address), ...chain !== SOLANA ? { chain } : {} };
      if (!tokens.some(other => sameToken(other, token))) tokens.push(token);
    }
    if (compare && tokens.length === 1 && context?.focus.length === 1 && !sameToken(tokens[0]!, context.focus[0]!)) tokens.unshift(context.focus[0]!);
    if (tokens.length > 1) return { kind: 'COMPARE', tokens: tokens.slice(0, MAX_COMPARED) };
    if (compare) return { kind: 'UNSUPPORTED', reason: 'TOO_FEW' };
    if (tokens.length) return { kind: 'RESEARCH', token: tokens[0]! };
  }
  // CG-009: a price question about a token of this conversation (a position, or the token researched last), never about another asset or a cost.
  const priced = PRICE_ASK.test(text) && !UNSUPPORTED_MARKET_NETWORK.test(text) && !CONDITION_WORD.test(text) && (positions(text, context?.list.length ?? 0).length > 0
    || ((IT_NAMED.test(text) || IT_LAST.test(text)) && (context?.focus.length ?? 0) > 0));
  const research = RESEARCH.test(text) || priced;
  // CG-009: "search for wojak on Solana" names the network instead of saying "token" or "pool": the same search, when a name follows the search word
  // (never "find my USDC transfers on Solana").
  const searched = searchedName(text);
  const search = SEARCH.test(text) && (SUBJECT.test(text) || (chains.length > 0 && searched !== null && !HISTORY.test(text)));
  const asking = ASKING.test(text) || text.trim().endsWith('?');
  const trending = TRENDING.test(text) && (SUBJECT.test(text) || chains.length > 0), fresh = NEW.test(text) && SUBJECT.test(text) && asking;
  const criteria = marketCriteriaWritten(text), sort = marketSortWritten(text), filtered = activeCriteria(criteria).length > 0 || sort !== undefined;
  const screened = STOCKS.test(text) || SUBJECT.test(text) && (asking || activeCriteria(criteria).length > 0);
  if (filtered && screened && STOCKS.test(text) && !trending && !fresh) return { kind: 'DISCOVER', ask: { mode: 'screen', criteria, ...sort ? { sort } : {} } };
  const marketTalk = mints.length > 0 || research || compare || search || trending || fresh || (filtered && (screened || REFINE.test(text)));
  if (!marketTalk) return null;
  if (UNSUPPORTED_MARKET_NETWORK.test(text) && (trending || fresh || search || filtered || research)) return { kind: 'UNSUPPORTED', reason: 'NETWORK' };
  const extra = { ...activeCriteria(criteria).length ? { criteria } : {}, ...sort ? { sort } : {} };
  // Comparisons: mints, positions in the list, "them", or listed symbols.
  if (compare && !trending && !fresh && (mints.length || context)) {
    const list = context?.list ?? [];
    const at = positions(text, list.length);
    let tokens: MarketTokenRef[] = [...at.length && IT.test(text) ? context?.focus ?? [] : [], ...at.filter(index => index < list.length).map(index => list[index]!)];
    if (at.some(index => index >= list.length)) return { kind: 'UNSUPPORTED', reason: list.length ? 'POSITION' : 'NO_LIST' };
    if (!tokens.length && THEM.test(text)) tokens = list.slice(0, MAX_COMPARED);
    if (!tokens.length && IT.test(text) && context?.focus.length) tokens = [...context.focus];
    if (!tokens.length) {
      const symbols = listedSymbols(text, list);
      const shared = symbols.find(item => item.candidates.length > 1);
      if (shared && symbols.length >= 2) return { kind: 'AMBIGUOUS', name: shared.symbol, candidates: shared.candidates };
      if (symbols.length >= 2) tokens = symbols.map(item => item.candidates[0]!.token);
    }
    tokens = tokens.filter((token, index, all) => all.findIndex(other => sameToken(other, token)) === index).slice(0, MAX_COMPARED);
    if (tokens.length >= 2) return { kind: 'COMPARE', tokens };
    if (tokens.length === 1 || THEM.test(text) || at.length) return { kind: 'UNSUPPORTED', reason: context?.list.length ? 'TOO_FEW' : 'NO_LIST' };
  }
  if (mints.length) return null;
  if (search) {
    const name = searched ?? (SUBJECT.test(text) ? nameWritten(text) : null);
    if (name) return { kind: 'DISCOVER', ask: { mode: 'search', query: name, ...extra } };
  }
  if (trending || fresh) return { kind: 'DISCOVER', ask: { mode: trending ? 'trending' : 'new', ...extra } };
  if (research) {
    const list = context?.list ?? [], at = positions(text, list.length);
    if (at.length) {
      if (!list.length) return { kind: 'UNSUPPORTED', reason: 'NO_LIST' };
      if (at[0]! >= list.length) return { kind: 'UNSUPPORTED', reason: 'POSITION' };
      return { kind: 'RESEARCH', token: list[at[0]!]! };
    }
    if (IT.test(text) && context?.focus.length === 1) return { kind: 'RESEARCH', token: context.focus[0]! };
    const name = STRONG.test(text) || /\$[A-Za-z]|\btokens?\b|\bmoeda\b/i.test(text) ? nameWritten(text) : null;
    if (name) {
      const matches = named(context, name).filter(item => !chains.length || chains.includes(chainOf(item.token)));
      if (matches.length === 1) return { kind: 'RESEARCH', token: matches[0]!.token };
      if (matches.length > 1) return { kind: 'AMBIGUOUS', name, candidates: matches };
      // Never resolved by its symbol: CoinGecko's matches are listed and the person picks one.
      return { kind: 'DISCOVER', ask: { mode: 'search', query: name }, pick: true };
    }
    if (IT.test(text) && context?.focus.length) return { kind: 'RESEARCH', token: context.focus[0]! };
    return null;
  }
  if (filtered) {
    // "Only those with liquidity above 100k": the previous discovery again, with these filters added (a later bound replaces an earlier one).
    if (REFINE.test(text) && context?.ask) {
      const previous = context.ask, merged = { ...previous.criteria, ...criteria };
      return { kind: 'DISCOVER', ask: { ...previous, ...activeCriteria(merged).length ? { criteria: merged } : {}, ...sort ? { sort } : {} } };
    }
    if (screened) return { kind: 'DISCOVER', ask: { mode: 'screen', ...extra } };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------- answers
const locale = (language: Language) => language === 'PT' ? 'pt-BR' : 'en-US';
// Intl writes narrow and non-breaking spaces in some locales; the chat shows plain spaces.
const spaces = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');
const notStated = (language: Language) => translate(language, 'not stated');
export function usdText(value: number | null, language: Language): string {
  if (value === null) return notStated(language);
  const large = Math.abs(value) >= 100_000;
  return spaces(new Intl.NumberFormat(locale(language), { style: 'currency', currency: 'USD', notation: large ? 'compact' : 'standard', minimumFractionDigits: 0,
    maximumFractionDigits: large ? 2 : Math.abs(value) >= 1_000 ? 0 : 2 }).format(value));
}
export function priceText(value: number | null, language: Language): string {
  if (value === null) return notStated(language);
  return spaces(new Intl.NumberFormat(locale(language), { style: 'currency', currency: 'USD', ...value < 1 ? { maximumSignificantDigits: 6 } : { maximumFractionDigits: 4 } }).format(value));
}
export const pctText = (value: number | null, language: Language, signed = false): string => value === null ? notStated(language)
  : `${spaces(new Intl.NumberFormat(locale(language), { maximumFractionDigits: 2, ...signed ? { signDisplay: 'exceptZero' as const } : {} }).format(value))}%`;
const countText = (value: number | null, language: Language) => value === null ? notStated(language) : spaces(new Intl.NumberFormat(locale(language)).format(value));
const timeText = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;
const ageText = (hours: number | null, language: Language) => hours === null ? notStated(language)
  : hours < 48 ? translate(language, '{0} h ago', String(Math.max(0, Math.floor(hours)))) : translate(language, '{0} days ago', String(Math.floor(hours / 24)));
/** CoinGecko's text as data: bidirectional and invisible characters removed, spaces collapsed, bounded. */
export function shownText(value: string | null, max: number): string | null {
  if (!value) return null;
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean ? clean.length > max ? `${clean.slice(0, max - 1)}…` : clean : null;
}
/**
 * Provider text as a chat surface shows it: never a link, a mention or a command where a client detects them in plain text (Telegram turns
 * "claim-now.xyz", "@bot" and "/stop" into entities under FloFi's name). Look-alike characters replace the dot of a domain or an IPv4 address,
 * "://", the "@" of a handle and the "/" of a command; decimals ("0.05%") and pairs ("WETH / USDC", "WETH/USDC") are unchanged. Display only:
 * matching keeps `shownText`.
 */
export const inertText = (value: string): string => value.replace(/:\/\//g, ':\u2215\u2215')
  .replace(/\b(\d{1,3})[.](\d{1,3})[.](\d{1,3})[.](\d{1,3})\b/g, '$1\u2024$2\u2024$3\u2024$4')
  .replace(/(?<=[\p{L}\p{N}])[.\u3002\uff0e\uff61](?=\p{L})|(?<=\p{L})[.\u3002\uff0e\uff61](?=\p{N})/gu, '\u2024')
  .replace(/[@\uff20](?=[\p{L}\p{N}_])/gu, '\uff20').replace(/(?<![\p{L}\p{N}_/<>])\/(?=[A-Za-z0-9_])/gu, '\u2215');
/** `shownText`, inert for display (`inertText`). */
export const shownInert = (value: string | null, max: number): string | null => { const shown = shownText(value, max); return shown && inertText(shown); };
export function tokenLabel(token: MarketTokenRef, language: Language): string {
  const symbol = shownInert(token.symbol, 20), name = shownInert(token.name, 40);
  return symbol && name && name.toLowerCase() !== symbol.toLowerCase() ? `${symbol} (${name})` : symbol ?? name ?? translate(language, 'unnamed token');
}
const onlyCoinGecko = (providers: readonly MarketProvider[]) => providers.every(provider => provider === 'coingecko');
export const sourceLine = (retrievedAt: string, stale: boolean, language: Language, providers: readonly MarketProvider[] = ['coingecko']) => !onlyCoinGecko(providers)
  ? translate(language, stale ? 'Source: {0} market data, retrieved {1}; served from FloFi\'s cache after a failed refresh.' : 'Source: {0} market data, retrieved {1}.', marketProviderNames(providers), timeText(retrievedAt))
  : stale
  ? translate(language, 'Source: CoinGecko onchain data (GeckoTerminal), retrieved {0}; served from FloFi\'s cache after a failed refresh.', timeText(retrievedAt))
  : translate(language, 'Source: CoinGecko onchain data (GeckoTerminal), retrieved {0}.', timeText(retrievedAt));
const informational = (language: Language) => translate(language, 'Information only: not a recommendation, not an executable quote and not a safety assessment.');

const CRITERION_LABEL: Readonly<Record<string, string>> = { liquidityUsd: 'liquidity', fdvUsd: 'FDV', marketCapUsd: 'market cap', volumeUsd: 'volume', priceChangePercentage: 'price change',
  poolAgeHours: 'pool age', sort: 'order' };
const windowLabel = (window: OnchainWindow | undefined) => window ? window.replace(/^([mh])(\d+)$/, (_, unit: string, n: string) => `${n}${unit === 'm' ? 'm' : 'h'}`) : '24h';
function criteriaText(ask: MarketDiscoveryAsk, language: Language): string | null {
  const parts: string[] = [];
  const criteria = ask.criteria ?? {};
  for (const name of activeCriteria(criteria)) {
    const range = criteria[name]!;
    const label = name === 'volumeUsd' || name === 'priceChangePercentage'
      ? `${translate(language, CRITERION_LABEL[name]!)} ${windowLabel((range as { window?: OnchainWindow }).window)}` : translate(language, CRITERION_LABEL[name]!);
    const show = (value: number) => name === 'priceChangePercentage' ? pctText(value, language, true) : name === 'poolAgeHours' ? `${value} h` : usdText(value, language);
    if (range.min !== undefined) parts.push(`${label} ≥ ${show(range.min)}`);
    if (range.max !== undefined) parts.push(`${label} ≤ ${show(range.max)}`);
  }
  if (ask.sort) {
    const by = ask.sort.by === 'poolCreatedAt' ? translate(language, 'newest pools') : ask.sort.by === 'volumeUsd' || ask.sort.by === 'priceChangePercentage'
      ? `${translate(language, CRITERION_LABEL[ask.sort.by]!)} ${windowLabel(ask.sort.window)}` : translate(language, CRITERION_LABEL[ask.sort.by]!);
    parts.push(ask.sort.by === 'poolCreatedAt' ? translate(language, 'ordered by {0}', by)
      : ask.sort.direction === 'asc' ? translate(language, 'ordered by {0}, lowest first', by) : translate(language, 'ordered by {0}, highest first', by));
  }
  return parts.length ? translate(language, 'Filters: {0}.', parts.join('; ')) : null;
}
function coverageLines(view: MarketDiscoveryView, language: Language): string[] {
  const c = view.coverage, lines: string[] = [], providers = view.providers ?? ['coingecko'], named = onlyCoinGecko(providers) ? null : marketProviderNames(providers);
  if (c.kind === 'PROVIDER_FILTERED') lines.push(c.comprehensive ? translate(language, 'CoinGecko applied these filters across Solana\'s pools.')
    : translate(language, 'CoinGecko filtered across Solana\'s pools; FloFi applied the rest ({0}) to the pools read.', c.appliedLocally.map(name => translate(language, CRITERION_LABEL[name] ?? name)).join(', ')));
  else if (c.kind === 'LOCAL_SAMPLE' && named) lines.push(translate(language, 'FloFi applied the filters to the {0} pools read from {1} only: a sample, not the whole Solana market.', countText(view.counts.scanned, language), named));
  else if (named) lines.push(translate(language, 'The first {0} pools read from {1}, not every Solana pool.', countText(view.counts.scanned, language), named));
  else if (c.kind === 'LOCAL_SAMPLE') lines.push(translate(language, 'FloFi applied the filters to the {0} pools read from CoinGecko\'s lists only: a sample, not the whole Solana market.', countText(view.counts.scanned, language)));
  else lines.push(translate(language, 'CoinGecko\'s list as it ranks it: the first {0} pools read, not every Solana pool.', countText(view.counts.scanned, language)));
  if (c.providerFiltering === 'PLAN_REQUIRED' && view.mode === 'screen') lines.push(translate(language, 'Filtering across every Solana pool needs a paid CoinGecko plan (Analyst or above).'));
  if (c.providerFiltering === 'UNAVAILABLE') lines.push(translate(language, 'CoinGecko\'s network-wide filter did not answer; the filters were applied to a sample instead.'));
  if (view.degraded) lines.push(translate(language, named ? 'Some market lists could not be read: the results are partial.' : 'Some CoinGecko lists could not be read: the results are partial.'));
  return lines;
}
const HEAD: Readonly<Record<DiscoveryMode, string>> = { trending: 'Trending on Solana, by CoinGecko\'s ranking:', new: 'Pools created on Solana in the past 48 hours, newest first:',
  search: 'Solana pools CoinGecko matches for "{0}":', screen: 'Solana pools that meet your filters:' };
/**
 * BUILD-FLOFI-UX-AUTOMATION-001: CoinGecko's text inside FloFi's Markdown answer: every Markdown character escaped, so a name, symbol or label is shown
 * exactly as CoinGecko wrote it and never becomes formatting, a link, a table column or a visual block (`components/copilot-rich-text.tsx`).
 */
export const markdownText = (text: string): string => text.replace(/[\\`*_[\]~|()#>!+-]/g, '\\$&');
/** A mint in a table: shortened (the full address stays in the conversation's list, and research shows it in full). */
const shortMint = (address: string) => address === 'native' ? 'native' : `\`${address.slice(0, 4)}…${address.slice(-4)}\``;
/**
 * A token in a table: its symbol and a shortened name (research shows the full one), then its mint — shortened, or in full (`full`) where tokens
 * must be told apart (a list of a name's matches, or rows sharing a symbol or a shortened mint).
 */
const tokenCell = (token: MarketTokenRef, language: Language, full = false) =>
  `${markdownText(tokenLabel({ ...token, name: shownText(token.name, 20) }, language))} · ${full ? `\`${token.address}\`` : shortMint(token.address)}${token.program === 'TOKEN_2022' ? ' · Token-2022' : ''}`;
/**
 * P05: what FloFi read on chain about a Solana token's program, and what it means for FloFi's Jupiter swap; null when the program was not read
 * (nothing is concluded then: Simulate still checks the mint on chain).
 */
export function tokenProgramText(token: Pick<MarketTokenRef, 'program' | 'chain'>, language: Language): string | null {
  if (token.chain && token.chain !== SOLANA) return null;
  if (token.program === 'TOKEN_2022') return translate(language, 'Token program (read on chain): Token-2022. FloFi\'s Jupiter swap executes classic SPL tokens only, so FloFi cannot swap into or out of this token.');
  if (token.program === 'SPL_TOKEN') return translate(language, 'Token program (read on chain): SPL Token. FloFi\'s Jupiter swap supports it, subject to a route, Simulate and your Review.');
  return null;
}
/** Whether tokens shown together need their full mints to be told apart: two share a symbol or a shortened mint. */
const mintsCollide = (tokens: readonly MarketTokenRef[]) => {
  const symbols = tokens.map(token => (shownText(token.symbol, 20) ?? '').toLowerCase()).filter(Boolean), shorts = tokens.map(token => shortMint(token.address));
  return new Set(symbols).size < symbols.length || new Set(shorts).size < shorts.length;
};
const poolCell = (row: MarketPoolRow, language: Language) => `${markdownText(shownInert(row.pool.name, 40) ?? translate(language, 'unnamed pool'))} · ${
  markdownText(shownInert(row.pool.dex, 30) ?? translate(language, 'unknown DEX'))}`;
/** A Markdown table (header, alignment, rows); every cell already escaped or written by FloFi. */
const table = (header: readonly string[], align: readonly ('l' | 'r')[], rows: readonly (readonly string[])[]) => [`| ${header.join(' | ')} |`,
  `|${align.map(side => side === 'r' ? '--:' : ':--').join('|')}|`, ...rows.map(row => `| ${row.join(' | ')} |`)].join('\n');
const bullets = (lines: readonly string[]) => lines.map(line => `- ${line}`).join('\n');
/**
 * The deterministic answer to a discovery: a table of the rows with pool-level figures (only the columns this question is about), the filters,
 * coverage and freshness; never a ranking of FloFi's own. `limit`: the number of results the person asked for (BUILD-FLOFI-UX-AUTOMATION-001).
 */
export function discoveryAnswer(view: MarketDiscoveryView, ask: MarketDiscoveryAsk, language: Language, pick = false, limit: number | null = null, offset = 0): string {
  const network = chainName(ask.chain);
  const asked = markdownText(shownText(ask.query ?? '', 40) ?? ''), from = view.providers ?? ['coingecko'];
  const head = (view.mode === 'search' && !onlyCoinGecko(from) ? translate(language, 'Solana pools {0} matches for "{1}":', marketProviderNames(from), asked) : translate(language, HEAD[view.mode], asked)).replace(/:$/, '').replace('Solana', network);
  const filters = criteriaText(ask, language);
  const rows = shownRows(view, limit);
  const criteria = ask.criteria ?? {}, by = ask.sort?.by;
  const fdv = criteria.fdvUsd !== undefined || by === 'fdvUsd', cap = criteria.marketCapUsd !== undefined || by === 'marketCapUsd';
  // A pool's age is shown unless the person only screened by other figures: it is the first sign of a fresh copycat or a pool hours old.
  const age = view.mode !== 'screen' || criteria.poolAgeHours !== undefined || by === 'poolCreatedAt';
  const full = pick || view.mode === 'search' || mintsCollide(rows.map(row => row.token));
  const header = ['#', translate(language, 'Token'), translate(language, '24h volume'), translate(language, '24h change'), translate(language, 'Liquidity'),
    ...fdv ? ['FDV'] : [], ...cap ? [translate(language, 'Market cap')] : [], ...age ? [translate(language, 'Pool created')] : [], translate(language, 'Pool')];
  const body = rows.length ? table(header, ['r', 'l', 'r', 'r', 'r', ...fdv ? ['r' as const] : [], ...cap ? ['r' as const] : [], ...age ? ['r' as const] : [], 'l'],
    rows.map((row, index) => [String(index + offset + 1), tokenCell(row.token, language, full), usdText(row.volume24hUsd, language), pctText(row.priceChange24h, language, true),
      usdText(row.liquidityUsd, language), ...fdv ? [usdText(row.fdvUsd, language)] : [], ...cap ? [usdText(row.marketCapUsd, language)] : [],
      ...age ? [ageText(row.ageHours, language)] : [], poolCell(row, language)]))
    : translate(language, 'No pool matched among the {0} pools read.', countText(view.counts.scanned, language));
  const counted = limit === null || !view.rows.length ? [] : [
    ...limit > MARKET_ROWS ? [translate(language, 'FloFi lists at most {0} results here.', String(MARKET_ROWS))] : [],
    ...rows.length < Math.min(limit, MARKET_ROWS) ? [translate(language, 'Only {0} results are available among the pools read; you asked for {1}.', String(rows.length), String(limit))] : []];
  const notes = [...ask.stocks ? [language === 'PT' ? 'Tokens de ações da Robinhood nas pools lidas. Preços dos tokens, não das ações.' :
    'Robinhood stock tokens in the pools read. Prices refer to onchain tokens, not underlying shares.'] : [], translate(language, onlyCoinGecko(from) ? 'Each figure is the listed pool\'s own (pool-level), not the token\'s across all its pools. Names and symbols are as CoinGecko reports them.' : 'Each figure is the listed pool\'s own (pool-level), not the token\'s across all its pools. Names and symbols are as the source reports them.'),
    ...rows.length && !full ? [translate(language, 'Mint addresses are shortened here; research a token to see its full mint.')] : [],
    ...coverageLines(view, language).map(line => line.replaceAll('Solana', network)), sourceLine(view.retrievedAt, view.stale, language, view.providers)];
  const next = !rows.length ? []
    : pick ? [translate(language, 'Several tokens can share a symbol or name, so FloFi never picks one by it. Say which one to research ("research the 1st") or paste its mint address.')]
    : [translate(language, 'Ask to research one ("research the 2nd") or to compare some ("compare 1 and 3").')];
  return [`### ${head}`, ...filters ? [filters] : [], body, ...counted, bullets(notes), ...next, `*${informational(language)}*`].join('\n\n');
}
/** The rows shown for a discovery: the number the person asked for (at most `MARKET_ROWS`), else all the view holds. */
export const shownRows = (view: MarketDiscoveryView, limit: number | null): readonly MarketPoolRow[] => limit === null ? view.rows : view.rows.slice(0, Math.min(limit, MARKET_ROWS));

const SECTION_LABEL: Readonly<Record<ResearchSection, string>> = { market: 'token market data', metadata: 'token info', pools: 'top pools', topHolders: 'top holders',
  history: 'price history', trades: 'recent trades' };
function unanswered(research: TokenResearch, language: Language): string[] {
  const answered = new Set(research.sections.filter(section => section.outcome === 'OK').map(section => section.section));
  const lines: string[] = [];
  for (const section of research.sections) {
    if (answered.has(section.section) || section.outcome === 'NOT_APPLICABLE' || lines.some(line => line.startsWith(translate(language, SECTION_LABEL[section.section])))) continue;
    const label = translate(language, SECTION_LABEL[section.section]);
    lines.push(section.reason === 'PLAN_REQUIRED' ? translate(language, '{0}: needs a paid CoinGecko plan (Analyst or above).', label)
      : section.outcome === 'NOT_FOUND' ? translate(language, '{0}: CoinGecko has no data.', label) : translate(language, '{0}: not available right now ({1}).', label, section.reason ?? 'UNAVAILABLE'));
  }
  return lines;
}
function factLines(research: TokenResearch, language: Language): string[] {
  const lines: string[] = [];
  for (const fact of research.observations) {
    const v = fact.values;
    switch (fact.code) {
      case 'MINT_AUTHORITY_PRESENT': lines.push(translate(language, 'Mint authority: present (CoinGecko).')); break;
      case 'MINT_AUTHORITY_ABSENT': lines.push(translate(language, 'Mint authority: none (CoinGecko).')); break;
      case 'FREEZE_AUTHORITY_PRESENT': lines.push(translate(language, 'Freeze authority: present (CoinGecko).')); break;
      case 'FREEZE_AUTHORITY_ABSENT': lines.push(translate(language, 'Freeze authority: none (CoinGecko).')); break;
      case 'HONEYPOT_YES': lines.push(translate(language, 'CoinGecko\'s honeypot flag: yes.')); break;
      case 'HONEYPOT_UNKNOWN': lines.push(translate(language, 'CoinGecko\'s honeypot flag: unknown.')); break;
      case 'GT_VERIFIED': lines.push(translate(language, 'GT Verified by CoinGecko.')); break;
      case 'GT_NOT_VERIFIED': lines.push(translate(language, 'Not GT Verified: CoinGecko has not vetted this token\'s info.')); break;
      case 'GT_SCORE': lines.push(translate(language, 'GT Score: {0} of 100 (CoinGecko).', countText(Number(v.gtScore), language))); break;
      case 'DEVELOPER_HOLDING': lines.push(translate(language, 'Developer address holds {0} of supply (CoinGecko).', pctText(Number(v.percentage), language))); break;
      case 'LAUNCHPAD_NOT_GRADUATED': lines.push(translate(language, 'Still on its launchpad bonding curve ({0} graduated).', pctText(v.graduationPercentage === null ? null : Number(v.graduationPercentage), language))); break;
      case 'HOLDER_SHARES_INCONSISTENT': lines.push(translate(language, 'The listed holder shares add up to more than the supply; no concentration figure is given.')); break;
      case 'RESERVE_TO_FDV': lines.push(translate(language, 'Its reserve across its pools is {0} of its FDV.', pctText(Number(v.percentage), language))); break;
      case 'OLDEST_POOL_READ': lines.push(translate(language, 'Oldest pool read: created {0} (the token may be older).', String(v.createdAt).slice(0, 10))); break;
      default: break;
    }
  }
  return lines;
}
const chainHolders = (research: TokenResearch) => Boolean(research.holders?.top) && sectionProvider(research, 'topHolders') === 'solana-rpc';
const dexMarket = (research: TokenResearch) => sectionProvider(research, 'market') === 'dexscreener';
function sampleLines(research: TokenResearch, language: Language): string[] {
  const lines: string[] = [];
  if (research.pools) lines.push(research.pools.morePages ? translate(language, 'Pools: the top {0} read; more pools exist.', String(research.pools.pools.length))
    : translate(language, 'Pools: the {0} pools read.', String(research.pools.pools.length)));
  if (research.trades) lines.push(research.trades.source === 'pool_trades' ? translate(language, 'Trades: the last ones of the most liquid pool read only (at most 300, past 24 hours).')
    : translate(language, 'Trades: the token\'s last ones across its pools (at most 300, past 24 hours).'));
  if (research.history) lines.push(research.history.source === 'pool_ohlcv' ? translate(language, 'History: one pool\'s chart (the most liquid read), not every pool.')
    : translate(language, 'History: CoinGecko\'s token chart, from its most liquid pool.'));
  if (research.holders) lines.push(chainHolders(research) ? translate(language, 'Holders: the owners of the token\'s 20 largest accounts, read from Solana; exchanges and pools among them are not labelled.')
    : translate(language, 'Holder data is in beta at CoinGecko; coverage and update times vary.'));
  return lines;
}
/** The deterministic answer to research on one token. */
/**
 * The deterministic answer to research on one token, as FloFi's Markdown (BUILD-FLOFI-UX-AUTOMATION-001): a heading with the exact mint, the
 * token-level figures as a list, the pools read as a table, then indicators, gaps and coverage as lists. CoinGecko's text is escaped.
 */
export function researchAnswer(view: MarketResearchView, language: Language, rich = false): string {
  const r = view.research, token = r.token ? refOf(r.token) : bare(r.identity.address);
  const blocks = [`### ${translate(language, '{0} on Solana · mint {1}', markdownText(tokenLabel(token, language)), `\`${r.identity.address}\``)}`];
  if (r.identity.chain !== SOLANA) blocks[0] = ['###', markdownText(tokenLabel(token, language)), '·', chainName(r.identity.chain), '·', r.identity.address].join(' ');
  if (view.kind === 'PARTIAL') blocks.push(translate(language, r.source.providers ? 'Partial research: some market data is not available (see below).' : 'Partial research: some CoinGecko data is not available (see below).'));
  const level = translate(language, dexMarket(r) ? 'Token-level (DEX Screener)' : 'Token-level (CoinGecko)');
  // P10 (web): the token-level figures as FloFi's card; the list below stays the answer where a block cannot be drawn or would not pass the
  // block's checks. (No chart: the chat's research view carries the history summary, not its candles.)
  const card = rich && r.market ? visualFence({ type: 'card', title: level,
    ...visualLabel(shownText(token.symbol, 20), 20) ? { asset: { symbol: visualLabel(shownText(token.symbol, 20), 20)!, ...r.identity.chain === SOLANA ? { mint: r.identity.address } : {} } } : {},
    items: [{ label: translate(language, 'Price'), value: r.market.priceUsd, format: 'usd' as const }, { label: translate(language, 'Market cap'), value: r.market.marketCapUsd, format: 'usd' as const },
      { label: 'FDV', value: r.market.fdvUsd, format: 'usd' as const }, { label: translate(language, 'Reserve across its pools'), value: r.market.totalReserveUsd, format: 'usd' as const },
      { label: translate(language, '24h volume'), value: r.market.volume24hUsd, format: 'usd' as const },
      ...r.holders?.count != null ? [{ label: translate(language, 'Holders'), value: r.holders.count, format: 'number' as const }] : []],
    ...r.market.marketCapUsd === null ? { note: translate(language, dexMarket(r) ? 'Market cap: not stated (DEX Screener does not verify the supply)' : 'Market cap: not verified by CoinGecko') } : {} }) : null;
  if (card) blocks.push(card);
  if (r.market && !card) blocks.push(`**${level}**\n${bullets([
    `${translate(language, 'Price')}: ${priceText(r.market.priceUsd, language)}`,
    `${translate(language, 'Market cap')}: ${r.market.marketCapUsd === null ? translate(language, dexMarket(r) ? 'not stated (DEX Screener does not verify the supply)' : 'not verified by CoinGecko') : usdText(r.market.marketCapUsd, language)}`,
    `FDV: ${usdText(r.market.fdvUsd, language)}`, `${translate(language, 'Reserve across its pools')}: ${usdText(r.market.totalReserveUsd, language)}`,
    `${translate(language, '24h volume')}: ${usdText(r.market.volume24hUsd, language)}`])}`);
  if (r.pools?.pools.length) {
    blocks.push(`**${translate(language, 'Top pools (pool-level): {0}', '').trim().replace(/:$/, '')}**`, table([translate(language, 'Pool'), 'DEX', translate(language, 'Liquidity'),
      translate(language, '24h volume')], ['l', 'l', 'r', 'r'], r.pools.pools.map(({ pool }) => [markdownText(shownInert(pool.name, 40) ?? translate(language, 'unnamed pool')),
      markdownText(shownInert(pool.dex?.name ?? pool.dex?.id ?? null, 30) ?? translate(language, 'unknown DEX')), usdText(pool.liquidityUsd, language), usdText(pool.volumeUsd.h24, language)])));
    const pools: string[] = [];
    if (r.pools.dexDistribution.length > 1) pools.push(translate(language, 'Share of the stated liquidity of the pools read: {0}', r.pools.dexDistribution
      .map(dex => `${markdownText(shownInert(dex.dexName, 30) ?? shownInert(dex.dexId, 30) ?? '')} ${pctText(dex.liquiditySharePercentage, language)}`).join(', ')));
    if (r.pools.transactions24h.buys !== null || r.pools.transactions24h.sells !== null) pools.push(translate(language, '24h transactions across the pools read: {0} buys, {1} sells.',
      countText(r.pools.transactions24h.buys, language), countText(r.pools.transactions24h.sells, language)));
    if (pools.length) blocks.push(bullets(pools));
  } else if (r.pools) blocks.push(translate(language, 'CoinGecko lists no pool for this token.'));
  const more: string[] = [];
  if (r.holders) {
    const buckets = r.holders.distribution?.map(bucket => `${bucket.bucket === 'rest' ? translate(language, 'rest') : bucket.bucket.replace('top_', 'top ').replace('_', '–')} ${pctText(bucket.percentage, language)}`);
    if (r.holders.count !== null || buckets?.length) more.push(translate(language, 'Holders (CoinGecko): {0}{1}', countText(r.holders.count, language), buckets?.length ? translate(language, '; share of supply by rank: {0}', buckets.join(', ')) : ''));
    const top = r.holders.top;
    if (top?.concentration.top1Percentage != null) {
      const label = shownInert(top.holders[0]?.label ?? null, 40);
      more.push(translate(language, chainHolders(r) ? 'Of the {0} largest holders read from Solana: the largest holds {1}{2}; the 10 largest {3}.' : 'Of the {0} largest holders CoinGecko lists: the largest holds {1}{2}; the 10 largest {3}.', String(top.concentration.holdersListed),
        pctText(top.concentration.top1Percentage, language), label ? ` (${markdownText(label)})` : '', pctText(top.concentration.top10Percentage, language)));
    }
  }
  if (r.history && r.history.summary.candles) {
    const h = r.history.summary;
    more.push(translate(language, 'Price history ({0} candles): {1} to {2}, open {3}, close {4} ({5}), high {6}, low {7}, volume {8}.', String(h.candles), h.from!.slice(0, 10),
      h.to!.slice(0, 10), priceText(h.open, language), priceText(h.close, language), pctText(h.changePercentage, language, true), priceText(h.high, language),
      priceText(h.low, language), usdText(h.volumeUsd, language)));
  }
  if (r.trades) {
    const t = r.trades.summary;
    more.push(translate(language, 'Recent trades read ({0}): {1} buys, {2} sells, {3} in volume, from {4} wallets{5}.', String(t.trades), String(t.buys), String(t.sells),
      usdText(t.volumeUsd, language), String(t.uniqueTraders), t.anomalous ? translate(language, '; {0} flagged anomalous by CoinGecko', String(t.anomalous)) : ''));
  }
  if (more.length) blocks.push(bullets(more));
  const program = tokenProgramText({ chain: r.identity.chain, program: view.program ?? null }, language);
  if (program) blocks.push(program);
  const facts = factLines(r, language), missing = unanswered(r, language);
  if (facts.length) blocks.push(`**${translate(language, 'Reported indicators:')}**\n${bullets(facts)}`);
  if (missing.length) blocks.push(`**${translate(language, 'Not available:')}**\n${bullets(missing)}`);
  blocks.push(`**${translate(language, 'Coverage:')}**\n${bullets([...sampleLines(r, language), sourceLine(r.retrievedAt, r.stale, language, r.source.providers)])}`,
    translate(language, 'An indicator that is absent or not stated is not evidence that the token is safe. Holder concentration includes exchanges, pools and treasuries, and does not by itself show fraud.'),
    `*${informational(language)}*`);
  return blocks.join('\n\n');
}
/**
 * Side by side, per token, the same figures; what one token lacks is said, never filled in. No order of FloFi's own. BUILD-FLOFI-UX-AUTOMATION-001:
 * a table, one column per token (by its position and shortened mint), one row per figure; a token FloFi could not read says why below it.
 */
/** Where native ETH's figures come from and when CoinGecko last updated them (never presented as fresher than stated). */
const nativeSource = (asset: import('./market-asset').MarketAsset, language: Language) => asset.updatedAt
  ? translate(language, 'Source: CoinGecko coin price (Ether), updated {0}.', timeText(asset.updatedAt))
  : translate(language, 'Source: CoinGecko coin price (Ether); CoinGecko stated no update time.');
const nativeNote = (language: Language) => language === 'PT'
  ? 'ETH nativo. Preço, volume e capitalização globais da CoinGecko. Sem dados de pool ou histórico de contrato.'
  : 'Native ETH. CoinGecko reports global price, volume and market cap. Pool data and contract history are unavailable.';
export function comparisonAnswer(tokens: readonly MarketTokenRef[], facts: CopilotMarketFacts, language: Language, rich = false): string {
  let earliest: string | null = null, stale = false;
  const unread: string[] = [], gaps: string[] = [], full = mintsCollide(tokens);
  const authority = (value: boolean | null | undefined) => value == null ? notStated(language) : value ? translate(language, 'present') : translate(language, 'none');
  const used: MarketProvider[] = [];
  const columns = tokens.map((asked, index) => {
    const read = facts.research?.find(item => sameToken(item, asked));
    if (read?.native) {
      gaps.push(nativeNote(language), nativeSource(read.native, language));
      return { token: asked, r: null, native: read.native };
    }
    if (!read?.view) { unread.push(`${index + 1}. ${tokenCell(asked, language, full)}: ${unavailableText(read?.unavailable ?? 'MARKET_DATA_UNAVAILABLE', language)}`); return { token: asked, r: null }; }
    const r = read.view.research;
    if (!earliest || r.retrievedAt < earliest) earliest = r.retrievedAt;
    stale ||= r.stale;
    used.push(...r.source.providers ?? ['coingecko' as const]);
    const missing = unanswered(r, language);
    if (missing.length) gaps.push(`${index + 1}. ${translate(language, 'Not available for this token:')} ${missing.join(' ')}`);
    const token = r.token ? refOf(r.token) : asked;
    return { token: read.view.program ? { ...token, program: read.view.program } : token, r };
  });
  const providers = marketProviders(used), other = onlyCoinGecko(providers) ? null : marketProviderNames(providers);
  const heading = `### ${(other ? translate(language, 'Side by side, from {0} (FloFi does not rank or recommend):', other) : translate(language, 'Side by side, from CoinGecko onchain data (FloFi does not rank or recommend):')).replace(/:$/, '')}`;
  // P05: each Solana token's program as FloFi read it on chain (only those read), in one line.
  const programs = columns.flatMap(column => chainOf(column.token) === SOLANA && column.token.program ? [`${markdownText(shownInert(column.token.symbol, 20) ?? shortMint(column.token.address))} ${column.token.program === 'TOKEN_2022' ? 'Token-2022' : 'SPL Token'}`] : []);
  const programLine = programs.length ? translate(language, 'Token program (read on chain): {0}. FloFi\'s Jupiter swap executes classic SPL tokens only; a Token-2022 token cannot be swapped in FloFi.', programs.join('; ')) : null;
  const value = (pick: (r: TokenResearch) => string, native?: (asset: import('./market-asset').MarketAsset) => string) =>
    columns.map(column => column.r ? pick(column.r) : column.native && native ? native(column.native) : '—');
  const rows: [string, string[]][] = [
    [translate(language, 'Price'), value(r => priceText(r.market?.priceUsd ?? null, language), asset => priceText(asset.usd, language))],
    [translate(language, 'Market cap'), value(r => r.market && r.market.marketCapUsd === null ? translate(language, dexMarket(r) ? 'not stated (DEX Screener does not verify the supply)' : 'not verified by CoinGecko') : usdText(r.market?.marketCapUsd ?? null, language), asset => usdText(asset.marketCapUsd, language))],
    ['FDV', value(r => usdText(r.market?.fdvUsd ?? null, language))],
    [translate(language, 'Reserve across its pools'), value(r => usdText(r.market?.totalReserveUsd ?? null, language))],
    [translate(language, '24h volume'), value(r => usdText(r.market?.volume24hUsd ?? null, language), asset => usdText(asset.volume24hUsd, language))],
    [translate(language, 'Holders'), value(r => countText(r.holders?.count ?? null, language))],
    [translate(language, 'Top 10 hold'), value(r => pctText(r.holders?.distribution?.find(bucket => bucket.bucket === 'top_10')?.percentage ?? null, language))],
    [translate(language, 'Price change over history'), value(r => pctText(r.history?.summary.changePercentage ?? null, language, true))],
    ['GT Score', value(r => r.metadata?.gtScore == null ? notStated(language) : countText(r.metadata.gtScore, language))],
    ['Mint authority', value(r => authority(r.metadata?.mintAuthority))],
    ['Freeze authority', value(r => authority(r.metadata?.freezeAuthority))],
  ];
  // P10 (web): the figures in FloFi's comparison card, the indicators FloFi states as words in a short table, and one line of source; the same
  // facts as the table below, which stays the answer where a block cannot be drawn (a chat channel) or would not pass the block's checks.
  if (rich) {
    const multichain = tokens.some(token => token.chain);
    const figures: { label: string; format: VisualFormat; pick: (r: TokenResearch) => number | null; native?: (asset: import('./market-asset').MarketAsset) => number | null }[] = [
      { label: translate(language, 'Price'), format: 'usd', pick: r => r.market?.priceUsd ?? null, native: asset => asset.usd },
      { label: translate(language, 'Market cap'), format: 'usd', pick: r => r.market?.marketCapUsd ?? null, native: asset => asset.marketCapUsd },
      { label: 'FDV', format: 'usd', pick: r => r.market?.fdvUsd ?? null },
      { label: translate(language, 'Reserve across its pools'), format: 'usd', pick: r => r.market?.totalReserveUsd ?? null },
      { label: translate(language, '24h volume'), format: 'usd', pick: r => r.market?.volume24hUsd ?? null, native: asset => asset.volume24hUsd },
      { label: translate(language, 'Holders'), format: 'number', pick: r => r.holders?.count ?? null },
      { label: translate(language, 'Top 10 hold'), format: 'percent', pick: r => r.holders?.distribution?.find(bucket => bucket.bucket === 'top_10')?.percentage ?? null },
      { label: translate(language, 'Price change over history'), format: 'percent', pick: r => r.history?.summary.changePercentage ?? null },
      { label: 'GT Score', format: 'number', pick: r => r.metadata?.gtScore ?? null },
    ];
    const read = figures.map(figure => ({ ...figure, values: columns.map(column => column.r ? figure.pick(column.r) : column.native && figure.native ? figure.native(column.native) : null) }));
    const shown = read.filter(row => row.values.some(value => value !== null)), absent = read.filter(row => row.values.every(value => value === null));
    const symbolOf = (token: MarketTokenRef) => visualLabel(shownText(token.symbol, 20) ?? shownText(token.name, 20), 20);
    // Protocol review: the tokens as READ decide whether titles need their short mint (pasted mints carry no symbol before the read); two
    // columns sharing a symbol, or with none, always show it, so a copycat never looks like the token it copies.
    const titles = columns.map(column => (symbolOf(column.token) ?? '').toLowerCase());
    const full = mintsCollide(columns.map(column => column.token)) || titles.some((title, index) => !title || titles.indexOf(title) !== index);
    const visual: Visual = { type: 'comparison', columns: columns.map(column => {
      const symbol = symbolOf(column.token), asset: VisualAsset | undefined = symbol ? { symbol, ...chainOf(column.token) === SOLANA && column.token.address !== 'native' ? { mint: column.token.address } : {} } : undefined;
      const title = [symbol ?? translate(language, 'unnamed token'), ...full ? [shortMint(column.token.address).replaceAll('`', '')] : [], ...multichain ? [chainName(column.token.chain)] : []].join(' · ');
      return { title: visualLabel(title, 60)!, ...asset ? { asset } : {} };
    }), rows: shown.map(row => ({ label: row.label, format: row.format, values: row.values })) };
    const card = shown.length ? visualFence(visual) : null;
    if (card || !shown.length) {
      const unverified = columns.flatMap(column => column.r?.market && column.r.market.marketCapUsd === null ? [markdownText(shownInert(column.token.symbol, 20) ?? translate(language, 'unnamed token'))] : []);
      const indicators = columns.some(column => column.r?.metadata) ? table(['', ...columns.map(column => markdownText(shownInert(column.token.symbol, 20) ?? translate(language, 'unnamed token')) + (full ? ` · ${shortMint(column.token.address)}` : ''))],
        ['l', ...columns.map(() => 'r' as const)], [[translate(language, 'Mint authority'), ...value(r => authority(r.metadata?.mintAuthority))],
          [translate(language, 'Freeze authority'), ...value(r => authority(r.metadata?.freezeAuthority))]]) : null;
      // The table's numbering is not shown on the card: a note names its token by symbol instead ("FAUCAT: …", never "2. …").
      const named = (line: string) => line.replace(/^(\d+)\. (?:Not available|Não disponível)?/u, (prefix, at: string) => {
        const column = columns[Number(at) - 1];
        if (!column) return prefix;
        const symbol = markdownText(shownInert(column.token.symbol, 20) ?? translate(language, 'unnamed token'));
        return prefix.length > at.length + 2 ? `${symbol}: ${prefix.slice(at.length + 2)}` : '';
      });
      const notes = [...unread.map(named), ...gaps.map(named), ...unverified.length ? [translate(language, other ? 'Market cap not stated or not verified for: {0}.' : 'Market cap not verified by CoinGecko for: {0}.', unverified.join(', '))] : [],
        ...absent.length ? [translate(language, 'Not available for any token: {0}.', absent.map(row => row.label).join(', '))] : [], ...programLine ? [programLine] : []];
      return [heading, ...card ? [card] : [],
        ...indicators ? [indicators] : [], ...notes.length ? [bullets(notes)] : [],
        [translate(language, other ? 'Each token\'s figures are its own source\'s; history is each token\'s own chart window.' : 'Token-level figures are CoinGecko\'s; history is each token\'s own chart window, holder shares are in beta.'), ...earliest ? [sourceLine(earliest, stale, language, providers)] : []].join(' '),
        translate(language, 'An indicator that is absent or not stated is not evidence that the token is safe. Holder concentration includes exchanges, pools and treasuries, and does not by itself show fraud.'),
        `*${informational(language)}*`].join('\n\n');
    }
  }
  const blocks = [heading,
    table(['', ...columns.map((column, index) => `${index + 1}. ${tokenCell(column.token, language, full) + (tokens.some(token => token.chain) ? ' · ' + chainName(column.token.chain) : '')}`)], ['l', ...columns.map(() => 'r' as const)],
      rows.map(([label, cells]) => [label, ...cells]))];
  if (unread.length || gaps.length || programLine) blocks.push(bullets([...unread, ...gaps, ...programLine ? [programLine] : []]));
  blocks.push(bullets([translate(language, other ? 'Each token\'s figures are its own source\'s; history is each token\'s own chart window.' : 'Token-level figures are CoinGecko\'s for each token; history is each token\'s own chart window, and holder shares are CoinGecko\'s distribution (beta).'),
    ...full ? [] : [translate(language, 'Mint addresses are shortened here; research a token to see its full mint.')], ...earliest ? [sourceLine(earliest, stale, language, providers)] : []]),
    translate(language, 'An indicator that is absent or not stated is not evidence that the token is safe. Holder concentration includes exchanges, pools and treasuries, and does not by itself show fraud.'),
    `*${informational(language)}*`);
  return blocks.join('\n\n');
}
const UNAVAILABLE: Readonly<Record<string, string>> = {
  MARKET_DATA_NOT_CONFIGURED: 'CoinGecko data is unavailable here.',
  // A key or plan CoinGecko refuses does not clear by waiting.
  MARKET_DATA_UNSUPPORTED_PLAN: 'CoinGecko data is unavailable here.', MARKET_DATA_PLAN_MISMATCH: 'CoinGecko data is unavailable here.',
  MARKET_DATA_UNAUTHORIZED: 'CoinGecko data is unavailable here.', MARKET_DATA_FORBIDDEN: 'CoinGecko data is unavailable here.',
  MARKET_DATA_QUOTA_RESERVED: 'This month\'s CoinGecko calls left are kept for prices that value balances and automations; this read was not made.',
  MARKET_DATA_RATE_LIMITED: 'CoinGecko is limiting requests right now; try again in a few minutes.',
  MARKET_DATA_PLAN_REQUIRED: 'This needs a paid CoinGecko plan (Analyst or above).',
  MARKET_DATA_TIMEOUT: 'CoinGecko did not answer in time.',
  MARKET_TOKEN_NOT_FOUND: 'CoinGecko has no data for this asset on the selected network.',
  MARKET_STOCK_REGISTRY_UNAVAILABLE: 'Robinhood Chain\'s official Stock Token registry cannot be read right now, so FloFi cannot tell stock tokens apart; nothing is shown in their place.',
  MARKET_DATA_INVALID_RESPONSE: 'CoinGecko\'s answer could not be read.',
  MARKET_REQUEST_INVALID: 'FloFi could not read that request.',
  MARKET_REQUEST_LIMITED: 'Too many market data requests from this connection right now. Try again in a minute.',
};
/** Why a read gave nothing (its closed code stays in the facts): nothing is shown in its place. */
export const unavailableText = (code: string, language: Language): string => UNAVAILABLE[code] ? translate(language, UNAVAILABLE[code]!)
  : translate(language, 'CoinGecko data is temporarily unavailable. No substitute data is shown.');
const UNSUPPORTED_TEXT: Readonly<Record<Extract<MarketLocalTurn, { kind: 'UNSUPPORTED' }>['reason'], string>> = {
  NETWORK: 'Specify the matching mainnet for each token (Solana, Base, Ethereum, Arbitrum One or Robinhood Chain).',
  NO_LIST: 'There is no list in this conversation to refer to yet. Ask for trending or new Solana tokens, or paste a mint address.',
  POSITION: 'That position is not in the list FloFi showed. Use a number from the list, or paste the mint address.',
  TOO_FEW: 'A comparison needs at least two tokens: name two positions from the list ("compare 1 and 3") or paste two mint addresses.',
};
export const marketUnsupportedText = (reason: keyof typeof UNSUPPORTED_TEXT, language: Language): string => translate(language, UNSUPPORTED_TEXT[reason]);
export function ambiguousAnswer(turn: Extract<MarketLocalTurn, { kind: 'AMBIGUOUS' }>, language: Language): { readonly text: string; readonly options: readonly string[] } {
  const lines = [translate(language, 'Several tokens in the list are called {0}; FloFi never picks one by its name or symbol:', shownInert(turn.name, 40) ?? ''),
    ...turn.candidates.map(({ position, token }) => `${position + 1}. ${tokenLabel(token, language)} · ${token.chain ? chainName(token.chain) + ' ·' : 'mint'} ${token.address}`),
    translate(language, 'Which one? Say "research the 2nd" or paste the mint address.')];
  return { text: lines.join('\n'), options: turn.candidates.slice(0, 4).map(({ position }) => translate(language, 'Research #{0}', String(position + 1))) };
}

/**
 * The answer to a market turn from the facts read this message, or the read FloFi needs first. `context` is what the next message may refer to.
 * When the surface already read this message (`facts` present) and still lacks the answer, FloFi says what it could not read (no second read).
 */
/**
 * CG-009: a list that is carried over stays the list of the wallet it was read for (a portfolio answer's holdings), so another connected wallet, or
 * none, still drops it after a research or a comparison of one of those holdings.
 */
const ownerOf = (previous: MarketContext | null): Pick<MarketContext, 'portfolio'> => previous?.portfolio ? { portfolio: previous.portfolio } : {};
export function marketAnswer(turn: Exclude<MarketLocalTurn, { kind: 'UNSUPPORTED' | 'AMBIGUOUS' }>, facts: CopilotMarketFacts | undefined, previous: MarketContext | null,
  language: Language, rich = false): { readonly text: string; readonly read?: CopilotMarketRead; readonly context?: MarketContext } {
  if (turn.kind === 'DISCOVER') {
    const asks = discoveryAsks(turn.ask);
    if (asks.length > 1) {
      if (!facts) return { text: '', read: { kind: 'DISCOVER', ask: turn.ask } };
      const list: MarketTokenRef[] = [];
      const blocks = asks.map(ask => {
        const item = facts.discoveries?.find(entry => entry.key === marketAskKey(ask));
        if (!item?.view) return chainName(ask.chain) + ' · ' + unavailableText(item?.unavailable ?? 'MARKET_DATA_UNAVAILABLE', language);
        const limit = turn.limit ?? null;
        const text = discoveryAnswer(item.view, ask, language, false, limit, list.length);
        list.push(...shownRows(item.view, limit).map(row => row.token));
        return text;
      });
      return { text: blocks.join('\n\n'), context: { list, ask: turn.ask, focus: [] } };
    }
    const sameScope = previous && [...previous.list, ...previous.focus].every(token => chainOf(token) === (turn.ask.chain ?? SOLANA));
    const fallback = sameScope ? previous : { list: [], ask: turn.ask, focus: [] };
    const key = marketAskKey(turn.ask), found = facts?.discoveries?.find(item => item.key === key);
    if (!found) return facts ? { text: unavailableText('MARKET_DATA_UNAVAILABLE', language) } : { text: '', read: { kind: 'DISCOVER', ask: turn.ask } };
    // CG-005: a list that could not be read leaves an empty one to refer to (unless an earlier list stands), so "the second token" is said to have none.
    if (!found.view) return { text: unavailableText(found.unavailable ?? 'MARKET_DATA_UNAVAILABLE', language), context: fallback };
    // Only the rows shown can be referred to ("the 6th" after a list of five is not in it).
    const list = shownRows(found.view, turn.limit ?? null).map(row => row.token);
    return { text: discoveryAnswer(found.view, turn.ask, language, turn.pick === true, turn.limit ?? null),
      context: list.length ? { list, ask: turn.ask, focus: [] } : fallback };
  }
  const tokens = turn.kind === 'RESEARCH' ? [turn.token] : turn.tokens;
  const found = tokens.map(token => facts?.research?.find(item => sameToken(item, token)));
  if (found.some(item => !item)) return facts ? { text: unavailableText('MARKET_DATA_UNAVAILABLE', language) } : { text: '', read: { kind: 'RESEARCH', addresses: tokens.map(token => token.address),
    ...tokens.some(token => chainOf(token) !== SOLANA) ? { chains: tokens.map(chainOf) } : {}, ...turn.kind === 'RESEARCH' && turn.days ? { days: turn.days } : {} } };
  const focus = tokens.map((token, index) => {
    const view = found[index]?.view, read = view?.research.token, ref = read ? refOf(read) : token;
    return view?.program ? { ...ref, program: view.program } : ref;
  });
  const context: MarketContext = { list: previous?.list ?? [], ask: previous?.ask ?? null, focus, ...ownerOf(previous) };
  if (turn.kind === 'RESEARCH') {
    const read = found[0]!;
    if (read.native) return { text: [`### ETH · ${chainName(turn.token.chain)}`, nativeNote(language),
      `${translate(language, 'Price')} · ${priceText(read.native.usd, language)} · 24h ${pctText(read.native.change24h, language, true)}`, nativeSource(read.native, language),
      `*${informational(language)}*`].join('\n\n'), context };
    if (read.unavailable === 'MARKET_TOKEN_NOT_FOUND' && chainOf(turn.token) === SOLANA)
      return { text: translate(language, 'CoinGecko has no data for this mint on Solana.'), context };
    return { text: read.view ? researchAnswer(read.view, language, rich) : unavailableText(read.unavailable ?? 'MARKET_DATA_UNAVAILABLE', language), context };
  }
  return { text: comparisonAnswer(tokens, facts!, language, rich), context };
}
