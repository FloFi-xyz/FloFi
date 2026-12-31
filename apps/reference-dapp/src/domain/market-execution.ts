// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-005: Intelligence to Execution. A request to swap, buy, sell or bridge that names a token from this conversation's market data ("swap 10 USDC
 * into the second token", "buy $20 of the token we just analyzed", "compre 5 USDC de cada um dos três primeiros tokens", "bridge 20 USDC from Base
 * to Solana and swap it into the token we just analyzed") is read here, deterministically:
 *
 *  - Identity: the token(s) by their exact chain and address from `MarketContext` (CG-004): a position in the list FloFi showed, the token researched
 *    or compared last, a mint pasted that the context holds, or a symbol that exactly one token of the context carries. Several tokens sharing a
 *    symbol, or a position that means one token in the list and another in the comparison, are asked about; nothing is resolved by a symbol
 *    lookup outside the context, and nothing is substituted.
 *  - The rest is what the person wrote (amount, the asset spent or received, the network the funds come from), read as written; FloFi's existing
 *    workflow authoring grounds, plans and proposes it exactly as any request (Review, wallet signing and execution unchanged).
 *  - A request with no market reference is not read here: its routing is unchanged.
 *
 * Pure: no network, wallet, clock or model. It decides no support, route, quote or price. Copy is English with its Portuguese in
 * `i18n/pt-market-execution.ts` (`translate`).
 */
import { SOLANA_MAINNET_CHAIN, solanaTokenByMint } from '@defi-workflow-engine/action-registry';
import { exactCatalogSymbol, resolveAssetReference, officialCatalogLoaded } from './asset-catalogs';
import { solanaDisplayAsset } from './solana-asset-catalog';
import { onchainTokenIdentity } from './onchain-market';
import { translate } from '../i18n/translate';
import { UNSUPPORTED_MARKET_NETWORK, ORDINAL_WORDS, marketNetworksMentioned, mintsIn, shownText, tokenLabel, withoutNetworkIdioms, type MarketContext, type MarketTokenRef } from './market-intelligence-chat';
import { nativeCoinOf, copilotNetworksMentioned, networkIdentity, networkOfCopilot } from './network-registry';

type Language = 'EN' | 'PT';
/** Source or destination of a cross-chain market request. */
export type MarketFundsNetwork = 'SOLANA' | 'BASE' | 'ARBITRUM' | 'ETHEREUM' | 'ROBINHOOD';
/** Exported for the test that goes through every explicit list. */
export const FUNDS_NETWORKS: readonly MarketFundsNetwork[] = ['SOLANA', 'BASE', 'ARBITRUM', 'ETHEREUM', 'ROBINHOOD'];
/**
 * What the person asked to do with the token(s): BUY spends `asset` to receive each token, SELL spends the token to receive `asset`, PAIR spends
 * the first of two tokens to receive the second on its network. `amount` and `asset` exactly as written (null when not written; "$20" is an amount
 * without an asset). `network`: the other network named, if any.
 */
export type MarketOrder = {
  readonly direction: 'BUY' | 'SELL' | 'PAIR'; readonly crossChain: boolean; readonly amount: string | null; readonly asset: string | null;
  readonly network: MarketFundsNetwork | null;
};
/**
 * The order and token(s) of the market request FloFi answered just before: the next message saying "instead" ("use 25 USDC instead", "the third
 * token instead", "faça da Base em vez disso") keeps what it does not restate. Kept for that next message only.
 */
export type MarketOrderMemory = MarketOrder & { readonly tokens: readonly MarketTokenRef[] };
export type MarketExecutionRead =
  | { readonly kind: 'ORDER'; readonly order: MarketOrder; readonly tokens: readonly MarketTokenRef[]; readonly kept: readonly ('amount' | 'asset' | 'network')[] }
  | { readonly kind: 'AMBIGUOUS'; readonly candidates: readonly MarketTokenRef[] }
  | { readonly kind: 'UNSUPPORTED'; readonly reason: 'NO_LIST' | 'POSITION' | 'NO_FOCUS' | 'TOO_MANY' | 'NETWORK_CONFLICT' | 'CATALOG' | 'UNLISTED' | 'DECIMALS' | 'UNITS' | 'EXACT_OUT' | 'LABEL' | 'SYMBOL' };
/** The most listed market tokens one buy/sell request may name (an explicit refusal past it, never a silent drop; separate from `COPILOT_LIMITS.maxActions`). */
export const MARKET_ORDER_TOKENS = 3;

// ---------------------------------------------------------------------------------------------------------------- words
const word = (source: string) => new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${source})(?![\p{L}\p{N}])`, 'iu');
// Only the operations that move into or out of a token; sends, lending and staking keep their routing.
const VERB = word(String.raw`swap|buy|sell|trade|bridge|convert|exchange|ape(?:\s+into)?|compr(?:a|ar|e|o)|vend(?:a|er|e|o)|troc(?:a|ar|o)|troqu(?:e|em)|convert(?:a|er|e)|fa[çc]a\s+(?:uma\s+)?ponte|ponte`);
const SELL = word(String.raw`sell|vend(?:a|er|e|o)`);
const BUY = word(String.raw`buy|ape(?:\s+into)?|compr(?:a|ar|e|o)`);
/** Two tokens and these words: one swap from the first named into the second ("swap 1000 BONK for WIF", "troque 1000 do primeiro pelo segundo"). */
const INTO = word(String.raw`into|to|for|pelo|pela|por|para|em`);
/** A purchase names what it receives first and what it pays with after: "buy the second token with the first". */
const PAY_WITH = word(String.raw`with|using|paying|com|usando|pagando`);
const EACH = word(String.raw`each|every|both|cada|ambos|ambas`);
/** "into the second and third tokens" is two purchases, never a swap between them. */
const AND = word(String.raw`and|e|&`);
const BRIDGE = word(String.raw`bridge|cross[\s-]?chain|ponte`);
// "Instead" / "em vez disso": a change of the last market request; what it does not restate is kept.
// A condition: "when ..." with a price, or "when / if ..." with a movement of the price ("with 1% slippage if possible" is neither).
const WHENEVER = word(String.raw`when|once|as\s+soon\s+as|whenever|quando|assim\s+que|sempre\s+que`);
const IF = word(String.raw`if|in\s+case|se|caso`);
const MOVES = word(String.raw`above|over|below|under|exceeds?|reach(?:es)?|hits?|gets\s+to|touch(?:es)?|is\s+at|drops?|falls?|declines?|rises?|climbs?|gains?|jumps?|goes\s+(?:up|down)|` +
  String.raw`acima\s+de|abaixo\s+de|passar?\s+de|ultrapass\w*|superar|ating\w*|cheg\w+\s+a|bater|bate|alcan[çc]\w*|cai|cair|caiu|desce|descer|sobe|subir|subiu|valoriz\w*|desvaloriz\w*|recua\w*|dips?`);
const PRICED = /(?:US\$|\$)\s*\d|\d\s*%|\d\s*(?:usd|dollars?|d[óo]lares?)(?![\p{L}])/iu;
const INSTEAD = word(String.raw`instead|rather|em\s+vez(?:\s+disso)?|ao\s+inv[ée]s(?:\s+disso)?|no\s+lugar(?:\s+dele|\s+dela)?`);
// CG-009: a portfolio answer lists holdings ("the first holding", "o segundo ativo").
const NOUN = String.raw`(?:tokens?|coins?|moedas?|ones?|items?|results?|resultados?|pools?|holdings?|assets?|ativos?)`;
const COUNT: Readonly<Record<string, number>> = { two: 2, three: 3, four: 4, five: 5, dois: 2, duas: 2, 'três': 3, tres: 3, quatro: 4, cinco: 5 };
const COUNT_WORDS = String.raw`\d{1,2}|two|three|four|five|dois|duas|tr[êe]s|quatro|cinco`;
// "the first three tokens", "top 3", "os três primeiros", "cada um dos 3 primeiros tokens".
const FIRST_N = word(String.raw`(?:top|first)\s+(${COUNT_WORDS})|(?:(?:os|as|dos|das)\s+)?(${COUNT_WORDS})\s+primeir[oa]s|primeir[oa]s\s+(${COUNT_WORDS})`);
// The comparison, named as such: "the second one we compared", "o segundo dos comparados", "of them".
const COMPARED = word(String.raw`compared|comparad[oa]s?|(?:que\s+)?compar(?:amos|ei|ou)|of\s+them|deles|delas`);
const LISTED = word(String.raw`(?:on|in|of|from)\s+(?:the\s+)?list|listed|da\s+lista|na\s+lista|listad[oa]s?`);
// The token researched or compared last, in the singular and in the plural.
const FOCUS_ONE = word(String.raw`(?:the|that|this)\s+(?:token|coin|one|tokenized\s+stock)\s+(?:(?:that\s+)?(?:we|you|i)\s+)?(?:just\s+)?(?:analy[sz]ed|researched|looked\s+(?:at|into)|checked|discussed|compared)|the\s+(?:analy[sz]ed|researched)\s+(?:token|coin)|(?:this|that|the\s+same)\s+(?:(?:base|ethereum|arbitrum(?:\s+one)?|robinhood(?:\s+chain)?|solana)\s+)?(?:token|coin|stock)|(?:o|a|pelo|pela|no|na|do|da)\s+(?:token|moeda)\s+(?:que\s+)?(?:(?:n[óo]s|voc[êe]|eu)\s+)?(?:acab(?:amos|ou|ei)\s+de\s+)?(?:analis|pesquis|compar|olh|v)\w*|(?:token|moeda)\s+(?:analisad|pesquisad)[oa]|(?:esse|este|nesse|neste|desse|deste|pelo\s+mesmo|o\s+mesmo|mesmo)\s+(?:token|moeda)|(?:essa|esta|nessa|nesta|dessa|desta|pela\s+mesma|a\s+mesma)\s+moeda`);
const FOCUS_ALL = word(String.raw`(?:the\s+)?(?:tokens|coins|ones)\s+(?:(?:that\s+)?(?:we|you|i)\s+)?(?:just\s+)?(?:compared|analy[sz]ed|researched)|both(?:\s+of\s+them)?|each\s+of\s+them|(?:os|as|dos|das|nos|nas)\s+(?:tokens|moedas|dois|duas)\s+(?:que\s+)?(?:(?:n[óo]s|voc[êe]|eu)\s+)?(?:acab(?:amos|ou|ei)\s+de\s+)?(?:compar|analis|pesquis)\w*|ambos|ambas|cada\s+um\s+deles|cada\s+uma\s+delas`);
const NOT_A_TOKEN = new Set(['SOL', 'USDC', 'USDT', 'ETH', 'WETH', 'BTC', 'WBTC', 'CBBTC', 'DAI', 'USD', 'USDG', 'THE', 'IT', 'A', 'AN', 'OF', 'TO', 'O', 'E', 'DE', 'DO', 'DA', 'EM', 'NA', 'NO',
  'ME', 'MY', 'ON', 'IN', 'FOR', 'POR', 'PARA', 'AND', 'OR', 'BASE', 'SOLANA', 'TOKEN', 'TOKENS', 'COIN', 'ONE', 'SWAP', 'BUY', 'SELL', 'BRIDGE']);
// Units that follow a number without being an asset ("5 bps", "3 tokens", "20 dollars").
const NOT_AN_ASSET = new Set(['bps', 'bp', 'x', 'k', 'm', 'mil', 'mi', 'tokens', 'token', 'coins', 'coin', 'moedas', 'moeda', 'of', 'de', 'do', 'da', 'each', 'cada', 'dollars', 'dollar',
  'd\u00f3lares', 'dolares', 'd\u00f3lar', 'dolar', 'usd', 'reais', 'percent', 'first', 'primeiros', 'primeiras', 'top', 'ones', 'into', 'in', 'em', 'para', 'por', 'pelo', 'pela',
  'for', 'to', 'on', 'na', 'no', 'from', 'and', 'e', 'h', 'hours', 'horas', 'days', 'dias']);
// Portuguese words of these requests that the chat's language reading does not list ("Troque 10 USDC pelo segundo token").
const PT_CUES = word(String.raw`troqu(?:e|em)|troc(?:a|ar)|compr(?:e|ar)|vend(?:a|er)|pel[oa]|segund[oa]|terceir[oa]|primeir[oa]s?|[úu]ltim[oa]|cada|moedas?|em\s+vez|analisad[oa]|pesquisad[oa]`);
const EN_CUES = word(String.raw`the|into|of|from|with|instead|each|first|second|third|last`);
/** Portuguese when these words say so and no English function word does; else null (the conversation's language stands). */
export const marketRequestLanguage = (text: string): Language | null => PT_CUES.test(text) && !EN_CUES.test(text) ? 'PT' : null;
const KNOWN_ASSET = /(?<![\p{L}\p{N}$])(USDC|USDT|USDG|SOL|ETH|WETH|WBTC|cbBTC|DAI)(?![\p{L}\p{N}])/iu;
type Identity = Pick<MarketTokenRef, 'chain' | 'address' | 'decimals'>;
const chainOf = (token: Identity) => token.chain ?? SOLANA_MAINNET_CHAIN;
const addressOf = (token: Identity) => chainOf(token) === SOLANA_MAINNET_CHAIN ? token.address : token.address.toLowerCase();
const sameToken = (a: Identity, b: Identity) => chainOf(a) === chainOf(b) && addressOf(a) === addressOf(b);
export function marketTokenNetwork(token: Identity): MarketFundsNetwork | null {
  return marketFundsNetwork(chainOf(token));
}
export function marketFundsNetwork(chain: string): MarketFundsNetwork | null {
  const identity = networkIdentity(chain);
  return identity?.chain === chain && identity.environment === 'MAINNET'
    ? FUNDS_NETWORKS.find(id => identity.copilot === id) ?? null : null;
}

/**
 * Exact input to the existing planner. An EVM direct swap needs an asset in that chain's catalog. The universal bridge additionally
 * accepts an exact contract with stated decimals, checked on chain at simulation. A provider label can never select an asset.
 */
export function marketStrategyAsset(token: Identity, crossChain = false): string | null {
  const network = marketTokenNetwork(token), chain = chainOf(token);
  if (!network) return null;
  const native = token.address === 'native';
  if (!native && !onchainTokenIdentity(chain, token.address)) return null;
  if (network === 'SOLANA') {
    const known = solanaTokenByMint(token.address);
    const decimals = known?.decimals ?? solanaDisplayAsset(token.address)?.decimals ?? token.decimals;
    if (native) return token.decimals == null || token.decimals === 9 ? 'SOL' : null;
    if (decimals == null || token.decimals != null && decimals !== token.decimals) return null;
    return known?.symbol ?? `${token.address}@${decimals}`;
  }
  const found = resolveAssetReference(chain, native ? nativeCoinOf(chain)?.symbol ?? '' : token.address);
  if (found.kind === 'FOUND') {
    const { asset } = found;
    if (token.decimals != null && token.decimals !== asset.decimals) return null;
    if (native) return asset.kind === 'NATIVE' ? asset.symbol : null;
    if (found.by !== 'ADDRESS' || asset.address !== addressOf(token)) return null;
    if (!crossChain && !exactCatalogSymbol(chain, token.address, asset.decimals)) return null;
    return `${asset.address}@${asset.decimals}`;
  }
  return !native && crossChain && token.decimals != null && Number.isInteger(token.decimals) && token.decimals >= 0 && token.decimals <= 36
    ? `${addressOf(token)}@${token.decimals}` : null;
}

export function marketAssetFailure(token: Identity, crossChain: boolean): 'DECIMALS' | 'CATALOG' | 'UNLISTED' | 'SYMBOL' {
  if (crossChain || chainOf(token) === SOLANA_MAINNET_CHAIN || token.address === 'native') return 'DECIMALS';
  const found = resolveAssetReference(chainOf(token), token.address);
  if (found.kind !== 'FOUND') return officialCatalogLoaded(chainOf(token)) ? 'UNLISTED' : 'CATALOG';
  // Listed at these decimals, but its catalog symbol does not name it alone: the canonical strategy cannot carry it by symbol.
  return token.decimals == null || token.decimals === found.asset.decimals ? 'SYMBOL' : 'DECIMALS';
}

/** An amount as written: "10", "0.5", "1,5" (one and a half). "1,000" and "1.000" read two ways, so they are left for FloFi to ask about. */
function amountWritten(digits: string): string | null {
  if (/^\d+$/.test(digits)) return digits;
  if (/^\d{1,3}[.,]\d{3}$/.test(digits) || !/^\d+[.,]\d+$/.test(digits)) return null;
  return digits.replace(',', '.');
}
/**
 * CG-009: "swap 1000 of the third token into SOL", "troque 1000 do terceiro token por USDC", "swap 1000 Bonk to USDC": the amount written is the
 * market token's own, so the token is what is spent (a sale), whatever the verb. Never with a buying word ("buy 1000 of ..." keeps its reading).
 */
function verifiedSymbol(token: MarketTokenRef): string | null {
  if (chainOf(token) === SOLANA_MAINNET_CHAIN) return token.symbol;
  if (token.address === 'native') return nativeCoinOf(chainOf(token))?.symbol ?? null;
  return exactCatalogSymbol(chainOf(token), token.address, token.decimals ?? null);
}
/** An exact EVM contract or Solana mint as written (never an amount). */
const ADDRESS_WRITTEN = /(?<![A-Za-z0-9])(?:0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})(?![A-Za-z0-9])/g;
const SLIPPAGE_WORD = String.raw`(?:slippage|slip|deslizamento|derrapagem|toler(?:ance|[aâ]ncia))`;
const RATE = String.raw`\d+(?:[.,]\d+)?\s*(?:%|percent\b|por\s+cento\b|bps?\b|basis\s+points?\b|pontos?\s+(?:de\s+)?base\b)`;
/** A slippage tolerance as written: "with 1% slippage", "slippage of 50 bps", "com 0,5% de deslizamento". */
const SLIPPAGE_WRITTEN = new RegExp(String.raw`(?:(?:max(?:imum)?|m[aá]xim[oa])\s+)?${RATE}\s*(?:(?:of|de)\s+)?(?:(?:max(?:imum)?|m[aá]xim[oa])\s+)?${SLIPPAGE_WORD}`
  + String.raw`|${SLIPPAGE_WORD}\s*(?:(?:of|de|at|em|is|up\s+to|até|max(?:imum)?|:|=)\s*)*(?:${RATE}|\d+(?:[.,]\d+)?)`, 'giu');
/** A CoinGecko label of an EVM token the swap catalog does not confirm, written as the unit of an amount ("1000 PEPE"). */
function unverifiedLabelWritten(text: string, token: MarketTokenRef): boolean {
  const label = token.symbol?.trim();
  // No exemption for a well-known symbol: a clone labelled "USDT" is exactly the label that must never read as real USDT.
  if (chainOf(token) === SOLANA_MAINNET_CHAIN || token.address === 'native' || !label || label.length < 2 || verifiedSymbol(token) !== null) return false;
  return new RegExp(String.raw`\d\s*\$?${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\p{L}\p{N}])`, 'iu').test(text);
}
function spendsToken(text: string, tokens: readonly MarketTokenRef[]): boolean {
  if (BUY.test(text)) return false;
  const known = (value: string) => new RegExp(`^(?:${KNOWN_ASSET.source})$`, 'iu').test(value);
  // "50 of my USDC into the second token" spends USDC (a purchase): only an amount of the market token itself is a sale.
  const of = /(?<![\p{L}\p{N}.,$#])\d+(?:[.,]\d+)*\s+(?:of|do|da|de|dos|das|desse|deste|dessa|desta)\s+(?:(?:my|the|meu|minha|meus|minhas|o|a|os|as)\s+)?([\p{L}\p{N}$]+)/iu.exec(text);
  if (of && !known(of[1]!)) return true;
  // The first amount written with an asset says what is spent: "2 SOL for 1000 Bonk" spends SOL, "1000 Bonk to USDC" spends Bonk. A verified
  // asset's symbol is that asset, whatever a listed token calls itself.
  const symbols = new Set(tokens.map(token => verifiedSymbol(token)?.toLowerCase()));
  for (const match of text.matchAll(/(?<![\p{L}\p{N}.,$#])\d+(?:[.,]\d+)*\s*([A-Za-z][A-Za-z0-9]{0,19})(?![\p{L}\p{N}])/gu)) {
    if (known(match[1]!)) return false;
    if (symbols.has(match[1]!.toLowerCase())) return true;
  }
  return false;
}
/** The amount and the asset the person wrote ("10 USDC", "$20", "1,5 SOL"), the asset alone ("swap USDC into …"), or nothing. */
const USD_AMOUNT = /(?:us\$|\$)\s*(\d+(?:[.,]\d+)*)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}.,])(\d+(?:[.,]\d+)*)\s*(?:dollars?|d[óo]lares?|usd)(?![\p{L}\p{N}])/iu;
function amountAndAsset(text: string, tokens: readonly MarketTokenRef[], direction: 'BUY' | 'SELL'): { amount: string | null; asset: string | null } {
  const tokenSymbols = new Set(tokens.map(token => verifiedSymbol(token)?.toLowerCase()));
  let amount: string | null = null, asset: string | null = null;
  for (const match of text.matchAll(/(?<![\p{L}\p{N}.,$#])(\d+(?:[.,]\d+)*)\s*([A-Za-z][A-Za-z0-9]{0,9})(?![\p{L}\p{N}])/gu)) {
    const unit = match[2]!.toLowerCase();
    if (NOT_AN_ASSET.has(unit) || /^(?:st|nd|rd|th)$/.test(unit)) continue;
    // "Sell 1000 WOJAK": the number is the token's own amount; the asset received is written elsewhere.
    if (tokenSymbols.has(unit)) { if (direction === 'SELL') amount = amountWritten(match[1]!); continue; }
    amount = amountWritten(match[1]!); asset = match[2]!;
    break;
  }
  if (amount === null) {
    const usd = USD_AMOUNT.exec(text);
    if (usd) amount = amountWritten((usd[1] ?? usd[2])!);
    // "Sell 1000 of the second token": a bare number is the token's amount; a position ("token 2", "the first 3") never is.
    // A percentage or basis points ("50 bps", "1 %") is never a quantity of the token.
    else if (direction === 'SELL') for (const bare of text.matchAll(/(?<![\p{L}\p{N}.,$#])(\d+(?:[.,]\d+)*)(?![\p{L}\p{N}%]|[.,]\d|\s*(?:%|percent\b|por\s+cento\b|bps?\b|basis\s+points?\b|pontos?\s+(?:de\s+)?base\b))/giu)) {
      if (/(?:token|item|number|n[úu]mero|top|first|#)\s*$/iu.test(text.slice(0, bare.index)) || /^\s*(?:primeir|tokens?\b|coins?\b|moedas?\b)/iu.test(text.slice(bare.index + bare[0].length))) continue;
      amount = amountWritten(bare[1]!); break;
    }
  }
  if (asset === null) {
    const known = KNOWN_ASSET.exec(text);
    if (known && !tokenSymbols.has(known[1]!.toLowerCase())) asset = known[1]!;
  }
  return { amount, asset };
}
// A network attached to the token cannot redirect it. A different network needs explicit funding or delivery language.
function otherNetwork(written: string, target: MarketFundsNetwork, sell: boolean): MarketFundsNetwork | null | 'CONFLICT' {
  if (UNSUPPORTED_MARKET_NETWORK.test(written))
    return 'CONFLICT';
  const text = withoutNetworkIdioms(written), named = copilotNetworksMentioned(text).filter(id => id !== target);
  if (!named.length) return null;
  const other = FUNDS_NETWORKS.find(id => named[0] === id);
  if (!other || named.length !== 1) return 'CONFLICT';
  const at = networkOfCopilot(other).mention!.exec(text)?.index ?? -1;
  const before = text.slice(0, at);
  // "from Base"; in Portuguese "de/da/do Base" is funding only after an asset or amount, or a funds verb ("10 USDC da Base", "vindo da Base"):
  // "o segundo token da Base" names the token's own network, which never redirects the order.
  const from = /(?:from|desde)\s+(?:the\s+)?$/i.test(before) || /(?:\b(?:USDC|USDG|USDT|ETH|WETH|SOL|WBTC|cbBTC|DAI)|\d)\s+(?:de|da|do)\s+$/i.test(before)
    || /(?:saindo|vindo|partir|usando|com\s+fundos)\s+(?:de|da|do)\s+$/i.test(before);
  const destination = /(?:to|para)\s+(?:the\s+)?$/i.test(before);
  if (sell ? from : destination) return 'CONFLICT';
  if (BRIDGE.test(text) || (sell ? destination : from)) return other;
  const locatedAsset = /\b(?:USDC|USDG|USDT|ETH|WETH|SOL|WBTC|cbBTC|DAI)\s+(?:on|in|na|no|em)\s+$/i.test(before);
  return locatedAsset ? other : 'CONFLICT';
}

// ---------------------------------------------------------------------------------------------------------------- references
type Found = { readonly tokens: readonly MarketTokenRef[] } | Exclude<MarketExecutionRead, { kind: 'ORDER' }> | null;
const unique = (tokens: readonly MarketTokenRef[]) => tokens.filter((token, index, all) => all.findIndex(other => sameToken(other, token)) === index);
/** Positions written with their noun ("the second token", "o segundo token", "#2", "token 2", "the last one"), 0-based, in the order written. */
function ordinalsWritten(text: string, length: number): number[] {
  const found: { at: number; index: number }[] = [];
  for (const [pattern, index] of [...ORDINAL_WORDS, ['last|[úu]ltim[oa]', -1] as const]) {
    const ordinal = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${pattern})\s+(?:${NOUN}|(?:on|in|of|from)\s+(?:the\s+)?list|da\s+lista|na\s+lista|listad[oa])(?![\p{L}\p{N}])`, 'giu');
    for (const match of text.matchAll(ordinal)) found.push({ at: match.index, index: index < 0 ? length - 1 : index });
  }
  for (const match of text.matchAll(/(?:#\s*|(?<![\p{L}])(?:token|item|n[úu]mero|number)\s+#?)(\d{1,2})(?![\p{N}\p{L}])/giu)) {
    const index = Number(match[1]) - 1;
    if (index >= 0) found.push({ at: match.index, index });
  }
  return [...new Set(found.sort((a, b) => a.at - b.at).map(item => item.index))];
}
// Only a network attached to the asset itself can settle an otherwise ambiguous address or symbol.
// Funding words ("from Base") never select the destination token.
function scopedMatches(text: string, value: string, candidates: MarketTokenRef[]): MarketTokenRef[] {
  if (candidates.length < 2) return candidates;
  const named = marketNetworksMentioned(text);
  if (named.length !== 1) return candidates;
  const at = networkOfCopilot(named[0]!).mention!.exec(text)?.index;
  if (at === undefined || !new RegExp(String.raw`(?:^|[^\p{L}\p{N}])${value.replace(/[.]/g, '\\.')}\s+(?:on|in|na|no|em)\s+$`, 'iu').test(text.slice(0, at)))
    return candidates;
  const same = candidates.filter(token => marketTokenNetwork(token) === named[0]);
  return same.length ? same : candidates;
}

export function marketReferences(text: string, context: MarketContext | null): Found {
  // No market answer in this conversation: nothing here can refer to one (the request keeps its routing).
  if (!context) return null;
  const list = context?.list ?? [], focus = context?.focus ?? [], known = unique([...list, ...focus]);
  // A pasted mint: the token the context holds for it. "mint@decimals" is the person's own exact reference (the existing grammar reads it), and a
  // mint this conversation never listed or researched keeps its routing.
  const mints = mintsIn(text);
  if (mints.length) {
    if (mints.some(mint => (mint.startsWith('0x') ? text.toLowerCase() : text).includes(`${mint}@`))) return null;
    const held: MarketTokenRef[] = [];
    for (const mint of mints) {
      const matches = scopedMatches(text, mint, known.filter(token => addressOf(token) === mint));
      if (!matches.length) return null;
      if (matches.length > 1) return { kind: 'AMBIGUOUS', candidates: matches };
      held.push(matches[0]!);
    }
    // A pasted address is not a position ("token 0x…", "token 8J69…"): only the words around it are read for one.
    const positions = ordinalsWritten(text.replace(ADDRESS_WRITTEN, ' '), list.length);
    if (positions.some(index => !list[index] || !held.some(token => sameToken(token, list[index]!))))
      return { kind: 'UNSUPPORTED', reason: 'NETWORK_CONFLICT' };
    return { tokens: held };
  }
  const counted = FIRST_N.exec(text);
  if (counted) {
    const written = (counted[1] ?? counted[2] ?? counted[3])!.toLowerCase(), count = COUNT[written] ?? Number(written);
    const from = COMPARED.test(text) && focus.length > 1 ? focus : list;
    if (!from.length) return { kind: 'UNSUPPORTED', reason: 'NO_LIST' };
    if (count > from.length) return { kind: 'UNSUPPORTED', reason: 'POSITION' };
    return { tokens: from.slice(0, count) };
  }
  if (FOCUS_ALL.test(text)) return focus.length ? { tokens: focus } : { kind: 'UNSUPPORTED', reason: 'NO_FOCUS' };
  const at = ordinalsWritten(text, COMPARED.test(text) && focus.length > 1 ? focus.length : list.length);
  if (at.length) {
    // After a comparison, "the second one" may mean the second compared token or the second in the list: asked when they differ.
    const compared = focus.length > 1 && COMPARED.test(text), listed = LISTED.test(text) || focus.length < 2;
    const from = compared ? focus : list;
    if (!from.length) return { kind: 'UNSUPPORTED', reason: 'NO_LIST' };
    if (at.some(index => index < 0 || index >= from.length)) return { kind: 'UNSUPPORTED', reason: 'POSITION' };
    if (!compared && !listed) {
      const differ = at.find(index => focus[index] && !sameToken(focus[index]!, list[index]!));
      if (differ !== undefined) return { kind: 'AMBIGUOUS', candidates: [list[differ]!, focus[differ]!] };
    }
    return { tokens: unique(at.map(index => from[index]!)) };
  }
  if (FOCUS_ONE.test(text)) {
    if (focus.length === 1) return { tokens: focus };
    return focus.length ? { kind: 'AMBIGUOUS', candidates: focus } : { kind: 'UNSUPPORTED', reason: 'NO_FOCUS' };
  }
  // A symbol (or "$SYMBOL") that tokens of this conversation carry: exactly one is that token; several are asked about, never picked.
  const named = known.filter(token => {
    const symbol = token.symbol?.trim();
    if (!symbol || symbol.length < 2 || NOT_A_TOKEN.has(symbol.toUpperCase()) || !/^[\p{L}\p{N}._-]+$/u.test(symbol)) return false;
    return new RegExp(String.raw`(?<![\p{L}\p{N}])\$?${symbol.replace(/[.]/g, '\\.')}(?![\p{L}\p{N}])`, 'iu').test(text);
  });
  if (!named.length) return null;
  const matches: MarketTokenRef[] = [];
  const symbols = new Set(named.map(token => token.symbol!.toLowerCase()));
  for (const symbol of symbols) {
    const same = scopedMatches(text, symbol.trim(), named.filter(token => token.symbol!.toLowerCase() === symbol));
    if (same.length > 1) return { kind: 'AMBIGUOUS', candidates: same };
    // A CoinGecko label the swap catalog does not confirm never names an EVM token: refer to it by its position.
    if (same.some(token => verifiedSymbol(token)?.toLowerCase() !== symbol)) return { kind: 'UNSUPPORTED', reason: 'LABEL' };
    matches.push(...same);
  }
  // In the order the words name them (a swap between two of them reads its direction from that order).
  const mentioned = (token: MarketTokenRef) => text.search(new RegExp(String.raw`(?<![\p{L}\p{N}])\$?${token.symbol!.trim().replace(/[.]/g, '\\.')}(?![\p{L}\p{N}])`, 'iu'));
  return { tokens: [...matches].sort((a, b) => mentioned(a) - mentioned(b)) };
}
/**
 * Two tokens of this conversation and no other asset, on one network: one swap between them, from the token named first into the one named
 * second, or, for a purchase "with" the other, the reverse. Lists ("the first three", "each", "both") stay one purchase per token.
 */
function pairOf(text: string, tokens: readonly MarketTokenRef[]): readonly MarketTokenRef[] | null {
  if (tokens.length !== 2 || FIRST_N.test(text) || FOCUS_ALL.test(text) || EACH.test(text) || KNOWN_ASSET.test(text) || BRIDGE.test(text)) return null;
  if (BUY.test(text)) return PAY_WITH.test(text) ? [tokens[1]!, tokens[0]!] : null;
  return INTO.test(text) && !AND.test(text) ? tokens : null;
}

/**
 * A request to act on funds that names a token of this conversation's market data, what FloFi cannot resolve about it (ask or explain), or null:
 * not such a request (its routing is unchanged). `previous`: the last market order, whose amount, asset and network a request saying "instead"
 * keeps when it does not restate them.
 */
export function marketExecutionRead(text: string, context: MarketContext | null, previous: MarketOrderMemory | null = null): MarketExecutionRead | null {
  const instead = previous !== null && INSTEAD.test(text), verb = VERB.test(text);
  if (!verb && !instead) return null;
  // CG-009: "if it reaches $0.05, buy 25 USDC of it" asks for a condition (Market Monitoring proposes it): never an order to prepare now.
  if ((WHENEVER.test(text) && PRICED.test(text)) || ((WHENEVER.test(text) || IF.test(text)) && MOVES.test(text))) return null;
  // "Use 25 USDC instead": the same token(s). A new request with its own verb and no market token ("swap 1 ETH to USDC instead") keeps its routing.
  const found = marketReferences(text, context) ?? (instead && !verb ? { tokens: previous!.tokens } : null);
  if (!found) return null;
  if (!('tokens' in found)) return found;
  if (found.tokens.length > MARKET_ORDER_TOKENS) return { kind: 'UNSUPPORTED', reason: 'TOO_MANY' };
  const target = found.tokens.length ? marketTokenNetwork(found.tokens[0]!) : null;
  if (!target || found.tokens.some(token => marketTokenNetwork(token) !== target)) return { kind: 'UNSUPPORTED', reason: 'NETWORK_CONFLICT' };
  const selling = SELL.test(text) || spendsToken(text, found.tokens);
  const network = otherNetwork(text, target, selling);
  if (network === 'CONFLICT') return { kind: 'UNSUPPORTED', reason: 'NETWORK_CONFLICT' };
  // "Make it the third token instead" after a swap between two tokens: the same token spent, the newly named one received.
  const replaced = instead && previous!.direction === 'PAIR' && found.tokens.length === 1 && !sameToken(found.tokens[0]!, previous!.tokens[0]!)
    ? [previous!.tokens[0]!, found.tokens[0]!] : null;
  const pair = network === null ? replaced ?? pairOf(text, found.tokens) ?? (instead && !verb && previous!.direction === 'PAIR' && found.tokens.length === 2 ? found.tokens : null) : null;
  const direction = pair ? 'PAIR' : selling ? 'SELL' : instead && !verb && previous!.direction !== 'PAIR' ? previous!.direction : 'BUY';
  const tokens = pair ?? found.tokens;
  if (tokens.some(token => marketTokenNetwork(token) !== target)) return { kind: 'UNSUPPORTED', reason: 'NETWORK_CONFLICT' };
  // No conversion of a USD price to a token quantity. An exact-input swap needs an amount in the asset spent.
  if ((direction === 'SELL' || direction === 'BUY' && target !== 'SOLANA') && USD_AMOUNT.test(text)) return { kind: 'UNSUPPORTED', reason: 'UNITS' };
  // A slippage tolerance is not an amount, and neither is an exact address or a position ("into 0x…", "to the 2nd"): both are set aside first.
  const plain = text.replace(ADDRESS_WRITTEN, ' ').replace(SLIPPAGE_WRITTEN, ' ');
  // Never treat an output amount ("for 10 USDC") or a percentage of a balance as a quantity of the input token.
  if (direction !== 'BUY' && /(?:\d\s*(?:%|percent\b|por cento\b|bps?\b)|\b(?:for|into|to|por|para|em)\s+\d(?![\d.,]*(?:st|nd|rd|th|º|ª)(?![\p{L}])))/iu.test(plain))
    return { kind: 'UNSUPPORTED', reason: 'UNITS' };
  // An EVM token's CoinGecko label the catalog does not confirm, written with an amount, is neither the token's own unit nor a funding asset: ask.
  if (tokens.some(token => unverifiedLabelWritten(plain, token))) return { kind: 'UNSUPPORTED', reason: 'LABEL' };
  const written = amountAndAsset(plain, tokens, direction === 'BUY' ? 'BUY' : 'SELL');
  // KAN-127f: "buy exactly 1 USDC using WBTC" names an output amount. FloFi's swap path is exact-in; Jupiter ExactOut is unsupported.
  if (direction === 'PAIR' && BUY.test(text) && PAY_WITH.test(text) && written.amount) {
    const received = verifiedSymbol(tokens[1]!);
    if (received && new RegExp(String.raw`(?<![\p{L}\p{N}.,$#])\d+(?:[.,]\d+)*\s*${received.replace(/[.]/g, '\\.')}(?![\p{L}\p{N}])`, 'iu').test(plain))
      return { kind: 'UNSUPPORTED', reason: 'EXACT_OUT' };
  }
  // A swap between two tokens spends an amount of the first token: a dollar figure is not one, so it is asked for, never converted.
  if (direction === 'PAIR' && USD_AMOUNT.test(text)) written.amount = null;
  const kept: ('amount' | 'asset' | 'network')[] = [];
  const keep = <T>(value: T | null, field: 'amount' | 'asset' | 'network', before: T | null): T | null => {
    if (value !== null || !instead || before === null || previous!.direction !== direction) return value;
    kept.push(field); return before;
  };
  // A sale or a pair spends the market token itself: its amount is in that token's units, so it is never kept for another token.
  const spent = direction === 'PAIR' ? tokens.slice(0, 1) : tokens, before = previous && (previous.direction === 'PAIR' ? previous.tokens.slice(0, 1) : previous.tokens);
  const sameSpent = direction === 'BUY' || (before !== null && before.length === spent.length && spent.every((token, index) => sameToken(token, before[index]!)));
  // On another network the same symbol can name another asset: an amount and an asset are kept only where they were (the previous tokens'
  // network, or the network the previous order was funded from or delivered to).
  const sameNetwork = previous === null || previous.network === target || previous.tokens.every(token => marketTokenNetwork(token) === target);
  const amount = sameSpent && sameNetwork ? keep(written.amount, 'amount', previous?.amount ?? null) : written.amount;
  const asset = sameNetwork ? keep(written.asset, 'asset', previous?.asset ?? null) : written.asset;
  let other = network === null && marketNetworksMentioned(text).includes(target) ? null : keep(network, 'network', previous?.network ?? null);
  // A kept network that is the new token's own network funds nothing from elsewhere: dropped. A written one conflicts.
  if (other === target && kept.includes('network')) { other = null; kept.splice(kept.indexOf('network'), 1); }
  if (other === target) return { kind: 'UNSUPPORTED', reason: 'NETWORK_CONFLICT' };
  const crossChain = other !== null || BRIDGE.test(text);
  return { kind: 'ORDER', order: { direction, crossChain, amount, asset, network: other }, tokens, kept };
}

// ---------------------------------------------------------------------------------------------------------------- copy
const mintLine = (token: MarketTokenRef, language: Language) => chainOf(token) !== SOLANA_MAINNET_CHAIN
  ? `${networkIdentity(chainOf(token))?.name ?? chainOf(token)} · ${token.address}`
  : `${tokenLabel(token, language)} · mint ${token.address}`;
const REASONS: Readonly<Record<Extract<MarketExecutionRead, { kind: 'UNSUPPORTED' }>['reason'], string>> = {
  NETWORK_CONFLICT: 'The token and network references conflict. Name the token on its original network and specify any other funding or receiving network.',
  CATALOG: 'FloFi cannot verify this contract in the official swap catalog right now. No swap was prepared.',
  UNLISTED: 'This contract is outside the swap catalog for this network. FloFi cannot prepare that swap.',
  DECIMALS: 'The exact asset and decimals could not be verified for this network. No swap was prepared.',
  UNITS: 'How much should the swap spend? Please specify the quantity in token units. FloFi needs an exact input amount.',
  EXACT_OUT: 'FloFi quotes how much the swap spends, not an exact amount to receive. Exact-output quotes are not supported on this route. Say how much of the token you spend (for example how much WBTC), then review the quoted output. Nothing was prepared.',
  LABEL: 'FloFi cannot verify that symbol for this token in the swap catalog. Refer to the token by its position in the list, and name the amount and the asset you spend with a catalog symbol. Nothing was prepared.',
  SYMBOL: 'The swap catalog for this network does not name this contract by a unique symbol, so FloFi cannot prepare that swap. Nothing was prepared.',
  NO_LIST: 'There is no token list in this conversation to refer to yet. Ask for trending or new Solana tokens first, or paste the mint address. Nothing was prepared.',
  POSITION: 'That position is not in the list FloFi showed. Use a number from the list, or paste the mint address. Nothing was prepared.',
  NO_FOCUS: 'No token has been researched in this conversation yet. Research one first (for example "research the second token"), or paste its mint address. Nothing was prepared.',
  TOO_MANY: 'One request can buy or sell at most three tokens. Name up to three, and FloFi prepares them as one workflow. Nothing was prepared.',
};
export const marketExecutionUnsupportedText = (reason: keyof typeof REASONS, language: Language): string => translate(language, REASONS[reason]);
/** Which token? Each candidate by its mint: FloFi never picks one by its name, symbol or position when the words fit several. */
export function marketExecutionAmbiguous(candidates: readonly MarketTokenRef[], language: Language): { readonly text: string; readonly options: readonly string[] } {
  const lines = [translate(language, 'More than one token in this conversation fits those words, and FloFi never picks one by its name, symbol or position:'),
    ...candidates.map((token, index) => `${index + 1}. ${mintLine(token, language)}`),
    translate(language, 'Which one? Say the request again with its mint address, or with its position in the list. Nothing was prepared.')];
  return { text: lines.join('\n'), options: [] };
}
/** A sale to another network names what arrives there: FloFi never picks the destination asset by a symbol lookup outside the conversation. */
export const marketSellAssetText = (language: Language): string => translate(language,
  'Say which asset should arrive on the other network (for example "sell 1000 of the second token for USDC on Base"). Nothing was prepared.');
export const marketSellText = (language: Language): string => translate(language,
  'To sell a token for an asset on another network, say which network receives it (for example "sell 1000 of the second token for USDC on Base"). Nothing was prepared.');
export const marketDecimalsText = (token: MarketTokenRef, language: Language): string => translate(language,
  'CoinGecko did not state the decimals of {0}, so FloFi cannot write an exact reference for it. Research it again, or write it as mint@decimals. Nothing was prepared.', mintLine(token, language));
const KEPT: Readonly<Record<string, string>> = { amount: 'the amount', asset: 'the asset', network: 'the network' };
/**
 * What a proposal says about the token(s) it uses and about market data: identity by mint, decimals as stated, and no market figure as a quote.
 * `swap` (BUILD-FLOFI-PRODUCT-POLISH-006, P01): a swap's answer keeps each token's identity line but not the general market-data disclaimer
 * (Simulate's quote and the Review state the transaction's own figures); a bridge or any other action keeps it.
 */
export function marketExecutionNotes(tokens: readonly MarketTokenRef[], kept: readonly string[], language: Language, swap = false): string[] {
  return [...tokens.map(token => chainOf(token) !== SOLANA_MAINNET_CHAIN
    ? token.address !== 'native' && verifiedSymbol(token) === null
      // Outside the official catalog (a bridge leg only): the contract address is the identity; a symbol a route provider shows is not verified.
      ? translate(language, 'Exact market asset on {0}, outside FloFi\'s official swap catalog: its identity is the contract address, and any symbol shown at Review is unverified. The route and quote must be checked at Simulate.', mintLine(token, language))
      : translate(language, 'Exact market asset on {0}. The route and quote must be checked at Simulate.', mintLine(token, language))
    : solanaTokenByMint(token.address) ? translate(language, '{0}: the token with this exact mint on Solana, from the market data in this conversation.', mintLine(token, language))
    : typeof token.decimals === 'number'
      ? translate(language, '{0}: the token with this exact mint on Solana, from the market data in this conversation; {1} decimals as CoinGecko states them, checked on chain at Simulate.', mintLine(token, language), String(token.decimals))
      : translate(language, '{0}: the token with this exact mint on Solana, from the market data in this conversation.', mintLine(token, language))),
  ...kept.length ? [translate(language, 'Kept from your previous request: {0}.', kept.map(field => translate(language, KEPT[field] ?? field)).join(', '))] : [],
  ...swap ? [] : [translate(language, 'Market figures shown in this conversation (CoinGecko prices, liquidity, volume) are reference data, not a quote: what this route delivers is set by its quote at Simulate and confirmed only by the executed result.')]];
}
/** The token label shown in replies, bounded (CoinGecko's text is data). */
export const marketTokenText = (token: MarketTokenRef, language: Language): string => shownText(tokenLabel(token, language), 64) ?? token.address;

// ---------------------------------------------------------------------------------------------------------------- P05 / P06
/**
 * BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001 (P05): the token of the conversation's market memory that a Solana swap of `actions` would spend or receive
 * and whose program FloFi read on chain as Token-2022 (which FloFi's Jupiter swap does not execute); null otherwise. Matched by the exact mint of a
 * `mint@decimals` reference only; a token whose program was not read is never refused here (Simulate keeps its own on-chain check).
 */
export function unsupportedProgramToken(actions: readonly { readonly type: string; readonly network?: unknown; readonly inputAsset?: unknown; readonly outputAsset?: unknown }[],
  market: { readonly list: readonly MarketTokenRef[]; readonly focus: readonly MarketTokenRef[] } | null | undefined): MarketTokenRef | null {
  if (!market) return null;
  const known = [...market.list, ...market.focus].filter(token => !token.chain && token.program === 'TOKEN_2022');
  if (!known.length) return null;
  for (const action of actions) {
    if (action.type !== 'SWAP' || action.network !== 'SOLANA') continue;
    for (const value of [action.inputAsset, action.outputAsset]) {
      const mint = typeof value === 'string' ? /^([1-9A-HJ-NP-Za-km-z]{32,44})(?:@[0-9]{1,3})?$/.exec(value)?.[1] : undefined;
      const found = mint ? known.find(token => token.address === mint) : undefined;
      if (found) return found;
    }
  }
  return null;
}
/**
 * P05/P06: why no swap step was added for a Token-2022 token, in the person's language, and what FloFi can do instead from this conversation's market
 * memory: other listed Solana tokens whose classic SPL program FloFi read (named, never chosen for the person), another research, or a similar
 * screen. Only actions FloFi supports; the requested token is never replaced.
 */
export function marketProgramUnsupportedText(token: MarketTokenRef, market: { readonly list: readonly MarketTokenRef[] } | null | undefined, language: Language): string {
  const name = tokenLabel(token, language), short = `${token.address.slice(0, 4)}…${token.address.slice(-4)}`;
  const supported = (market?.list ?? []).filter(other => !other.chain && other.program === 'SPL_TOKEN' && other.address !== token.address).slice(0, 3)
    .map(other => shownText(other.symbol, 20) ?? `${other.address.slice(0, 4)}…${other.address.slice(-4)}`);
  const options = [
    ...supported.length ? [translate(language, 'buy one of the listed tokens FloFi can swap ({0})', supported.join(', '))] : [],
    translate(language, 'research another token from the list'),
    translate(language, 'look for Solana tokens with similar criteria that FloFi can swap'),
  ].slice(0, 3);
  return translate(language, '{0} ({1}) uses the Token-2022 program, read on chain. FloFi\'s Jupiter swap executes classic SPL tokens only, so no swap step was added and nothing was prepared or signed. You could {2}.',
    name, short, options.length > 1 ? `${options.slice(0, -1).join(', ')} ${translate(language, 'or')} ${options.at(-1)}` : options[0]!);
}
