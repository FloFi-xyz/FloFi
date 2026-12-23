// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-008: Market Monitoring in the V2 chat. A request to be told, or to have a swap prepared, when a token meets a price condition, to watch it on a
 * schedule, or to buy it on a schedule, becomes a proposal of the existing Automations domain (`AUTOMATION_PROPOSAL`, the same card and creation path
 * as every other automation). FloFi answers it itself; a model never reads or writes it.
 *
 * - Identity: the token is its network and exact address (from the list, the token researched last, a pasted address, or one search by the name or
 *   symbol written). Names and symbols repeat: when a search finds more than one token, FloFi lists each with its network and address and asks.
 *   SOL, ETH, BTC, USDC and USDT keep the existing automation path (the deployment's verified feeds).
 * - A recurring purchase spends the network's own stablecoin, on the days and at the time the person wrote; whatever is missing is asked.
 * - The condition is the person's own: a price above or below a value, "reaches" a value (its direction from CoinGecko's current reference price,
 *   said so), or a percentage rise or drop from a stated price or from the current reference price (read, and stated in the proposal). Checked every
 *   15 minutes with CoinGecko's reference price: periodic reads, never real-time.
 * - An action is only the one the person asked for: a swap against USDC (USDG on Robinhood Chain), prepared when the condition
 *   is met and signed by the owner after a fresh simulation and Review. A proposal authorizes nothing.
 *
 * Pure: no network, wallet or model. Copy is English with its Portuguese in `i18n/pt-market-monitoring-chat.ts` (`translate`).
 */
import { SOLANA_MAINNET_CHAIN, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { TOKEN_NETWORKS, TOKEN_SALE_UNAVAILABLE, tokenSellable } from './automation-token';
import { networkIdentity, networkOfCopilot } from './network-registry';
import { exactCatalogSymbol, officialCatalogLoaded } from './asset-catalogs';
import { marketReferences } from './market-execution';
import { onchainTokenIdentity } from './onchain-market';
import { translate } from '../i18n/translate';
import { monitorNetwork, monitorQuote, monitorSwap, validateAutomationInput, type AutomationInput } from './copilot-automation';
import { DEFAULT_SLIPPAGE_BPS } from './slippage-policy';
import { statedSlippage } from './condition-authoring';
import { saysMore } from './condition-chat';
import { marketAskKey, marketNetworksMentioned, marketUnsupportedText, mintsIn, ORDINAL_WORDS, UNSUPPORTED_MARKET_NETWORK, priceText, shownInert, shownText, unavailableText, unreadIdentity, type CopilotMarketFacts, type CopilotMarketRead, type MarketContext, type MarketTokenRef } from './market-intelligence-chat';

type Language = 'EN' | 'PT';
/** How often a token condition is checked (the existing chat default for price triggers). */
export const MONITOR_CHECK_EVERY_MINUTES = 15;
const TOKEN_DECIMALS = 18;
type Position = { readonly position: number; readonly token: MarketTokenRef };
/** What FloFi asked about a token's monitoring or recurring purchase (or, for a purchase, what it proposed last): the next message may complete it. */
export type MonitorPending = { readonly token: MarketTokenRef; readonly frequency: 'DAILY' | 'WEEKLY' | null; readonly weekday: number | null; readonly time: string | null;
  /** The time zone the person wrote beside the time; the device's when they wrote none. */
  readonly timezone?: string;
  /** The price condition this question belongs to, and what it asks: the answer completes that same request. */
  readonly condition?: { readonly request: string; readonly asks: 'THRESHOLD' | 'REFERENCE' | 'AMOUNT' };
  /** A recurring purchase instead of a report: what each one spends, null while it is asked. */
  readonly purchase?: { readonly amount: string | null; readonly slippageBps: number; /** Already proposed: once the owner created it, a new value is a new request. */ readonly proposed?: true };
  /** The tokens FloFi listed because the name written has several, and the request that named it: picking one answers that same request. */
  readonly choice?: undefined } | MonitorChoice;
export type MonitorChoice = { readonly choice: { readonly request: string; readonly candidates: readonly Position[] }; readonly purchase?: undefined };
type Action = { readonly side: 'BUY' | 'SELL'; readonly amount: string; /** The slippage limit the person wrote; FloFi's usual one without it. */ readonly slippageBps?: number };
export type MonitorPlan =
  | { readonly type: 'PRICE'; readonly direction: 'ABOVE' | 'BELOW' | 'REACH'; readonly threshold: string; readonly action: Action | null }
  | { readonly type: 'PERCENT'; readonly direction: 'DROP' | 'RISE'; readonly percent: string; readonly reference: string | 'CURRENT'; readonly action: Action | null }
  | { readonly type: 'WATCH'; readonly frequency: 'DAILY' | 'WEEKLY'; readonly weekday: number | null; readonly time: string; readonly timezone?: string }
  | { readonly type: 'PURCHASE'; readonly frequency: 'DAILY' | 'WEEKLY'; readonly weekday: number | null; readonly time: string; readonly timezone?: string; readonly amount: string; readonly slippageBps: number };
export type MarketMonitorTurn =
  | { readonly kind: 'PROPOSE'; readonly token: MarketTokenRef; readonly plan: MonitorPlan }
  | { readonly kind: 'ASK'; readonly reason: 'SCHEDULE' | 'TIME' | 'THRESHOLD' | 'REFERENCE' | 'AMOUNT' | 'PURCHASE_AMOUNT' | 'PURCHASE_SCHEDULE' | 'PURCHASE_TIME';
    readonly token: MarketTokenRef; readonly pending: MonitorPending | null }
  | { readonly kind: 'AMBIGUOUS'; readonly name: string; readonly candidates: readonly Position[]; readonly request: string }
  /** The request names a token by a name or symbol the conversation does not know yet: it is searched on these networks (all five when none is named). */
  | { readonly kind: 'SEARCH'; readonly name: string; readonly chains: readonly string[]; readonly request: string }
  | { readonly kind: 'UNSUPPORTED'; readonly reason: 'NO_LIST' | 'POSITION' | 'WATCH_ACTION' | 'SALE_SCHEDULE' | 'SALE' | 'NETWORK' | 'IDENTITY' };

// ---------------------------------------------------------------------------------------------------------------- words
const word = (source: string) => new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${source})(?![\p{L}\p{N}])`, 'iu');
const MONITOR = word(String.raw`notify|alert|let\s+me\s+know|ping\s+me|monitor|watch|track|keep\s+an\s+eye|avis(?:e|a|ar)(?:-?me)?|me\s+avis(?:e|a)|alert(?:e|a|ar)|notifi(?:que|ca|car)|monitor(?:e|a|ar)|acompanh(?:e|a|ar)|vigi(?:e|a|ar)|observ(?:e|a|ar)`);
// "Tell me about BONK" asks about it; only with a condition or a schedule is it a request to be told later.
const TELL = word(String.raw`tell\s+me|me\s+(?:diga|fale|conte)`);
const WHEN = word(String.raw`when|once(?!\s+(?:a|per|every|each)\s+(?:day|week|month))|as\s+soon\s+as|quando|assim\s+que`);
const IF = word(String.raw`if|in\s+case|se|caso`);
const DAILY = word(String.raw`daily|every\s+day|each\s+day|per\s+day|a\s+day|diariamente|di[áa]ri[oa]s?|todo\s+(?:o\s+)?dia|todos\s+os\s+dias|cada\s+dia|por\s+dia`);
const WEEKLY = word(String.raw`weekly|every\s+week|each\s+week|per\s+week|a\s+week|semana(?:l|is|lmente)|toda\s+semana|todas\s+as\s+semanas|cada\s+semana|por\s+semana`);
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
// A purchase that repeats: a buying word with "every day", "weekly", a weekday that repeats ("every Monday", "toda segunda") or DCA itself.
const BUYING = word(String.raw`buy|buying|purchases?|swap|invest|accumulate|dca|dollar[\s-]+cost\s+averag\w*|compr\w*|invist\w*|investir|acumul\w*|troc\w*`);
const RECURRING = word(String.raw`dca|dollar[\s-]+cost\s+averag\w*|recurring|recurrent|recorrentes?`);
// "Repeat" is a purchase that repeats only beside what each one spends, never "repeat the last swap".
const REPEAT = word(String.raw`repeat\w*|repet\w*`), REPEAT_ONE = word(String.raw`(?:repeat|repetir|repete)\s+(?:the|that|this|my|a|o|as|os|essa|esse|minha|meu)`);
const WEEKDAY = String.raw`(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo)`;
const REPEATED_WEEKDAY = word(String.raw`(?:every|each|tod[ao]s?|cada)\s+(?:(?:o|a|os|as)\s+)?${WEEKDAY}s?(?:-feiras?)?|${WEEKDAY}s(?:-feiras?)?`);
/** A rhythm FloFi does not schedule: its days are asked, never narrowed to weekly. */
const INTERVAL = word(String.raw`every\s+(?:other|\d+|two|three|few)\s+\p{L}+|bi-?weekly|fortnight\w*|hourly|monthly|(?:every|each|per|a)\s+(?:hour|month|minute)|every\s+\d+(?:st|nd|rd|th)|(?:twice|\d+\s*(?:x|times)|(?:two|three)\s+times)\s+(?:a|per|each|every)\s+(?:day|week)|(?:\d+\s*(?:x|vezes)|duas\s+vezes|tr[êe]s\s+vezes)\s+(?:por|ao|a)\s+(?:dia|semana)|a\s+cada\s+(?:\d+|duas|tr[êe]s|dois)\s+\p{L}+|quinzena\w*|mensa(?:l|is|lmente)|(?:todo|cada|por)\s+m[êe]s|todo\s+dia\s+(?:primeiro|\d{1,2}(?!\s*(?:h|:|am|pm|\d))(?![\p{L}\p{N}]))|por\s+hora|de\s+hora\s+em\s+hora`);
/** Days FloFi does not schedule as one rule ("every weekday", "todo dia útil", "every day except Sunday"): asked, never widened to every day. */
const SOME_DAYS = String.raw`weekdays?|weekends?|business\s+days?|work(?:ing)?\s*days?|dias?\s+[úu]t(?:il|eis)|fins?\s+de\s+semana`, PARTIAL_DAYS = word(SOME_DAYS);
const PARTIAL = word(String.raw`${SOME_DAYS}|except|excluding|but\s+not|exceto|menos\s+(?:n?[oa]s?|aos?)\s+\p{L}+|menos\s+(?:s[áa]bado|domingo)s?`);
/** Words that make the message something else than one recurring purchase: a question, a change to a saved one, another step beside it. */
const NOT_ONE_PURCHASE = word(String.raw`how|what|why|which|should|don'?t|do\s+not|never|stop|cancel|pause|resume|delete|remove|change|edit|supply|lend|borrow|bridge|stake|transfer|send|deposit|withdraw|then|explain\w*|describe|means?|(?:last|previous)\s+(?:swap|trade|purchase|order|buy)|` +
  String.raw`como|qual|quais|por\s+que|devo|n[ãa]o|nunca|par(?:e|ar)|cancel\w*|paus\w*|retom\w*|exclu\w*|remov\w*|mud\w*|alter\w*|empr[ée]st\w*|deposit\w*|envi\w*|transfer\w*|sac\w*|depois|expli\w*|signific\w*|[úu]ltim[oa]s?\s+(?:troca|compra|ordem|swap)|(?:troca|compra|ordem|swap)\s+anterior`);
const SLIPPAGE = /(?:slippage|derrapagem)[^\d%]{0,12}(\d+(?:[.,]\d{1,2})?)\s*%|(\d+(?:[.,]\d{1,2})?)\s*%\s*(?:max(?:imum)?\s+)?(?:de\s+)?(?:slippage|derrapagem)/iu;
// Requests about SOL, ETH, BTC, USDC or USDT keep the existing automation path (the deployment's verified feeds).
const LISTED = word(String.raw`SOL|ETH|BTC|USDC|USDT|WETH|WBTC|solana|ethereum|bitcoin`);
// A fixed-feed asset beside a token reference never changes the subject of its price condition.
const LISTED_SYMBOL = /(?<![\p{L}\p{N}$])\$?(?:SOL|ETH|BTC|WETH|WBTC|USDT)(?![\p{L}\p{N}])/iu;
/** The same assets by symbol or by name, wherever they are a subject and not the network a request runs on ("on Solana", "na rede Ethereum"). */
const LISTED_ASSET = word(String.raw`SOL|ETH|BTC|WETH|WBTC|USDT|solana|ethereum|bitcoin`);
const ON_NETWORK = /(?<![\p{L}\p{N}])(?:(?:on|in|via|na|no|em)\s+(?:the\s+)?(?:(?:rede|network)\s+)?|(?:rede|network)\s+)(?:solana|ethereum)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:solana|ethereum)\s+(?:network|chain|mainnet|token|wallet)(?![\p{L}\p{N}])/giu;
// Portuguese weekdays that are also ordinals ("segunda", "quinta", "sexta"): read as a schedule, never as a position, when written as one.
const PT_WEEKDAY_SCHEDULE = /(?:(?:tod[ao]s?\s+(?:as\s+)?|cada\s+|na\s+|nas\s+|às\s+)?(?:segunda|terça|terca|quarta|quinta|sexta)-feiras?)|(?:(?<![\p{L}\p{N}])(?:tod[ao]s?(?:\s+as)?|cada|na|nas)\s+(?:segunda|terça|terca|quarta|quinta|sexta)s?(?![\p{L}\p{N}])(?!\s+(?:moeda|op[çc][ãa]o|posi[çc][ãa]o|coloca[çc][ãa]o|da\s+lista|do\s+ranking)))/giu;
const PT_ORDINAL_USE = /(?<![\p{L}\p{N}])(?:segunda|quarta|quinta|sexta)\s+(?:moeda|op[çc][ãa]o|posi[çc][ãa]o|coloca[çc][ãa]o|cripto\w*|da\s+lista|do\s+ranking)/giu;
const PT_BARE_WEEKDAY = /(?<![\p{L}\p{N}])(?:segunda|terça|terca|quarta|quinta|sexta)(?![\p{L}\p{N}-])(?!\s+(?:moeda|op[çc][ãa]o|posi[çc][ãa]o|da\s+lista|do\s+ranking))/giu;
const FOCUS = word(String.raw`(?:this|that)\s+(?:(?:base|ethereum|arbitrum(?:\s+one)?|robinhood(?:\s+chain)?|solana)\s+)?(?:stock\s+)?token|this\s+one|that\s+one|it|the\s+token\s+(?:we|i|you)\s+(?:just\s+)?(?:researched|analy[sz]ed|looked\s+at|discussed)|` +
  String.raw`esse\s+token|este\s+token|essa\s+moeda|esta\s+moeda|ele|o\s+token\s+que\s+(?:acabamos\s+de\s+|acabei\s+de\s+)?(?:pesquis\w*|analis\w*)`);
/** A token named by its place in the list, with the word it stands beside. "Na segunda" alone is a day in Portuguese, and stays one. */
const POINTED = word(String.raw`(?:(?:of\s+)?(?:the|o|a|do|da|no|na)\s+)?(?:(?:${ORDINAL_WORDS.map(([source]) => source).join('|')})\s+(?:one|token|coin|asset|result|moeda|ativo|resultado|item)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d(?:st|nd|rd|th)|primeiro|segundo|terceiro|quarto|quinto|sexto|s[ée]timo|oitavo|nono|d[ée]cimo|(?:token|coin|moeda|number|n[úu]mero)\s+#?\d{1,2}|#\d{1,2})(?:\s+(?:in|on|of|from|da|na)\s+(?:the\s+|that\s+)?(?:list|lista))?`);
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
/** An amount to spend or sell: "1.000" reads two ways (one, or one thousand), so it is asked, as every other order of the chat does. */
const amountWritten = (digits: string): string | null => /^[1-9]\d{0,2}\.\d{3}$/.test(digits) ? null : decimalWritten(digits);
/** A price: "$1.234" is a token's price in English; in a Portuguese request it may be one thousand, so it is asked. */
const priceWritten = (digits: string, text: string): string | null => monitorRequestLanguage(text) === 'PT' ? amountWritten(digits) : decimalWritten(digits);
/** The zones people write beside a time; the proposal always says the zone it uses. */
const ZONES: Readonly<Record<string, string>> = { UTC: 'UTC', GMT: 'UTC', BRT: 'America/Sao_Paulo', EST: 'America/New_York', PST: 'America/Los_Angeles', CET: 'Europe/Paris', WET: 'Europe/Lisbon' };
const zoneWritten = (text: string): string | null => ZONES[/(?<![\p{L}\p{N}])(UTC|GMT|BRT|EST|PST|CET|WET)(?![\p{L}\p{N}+-])/iu.exec(text)?.[1]?.toUpperCase() ?? ''] ?? null;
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
  return candidates.length === 1 ? { token: candidates[0]!.token, focus: true } : candidates.length > 1 ? { kind: 'AMBIGUOUS', name: symbol, candidates, request: text } : null;
}
// Words of a monitoring request: a listed token whose symbol is one of them is named by its position or mint, never by that word.
const REQUEST_WORDS = /^(?:when|once|if|alert|alerts|notify|watch|track|monitor|price|prices|drop|drops|rise|rises|reach|reaches|hit|hits|above|below|over|under|daily|weekly|every|day|week|token|tokens|coin|swap|buy|sell|prepare|from|into|this|that|the|and|for|its|current|quando|caso|alerta|avise|preço|preco|cair|subir|atingir|acima|abaixo|todo|toda|dia|semana|moeda|esse|este|ele|compre|venda|para|por|com|uma|dele|atual)$/iu;
/** SOL, USDC or USDT by their own mint keep the existing automation path. */
const listedMint = (mint: string) => Object.values(SOLANA_MAINNET_TOKENS).some(token => token.mint === mint);
const frequencyOf = (text: string): 'DAILY' | 'WEEKLY' | null => INTERVAL.test(text) || PARTIAL.test(text) ? null : DAILY.test(text) ? 'DAILY' : WEEKLY.test(text) || WEEKDAYS.some(day => day.test(text)) ? 'WEEKLY' : null;
const weekdayOf = (text: string): number | null => WEEKDAYS.findIndex(day => day.test(text)) + 1 || null;

// ---------------------------------------------------------------------------------------------------------------- a token by its name or symbol
/** What a request is written with besides a token's name (EN and PT): whatever is left between these words is the name. */
const FILLER = new Set((`a an the of in into to for on at by with from and or please pls can could would you will i i'd i'll want wanna like need me us it its is are be this that when once as soon if case
  price prices priced value current now today token coin crypto memecoin stock alert alerts notify notification tell let know ping monitor monitoring watch track keep eye create make set up setup start schedule scheduled
  recurring recurrent repeat repeating purchase purchases buy buying swap sell dca invest accumulate automation order plan every each daily weekly day days week weeks am pm per twice times weekday weekdays weekend weekends except tell above below over under goes go gets get reaches reach
  hits hit touches touch rises rise climbs climb gains gain jumps drops drop falls fall declines decline crosses cross exceeds exceed than more less usd dollars dollar worth amount report reports spend spending spends
  using use via through slippage max maximum about down market prepare one until network chain mainnet some
  o os as um uma de do da dos das em no na nos nas pra pro para por pelo pela com e ou ao à às aos até se caso quando assim que eu quero queria gostaria preciso ser avisado mim você vc pode poderia favor preço preco valor
  atual agora hoje moeda cripto alerta alertas alerte aviso avise avisar avisa notifique notificar notifica monitore monitorar monitora acompanhe acompanhar vigie observe crie criar cria faça faca fazer configure configurar
  programe programar agende agendar compra compras compre comprar comprando invista investir acumule troque trocar venda vender recorrente recorrentes automação automacao ordem plano todo toda todos todas cada dia dias semana
  semanas semanal semanais diariamente semanalmente diário diario diária diaria diários diarios diárias diarias útil util úteis uteis vez vezes exceto sobre feira feiras hora horas acima abaixo passar passe passa atingir atinja atinge chegar chegue chega cair caia cai subir suba sobe ficar fique bater bate ultrapassar mais menos dólares dolares
  relatório relatorio gastar gastando usando usar ele ela esse este essa esta rede diga conte fale prepare preparar olho
  monday mondays tuesday tuesdays wednesday wednesdays thursday thursdays friday fridays saturday saturdays sunday sundays segunda segundas terça terças terca tercas quarta quartas quinta quintas sexta sextas sábado sábados
  sabado sabados domingo domingos`).split(/\s+/));
/** Subjects that are not one token (a wallet, a position, a market, several tokens): such a message keeps its routing. */
const NOT_A_TOKEN = word(String.raw`my|our|meu|minha|meus|minhas|nosso|nossa|any|all|new|trending|portfolio|wallets?|positions?|loans?|health|factor|gas|fees?|markets?|workflows?|transactions?|tx|balances?|yields?|rates?|apy|apr|pools?|` +
  String.raw`liquidity|collateral|debt|nfts?|tokens|coins|automations|volume|tvl|carteiras?|posi[çc](?:[ãa]o|[õo]es)|empr[ée]stimos?|sa[úu]de|taxas?|mercados?|transa[çc](?:[ãa]o|[õo]es)|saldos?|rendimentos?|liquidez|garantia|d[íi]vida|` +
  String.raw`juros|moedas|automa[çc][õo]es|qualquer|nov[oa]s?|how|what|why|which|como|qual|quais|don'?t|n[ãa]o|stop|cancel\w*|paus\w*|delete|remove|exclu\w*`);
const NOT_A_TICKER = /^(?:USD[CGT]?|USDS?|UTC|GMT|BRT|WET|EST|PST|CET|DCA|AM|PM|OK|FYI|ASAP|PT|EN|US|API|DEX)$/i;
/** A ticker as people write one: `$bonk`, or a word with two capitals ("BONK", "cbBTC"). */
const TICKER = /^(?=[^A-Z]*[A-Z][^A-Z]*[A-Z])[A-Za-z0-9][A-Za-z0-9.]{1,19}$/;
/** The groups of adjacent words that are neither the request's own words nor an amount, price, time, network or address. */
function namesIn(text: string): readonly string[] {
  const plain = text.replace(MINTS, ' | ').replace(new RegExp(AMOUNT_STABLE.source, 'giu'), ' | ').replace(new RegExp(PRICE.source, 'giu'), ' | ').replace(new RegExp(PERCENT.source, 'gu'), ' | ')
    .replace(new RegExp(INTERVAL.source, 'giu'), ' | ').replace(NETWORK_WORDS, ' | ').replace(/-(?:me|feiras?)(?![\p{L}\p{N}])/giu, ' ').replace(/(?<![\p{L}\p{N}.])\d+(?:[.,:]\d+)*\s*(?:h\s*(?:[0-5]\d)?|am|pm)?(?![\p{L}\p{N}])/giu, ' | ');
  const groups: string[][] = [[]];
  for (const [piece] of plain.matchAll(/[\p{L}\p{N}'’.]+|[^\s\p{L}\p{N}'’.]/gu)) {
    const said = piece.replace(/[.'’]+$/u, ''), named = /^[\p{L}\p{N}]/u.test(said) && !FILLER.has(said.toLowerCase());
    if (named) groups.at(-1)!.push(said);
    if (!named || said !== piece) groups.push([]);
  }
  return [...new Set(groups.filter(group => group.length).map(group => group.join(' ')))];
}
/** An amount of a listed asset ("0.1 SOL of BONK"): what is paid, never the token named. */
const LISTED_AMOUNT = /\d+(?:[.,]\d+)?\s*(?:SOL|ETH|BTC|WETH|WBTC|USDT)(?![\p{L}\p{N}])/giu;
const PAYER = /(?<![\p{L}\p{N}])(?:with|from|using|in|com|usando|da|na|pela)\s+(?:my|a\s+minha|minha)\s+(?:[\p{L}\p{N}]+\s+)?(?:wallet|carteira)(?:\s+(?:solana|evm|flofi))?(?![\p{L}\p{N}])/giu;
const NETWORK_WORDS = /(?<![\p{L}\p{N}])(?:base|ethereum|arbitrum(?:\s+one)?|robinhood(?:\s+chain)?|solana)(?![\p{L}\p{N}])/giu;
/**
 * The one name or symbol a request writes for its token, or null when it writes none or more than one. `marked`: written as a ticker or quoted, so it
 * is a token's even in a request that states no price and no schedule yet ("monitor WIF").
 */
function tokenNamed(text: string): { readonly name: string; readonly marked: boolean } | null {
  const quoted = [...text.matchAll(/["“”«]([^"“”«»]{2,40})["“”»]/gu)].map(match => match[1]!.trim());
  if (quoted.length) return quoted.length === 1 && !LISTED.test(quoted[0]!) ? { name: quoted[0]!, marked: true } : null;
  // "... with my wallet" says who pays, never what is bought.
  const rest = text.replace(MINTS, ' | ').replace(PAYER, ' | ').replace(/\bmy\s+target\s+price\b|\bmeu\s+pre[çc]o[\s-]+alvo\b/giu, ' | ');
  const cash = [...new Set([...rest.matchAll(/(?<![\p{L}\p{N}$])\$([A-Za-z][A-Za-z0-9]{1,19})(?![\p{L}\p{N}])/gu)].map(match => match[1]!))];
  if (cash.length) return cash.length === 1 && !LISTED.test(cash[0]!) && !NOT_A_TICKER.test(cash[0]!) ? { name: cash[0]!, marked: true } : null;
  if (NOT_A_TOKEN.test(rest)) return null;
  const names = namesIn(rest.replace(LISTED_AMOUNT, ' | '));
  const tickers = [...new Set(names.flatMap(name => name.split(' ')).filter(value => TICKER.test(value) && !NOT_A_TICKER.test(value)))];
  const name = names.length === 1 && names[0]!.split(' ').length <= 3 ? names[0]! : names.length > 1 && tickers.length === 1 ? tickers[0]! : null;
  return !name || name.length < 2 || name.length > 40 || LISTED.test(name) || NOT_A_TICKER.test(name) ? null : { name, marked: tickers.length === 1 };
}
/** The networks a request's token is searched on: the ones it names, else every network whose tokens an automation can name. */
export const searchChains = (text: string): readonly string[] => {
  const named = marketNetworksMentioned(text).map(id => networkOfCopilot(id).chain);
  return named.length ? named : TOKEN_NETWORKS.map(network => network.chain);
};

// ---------------------------------------------------------------------------------------------------------------- the request
/** What kind of request the words are, whichever token they name. A mint is never read as a price, a percentage, a time or an amount. */
function requestOf(text: string) {
  const plain = text.replace(MINTS, ' '), priced = PRICE.test(plain) || PERCENT.test(plain);
  // "A segunda moeda", "a quinta posição": a position of the list, never a weekday of the schedule.
  const said = plain.replace(PT_ORDINAL_USE, ' ');
  // "When it reaches $0.05 ..." is a condition; so is "if it reaches $0.05, buy 25 USDC of it": an "if" only with the swap it would prepare and a
  // movement of the price ("swap 10 USDC into it with 1% slippage if possible" is an order for now, never a condition).
  const moves = [ABOVE, BELOW, REACH, DROP, RISE].some(pattern => pattern.test(plain));
  const target = word(String.raw`target\s+price|pre[çc]o[\s-]+alvo`).test(plain);
  const conditional = (priced || (target && ACTION.test(plain) && moves)) && (WHEN.test(plain) || (IF.test(plain) && ACTION.test(plain) && moves));
  const scheduled = DAILY.test(said) || WEEKLY.test(said) || REPEATED_WEEKDAY.test(said) || INTERVAL.test(said) || PARTIAL_DAYS.test(said);
  const monitor = MONITOR.test(plain) || (TELL.test(plain) && (scheduled || ((WHEN.test(plain) || IF.test(plain)) && (priced || moves || target))));
  const repeats = scheduled || RECURRING.test(plain) || (REPEAT.test(plain) && !REPEAT_ONE.test(plain) && AMOUNT_STABLE.test(plain));
  // A purchase that repeats, alone in its message: a price movement beside it, a question or another step keeps the message's routing.
  const recurring = !monitor && !conditional && repeats && (BUYING.test(plain) || SELL.test(plain)) && !NOT_ONE_PURCHASE.test(plain) && !(priced && moves) && !/\?\s*$/.test(text);
  return { plain, said, monitor, priced, conditional, recurring };
}
/** The one schedule the words state; none when they state several ("Monday and Friday", "every day and every Monday") or a rhythm FloFi does not run. */
function purchaseSchedule(said: string): { readonly frequency: 'DAILY' | 'WEEKLY' | null; readonly weekday: number | null } {
  const days = WEEKDAYS.flatMap((day, index) => day.test(said) || word(`${WEEKDAY_PLURALS[index]!}`).test(said) ? [index + 1] : []), daily = DAILY.test(said);
  if (INTERVAL.test(said) || PARTIAL.test(said) || days.length > 1 || (daily && (days.length > 0 || WEEKLY.test(said)))) return { frequency: null, weekday: null };
  return daily ? { frequency: 'DAILY', weekday: null } : days.length ? { frequency: 'WEEKLY', weekday: days[0]! } : { frequency: WEEKLY.test(said) ? 'WEEKLY' : null, weekday: null };
}
const WEEKDAY_PLURALS = ['mondays|segundas(?:-feiras?)?', 'tuesdays|ter[çc]as(?:-feiras?)?', 'wednesdays|quartas(?:-feiras?)?', 'thursdays|quintas(?:-feiras?)?', 'fridays|sextas(?:-feiras?)?', 'saturdays|s[áa]bados', 'sundays|domingos'];
/** The stablecoin amount written, when it is one amount in this network's own stablecoin. */
function purchaseAmount(plain: string, quote: string): string | null {
  const amounts = [...plain.matchAll(new RegExp(AMOUNT_STABLE.source, 'giu'))];
  const value = amounts.length === 1 && amounts[0]![2]!.toUpperCase() === quote ? amountWritten(amounts[0]![1]!) : null;
  return value && /[1-9]/.test(value) ? value : null;
}
const slippageOf = (plain: string): number => { const said = SLIPPAGE.exec(plain), percent = said && decimalWritten(said[1] ?? said[2]!); return percent ? Math.round(Number(percent) * 100) : DEFAULT_SLIPPAGE_BPS; };
/**
 * Whether a message is about something else than the token FloFi asked about: another asset by symbol or name, a wallet, gas, or any name FloFi does not
 * read as that token's. Such a message is never completed with the pending token.
 */
function otherSubject(text: string, token: MarketTokenRef | null): boolean {
  const rest = text.replace(MINTS, ' ').replace(PAYER, ' ').replace(LISTED_AMOUNT, ' ').replace(ON_NETWORK, ' ').replace(/\bmy\s+target\s+price\b|\bmeu\s+pre[çc]o[\s-]+alvo\b/giu, ' ');
  const own = [token?.symbol, token?.name].flatMap(value => value ? [value.replace(/^\$/, '').toLowerCase()] : []);
  return LISTED_ASSET.test(rest) || NOT_A_TOKEN.test(rest) || namesIn(rest).some(name => !own.includes(name.toLowerCase()) && !NOT_A_TICKER.test(name));
}
/** Whether an answer says only what FloFi asked for or a new value of it ("às 9h", "make it 20 USDC", "every Friday"): anything else is a new request. */
function onlyAnswers(text: string): boolean {
  const rest = text.replace(ADJUST, ' ');
  return ![NOT_ONE_PURCHASE, LISTED_SYMBOL, SELL, FOCUS, /\?\s*$/, /\bswap\b/i].some(pattern => pattern.test(rest)) && !otherSubject(rest, null);
}
const ADJUST = new RegExp(word(String.raw`(?:make|change|set)\s+(?:it|that)(?:\s+to)?|instead|better|actually|rather|yes|sim|melhor|prefiro|na\s+verdade|ok(?:ay)?|let'?s|do|say|seja|coloque|mud[ea]\s+para|times?`).source, 'giu');
/** The listed token an answer picks ("the 2nd", "2", "the one on Base", its address), or null when it is not such an answer. */
function pickOf(text: string, candidates: readonly Position[]): MarketTokenRef | Extract<MarketMonitorTurn, { kind: 'UNSUPPORTED' }> | null {
  const addresses = mintsIn(text), chains = marketNetworksMentioned(text).map(id => networkOfCopilot(id).chain);
  const rest = text.replace(MINTS, ' ').replace(NETWORK_WORDS, ' '), digits = /^\D*(\d{1,2})\D*$/u.exec(rest)?.[1], position = positionOf(rest) ?? (digits ? Number(digits) - 1 : null);
  const words = [...ORDINAL_WORDS.map(([pattern]) => word(pattern)), /(?<![\p{L}\p{N}])(?:the|one|it|its|is|that|this|on|in|with|number|option|token|address|contract|mint|please|yes|i|mean|want|use|network|chain|o|a|do|da|de|na|no|em|esse|este|essa|esta|é|sim|n[úu]mero|op[çc][ãa]o|endere[çc]o|contrato|rede|por\s+favor|quero)(?![\p{L}\p{N}])/iu]
    .reduce((left, pattern) => left.replace(new RegExp(pattern.source, 'giu'), ' '), rest).replace(/\d{1,2}|n[ºo°]/giu, ' ');
  if (/[\p{L}\p{N}]/u.test(words)) return null;
  if (addresses.length > 1) return conflict;
  const fits = candidates.filter(item => (position === null || item.position === position) && (!chains.length || chains.includes(chainOf(item.token))) && (!addresses.length || item.token.address === addresses[0]));
  if (position === null && !chains.length && !addresses.length) return candidates.length === 1 && /(?<![\p{L}])(?:yes|sim|that\s+one|this\s+one|esse|este)(?![\p{L}])/iu.test(text) ? candidates[0]!.token : null;
  if (fits.length === 1) return fits[0]!.token;
  // An address that was not listed is still exact: a mint is Solana's, a contract needs the network it is on.
  if (addresses.length && position === null) {
    const chain = addresses[0]!.startsWith('0x') ? chains.length === 1 ? chains[0]! : null : SOLANA_MAINNET_CHAIN;
    return chain && onchainTokenIdentity(chain, addresses[0]!) ? { ...chain !== SOLANA_MAINNET_CHAIN ? { chain } : {}, address: addresses[0]!, name: null, symbol: null } : conflict;
  }
  return position !== null && !candidates.some(item => item.position === position) ? { kind: 'UNSUPPORTED', reason: 'POSITION' } : null;
}

/**
 * A market monitoring request FloFi answers itself, one it cannot serve, or null (the message keeps its routing: a request about SOL, ETH or BTC, a
 * request that names no token, a question, anything else). `context.monitor`: what FloFi asked about last, which this message may complete ("daily at
 * 9h", "when it reaches $0.05", "the one on Base").
 */
export function marketMonitorTurn(text: string, context: (MarketContext & { readonly monitor?: MonitorPending | null }) | null): MarketMonitorTurn | null {
  const asked = context?.monitor ?? null;
  if (asked?.choice) {
    const picked = pickOf(text, asked.choice.candidates);
    if (picked) return 'kind' in picked ? picked : requestTurn(asked.choice.request, picked);
  }
  const pending = asked?.choice ? null : asked, { plain, said, monitor, priced, conditional, recurring } = requestOf(text);
  // FloFi asked for (or just proposed) a recurring purchase: a new amount, day or time changes only that value.
  if (pending?.purchase && !monitor && !conditional && onlyAnswers(plain)) {
    const network = monitorNetwork(chainOf(pending.token)), bare = /^\s*(\$)?\s*(\d+(?:[.,]\d+)?)\s*$/.exec(plain.replace(ADJUST, ' ')), schedule = purchaseSchedule(said);
    // A bare number answers the one value FloFi asked for: the amount first, the time once the amount and the days are known.
    const spent = bare && pending.purchase.amount === null ? amountWritten(bare[2]!) : null;
    const amount = spent && /[1-9]/.test(spent) ? spent : network ? purchaseAmount(plain, monitorQuote(network)) : null;
    const hour = bare && !bare[1] && pending.purchase.amount !== null && pending.frequency !== null && pending.time === null ? timeWritten(`at ${bare[2]!}`) : null, time = hour ?? timeWritten(plain);
    const slippageBps = SLIPPAGE.test(plain) ? slippageOf(plain) : pending.purchase.slippageBps, rescheduled = schedule.frequency !== null || INTERVAL.test(said) || PARTIAL_DAYS.test(said) || DAILY.test(said) || REPEATED_WEEKDAY.test(said);
    if (amount || time || rescheduled || SLIPPAGE.test(plain) || AMOUNT_STABLE.test(plain) || (bare && pending.purchase.amount === null)) {
      if (UNSUPPORTED_MARKET_NETWORK.test(text) || !matchesNetwork(text, pending.token)) return conflict;
      return completePurchase(pending.token, rescheduled ? schedule.frequency : pending.frequency, rescheduled ? schedule.weekday ?? (schedule.frequency === 'WEEKLY' ? pending.weekday : null) : pending.weekday,
        time ?? pending.time, amount ?? (AMOUNT_STABLE.test(plain) ? null : pending.purchase.amount), slippageBps, zoneWritten(plain) ?? pending.timezone ?? null);
    }
  }
  // FloFi asked for the rest of a price condition: the answer completes that same request, with everything it already said.
  if (pending?.condition && !monitor && !conditional && !recurring) {
    const completed = conditionAnswered(text, plain, pending.token, pending.condition);
    if (completed) return completed;
  }
  // FloFi asked how to monitor a token: a schedule and a time complete it.
  if (pending && !pending.purchase && !monitor && !priced && !recurring) {
    const time = timeWritten(plain) ?? pending.time, frequency = frequencyOf(said) ?? pending.frequency;
    if (time === pending.time && frequency === pending.frequency) return null;
    if (!matchesNetwork(text, pending.token)) return conflict;
    const subject = subjectOf(text, context);
    if (subject && ('kind' in subject || subject.token.address !== pending.token.address || chainOf(subject.token) !== chainOf(pending.token))) return conflict;
    if (LISTED_SYMBOL.test(plain)) return conflict;
    return complete(pending.token, frequency, frequency === 'WEEKLY' ? weekdayOf(said) ?? pending.weekday : null, time, zoneWritten(plain) ?? pending.timezone ?? null);
  }
  if (!recurring && !monitor && (!conditional || /\?\s*$/.test(text))) return null;
  // A request with no market token keeps its routing (an ETH price trigger on Base Sepolia is the existing automation's), so a test network is
  // refused only once a market token is the subject.
  const found = subjectOf(text, context);
  if (found) return 'kind' in found ? found : requestTurn(text, found.token);
  // A name or symbol the conversation does not know: searched, never assumed. The listed assets beside it keep the existing path.
  if (LISTED_SYMBOL.test(recurring ? plain.replace(LISTED_AMOUNT, ' ') : plain)) return null;
  const named = tokenNamed(text);
  if (named && (named.marked || priced || recurring || frequencyOf(said) !== null) && named.name.toLowerCase() !== pending?.token.symbol?.toLowerCase())
    return UNSUPPORTED_MARKET_NETWORK.test(text) ? { kind: 'UNSUPPORTED', reason: 'NETWORK' } : !recurring && saysMore(aboutToken(text, { address: '', name: named.name, symbol: null }), { asked: true }) ? null : { kind: 'SEARCH', name: named.name, chains: searchChains(text), request: text };
  return pending && !otherSubject(text, pending.token) ? requestTurn(text, pending.token) : null;
}
/** The answer to a question about a price condition ("10 USDC", "above $0.05", "from its current price"), read with the request it completes; null when it is not one. */
function conditionAnswered(text: string, plain: string, token: MarketTokenRef, { request, asks }: NonNullable<Exclude<MonitorPending, MonitorChoice>['condition']>): MarketMonitorTurn | null {
  const rest = plain.replace(ADJUST, ' '), network = monitorNetwork(chainOf(token)), moves = [ABOVE, BELOW, REACH, DROP, RISE], sale = SELL.test(request);
  if (!network || /\?\s*$/.test(rest) || NOT_ONE_PURCHASE.test(rest) || otherSubject(rest, token) || !matchesNetwork(text, token)) return null;
  // The bare number of an answer is what was asked: an amount of this network's stablecoin, or a USD price.
  const bare = /^\s*\$?\s*(\d+(?:[.,]\d+)?)\s*$/.exec(rest)?.[1], said = !bare ? rest : asks === 'AMOUNT' ? sale ? `sell ${bare}` : `${bare} ${monitorQuote(network)}` : `$${bare}`;
  if (asks === 'AMOUNT' ? !AMOUNT_STABLE.test(said) && !/(?:sell|vend\w*)\s+\d/iu.test(said) : !PRICE.test(said) && !PERCENT.test(said) && !CURRENT.test(said) && !moves.some(pattern => pattern.test(said))) return null;
  // A value written again replaces the first one; everything else of the request stands.
  const without = (from: string, patterns: readonly RegExp[]) => patterns.reduce((left, pattern) => pattern.test(said) ? left.replace(new RegExp(pattern.source, 'giu'), ' ') : left, from);
  const direction = moves.some(pattern => pattern.test(said)) ? moves.reduce((left, pattern) => left.replace(new RegExp(pattern.source, 'giu'), ' '), request) : request;
  return requestTurn(`${without(direction, asks === 'AMOUNT' ? [AMOUNT_STABLE] : [PRICE, PERCENT])} ${said}`, token, asks === 'AMOUNT' && !SELL.test(said) ? `buy it ${said}` : `${token.symbol ?? token.address} ${said}`);
}
/** The words with every way of naming the one token ("this token", "the second one", its address) as "it", so what is left is only what the request says about it. */
const aboutToken = (text: string, token: MarketTokenRef | null): string => {
  const named = [POINTED, FOCUS, ...token ? [token.address, token.name, token.symbol].flatMap(value => value ? [word(value.replace(/^\$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))] : []) : []];
  return named.reduce((left, pattern) => left.replace(new RegExp(pattern.source, 'giu'), ' it '), text.replace(/\bmy\s+target\s+price\b|\bmeu\s+pre[çc]o[\s-]+alvo\b/giu, ' '));
};
/**
 * The same request once its token is known: the condition, the schedule and the swap are read from the words, and the token from its address only. BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): what
 * this path proposes or asks is one price condition. A "not", a second condition, a duration, another step or a word FloFi does not know is for the reader of whole conditions
 * (`condition-chat.ts`): taking the part this path understands turned "does not rise above" into "rises above".
 */
function requestTurn(text: string, subject: MarketTokenRef, /** The words that say the condition, when the text joins an earlier request with its answer. */ stated = text): MarketMonitorTurn | null {
  const turn = tokenTurn(text, subject);
  if (!turn || turn.kind !== 'PROPOSE' && turn.kind !== 'ASK' || requestOf(text).recurring) return turn;
  const plan = turn.kind === 'PROPOSE' ? turn.plan : null, below = plan?.type === 'PRICE' && plan.direction !== 'REACH' ? plan.direction === 'BELOW' : plan?.type === 'PERCENT' ? plan.direction === 'DROP' : undefined;
  return saysMore(aboutToken(stated, subject), { token: subject, asked: !plan, ...below === undefined ? {} : { below } }) ? null : turn;
}
function tokenTurn(text: string, subject: MarketTokenRef): MarketMonitorTurn | null {
  const { plain, said, monitor, conditional, recurring } = requestOf(text);
  // A condition written on SOL, ETH or BTC ("if SOL drops below $100, buy ... of the second token") is never read as one on the token named.
  if (listedMint(subject.address) || (!recurring && LISTED_SYMBOL.test(plain))) return null;
  if (UNSUPPORTED_MARKET_NETWORK.test(text)) return conflict;
  if (/\b(?:USDC|USDG)\s+(?:drops?|rises?|falls?|hits?|reaches|cair|subir|atingir)\b/iu.test(plain)) return conflict;
  if (!matchesNetwork(text, subject)) return conflict;
  if (subject.address === 'native') return null; // Native price conditions use the existing Chainlink path.
  const network = monitorNetwork(chainOf(subject));
  if (!network) return conflict;
  // A Solana token is spent by its mint, which no automation can record yet: the same answer the Automations page and the Canvas give, before any amount
  // is asked. (An EVM token is judged with its official catalog, in the proposal.)
  const unsold = network === 'solana' && SELL.test(plain);
  if (recurring) {
    if (SELL.test(plain)) return { kind: 'UNSUPPORTED', reason: unsold ? 'SALE' : 'SALE_SCHEDULE' };
    const { frequency, weekday } = purchaseSchedule(said);
    return completePurchase(subject, frequency, weekday, timeWritten(plain), LISTED_SYMBOL.test(plain) ? null : purchaseAmount(plain, monitorQuote(network)), slippageOf(plain), zoneWritten(plain));
  }
  if (unsold && ACTION.test(plain)) return { kind: 'UNSUPPORTED', reason: 'SALE' };
  // "With 5% slippage" is the limit of the swap, never how far the price moves.
  const words = plain.replace(new RegExp(SLIPPAGE.source, 'giu'), ' '), limit = statedSlippage(plain, 'EN');
  const swap = ACTION.test(plain) ? actionOf(words, monitorQuote(network)) : null, action = swap && swap !== 'INVALID' && limit !== null ? { ...swap, slippageBps: limit } : swap;
  const percent = PERCENT.exec(words), price = PRICE.exec(words);
  const ask = (reason: 'THRESHOLD' | 'REFERENCE' | 'AMOUNT'): MarketMonitorTurn => ({ kind: 'ASK', reason, token: subject,
    pending: { token: subject, frequency: null, weekday: null, time: null, condition: { request: text, asks: reason } } });
  if (percent && (DROP.test(plain) || RISE.test(plain))) {
    const amount = decimalWritten(percent[1]!);
    // Both directions written ("drops ... or rises ..."): the direction is asked, never chosen.
    if (!amount || (DROP.test(plain) && RISE.test(plain))) return ask('THRESHOLD');
    // The reference is the price the person states, or the current reference price when they say so ("from its current price"); never assumed.
    const stated = price ? priceWritten(price[1] ?? price[2]!, text) : null, reference = stated ?? (CURRENT.test(plain) ? 'CURRENT' : null);
    if (!reference) return ask('REFERENCE');
    if (action === 'INVALID') return ask('AMOUNT');
    return { kind: 'PROPOSE', token: subject, plan: { type: 'PERCENT', direction: DROP.test(plain) ? 'DROP' : 'RISE', percent: amount, reference, action } };
  }
  if (price) {
    if (plain.match(new RegExp(PRICE.source, 'giu'))!.length > 1) return ask('THRESHOLD');
    const threshold = priceWritten(price[1] ?? price[2]!, text);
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
  return complete(subject, frequency, frequency === 'WEEKLY' ? weekdayOf(said) : null, timeWritten(plain), zoneWritten(plain));
}
function complete(token: MarketTokenRef, frequency: 'DAILY' | 'WEEKLY' | null, weekday: number | null, time: string | null, timezone: string | null = null): MarketMonitorTurn {
  const zone = timezone ? { timezone } : {}, pending: MonitorPending = { token, frequency, weekday, time, ...zone };
  if (!frequency || (frequency === 'WEEKLY' && !weekday)) return { kind: 'ASK', reason: 'SCHEDULE', token, pending };
  if (!time) return { kind: 'ASK', reason: 'TIME', token, pending };
  return { kind: 'PROPOSE', token, plan: { type: 'WATCH', frequency, weekday: frequency === 'WEEKLY' ? weekday : null, time, ...zone } };
}
/** The swap the person asked for: USDC into the token (BUY), or the token into USDC (SELL), with its amount; 'INVALID' when the amount is unclear. */
function actionOf(text: string, quote: string): Action | 'INVALID' | null {
  if (SELL.test(text)) {
    if (AMOUNT_STABLE.test(text) || word(String.raw`percent|por\s+cento`).test(text)) return 'INVALID';
    if (/\b(?:USDC|USDG)\b/i.test(text) && !word(quote).test(text)) return 'INVALID';
    // "sell 25% of it" states no amount of the token: the amount is asked, never read as 25 tokens.
    const amount = /(?:sell|vend\w*)\s+(\d+(?:[.,]\d+)?)(?![\d.,]*\s*(?:%|usd|dollars?|d[óo]lares?))/iu.exec(text);
    const value = amount ? amountWritten(amount[1]!) : null;
    return value ? { side: 'SELL', amount: value } : 'INVALID';
  }
  if ((text.match(new RegExp(AMOUNT_STABLE.source, 'giu'))?.length ?? 0) !== 1) return 'INVALID';
  const amount = AMOUNT_STABLE.exec(text), value = amount && amount[2]?.toUpperCase() === quote ? amountWritten(amount[1]!) : null;
  return value ? { side: 'BUY', amount: value } : 'INVALID';
}

/** What a recurring purchase still needs, asked one at a time; complete, its proposal. */
function completePurchase(token: MarketTokenRef, frequency: 'DAILY' | 'WEEKLY' | null, weekday: number | null, time: string | null, amount: string | null, slippageBps: number,
  timezone: string | null = null): MarketMonitorTurn {
  const zone = timezone ? { timezone } : {}, pending: MonitorPending = { token, frequency, weekday, time, ...zone, purchase: { amount, slippageBps } };
  if (!amount) return { kind: 'ASK', reason: 'PURCHASE_AMOUNT', token, pending };
  if (!frequency || (frequency === 'WEEKLY' && !weekday)) return { kind: 'ASK', reason: 'PURCHASE_SCHEDULE', token, pending };
  if (!time) return { kind: 'ASK', reason: 'PURCHASE_TIME', token, pending };
  return { kind: 'PROPOSE', token, plan: { type: 'PURCHASE', frequency, weekday: frequency === 'WEEKLY' ? weekday : null, time, ...zone, amount, slippageBps } };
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
const ASK_TEXT: Readonly<Record<Extract<MarketMonitorTurn, { kind: 'ASK' }>['reason'] | 'AMOUNT_BUY', string>> = {
  SCHEDULE: 'How should FloFi monitor {0}? Name a price condition (for example "when it reaches $0.05" or "when it drops 10% from its current price"), or a schedule for a price report (for example "every day at 9:00" or "every Monday at 18:00").',
  TIME: 'At what time should FloFi report {0}\'s price (for example "9:00")?',
  THRESHOLD: 'At what USD price, and in which direction (above or below), should FloFi notify you about {0}?',
  REFERENCE: 'From which price should the percentage be measured: a USD price you state (for example "from $0.04"), or {0}\'s current reference price ("from its current price")?',
  PURCHASE_AMOUNT: 'How much {1} should each purchase of {0} spend? Name one amount, for example "10 {1}".',
  PURCHASE_SCHEDULE: 'On which days should FloFi prepare the purchase of {0}: every day, or one weekday (for example "every Monday at 9:00")?',
  PURCHASE_TIME: 'At what time should FloFi prepare each purchase of {0} (for example "9:00")?',
  AMOUNT_BUY: 'How much should the prepared swap use? Name the amount, for example "10 USDC" to buy {0}.',
  AMOUNT: 'How much should the prepared swap use? Name the amount, for example "10 USDC" to buy {0}, or "sell 1000" to sell it.',
};
export function marketMonitorAskText(turn: Extract<MarketMonitorTurn, { kind: 'ASK' }>, language: Language): string {
  const network = monitorNetwork(chainOf(turn.token)), text = translate(language, ASK_TEXT[turn.reason === 'AMOUNT' && network === 'solana' ? 'AMOUNT_BUY' : turn.reason], label(turn.token, language), network ? monitorQuote(network) : 'USDC');
  return turn.reason === 'AMOUNT' && network === 'robinhood' ? text.replace('10 USDC', '10 USDG') : text;
}
export const marketMonitorUnsupportedText = (reason: Extract<MarketMonitorTurn, { kind: 'UNSUPPORTED' }>['reason'], language: Language) => reason === 'IDENTITY'
  ? translate(language, 'Name one token by its exact address and network so FloFi knows which price to monitor.')
  : reason === 'WATCH_ACTION'
  ? translate(language, 'A scheduled price report only says what FloFi observed; it never prepares a trade. To prepare a swap, name a price condition instead (for example "when it reaches $0.05, prepare a swap of 10 USDC into it").')
  : reason === 'SALE'
  ? `${translate(language, TOKEN_SALE_UNAVAILABLE)} ${translate(language, 'A price alert is still possible.')}`
  : reason === 'SALE_SCHEDULE'
  ? translate(language, 'FloFi repeats purchases of a token, not sales. To sell it, name a price condition instead (for example "when it rises above $0.05, sell 1000 of it").')
  : reason === 'NETWORK'
  ? translate(language, 'FloFi automates tokens on Solana, Base, Ethereum, Arbitrum One and Robinhood Chain. Name one of these networks, or paste the token\'s address.')
  : marketUnsupportedText(reason, language);
const candidateLine = ({ position, token }: Position, language: Language) => `${position + 1}. ${label(token, language)} · ${networkIdentity(chainOf(token))?.name} · ${token.address}`;
export function marketMonitorAmbiguous(turn: Extract<MarketMonitorTurn, { kind: 'AMBIGUOUS' }>, language: Language): string {
  return [translate(language, 'More than one listed token is called {0}, and FloFi never picks one by its symbol:', shownInert(turn.name, 20) ?? ''),
    ...turn.candidates.map(candidate => candidateLine(candidate, language)),
    translate(language, 'Which one should FloFi monitor? Say its position ("the 2nd") or paste its mint address.')].join('\n');
}
/** How many tokens one question lists. */
const SEARCH_CANDIDATES = 6;
/** The `$` some tokens carry in their symbol ("$WIF") is how a ticker is written, so "WIF" names that token as much as one without it. */
const nameKey = (value: string) => value.trim().replace(/^\$/, '').toLowerCase();
const sameName = (value: string | null | undefined, name: string) => value != null && nameKey(value) === nameKey(name);
/**
 * The token a searched name means: the read FloFi needs, the request with its one exact token, or a question that lists each token found with its
 * network and address. One token is taken only when every network searched answered, its symbol or name is exactly the one written, and (on an EVM
 * network, where any contract can use any symbol) the official catalog lists that contract under it; on Solana, no token close to that name has more
 * liquidity.
 */
export function marketMonitorSearch(turn: Extract<MarketMonitorTurn, { kind: 'SEARCH' }>, facts: CopilotMarketFacts | undefined, language: Language):
  { readonly read: CopilotMarketRead } | { readonly turn: MarketMonitorTurn | null; /** The one exact token found. */ readonly token: MarketTokenRef } | { readonly text: string; readonly choice?: MonitorChoice['choice'] } {
  const { name, chains, request } = turn, ask = { mode: 'search' as const, query: name }, shown = shownInert(name, 40) ?? '';
  if (!facts) return { read: { kind: 'DISCOVER', ask: { ...ask, chains }, catalogs: true } };
  const reads = chains.map(chain => ({ chain, found: facts.discoveries?.find(item => item.key === marketAskKey({ ...ask, chain })) }));
  const unread = reads.filter(({ found }) => !found?.view), networksOf = (items: readonly { readonly chain: string }[]) => items.map(({ chain }) => networkIdentity(chain)?.name ?? chain).join(', ');
  if (unread.length === reads.length) return { text: unavailableText(unread[0]!.found?.unavailable ?? 'MARKET_DATA_UNAVAILABLE', language) };
  const rows = reads.flatMap(({ found }) => found?.view?.rows ?? []).filter(row => monitorNetwork(chainOf(row.token)) && !listedMint(row.token.address))
    .sort((a, b) => (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1)).map(row => row.token);
  const exact = rows.filter(token => sameName(token.symbol, name) || sameName(token.name, name)), close = rows.filter(token => [token.symbol, token.name].some(value => value?.toLowerCase().includes(name.toLowerCase())));
  const only = exact.length === 1 && !unread.length ? exact[0]! : null, chain = only ? chainOf(only) : null;
  if (only && (chain === SOLANA_MAINNET_CHAIN ? close[0] === only : sameName(exactCatalogSymbol(chain!, only.address, only.decimals ?? null), only.symbol ?? ''))) return { turn: requestTurn(request, only), token: only };
  const missed = unread.length ? [translate(language, 'FloFi could not search {0} right now.', networksOf(unread))] : [];
  const listed = (exact.length ? exact : close).slice(0, SEARCH_CANDIDATES).map((token, position) => ({ position, token }));
  if (!listed.length) return { text: [translate(language, 'FloFi found no token called {0} with market data on {1}. Paste its address and say its network.', shown, networksOf(reads.filter(({ found }) => found?.view))), ...missed].join(' ') };
  return { choice: { request, candidates: listed }, text: [
    exact.length > 1 ? translate(language, 'More than one token is called {0}. Names and symbols repeat, so check the network and address:', shown)
      : translate(language, exact.length ? 'FloFi found this token called {0}. Any contract can use that name, so check the network and address:' : 'FloFi found no token called exactly {0}. These are the closest:', shown),
    ...listed.map(candidate => candidateLine(candidate, language)),
    ...exact.length > SEARCH_CANDIDATES ? [translate(language, 'Only the {0} with the most liquidity are listed.', SEARCH_CANDIDATES)] : [], ...missed,
    listed.length === 1 ? translate(language, 'Is this the one? Answer "yes", or paste the address and network of another token.')
      : translate(language, 'Which one do you mean? Say its number ("the 2nd") or its network, or paste the address and network of another token.')].join('\n') };
}
/**
 * The request for only the alert of a proposal whose swap FloFi cannot prepare, written as the person would and read by `marketMonitorTurn` like any
 * other message: the same exact token and condition, no swap (so no wallet of that network). A recurring purchase has no condition: FloFi asks for one.
 */
export function alertRequest(input: AutomationInput, language: Language): string | null {
  const action = 'action' in input ? input.action : null, condition = input.kind === 'PRICE_TRIGGER' ? input.condition : null;
  if (action?.kind !== 'ROUTE' || action.asset !== 'TOKEN' || (condition && condition.asset !== 'TOKEN')) return null;
  const token = condition?.asset === 'TOKEN' ? condition.token : action.token, network = networkIdentity(token.network)!.name, pt = language === 'PT';
  if (!condition) return pt ? `Monitore ${token.mint} na rede ${network}` : `Monitor ${token.mint} on ${network}`;
  const when = 'percent' in condition
    ? pt ? `${condition.type === 'PERCENT_DROP' ? 'cair' : 'subir'} ${condition.percent}% a partir de $${condition.reference}`
      : `${condition.type === 'PERCENT_DROP' ? 'drops' : 'rises'} ${condition.percent}% from $${condition.reference}`
    : pt ? `${condition.type === 'PRICE_BELOW' ? 'ficar abaixo de' : 'passar de'} $${condition.threshold}`
      : `${condition.type === 'PRICE_BELOW' ? 'falls below' : 'rises above'} $${condition.threshold}`;
  return pt ? `Me avise quando ${token.mint} na rede ${network} ${when}` : `Notify me when ${token.mint} on ${network} ${when}`;
}
/** The names of the networks these tokens are on, so a surface can load their official swap catalogs before FloFi reads the answer. */
export const monitorNetworkNames = (tokens: readonly MarketTokenRef[]): string => [...new Set(tokens.map(token => networkIdentity(chainOf(token))?.name ?? ''))].join(' ');
const utc = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

/**
 * The proposal of a monitoring turn, or the read FloFi needs first (research on the mint: CoinGecko's current reference price, or the mint's decimals
 * when the conversation does not state them). `read`: the surface already read for this message, so FloFi says what it could not read.
 */
export function marketMonitorAnswer(turn: Extract<MarketMonitorTurn, { kind: 'PROPOSE' }>, facts: CopilotMarketFacts | undefined, read: boolean, timezone: string,
  now: number, language: Language): { readonly text: string; readonly read?: CopilotMarketRead; readonly automation?: AutomationInput } {
  const { token, plan } = turn, zone = 'timezone' in plan && plan.timezone ? plan.timezone : timezone, mint = token.address, chain = chainOf(token), network = monitorNetwork(chain);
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
  const decimals = known ?? research?.token?.decimals ?? null, unread = found?.unavailable ?? (research && unreadIdentity(research));
  if (decimals === null) return { text: unread ? unavailableText(unread, language)
    : translate(language, 'CoinGecko does not state the decimals of mint {0}, so FloFi cannot monitor it by its exact identity.', mint) };
  const current = research?.stale ? null : research?.market?.priceUsd ?? null, currentText = current === null ? null : priceDecimal(current);
  if (needsPrice && !currentText) return { text: unread ? unavailableText(unread, language)
    : translate(language, 'CoinGecko states no current price for {0}. Name the USD price to measure from, and FloFi will propose it.', label(token, language)) };
  const canonical = network === 'solana' ? null : exactCatalogSymbol(chain, mint, decimals);
  const tokenRef = { network, mint, decimals, symbol: symbolOf(canonical ?? token.symbol ?? research?.token?.symbol) };
  const shown = label({ ...token, symbol: tokenRef.symbol }, language), short = tokenRef.symbol ?? `${mint.slice(0, 4)}…${mint.slice(-4)}`;
  const networkName = networkIdentity(chain)!.name;
  const lines = [network === 'solana' ? translate(language, 'Token: {0} · mint {1} (Solana).', shown, mint) : `${shown} · ${mint} (${networkName})`];
  let input: AutomationInput;
  // A swap of an EVM token is prepared only for the exact contract and decimals its official catalog lists; a catalog that was not read says nothing about it.
  const unlisted = translate(language, network === 'solana' || officialCatalogLoaded(chain)
    ? 'FloFi cannot verify a swap for this exact contract and decimals in the {0} catalog. A price alert is still possible.'
    : 'FloFi could not read the {0} swap catalog, so it did not check this swap. Try again, or ask for a price alert.', networkName);
  // FloFi swaps classic SPL tokens on Solana: a mint it read as Token-2022 gets an alert, never an order that could not be prepared.
  if ((plan.type === 'PURCHASE' || (plan.type !== 'WATCH' && plan.action)) && token.program === 'TOKEN_2022')
    return { text: `${translate(language, 'FloFi cannot swap Token-2022 tokens on Solana yet.')} ${translate(language, 'A price alert is still possible.')}` };
  if (plan.type === 'PURCHASE') {
    const action = { kind: 'ROUTE' as const, asset: 'TOKEN' as const, token: tokenRef, side: 'BUY' as const, network, amount: plan.amount, slippageBps: plan.slippageBps };
    if (!monitorSwap(action).ok) return { text: unlisted };
    input = { version: 1, kind: 'SCHEDULED_DCA', name: translate(language, '{0} recurring purchase', short), schedule: { frequency: plan.frequency, weekday: plan.weekday, time: plan.time, timezone: zone }, action,
      limits: { maxAmountPerExecution: plan.amount, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, expiresAt: null };
    lines.push(plan.frequency === 'DAILY' ? translate(language, 'FloFi will prepare a purchase of {0} {1} of {2} every day at {3} ({4}), until you pause it.', plan.amount, monitorQuote(network), shown, plan.time, zone)
      : translate(language, 'FloFi will prepare a purchase of {0} {1} of {2} every week on {3} at {4} ({5}), until you pause it.', plan.amount, monitorQuote(network), shown,
        translate(language, WEEKDAY_NAMES[plan.weekday! - 1]!), plan.time, zone),
      translate(language, 'It has no limit per period and no end date. You can set both on the Automations page.'));
  } else if (plan.type === 'WATCH') {
    input = { version: 1, kind: 'DAILY_WATCH', name: translate(language, '{0} price report', short), schedule: { frequency: plan.frequency, weekday: plan.weekday, time: plan.time, timezone: zone },
      watch: { assets: [], tokens: [tokenRef] }, expiresAt: null };
    lines.push(plan.frequency === 'DAILY' ? translate(language, 'FloFi will report {0}\'s CoinGecko reference price every day at {1} ({2}).', shown, plan.time, zone)
      : translate(language, 'FloFi will report {0}\'s CoinGecko reference price every week on {1} at {2} ({3}).', shown, translate(language, WEEKDAY_NAMES[plan.weekday! - 1]!), plan.time, zone));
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
      slippageBps: plan.action.slippageBps ?? DEFAULT_SLIPPAGE_BPS } : null;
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
      if (!route.ok || route.strategy.action !== 'swap') return { text: unlisted };
      if (action.side === 'SELL' && !tokenSellable(tokenRef)) return { text: marketMonitorUnsupportedText('SALE', language) };
      lines.push(translate(language, 'Prepare {0} {1} → {2} on {3}', action.amount, route.strategy.inputAsset, route.strategy.outputAsset, networkName));
    } else if (plan.action) {
      if (plan.action.side === 'SELL') return { text: marketMonitorUnsupportedText('SALE', language) };
      lines.push(translate(language, 'When it is met, FloFi prepares a Jupiter swap of {0} USDC into {1} on Solana, with a fresh quote and simulation, for you to review and sign.', plan.action.amount, shown));
    }
  }
  const validated = validateAutomationInput(input, now);
  if (!validated.ok) return { text: translate(language, 'FloFi could not prepare this monitoring ({0}).', validated.code) };
  if (input.kind === 'SCHEDULED_DCA') {
    lines.push(translate(language, 'Each purchase gets a fresh quote and simulation. Nothing is authorized, spent or sent until you review it and sign with your wallet. Create the automation below to start.'));
  } else if ('action' in input && input.action) {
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
