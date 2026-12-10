// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-005: Intelligence to Execution. A request to swap, buy, sell or bridge that names a token from this conversation's market data ("swap 10 USDC
 * into the second token", "buy $20 of the token we just analyzed", "compre 5 USDC de cada um dos três primeiros tokens", "bridge 20 USDC from Base
 * to Solana and swap it into the token we just analyzed") is read here, deterministically:
 *
 *  - Identity: the token(s) by their exact Solana mints from `MarketContext` (CG-004): a position in the list FloFi showed, the token researched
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
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { translate } from '../i18n/translate';
import { ORDINAL_WORDS, mintsIn, shownText, tokenLabel, type MarketContext, type MarketTokenRef } from './market-intelligence-chat';
import { copilotNetworksMentioned, networkOfCopilot, type CopilotNetworkId } from './network-registry';

type Language = 'EN' | 'PT';
/** The networks funds may come from (or go to) for a Solana token through FloFi's cross-chain route; Solana itself is the token's own network. */
export type MarketFundsNetwork = 'BASE' | 'ARBITRUM' | 'ETHEREUM' | 'ROBINHOOD';
const FUNDS_NETWORKS: readonly MarketFundsNetwork[] = ['BASE', 'ARBITRUM', 'ETHEREUM', 'ROBINHOOD'];
/**
 * What the person asked to do with the token(s): BUY spends `asset` to receive each token, SELL spends the token to receive `asset`, PAIR spends
 * the first of two tokens to receive the second on Solana. `amount` and `asset` exactly as written (null when not written; "$20" is an amount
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
  | { readonly kind: 'UNSUPPORTED'; readonly reason: 'NO_LIST' | 'POSITION' | 'NO_FOCUS' | 'TOO_MANY' };
/** The most tokens one request may name: a sequence holds at most three steps (`COPILOT_LIMITS.maxActions`). */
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
const FOCUS_ONE = word(String.raw`(?:the|that|this)\s+(?:token|coin|one)\s+(?:(?:that\s+)?(?:we|you|i)\s+)?(?:just\s+)?(?:analy[sz]ed|researched|looked\s+(?:at|into)|checked|discussed|compared)|the\s+(?:analy[sz]ed|researched)\s+(?:token|coin)|(?:this|that|the\s+same)\s+(?:token|coin)|(?:o|a|pelo|pela|no|na|do|da)\s+(?:token|moeda)\s+(?:que\s+)?(?:(?:n[óo]s|voc[êe]|eu)\s+)?(?:acab(?:amos|ou|ei)\s+de\s+)?(?:analis|pesquis|compar|olh|v)\w*|(?:token|moeda)\s+(?:analisad|pesquisad)[oa]|(?:esse|este|nesse|neste|desse|deste|pelo\s+mesmo|o\s+mesmo|mesmo)\s+(?:token|moeda)|(?:essa|esta|nessa|nesta|dessa|desta|pela\s+mesma|a\s+mesma)\s+moeda`);
const FOCUS_ALL = word(String.raw`(?:the\s+)?(?:tokens|coins|ones)\s+(?:(?:that\s+)?(?:we|you|i)\s+)?(?:just\s+)?(?:compared|analy[sz]ed|researched)|both(?:\s+of\s+them)?|each\s+of\s+them|(?:os|as|dos|das|nos|nas)\s+(?:tokens|moedas|dois|duas)\s+(?:que\s+)?(?:(?:n[óo]s|voc[êe]|eu)\s+)?(?:acab(?:amos|ou|ei)\s+de\s+)?(?:compar|analis|pesquis)\w*|ambos|ambas|cada\s+um\s+deles|cada\s+uma\s+delas`);
const NOT_A_TOKEN = new Set(['SOL', 'USDC', 'USDT', 'ETH', 'WETH', 'BTC', 'WBTC', 'USD', 'USDG', 'THE', 'IT', 'A', 'AN', 'OF', 'TO', 'O', 'E', 'DE', 'DO', 'DA', 'EM', 'NA', 'NO',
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
const SOLANA_KNOWN: Readonly<Record<string, string>> = Object.fromEntries(Object.values(SOLANA_MAINNET_TOKENS).map(token => [token.mint, token.symbol]));
/** The symbol FloFi's own Solana tokens carry (SOL, USDC, USDT) for a mint that is one of them, or null. */
export const solanaKnownSymbol = (mint: string): string | null => SOLANA_KNOWN[mint] ?? null;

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
function spendsToken(text: string, tokens: readonly MarketTokenRef[]): boolean {
  if (BUY.test(text)) return false;
  const known = (value: string) => new RegExp(`^(?:${KNOWN_ASSET.source})$`, 'iu').test(value);
  // "50 of my USDC into the second token" spends USDC (a purchase): only an amount of the market token itself is a sale.
  const of = /(?<![\p{L}\p{N}.,$#])\d+(?:[.,]\d+)*\s+(?:of|do|da|de|dos|das|desse|deste|dessa|desta)\s+(?:(?:my|the|meu|minha|meus|minhas|o|a|os|as)\s+)?([\p{L}\p{N}$]+)/iu.exec(text);
  if (of && !known(of[1]!)) return true;
  // The first amount written with an asset says what is spent: "2 SOL for 1000 Bonk" spends SOL, "1000 Bonk to USDC" spends Bonk. A verified
  // asset's symbol is that asset, whatever a listed token calls itself.
  const symbols = new Set(tokens.flatMap(token => token.symbol ? [token.symbol.toLowerCase()] : []));
  for (const match of text.matchAll(/(?<![\p{L}\p{N}.,$#])\d+(?:[.,]\d+)*\s*([A-Za-z][A-Za-z0-9]{0,19})(?![\p{L}\p{N}])/gu)) {
    if (known(match[1]!)) return false;
    if (symbols.has(match[1]!.toLowerCase())) return true;
  }
  return false;
}
/** The amount and the asset the person wrote ("10 USDC", "$20", "1,5 SOL"), the asset alone ("swap USDC into …"), or nothing. */
const USD_AMOUNT = /(?:us\$|\$)\s*(\d+(?:[.,]\d+)*)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}.,])(\d+(?:[.,]\d+)*)\s*(?:dollars?|d[óo]lares?|usd)(?![\p{L}\p{N}])/iu;
function amountAndAsset(text: string, tokens: readonly MarketTokenRef[], direction: 'BUY' | 'SELL'): { amount: string | null; asset: string | null } {
  const tokenSymbols = new Set(tokens.flatMap(token => token.symbol ? [token.symbol.toLowerCase()] : []));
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
    else if (direction === 'SELL') for (const bare of text.matchAll(/(?<![\p{L}\p{N}.,$#])(\d+(?:[.,]\d+)*)(?![\p{L}\p{N}%]|[.,]\d)/gu)) {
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
/** The other network the person named (where the funds come from for a purchase, where they go for a sale), or null; `test` for a test network. */
function otherNetwork(text: string): MarketFundsNetwork | null | 'TEST' | 'SEVERAL' {
  const named = copilotNetworksMentioned(text);
  if (named.some(id => networkOfCopilot(id).environment !== 'MAINNET')) return 'TEST';
  const funds = named.filter((id): id is CopilotNetworkId & MarketFundsNetwork => (FUNDS_NETWORKS as readonly string[]).includes(id));
  if (funds.length <= 1) return funds[0] ?? null;
  // Several: the one written after "from" / "de" / "da" / "do".
  const from = funds.filter(id => { const at = networkOfCopilot(id).mention!.exec(text)?.index ?? -1;
    return at > 0 && /(?:from|de|da|do|desde)\s+(?:the\s+)?$/i.test(text.slice(Math.max(0, at - 12), at)); });
  return from.length === 1 ? from[0]! : 'SEVERAL';
}

// ---------------------------------------------------------------------------------------------------------------- references
type Found = { readonly tokens: readonly MarketTokenRef[] } | Exclude<MarketExecutionRead, { kind: 'ORDER' }> | null;
const unique = (tokens: readonly MarketTokenRef[]) => tokens.filter((token, index, all) => all.findIndex(other => other.address === token.address) === index);
/** Positions written with their noun ("the second token", "o segundo token", "#2", "token 2", "the last one"), 0-based, in the order written. */
function ordinalsWritten(text: string, length: number): number[] {
  const found: { at: number; index: number }[] = [];
  for (const [pattern, index] of [...ORDINAL_WORDS, ['last|[úu]ltim[oa]', -1] as const]) {
    const ordinal = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${pattern})\s+(?:${NOUN}|(?:on|in|of|from)\s+(?:the\s+)?list|da\s+lista|na\s+lista|listad[oa])(?![\p{L}\p{N}])`, 'giu');
    for (const match of text.matchAll(ordinal)) found.push({ at: match.index, index: index < 0 ? length - 1 : index });
  }
  for (const match of text.matchAll(/(?:#\s*|(?<![\p{L}])(?:token|item|n[úu]mero|number)\s+#?)(\d{1,2})(?![\p{N}])/giu)) found.push({ at: match.index, index: Number(match[1]) - 1 });
  return [...new Set(found.sort((a, b) => a.at - b.at).map(item => item.index))];
}
function references(text: string, context: MarketContext | null): Found {
  // No market answer in this conversation: nothing here can refer to one (the request keeps its routing).
  if (!context) return null;
  const list = context?.list ?? [], focus = context?.focus ?? [], known = unique([...list, ...focus]);
  // A pasted mint: the token the context holds for it. "mint@decimals" is the person's own exact reference (the existing grammar reads it), and a
  // mint this conversation never listed or researched keeps its routing.
  const mints = mintsIn(text);
  if (mints.length) {
    if (mints.some(mint => text.includes(`${mint}@`))) return null;
    const held = mints.map(mint => known.find(token => token.address === mint));
    return held.every(token => token) ? { tokens: held as MarketTokenRef[] } : null;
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
      const differ = at.find(index => focus[index] && focus[index]!.address !== list[index]!.address);
      if (differ !== undefined) return { kind: 'AMBIGUOUS', candidates: [list[differ]!, focus[differ]!] };
    }
    return { tokens: unique(at.map(index => from[index]!)) };
  }
  if (FOCUS_ONE.test(text)) {
    if (focus.length === 1) return { tokens: focus };
    return focus.length ? { kind: 'AMBIGUOUS', candidates: focus } : { kind: 'UNSUPPORTED', reason: 'NO_FOCUS' };
  }
  // A symbol (or "$SYMBOL") that tokens of this conversation carry: exactly one is that token; several are asked about, never picked.
  const matches = known.filter(token => {
    const symbol = token.symbol?.trim();
    if (!symbol || symbol.length < 2 || NOT_A_TOKEN.has(symbol.toUpperCase()) || !/^[\p{L}\p{N}._-]+$/u.test(symbol)) return false;
    return new RegExp(String.raw`(?<![\p{L}\p{N}])\$?${symbol.replace(/[.]/g, '\\.')}(?![\p{L}\p{N}])`, 'iu').test(text);
  });
  if (!matches.length) return null;
  const symbols = new Set(matches.map(token => token.symbol!.toLowerCase()));
  for (const symbol of symbols) {
    const same = matches.filter(token => token.symbol!.toLowerCase() === symbol);
    if (same.length > 1) return { kind: 'AMBIGUOUS', candidates: same };
  }
  // In the order the words name them (a swap between two of them reads its direction from that order).
  const mentioned = (token: MarketTokenRef) => text.search(new RegExp(String.raw`(?<![\p{L}\p{N}])\$?${token.symbol!.trim().replace(/[.]/g, '\\.')}(?![\p{L}\p{N}])`, 'iu'));
  return { tokens: [...matches].sort((a, b) => mentioned(a) - mentioned(b)) };
}
/**
 * Two tokens of this conversation and no other asset, on Solana alone: one swap between them, from the token named first into the one named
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
  const found = references(text, context) ?? (instead && !verb ? { tokens: previous!.tokens } : null);
  if (!found) return null;
  if (!('tokens' in found)) return found;
  if (found.tokens.length > MARKET_ORDER_TOKENS) return { kind: 'UNSUPPORTED', reason: 'TOO_MANY' };
  const network = otherNetwork(text);
  // A test network, or several networks with no "from", is not this reading's to decide: the request keeps its routing.
  if (network === 'TEST' || network === 'SEVERAL') return null;
  // "Make it the third token instead" after a swap between two tokens: the same token spent, the newly named one received.
  const replaced = instead && previous!.direction === 'PAIR' && found.tokens.length === 1 && found.tokens[0]!.address !== previous!.tokens[0]!.address
    ? [previous!.tokens[0]!, found.tokens[0]!] : null;
  const pair = network === null ? replaced ?? pairOf(text, found.tokens) ?? (instead && !verb && previous!.direction === 'PAIR' && found.tokens.length === 2 ? found.tokens : null) : null;
  const direction = pair ? 'PAIR' : SELL.test(text) || spendsToken(text, found.tokens) ? 'SELL' : instead && !verb && previous!.direction !== 'PAIR' ? previous!.direction : 'BUY';
  const tokens = pair ?? found.tokens;
  const written = amountAndAsset(text, tokens, direction === 'BUY' ? 'BUY' : 'SELL');
  // A swap between two tokens spends an amount of the first token: a dollar figure is not one, so it is asked for, never converted.
  if (direction === 'PAIR' && USD_AMOUNT.test(text)) written.amount = null;
  const kept: ('amount' | 'asset' | 'network')[] = [];
  const keep = <T>(value: T | null, field: 'amount' | 'asset' | 'network', before: T | null): T | null => {
    if (value !== null || !instead || before === null || previous!.direction !== direction) return value;
    kept.push(field); return before;
  };
  const amount = keep(written.amount, 'amount', previous?.amount ?? null), asset = keep(written.asset, 'asset', previous?.asset ?? null);
  const other = keep(network, 'network', previous?.network ?? null);
  const crossChain = other !== null || BRIDGE.test(text);
  return { kind: 'ORDER', order: { direction, crossChain, amount, asset, network: other }, tokens, kept };
}

// ---------------------------------------------------------------------------------------------------------------- copy
const mintLine = (token: MarketTokenRef, language: Language) => `${tokenLabel(token, language)} · mint ${token.address}`;
const REASONS: Readonly<Record<Extract<MarketExecutionRead, { kind: 'UNSUPPORTED' }>['reason'], string>> = {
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
export const marketSellText = (language: Language): string => translate(language,
  'To sell a Solana token for an asset on another network, say which network receives it (for example "sell 1000 of the second token for USDC on Base"). Nothing was prepared.');
export const marketDecimalsText = (token: MarketTokenRef, language: Language): string => translate(language,
  'CoinGecko did not state the decimals of {0}, so FloFi cannot write an exact reference for it. Research it again, or write it as mint@decimals. Nothing was prepared.', mintLine(token, language));
const KEPT: Readonly<Record<string, string>> = { amount: 'the amount', asset: 'the asset', network: 'the network' };
/** What a proposal says about the token(s) it uses and about market data: identity by mint, decimals as stated, and no market figure as a quote. */
export function marketExecutionNotes(tokens: readonly MarketTokenRef[], kept: readonly string[], language: Language): string[] {
  return [...tokens.map(token => solanaKnownSymbol(token.address) ? translate(language, '{0}: the token with this exact mint on Solana, from the market data in this conversation.', mintLine(token, language))
    : typeof token.decimals === 'number'
      ? translate(language, '{0}: the token with this exact mint on Solana, from the market data in this conversation; {1} decimals as CoinGecko states them, checked on chain at Simulate.', mintLine(token, language), String(token.decimals))
      : translate(language, '{0}: the token with this exact mint on Solana, from the market data in this conversation.', mintLine(token, language))),
  ...kept.length ? [translate(language, 'Kept from your previous request: {0}.', kept.map(field => translate(language, KEPT[field] ?? field)).join(', '))] : [],
  translate(language, 'Market figures shown in this conversation (CoinGecko prices, liquidity, volume) are reference data, not a quote: what this route delivers is set by its quote at Simulate and confirmed only by the executed result.')];
}
/** The token label shown in replies, bounded (CoinGecko's text is data). */
export const marketTokenText = (token: MarketTokenRef, language: Language): string => shownText(tokenLabel(token, language), 64) ?? token.address;
