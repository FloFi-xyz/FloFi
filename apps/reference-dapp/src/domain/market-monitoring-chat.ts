// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-008: Market Monitoring in the V2 chat. A request to be told, or to have a swap prepared, when a token the conversation identified (a
 * discovered, researched or held token: `MarketContext`) meets a price condition, or to watch it on a schedule, becomes a proposal of the existing
 * Automations domain (`AUTOMATION_PROPOSAL`, the same card and creation path as every other automation). FloFi answers it itself; a model never
 * reads or writes it.
 *
 * - Identity: the token is its network and exact address (from the list, the token researched last, or a pasted address).
 *   SOL, ETH, BTC, USDC and USDT keep the existing automation path (the deployment's verified feeds).
 * - The condition is the person's own: a price above or below a value, "reaches" a value (its direction from CoinGecko's current reference price,
 *   said so), or a percentage rise or drop from a stated price or from the current reference price (read, and stated in the proposal). Checked every
 *   15 minutes with CoinGecko's reference price: periodic reads, never real-time.
 * - An action is only the one the person asked for: a swap against USDC (USDG on Robinhood Chain), prepared when the condition
 *   is met and signed by the owner after a fresh simulation and Review. A proposal authorizes nothing.
 *
 * Pure: no network, wallet or model. Copy is English with its Portuguese in `i18n/pt-market-monitoring-chat.ts` (`translate`).
 */
import { SOLANA_MAINNET_CHAIN, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { networkIdentity, networkOfCopilot } from './network-registry';
import { exactCatalogSymbol } from './asset-catalogs';
import { marketReferences } from './market-execution';
import { onchainTokenIdentity } from './onchain-market';
import { translate } from '../i18n/translate';
import { monitorNetwork, monitorQuote, monitorSwap, validateAutomationInput, type AutomationInput } from './copilot-automation';
import { DEFAULT_SLIPPAGE_BPS } from './slippage-policy';
import { marketNetworksMentioned, marketUnsupportedText, mintsIn, ORDINAL_WORDS, UNSUPPORTED_MARKET_NETWORK, priceText, shownInert, shownText, unavailableText, type CopilotMarketFacts, type CopilotMarketRead, type MarketContext, type MarketTokenRef } from './market-intelligence-chat';

type Language = 'EN' | 'PT';
/** How often a token condition is checked (the existing chat default for price triggers). */
export const MONITOR_CHECK_EVERY_MINUTES = 15;
const TOKEN_DECIMALS = 18;
/** A watch FloFi asked about (its time, or its schedule): the next message may complete it. */
export type MonitorPending = { readonly token: MarketTokenRef; readonly frequency: 'DAILY' | 'WEEKLY' | null; readonly weekday: number | null; readonly time: string | null };
type Action = { readonly side: 'BUY' | 'SELL'; readonly amount: string };
export type MonitorPlan =
  | { readonly type: 'PRICE'; readonly direction: 'ABOVE' | 'BELOW' | 'REACH'; readonly threshold: string; readonly action: Action | null }
  | { readonly type: 'PERCENT'; readonly direction: 'DROP' | 'RISE'; readonly percent: string; readonly reference: string | 'CURRENT'; readonly action: Action | null }
  | { readonly type: 'WATCH'; readonly frequency: 'DAILY' | 'WEEKLY'; readonly weekday: number | null; readonly time: string };
export type MarketMonitorTurn =
  | { readonly kind: 'PROPOSE'; readonly token: MarketTokenRef; readonly plan: MonitorPlan }
  | { readonly kind: 'ASK'; readonly reason: 'SCHEDULE' | 'TIME' | 'THRESHOLD' | 'REFERENCE' | 'AMOUNT'; readonly token: MarketTokenRef; readonly pending: MonitorPending | null }
  | { readonly kind: 'AMBIGUOUS'; readonly name: string; readonly candidates: readonly { readonly position: number; readonly token: MarketTokenRef }[] }
  | { readonly kind: 'UNSUPPORTED'; readonly reason: 'NO_LIST' | 'POSITION' | 'WATCH_ACTION' | 'IDENTITY' };

// ---------------------------------------------------------------------------------------------------------------- words
const word = (source: string) => new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${source})(?![\p{L}\p{N}])`, 'iu');
const MONITOR = word(String.raw`notify|alert|tell\s+me|let\s+me\s+know|ping\s+me|monitor|watch|track|keep\s+an\s+eye|avis(?:e|a|ar)(?:-?me)?|me\s+avis(?:e|a)|alert(?:e|a|ar)|notifi(?:que|ca|car)|monitor(?:e|a|ar)|acompanh(?:e|a|ar)|vigi(?:e|a|ar)|observ(?:e|a|ar)|me\s+(?:diga|fale|conte)`);
const WHEN = word(String.raw`when|once|as\s+soon\s+as|quando|assim\s+que`);
const IF = word(String.raw`if|in\s+case|se|caso`);
const DAILY = word(String.raw`daily|every\s+day|each\s+day|diariamente|todo\s+dia|todos\s+os\s+dias`);
const WEEKLY = word(String.raw`weekly|every\s+week|semanalmente|toda\s+semana`);
const WEEKDAYS: readonly RegExp[] = ['monday|segunda(?:-feira)?', 'tuesday|terça(?:-feira)?|terca(?:-feira)?', 'wednesday|quarta(?:-feira)?', 'thursday|quinta(?:-feira)?',
  'friday|sexta(?:-feira)?', 'saturday|sábado|sabado', 'sunday|domingo'].map(word);
const ABOVE = word(String.raw`above|over|exceeds?|goes\s+above|rises\s+above|acima\s+de|passar\s+de|passa\s+de|ultrapassar|ultrapassa|subir\s+acima\s+de|superar`);
const BELOW = word(String.raw`below|under|falls\s+below|drops\s+below|goes\s+below|abaixo\s+de|cair\s+abaixo\s+de|ficar\s+abaixo\s+de|descer\s+abaixo\s+de`);
const REACH = word(String.raw`reach(?:es)?|hits?|gets\s+to|touch(?:es)?|is\s+at|atingir|atinge|chegar\s+a|chega\s+a|bater|bate|alcan[çc]ar|alcan[çc]a`);
const DROP = word(String.raw`drops?|falls?|declines?|goes\s+down|cai|cair|caiu|desce|descer|desvaloriz\w*|recua\w*`);
const RISE = word(String.raw`rises?|climbs?|gains?|goes\s+up|jumps?|sobe|subir|subiu|valoriz\w*`);
const CURRENT = word(String.raw`current\s+price|its\s+price\s+now|from\s+now|from\s+here|today'?s\s+price|price\s+now|pre[çc]o\s+atual|pre[çc]o\s+de\s+agora|de\s+agora|a\s+partir\s+de\s+agora|valor\s+atual`);
const ACTION = word(String.raw`prepare|buy|swap|sell|compr\w*|vend\w*|troc\w*|prepar\w*`);
const SELL = word(String.raw`sell|vend\w*`);
// Requests about SOL, ETH, BTC, USDC or USDT keep the existing automation path (the deployment's verified feeds).
const LISTED = word(String.raw`SOL|ETH|BTC|USDC|USDT|WETH|WBTC|solana|ethereum|bitcoin`);
// A fixed-feed asset beside a token reference never changes the subject of its price condition.
const LISTED_SYMBOL = /(?<![\p{L}\p{N}$])\$?(?:SOL|ETH|BTC|WETH|WBTC|USDT)(?![\p{L}\p{N}])/iu;
// Portuguese weekdays that are also ordinals ("segunda", "quinta", "sexta"): read as a schedule, never as a position, when written as one.
const PT_WEEKDAY_SCHEDULE = /(?:(?:tod[ao]s?\s+(?:as\s+)?|cada\s+|na\s+|nas\s+|às\s+)?(?:segunda|terça|terca|quarta|quinta|sexta)-feiras?)|(?:(?<![\p{L}\p{N}])(?:tod[ao]s?(?:\s+as)?|cada|na|nas)\s+(?:segunda|terça|terca|quarta|quinta|sexta)s?(?![\p{L}\p{N}])(?!\s+(?:moeda|op[çc][ãa]o|posi[çc][ãa]o|coloca[çc][ãa]o|da\s+lista|do\s+ranking)))/giu;
const PT_ORDINAL_USE = /(?<![\p{L}\p{N}])(?:segunda|quarta|quinta|sexta)\s+(?:moeda|op[çc][ãa]o|posi[çc][ãa]o|coloca[çc][ãa]o|cripto\w*|da\s+lista|do\s+ranking)/giu;
const PT_BARE_WEEKDAY = /(?<![\p{L}\p{N}])(?:segunda|terça|terca|quarta|quinta|sexta)(?![\p{L}\p{N}-])(?!\s+(?:moeda|op[çc][ãa]o|posi[çc][ãa]o|da\s+lista|do\s+ranking))/giu;
const FOCUS = word(String.raw`(?:this|that)\s+(?:(?:base|ethereum|arbitrum(?:\s+one)?|robinhood(?:\s+chain)?|solana)\s+)?(?:stock\s+)?token|this\s+one|that\s+one|it|the\s+token\s+(?:we|i|you)\s+(?:just\s+)?(?:researched|analy[sz]ed|looked\s+at|discussed)|` +
  String.raw`esse\s+token|este\s+token|essa\s+moeda|esta\s+moeda|ele|o\s+token\s+que\s+(?:acabamos\s+de\s+|acabei\s+de\s+)?(?:pesquis\w*|analis\w*)`);
const MINTS = /(?<![A-Za-z0-9])(?:0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})(?![A-Za-z0-9])/g;
const PRICE = /(?:US\$|\$)\s*(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s*(?:usd|dollars?|d[óo]lares?)(?![\p{L}])/iu;
const PERCENT = /(\d+(?:[.,]\d+)?)\s*%/;
const AMOUNT_STABLE = /(?<![\p{L}\p{N}.,$])(\d+(?:[.,]\d+)?)\s*(USDC|USDG)(?![\p{L}])/iu;

// Portuguese a monitoring request is written in ("avise-me quando", "monitore esse token diariamente"), where the chat's own reading finds too few words.
const PT_CUES = word(String.raw`avis(?:e|a|ar)(?:-?me)?|me\s+avis(?:e|a)|notifi(?:que|ca|car)|monitor(?:e|a|ar)|acompanh(?:e|a|ar)|vigi(?:e|a|ar)|quando|assim\s+que|diariamente|semanalmente|atingir|chegar\s+a|cair|subir|esse\s+token|este\s+token|todo\s+dia|toda\s+semana`);
const EN_CUES = word(String.raw`notify|alert\s+me|tell\s+me|let\s+me\s+know|monitor|watch|when|once|daily|weekly|reach(?:es)?|drops?|rises?|this\s+token|the\s+token`);
/** The language of a monitoring request when its wording says it (Portuguese cues and no English ones), else null. */
export const monitorRequestLanguage = (text: string): Language | null => PT_CUES.test(text) && !EN_CUES.test(text) ? 'PT' : null;
/** A decimal as written ("0.05", "0,05"): one separator only, never a guess between thousands and decimals ("1,000" is not read). */
function decimalWritten(digits: string): string | null {
  const plain = /^\d+$/.test(digits) ? digits : /^[1-9]\d{0,2},\d{3}$/.test(digits) ? null : /^\d+[.,]\d+$/.test(digits) ? digits.replace(',', '.') : null;
  if (!plain) return null;
  const [whole = '0', fraction = ''] = plain.split('.');
  const normalized = `${String(BigInt(whole))}${fraction ? `.${fraction}` : ''}`;
  return fraction.length > TOKEN_DECIMALS || !/^(0|[1-9][0-9]{0,11})(\.[0-9]{1,18})?$/.test(normalized) ? null : normalized;
}
/** A time of day as written ("9h", "9h30", "09:30", "9am", "at 9", "às 9"), as HH:MM; null when none or out of range. */
function timeWritten(text: string): string | null {
  const at = (hour: number, minute: number, meridiem?: string) => {
    const hours = meridiem?.toLowerCase() === 'pm' && hour < 12 ? hour + 12 : meridiem?.toLowerCase() === 'am' && hour === 12 ? 0 : hour;
    return hours <= 23 && minute <= 59 && (!meridiem || (hour >= 1 && hour <= 12)) ? `${String(hours).padStart(2, '0')}:${String(minute).padStart(2, '0')}` : null;
  };
  const clock = /(?<![\p{L}\p{N}.,$])(\d{1,2}):([0-5]\d)\s*(am|pm)?(?![\p{L}\p{N}])/iu.exec(text);
  if (clock) return at(Number(clock[1]), Number(clock[2]), clock[3]);
  const hours = /(?<![\p{L}\p{N}.,$])(\d{1,2})\s*h\s*([0-5]\d)?(?![\p{L}\p{N}])/iu.exec(text);
  if (hours) return at(Number(hours[1]), Number(hours[2] ?? 0));
  const meridiem = /(?<![\p{L}\p{N}.,$])(\d{1,2})\s*(am|pm)(?![\p{L}\p{N}])/iu.exec(text);
  if (meridiem) return at(Number(meridiem[1]), 0, meridiem[2]);
  const bare = /(?<![\p{L}\p{N}])(?:at|às|as)\s+(\d{1,2})(?![\p{L}\p{N}:.,%])/iu.exec(text);
  return bare ? at(Number(bare[1]), 0) : null;
}
/** The position written first in the message ("the third token ... the second time" is the third), or null. */
const positionOf = (text: string): number | null => {
  const found: { at: number; index: number }[] = [];
  for (const [pattern, index] of ORDINAL_WORDS) { const match = word(pattern).exec(text); if (match) found.push({ at: match.index, index }); }
  const numbered = /(?:#|n[ºo°.]\s*|number\s+|n[úu]mero\s+|token\s+)(\d{1,2})(?![\p{N}])/iu.exec(text);
  if (numbered) found.push({ at: numbered.index, index: Number(numbered[1]) - 1 });
  return found.length ? found.sort((a, b) => a.at - b.at)[0]!.index : null;
};
const chainOf = (token: MarketTokenRef) => token.chain ?? SOLANA_MAINNET_CHAIN;
const conflict = { kind: 'UNSUPPORTED', reason: 'IDENTITY' } as const;
const matchesNetwork = (text: string, token: MarketTokenRef) => !UNSUPPORTED_MARKET_NETWORK.test(text) && marketNetworksMentioned(text).every(id => networkOfCopilot(id).chain === chainOf(token));
/**
 * The token the words name: a network-scoped address, a position in the list, or the token researched last ("this token"); a symbol only when exactly one
 * listed token has it. `focus`: named by "it" / "this token" (SOL, ETH or BTC beside it keeps the existing path).
 */
function subjectOf(text: string, context: MarketContext | null): { readonly token: MarketTokenRef; readonly focus: boolean } | Extract<MarketMonitorTurn, { kind: 'AMBIGUOUS' | 'UNSUPPORTED' }> | null {
  const addresses = mintsIn(text);
  // A malformed contract or a pool id alongside an ordinal cannot be ignored.
  if (/\b0x[0-9a-z]+/i.test(text.replace(MINTS, ' '))) return conflict;
  if (addresses.length > 1) return conflict;
  const mint = addresses[0];
  // With a weekly schedule, a bare "segunda" / "sexta" is its day ("semanalmente, sexta às 9h"), unless it is written as a position of the list.
  const reference = (WEEKLY.test(text) ? text.replace(PT_BARE_WEEKDAY, ' ') : text).replace(PT_WEEKDAY_SCHEDULE, ' ').replace(MINTS, ' ');
  const position = positionOf(reference);
  if (position !== null) {
    if (!context?.list.length) return { kind: 'UNSUPPORTED', reason: 'NO_LIST' };
    const resolved = marketReferences(reference, context);
    if (resolved && 'kind' in resolved && resolved.kind === 'UNSUPPORTED' && resolved.reason === 'POSITION') return { kind: 'UNSUPPORTED', reason: 'POSITION' };
    if (resolved && ('kind' in resolved || resolved.tokens.length > 1)) return conflict;
    const token = resolved?.tokens[0] ?? context.list[position];
    if (mint && token?.address !== mint) return conflict;
    return token ? { token, focus: false } : { kind: 'UNSUPPORTED', reason: 'POSITION' };
  }
  if (mint) {
    const known = [...context?.list ?? [], ...context?.focus ?? []].filter(token => token.address === mint && matchesNetwork(text, token));
    if (new Set(known.map(chainOf)).size > 1) return conflict;
    const chain = known[0] ? chainOf(known[0]) : mint.startsWith('0x') ? marketNetworksMentioned(text).map(networkOfCopilot)[0]?.chain : SOLANA_MAINNET_CHAIN;
    if (!chain || !onchainTokenIdentity(chain, mint)) return conflict;
    return { token: known[0] ?? { ...chain !== SOLANA_MAINNET_CHAIN ? { chain } : {}, address: mint, name: null, symbol: null }, focus: false };
  }
  const plain = text.replace(/(?:\d+(?:[.,]\d+)?\s*|(?:for|to|into|por|para)\s+)(?:USDC|USDG)\b/giu, ' ');
  const listed = (context?.list ?? []).map((token, position) => ({ position, token }));
  // "$WOJAK" as written; else the first word in capitals that is a listed token's symbol or a verified asset ("0.05 USD" names no token).
  const capitals = [...plain.matchAll(/(?<![\p{L}\p{N}$])([A-Z][A-Z0-9]{2,11})(?![\p{L}\p{N}])/gu)].map(match => match[1]!);
  const name = /\$([A-Za-z][A-Za-z0-9]{1,11})\b/u.exec(plain)?.[1]
    ?? capitals.find(value => LISTED.test(value) || listed.some(({ token }) => shownText(token.symbol, 20)?.toLowerCase() === value.toLowerCase()));
  if (name && LISTED.test(name) && !FOCUS.test(text)) return null;
  // "$WOJAK" or "WOJAK" as written; else a listed symbol written in any case ("Bonk", "bonk"), never one that is a word of the request itself.
  const symbol = (name && !LISTED.test(name) ? name : null) ?? [...new Set(listed.map(({ token }) => shownText(token.symbol, 20)).filter((value): value is string => value !== null && /^[\p{L}\p{N}]{3,20}$/u.test(value)
    && !REQUEST_WORDS.test(value) && !LISTED.test(value) && word(value).test(plain)))]
    .sort((a, b) => word(a).exec(plain)!.index - word(b).exec(plain)!.index)[0] ?? null;
  if (!symbol) {
    if (!FOCUS.test(text) || !context?.focus.length) return null;
    const focused = context.focus.filter(token => matchesNetwork(text, token));
    return focused.length === 1 ? { token: focused[0]!, focus: true } : conflict;
  }
  const matches = listed.filter(({ token }) => shownText(token.symbol, 20)?.toLowerCase() === symbol.toLowerCase());
  const candidates = matches.filter(({ token }) => matchesNetwork(text, token));
  if (matches.length && !candidates.length) return conflict;
  // The provider can label WETH as TSLA. Use the actual catalog match for a bare EVM symbol,
  // otherwise ask for the exact contract. Ordinal and pasted-address reads need no catalog.
  if (candidates.length === 1) {
    const { token } = candidates[0]!;
    if (chainOf(token) !== SOLANA_MAINNET_CHAIN &&
      exactCatalogSymbol(chainOf(token), token.address, token.decimals ?? null)?.toLowerCase() !== symbol.toLowerCase()) return conflict;
  }
  return candidates.length === 1 ? { token: candidates[0]!.token, focus: true } : candidates.length > 1 ? { kind: 'AMBIGUOUS', name: symbol, candidates } : null;
}
// Words of a monitoring request: a listed token whose symbol is one of them is named by its position or mint, never by that word.
const REQUEST_WORDS = /^(?:when|once|if|alert|alerts|notify|watch|track|monitor|price|prices|drop|drops|rise|rises|reach|reaches|hit|hits|above|below|over|under|daily|weekly|every|day|week|token|tokens|coin|swap|buy|sell|prepare|from|into|this|that|the|and|for|its|current|quando|caso|alerta|avise|preço|preco|cair|subir|atingir|acima|abaixo|todo|toda|dia|semana|moeda|esse|este|ele|compre|venda|para|por|com|uma|dele|atual)$/iu;
/** SOL, USDC or USDT by their own mint keep the existing automation path. */
const listedMint = (mint: string) => Object.values(SOLANA_MAINNET_TOKENS).some(token => token.mint === mint);
const frequencyOf = (text: string): 'DAILY' | 'WEEKLY' | null => DAILY.test(text) ? 'DAILY' : WEEKLY.test(text) || WEEKDAYS.some(day => day.test(text)) ? 'WEEKLY' : null;
const weekdayOf = (text: string): number | null => WEEKDAYS.findIndex(day => day.test(text)) + 1 || null;

/**
 * A market monitoring request FloFi answers itself, one it cannot serve, or null (the message keeps its routing: a request about SOL, ETH or BTC, a
 * request with no token of this conversation, a question, anything else). `context.monitor`: the monitoring FloFi asked about last, which this
 * message may complete ("daily at 9h", "when it reaches $0.05").
 */
export function marketMonitorTurn(text: string, context: (MarketContext & { readonly monitor?: MonitorPending | null }) | null): MarketMonitorTurn | null {
  const pending = context?.monitor ?? null;
  // A mint is never read as a price, a percentage, a time or an amount.
  const plain = text.replace(MINTS, ' ');
  const monitor = MONITOR.test(plain), priced = PRICE.test(plain) || PERCENT.test(plain);
  // "A segunda moeda", "a quinta posição": a position of the list, never a weekday of the schedule.
  const said = plain.replace(PT_ORDINAL_USE, ' ');
  // FloFi asked how to monitor a token: a schedule and a time complete it.
  if (pending && !monitor && !priced) {
    const time = timeWritten(plain) ?? pending.time, frequency = frequencyOf(said) ?? pending.frequency;
    if (time === pending.time && frequency === pending.frequency) return null;
    if (!matchesNetwork(text, pending.token)) return conflict;
    const subject = subjectOf(text, context);
    if (subject && ('kind' in subject || subject.token.address !== pending.token.address || chainOf(subject.token) !== chainOf(pending.token))) return conflict;
    if (LISTED_SYMBOL.test(plain)) return conflict;
    return complete(pending.token, frequency, frequency === 'WEEKLY' ? weekdayOf(said) ?? pending.weekday : null, time);
  }
  // "When it reaches $0.05 ..." is a condition; so is "if it reaches $0.05, buy 25 USDC of it": an "if" only with the swap it would prepare and a
  // movement of the price ("swap 10 USDC into it with 1% slippage if possible" is an order for now, never a condition).
  const moves = [ABOVE, BELOW, REACH, DROP, RISE].some(pattern => pattern.test(plain));
  const target = word(String.raw`target\s+price|pre[çc]o[\s-]+alvo`).test(plain);
  const conditional = (priced || (target && ACTION.test(plain) && moves)) && (WHEN.test(plain) || (IF.test(plain) && ACTION.test(plain) && moves));
  if (!monitor && (!conditional || /\?\s*$/.test(text))) return null;
  // A request with no market token keeps its routing (an ETH price trigger on Base Sepolia is the existing automation's), so a test network is
  // refused only once a market token is the subject.
  const found = subjectOf(text, context) ?? (pending ? { token: pending.token, focus: false } : null);
  if (!found) return null;
  if ('kind' in found) return found;
  const subject = found.token;
  // A condition written on SOL, ETH or BTC ("if SOL drops below $100, buy ... of the second token") is never read as one on the token named.
  if (listedMint(subject.address) || LISTED_SYMBOL.test(plain)) return null;
  if (UNSUPPORTED_MARKET_NETWORK.test(text)) return conflict;
  if (/\b(?:USDC|USDG)\s+(?:drops?|rises?|falls?|hits?|reaches|cair|subir|atingir)\b/iu.test(plain)) return conflict;
  if (!matchesNetwork(text, subject)) return conflict;
  if (subject.address === 'native') return null; // Native price conditions use the existing Chainlink path.
  const network = monitorNetwork(chainOf(subject));
  if (!network) return conflict;
  const action = ACTION.test(plain) ? actionOf(plain, monitorQuote(network)) : null;
  const percent = PERCENT.exec(plain), price = PRICE.exec(plain);
  const ask = (reason: Extract<MarketMonitorTurn, { kind: 'ASK' }>['reason']): MarketMonitorTurn => ({ kind: 'ASK', reason, token: subject, pending: null });
  if (percent && (DROP.test(plain) || RISE.test(plain))) {
    const amount = decimalWritten(percent[1]!);
    // Both directions written ("drops ... or rises ..."): the direction is asked, never chosen.
    if (!amount || (DROP.test(plain) && RISE.test(plain))) return ask('THRESHOLD');
    // The reference is the price the person states, or the current reference price when they say so ("from its current price"); never assumed.
    const stated = price ? decimalWritten(price[1] ?? price[2]!) : null, reference = stated ?? (CURRENT.test(plain) ? 'CURRENT' : null);
    if (!reference) return ask('REFERENCE');
    if (action === 'INVALID') return ask('AMOUNT');
    return { kind: 'PROPOSE', token: subject, plan: { type: 'PERCENT', direction: DROP.test(plain) ? 'DROP' : 'RISE', percent: amount, reference, action } };
  }
  if (price) {
    if (plain.match(new RegExp(PRICE.source, 'giu'))!.length > 1) return ask('THRESHOLD');
    const threshold = decimalWritten(price[1] ?? price[2]!);
    if (!threshold) return ask('THRESHOLD');
    const below = BELOW.test(plain), above = ABOVE.test(plain);
    const direction = below && above ? null : below ? 'BELOW' : above ? 'ABOVE' : REACH.test(plain) || monitor ? 'REACH' : null;
    if (!direction) return ask('THRESHOLD');
    if (action === 'INVALID') return ask('AMOUNT');
    return { kind: 'PROPOSE', token: subject, plan: { type: 'PRICE', direction, threshold, action } };
  }
  if (percent || conditional) return ask('THRESHOLD');
  if (!monitor) return null;
  // A watch reports what FloFi observed; it never prepares a trade.
  if (action) return { kind: 'UNSUPPORTED', reason: 'WATCH_ACTION' };
  const frequency = frequencyOf(said);
  return complete(subject, frequency, frequency === 'WEEKLY' ? weekdayOf(said) : null, timeWritten(plain));
}
function complete(token: MarketTokenRef, frequency: 'DAILY' | 'WEEKLY' | null, weekday: number | null, time: string | null): MarketMonitorTurn {
  const pending: MonitorPending = { token, frequency, weekday, time };
  if (!frequency || (frequency === 'WEEKLY' && !weekday)) return { kind: 'ASK', reason: 'SCHEDULE', token, pending };
  if (!time) return { kind: 'ASK', reason: 'TIME', token, pending };
  return { kind: 'PROPOSE', token, plan: { type: 'WATCH', frequency, weekday: frequency === 'WEEKLY' ? weekday : null, time } };
}
/** The swap the person asked for: USDC into the token (BUY), or the token into USDC (SELL), with its amount; 'INVALID' when the amount is unclear. */
function actionOf(text: string, quote: string): Action | 'INVALID' | null {
  if (SELL.test(text)) {
    if (AMOUNT_STABLE.test(text) || word(String.raw`percent|por\s+cento`).test(text)) return 'INVALID';
    if (/\b(?:USDC|USDG)\b/i.test(text) && !word(quote).test(text)) return 'INVALID';
    // "sell 25% of it" states no amount of the token: the amount is asked, never read as 25 tokens.
    const amount = /(?:sell|vend\w*)\s+(\d+(?:[.,]\d+)?)(?![\d.,]*\s*(?:%|usd|dollars?|d[óo]lares?))/iu.exec(text);
    const value = amount ? decimalWritten(amount[1]!) : null;
    return value ? { side: 'SELL', amount: value } : 'INVALID';
  }
  if ((text.match(new RegExp(AMOUNT_STABLE.source, 'giu'))?.length ?? 0) !== 1) return 'INVALID';
  const amount = AMOUNT_STABLE.exec(text), value = amount && amount[2]?.toUpperCase() === quote ? decimalWritten(amount[1]!) : null;
  return value ? { side: 'BUY', amount: value } : 'INVALID';
}

// ---------------------------------------------------------------------------------------------------------------- answers
const label = (token: MarketTokenRef, language: Language) => shownInert(token.symbol, 20) ?? translate(language, 'this token');
/** A symbol fit for an automation's stored token (display only): no control, bidirectional or invisible characters. */
const symbolOf = (symbol: string | null | undefined) => {
  const shown = shownInert(symbol ?? null, 20);
  return shown && /^[^\p{C}]+$/u.test(shown) && !shown.endsWith('…') ? shown : null;
};
/**
 * A positive number as a plain decimal of at most 18 fractional digits (its shortest exact writing, cut past 18 digits, never rounded up), or null
 * when it is not positive or is below that precision. `toFixed` is not used: it writes binary noise ("0.050000000000000003").
 */
export function priceDecimal(value: number): string | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const [mantissa = '', exponent = '0'] = String(value).toLowerCase().split('e');
  const [whole = '', fraction = ''] = mantissa.split('.');
  const digits = whole + fraction, point = whole.length + Number(exponent);
  const integer = point <= 0 ? '0' : point >= digits.length ? digits + '0'.repeat(point - digits.length) : digits.slice(0, point);
  const decimals = (point <= 0 ? '0'.repeat(-point) + digits : point >= digits.length ? '' : digits.slice(point)).slice(0, TOKEN_DECIMALS).replace(/0+$/, '');
  const shown = `${integer.replace(/^0+(?=\d)/, '')}${decimals ? `.${decimals}` : ''}`;
  return /[1-9]/.test(shown) && /^(0|[1-9][0-9]{0,11})(\.[0-9]{1,18})?$/.test(shown) ? shown : null;
}
const ASK_TEXT: Readonly<Record<Extract<MarketMonitorTurn, { kind: 'ASK' }>['reason'], string>> = {
  SCHEDULE: 'How should FloFi monitor {0}? Name a price condition (for example "when it reaches $0.05" or "when it drops 10% from its current price"), or a schedule for a price report (for example "every day at 9:00" or "every Monday at 18:00").',
  TIME: 'At what time should FloFi report {0}\'s price (for example "9:00")?',
  THRESHOLD: 'At what USD price, and in which direction (above or below), should FloFi notify you about {0}?',
  REFERENCE: 'From which price should the percentage be measured: a USD price you state (for example "from $0.04"), or {0}\'s current reference price ("from its current price")?',
  AMOUNT: 'How much should the prepared swap use? Name the amount, for example "10 USDC" to buy {0}, or "sell 1000" to sell it.',
};
export function marketMonitorAskText(turn: Extract<MarketMonitorTurn, { kind: 'ASK' }>, language: Language): string {
  const text = translate(language, ASK_TEXT[turn.reason], label(turn.token, language));
  return turn.reason === 'AMOUNT' && monitorNetwork(chainOf(turn.token)) === 'robinhood' ? text.replace('10 USDC', '10 USDG') : text;
}
export const marketMonitorUnsupportedText = (reason: Extract<MarketMonitorTurn, { kind: 'UNSUPPORTED' }>['reason'], language: Language) => reason === 'IDENTITY'
  ? translate(language, 'Name one token by its exact address and network so FloFi knows which price to monitor.')
  : reason === 'WATCH_ACTION'
  ? translate(language, 'A scheduled price report only says what FloFi observed; it never prepares a trade. To prepare a swap, name a price condition instead (for example "when it reaches $0.05, prepare a swap of 10 USDC into it").')
  : marketUnsupportedText(reason, language);
export function marketMonitorAmbiguous(turn: Extract<MarketMonitorTurn, { kind: 'AMBIGUOUS' }>, language: Language): string {
  return [translate(language, 'More than one listed token is called {0}, and FloFi never picks one by its symbol:', shownInert(turn.name, 20) ?? ''),
    ...turn.candidates.map(({ position, token }) => `${position + 1}. ${label(token, language)} · ${networkIdentity(chainOf(token))?.name} · ${token.address}`),
    translate(language, 'Which one should FloFi monitor? Say its position ("the 2nd") or paste its mint address.')].join('\n');
}
const utc = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

/**
 * The proposal of a monitoring turn, or the read FloFi needs first (research on the mint: CoinGecko's current reference price, or the mint's decimals
 * when the conversation does not state them). `read`: the surface already read for this message, so FloFi says what it could not read.
 */
export function marketMonitorAnswer(turn: Extract<MarketMonitorTurn, { kind: 'PROPOSE' }>, facts: CopilotMarketFacts | undefined, read: boolean, timezone: string,
  now: number, language: Language): { readonly text: string; readonly read?: CopilotMarketRead; readonly automation?: AutomationInput } {
  const { token, plan } = turn, mint = token.address, chain = chainOf(token), network = monitorNetwork(chain);
  if (!network || !onchainTokenIdentity(chain, mint)) return { text: marketMonitorUnsupportedText('IDENTITY', language) };
  const needsPrice = (plan.type === 'PRICE' && plan.direction === 'REACH') || (plan.type === 'PERCENT' && plan.reference === 'CURRENT');
  const known = typeof token.decimals === 'number' ? token.decimals : null;
  const found = facts?.research?.find(item => item.address === mint && (item.chain ?? SOLANA_MAINNET_CHAIN) === chain);
  if ((needsPrice || known === null) && !found) return read ? { text: unavailableText('MARKET_DATA_UNAVAILABLE', language) } : { text: '', read: { kind: 'RESEARCH', addresses: [mint], ...network === 'solana' ? {} : { chains: [chain] } } };
  const research = found?.view?.research ?? null;
  if (research && (research.identity.chain !== chain || research.identity.address !== mint
    || (research.token && (research.token.chain !== chain || research.token.address !== mint))
    || (known !== null && research.token?.decimals != null && known !== research.token.decimals)))
    return { text: marketMonitorUnsupportedText('IDENTITY', language) };
  const decimals = known ?? research?.token?.decimals ?? null;
  if (decimals === null) return { text: found?.unavailable ? unavailableText(found.unavailable, language)
    : translate(language, 'CoinGecko does not state the decimals of mint {0}, so FloFi cannot monitor it by its exact identity.', mint) };
  const current = research?.stale ? null : research?.market?.priceUsd ?? null, currentText = current === null ? null : priceDecimal(current);
  if (needsPrice && !currentText) return { text: found?.unavailable ? unavailableText(found.unavailable, language)
    : translate(language, 'CoinGecko states no current price for {0}. Name the USD price to measure from, and FloFi will propose it.', label(token, language)) };
  const canonical = network === 'solana' ? null : exactCatalogSymbol(chain, mint, decimals);
  const tokenRef = { network, mint, decimals, symbol: symbolOf(canonical ?? token.symbol ?? research?.token?.symbol) };
  const shown = label({ ...token, symbol: tokenRef.symbol }, language), short = tokenRef.symbol ?? `${mint.slice(0, 4)}…${mint.slice(-4)}`;
  const networkName = networkIdentity(chain)!.name;
  const lines = [network === 'solana' ? translate(language, 'Token: {0} · mint {1} (Solana).', shown, mint) : `${shown} · ${mint} (${networkName})`];
  let input: AutomationInput;
  if (plan.type === 'WATCH') {
    input = { version: 1, kind: 'DAILY_WATCH', name: translate(language, '{0} price report', short), schedule: { frequency: plan.frequency, weekday: plan.weekday, time: plan.time, timezone },
      watch: { assets: [], tokens: [tokenRef] }, expiresAt: null };
    lines.push(plan.frequency === 'DAILY' ? translate(language, 'FloFi will report {0}\'s CoinGecko reference price every day at {1} ({2}).', shown, plan.time, timezone)
      : translate(language, 'FloFi will report {0}\'s CoinGecko reference price every week on {1} at {2} ({3}).', shown, translate(language, WEEKDAY_NAMES[plan.weekday! - 1]!), plan.time, timezone));
  } else {
    if (plan.type === 'PRICE' && plan.direction === 'REACH' && compareDecimals(plan.threshold, currentText!) === 0)
      return { text: translate(language, '{0} is at {1} now. Should FloFi notify you when it rises above or falls below that price?', shown, `$${currentText}`) };
    // "Reaches": above when the value is over the current reference price, below when it is under it (said in the proposal).
    const above = plan.type === 'PRICE' && (plan.direction === 'ABOVE' || (plan.direction === 'REACH' && compareDecimals(plan.threshold, currentText!) > 0));
    const reference = plan.type === 'PERCENT' ? (plan.reference === 'CURRENT' ? currentText! : plan.reference) : null;
    const condition = plan.type === 'PERCENT'
      ? { type: plan.direction === 'DROP' ? 'PERCENT_DROP' as const : 'PERCENT_RISE' as const, asset: 'TOKEN' as const, token: tokenRef, reference: reference!, percent: plan.percent,
        checkEveryMinutes: MONITOR_CHECK_EVERY_MINUTES }
      : { type: above ? 'PRICE_ABOVE' as const : 'PRICE_BELOW' as const, asset: 'TOKEN' as const, token: tokenRef, threshold: plan.threshold, checkEveryMinutes: MONITOR_CHECK_EVERY_MINUTES };
    const action = plan.action ? { kind: 'ROUTE' as const, asset: 'TOKEN' as const, token: tokenRef, side: plan.action.side, network, amount: plan.action.amount,
      slippageBps: DEFAULT_SLIPPAGE_BPS } : null;
    input = { version: 1, kind: 'PRICE_TRIGGER', name: translate(language, '{0} price alert', short), timezone, condition, action,
      limits: { maxAmountPerExecution: plan.action?.amount ?? null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, expiresAt: null };
    const what = plan.type === 'PERCENT'
      ? translate(language, plan.direction === 'DROP' ? 'when it falls {0}% from ${1}' : 'when it rises {0}% from ${1}', plan.percent, reference!)
      : translate(language, above ? 'when it rises above ${0}' : 'when it falls below ${0}', plan.threshold);
    lines.push(translate(language, 'FloFi will check {0}\'s CoinGecko reference price every {1} minutes and notify you {2}.', shown, String(MONITOR_CHECK_EVERY_MINUTES), what));
    if (current !== null && research) lines.push(translate(language, 'Now: {0} (CoinGecko reference price, retrieved {1}).', priceText(current, language), utc(research.retrievedAt)));
    if (plan.type === 'PRICE' && plan.direction === 'REACH') lines.push(translate(language, '"Reaches" is read from the current price: the alert fires when the price crosses that value.'));
    if (action && network !== 'solana') {
      const route = monitorSwap(action);
      if (!route.ok || route.strategy.action !== 'swap') return { text: translate(language, 'FloFi cannot verify a swap for this exact contract and decimals in the {0} catalog. A price alert is still possible.', networkName) };
      lines.push(translate(language, 'Prepare {0} {1} → {2} on {3}', action.amount, route.strategy.inputAsset, route.strategy.outputAsset, networkName));
    } else if (plan.action) lines.push(plan.action.side === 'BUY'
      ? translate(language, 'When it is met, FloFi prepares a Jupiter swap of {0} USDC into {1} on Solana, with a fresh quote and simulation, for you to review and sign.', plan.action.amount, shown)
      : translate(language, 'When it is met, FloFi prepares a Jupiter swap of {0} {1} into USDC on Solana, with a fresh quote and simulation, for you to review and sign.', plan.action.amount, shown));
  }
  const validated = validateAutomationInput(input, now);
  if (!validated.ok) return { text: translate(language, 'FloFi could not prepare this monitoring ({0}).', validated.code) };
  if ('action' in input && input.action) {
    lines.push(translate(language, 'Checked periodically, not in real time. A missing, stale or rate-limited price changes nothing and never prepares a swap.'),
      translate(language, 'Nothing is authorized, spent or sent: CoinGecko\'s reference price is never a quote, and any swap needs your review and your wallet\'s signature. Create the automation below to start.'));
  } else {
    lines.push(translate(language, 'Checked periodically, not in real time. CoinGecko\'s reference price is never a quote. Create the automation below to start receiving notifications.'));
  }
  return { text: lines.join('\n'), automation: input };
}
const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
/** Compares two plain non-negative decimals exactly (no floating point). */
function compareDecimals(a: string, b: string): number {
  const [aw = '0', af = ''] = a.split('.'), [bw = '0', bf = ''] = b.split('.'), width = Math.max(af.length, bf.length);
  const left = BigInt(aw + af.padEnd(width, '0')), right = BigInt(bw + bf.padEnd(width, '0'));
  return left === right ? 0 : left > right ? 1 : -1;
}
