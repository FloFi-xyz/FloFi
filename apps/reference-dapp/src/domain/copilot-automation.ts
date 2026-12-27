// SPDX-License-Identifier: AGPL-3.0-only
import { COPILOT_V1_PARTS } from './copilot-intent';
import { COPILOT_NETWORK_IDS, networkIdentity } from './network-registry';
import { groundedAmount, mentionedNetworks, TESTNET_WORDS } from './copilot-authoring';
import { validateAutomationInput, type AutomationInput } from '../automations/definition';
import { observedOf, quoteOfNetwork, routeStrategy } from '../automations/assets';
import { runsAsWorkflow } from '../automations/plan';
import type { CapabilityView } from '../automations/views';
import type { CopilotLanguage } from './copilot-messages';
import { portugueseAutomations } from '../i18n/pt-automations';
import { DEFAULT_SLIPPAGE_BPS } from './slippage-policy';
import { ERROR_TEXT, parseScheduleChange } from '../automations/explain';
import { validTimeZone } from '../automations/schedule';
import { amountMoved, amountsWritten } from './automation-amount';
import { clockOf, clocksIn, hoursRead, OWN_CLOCK_ZONE, timeZoneOf } from './automation-zone';
import { foldText } from './condition-words';
import { tokenRouteOf, tokenSaleIssue } from './automation-token';

import { expressionText, marketName, METRIC_LABEL, predicatesOf, type Expression, type Predicate } from '../automations/expression';
import { isObservedAsset, MARKET_NETWORKS } from '../automations/trigger';
import { answeredRequest, conditionQuestion, conditionWords, readCondition, readyCondition, statedSlippage, tradeAnswer, type ConditionContext, type ConditionLookup, type ConditionQuestion, type ConditionReading, type Need } from './condition-authoring';
import { conditionName, expressionOfInput, type PriceTrigger } from './condition-edit';
import { automationHandoffPath } from './automation-link';
import { draftSentence } from './condition-draft';
import { translate } from '../i18n/translate';

export const monitorNetwork = (chain: string) => MARKET_NETWORKS.find(key => networkIdentity(key)?.chain === chain);
export const monitorQuote = (network: (typeof MARKET_NETWORKS)[number]) => quoteOfNetwork(network)!;
export const monitorSwap = routeStrategy;
export type { AutomationInput } from '../automations/definition';
/**
 * BUILD-FLOFI-AUTOMATION-MULTICHAIN-001: the networks a person may name for an automation are the registry's own (Robinhood Chain included), so a
 * route on any network the automation catalog serves is read like the others; FloFi decides support from that catalog, never from the name.
 */
const AUTOMATION_NETWORKS = [...COPILOT_NETWORK_IDS, 'OTHER'] as const;
export type AutomationDraft = {
  kind: 'SCHEDULED_DCA' | 'PRICE_TRIGGER' | 'DAILY_WATCH'; asset: 'ETH' | 'WETH' | 'SOL' | 'BTC' | 'OTHER' | null;
  side: 'BUY' | 'SELL' | null; network: (typeof AUTOMATION_NETWORKS)[number] | null;
  amount: string | null; spendAsset: 'USDC' | 'USDG' | 'USDT' | 'BTC' | 'DEVUSDC' | 'ETH' | 'WETH' | 'SOL' | 'OTHER' | null;
  time: string | null; condition: 'PRICE_BELOW' | 'PRICE_ABOVE' | 'PERCENT_DROP' | 'PERCENT_RISE' | null; threshold: string | null;
  /** BUILD-AUTOMATION-002: a percentage move ("5%" → "5"), measured from the stated reference price in `threshold`. */
  percent: string | null;
  /**
   * BUILD-FLOFI-UX-AUTOMATION-001: how a schedule repeats, its weekday and an explicitly requested time zone, as the model read them from the whole
   * conversation (an earlier message, a later change). Untrusted: each one is checked against the person's own words (`groundAutomationDraft`).
   */
  frequency: 'DAILY' | 'WEEKLY' | null; weekday: (typeof WEEKDAYS)[number] | null; timezone: string | null;
};
const WEEKDAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'] as const;
const LEGACY_KEYS = ['kind', 'asset', 'side', 'network', 'amount', 'spendAsset', 'time', 'condition', 'threshold', 'percent'];
const KEYS = [...LEGACY_KEYS, 'frequency', 'weekday', 'timezone'];
const PERCENT = /^(0|[1-9][0-9]{0,3})(\.[0-9]{1,2})?$/;
// An Etc/GMT±N zone is refused: its sign is the opposite of what people write ("Etc/GMT+3" is UTC−3).
const ZONE = /^(?:UTC|Etc\/UTC|(?!Etc\/)[A-Za-z]+(?:\/[A-Za-z0-9_+-]+){1,2})$/;
export function parseAutomationDraft(raw: unknown): AutomationDraft {
  // A draft kept before the schedule fields existed (an open question restored after a deploy) reads with them empty.
  const legacy = Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw) && !Object.hasOwn(raw as object, 'frequency');
  const p = COPILOT_V1_PARTS, v = legacy ? { ...p.exact(raw, LEGACY_KEYS), frequency: null, weekday: null, timezone: null } : p.exact(raw, KEYS);
  const time = v.time === null ? null : p.text(v.time, 5);
  if (time !== null && !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time)) return p.fail();
  const percent = v.percent === null ? null : p.text(v.percent, 8);
  if (percent !== null && !PERCENT.test(percent)) return p.fail();
  const timezone = v.timezone === null ? null : p.text(v.timezone, 64);
  if (timezone !== null && !ruleTimeZone(timezone)) return p.fail();
  return { kind: p.oneOf(['SCHEDULED_DCA', 'PRICE_TRIGGER', 'DAILY_WATCH'] as const, v.kind),
    asset: p.nullableOneOf(['ETH', 'WETH', 'SOL', 'BTC', 'OTHER'] as const, v.asset), side: p.nullableOneOf(['BUY', 'SELL'] as const, v.side),
    network: p.nullableOneOf(AUTOMATION_NETWORKS, v.network), amount: p.amount(v.amount),
    spendAsset: p.nullableOneOf(['USDC', 'USDG', 'USDT', 'BTC', 'DEVUSDC', 'ETH', 'WETH', 'SOL', 'OTHER'] as const, v.spendAsset),
    time, condition: p.nullableOneOf(['PRICE_BELOW', 'PRICE_ABOVE', 'PERCENT_DROP', 'PERCENT_RISE'] as const, v.condition), threshold: p.amount(v.threshold), percent,
    frequency: p.nullableOneOf(['DAILY', 'WEEKLY'] as const, v.frequency), weekday: p.nullableOneOf(WEEKDAYS, v.weekday), timezone };
}
const s = COPILOT_V1_PARTS.schema;
export const AUTOMATION_DRAFT_SCHEMA = s.object({
  kind: s.choice(['SCHEDULED_DCA', 'PRICE_TRIGGER', 'DAILY_WATCH'], 'Daily or weekly recurring trade; PRICE_TRIGGER for anything that waits for a condition (prices, yield markets, the user\'s wallet or positions, one or several); or a scheduled read-only watch.'),
  asset: s.nullableChoice(['ETH', 'WETH', 'SOL', 'BTC', 'OTHER'], 'Asset to trade or watch, exactly as named: ETH is native ether, WETH is wrapped ether (never one for the other); null if absent.'),
  side: s.nullableChoice(['BUY', 'SELL'], 'Buy or sell only if stated; null for watch and for a notify-only alert.'),
  network: s.nullableChoice(AUTOMATION_NETWORKS, 'Exact named network; null if absent. Never infer a mainnet.'),
  amount: s.nullableString('Exact input amount stated, decimal digits; null if missing.'),
  spendAsset: s.nullableChoice(['USDC', 'USDG', 'USDT', 'BTC', 'DEVUSDC', 'ETH', 'WETH', 'SOL', 'OTHER'], 'Token the amount spends; null if missing.'),
  time: s.nullableString('Schedule time in HH:mm (9h = 09:00, 3pm = 15:00), the latest one the user chose anywhere in this conversation; null if never said.'),
  condition: s.nullableChoice(['PRICE_BELOW', 'PRICE_ABOVE', 'PERCENT_DROP', 'PERCENT_RISE'], 'Only for exactly one price condition: its explicit direction, or a percentage fall/rise. Null for anything else (several conditions, "not", a duration, days or hours, an APY, a TVL, a balance or a position): FloFi reads those from the user\'s own words.'),
  threshold: s.nullableString('Explicit USD threshold, or for a percentage move the USD reference price the user stated ("from $3000"); normalized decimal; null if absent. Never the current price.'),
  percent: s.nullableString('Percentage of a stated price move ("drops 5%" = "5"); null otherwise.'),
  frequency: s.nullableChoice(['DAILY', 'WEEKLY'], 'How a scheduled automation repeats, from the whole conversation (an earlier message counts; the latest change wins); null if never said.'),
  weekday: s.nullableChoice([...WEEKDAYS], 'Weekday of a weekly schedule, the latest one the user chose in this conversation; null for a daily schedule or if never said.'),
  timezone: s.nullableString('IANA time zone (e.g. Europe/Lisbon) only if the user explicitly named a time zone or the place whose time to use; null otherwise (FloFi uses the user\'s own device time zone).'),
});
/** FloFi's question about a condition, with what its answer completes. */
export type ConditionOpen = { readonly question: ConditionQuestion; readonly needs: readonly Need[]; readonly request: string; /** The person's other words of this request: what they said of the trade. */ readonly words?: string };
export type AutomationGrounding = { kind: 'PROPOSAL'; input: AutomationInput; /** What the person asked for that this proposal does not hold, said beside it. */ notes?: readonly string[] } | { kind: 'CLARIFICATION'; message: string; missing: readonly import('./copilot-draft').DraftField[]; /** The question is about the condition itself. */ condition?: ConditionOpen } | { kind: 'UNSUPPORTED'; message: string }
  /** FloFi has to look something up first (a market, a token, the owner's wallet), then reads the same words again. */ | { kind: 'LOOKUP'; lookup: ConditionLookup; /** For a surface that cannot look it up. */ message: string }
  /** Understood, but part of it is chosen in the Automations form: `path` opens it filled in (null: it does not fit in a link). */ | { kind: 'FORM'; message: string; path: string | null };
const NETWORK = { ETHEREUM: 'ethereum', BASE: 'base', BASE_SEPOLIA: 'base-sepolia', ETHEREUM_SEPOLIA: 'ethereum-sepolia', SOLANA: 'solana', SOLANA_DEVNET: 'solana-devnet',
  ARBITRUM: 'arbitrum-one', ROBINHOOD: 'robinhood' } as const;
/** The stablecoin a purchase spends on a network, from the automation route catalog (USDC; devUSDC on Solana Devnet; USDG on Robinhood Chain). */
const quoteOf = (network: string): string => quoteOfNetwork(network) ?? 'USDC';
/**
 * BUILD-FLOFI-UX-AUTOMATION-001: the schedule is read by the model from the whole conversation (`frequency`, `weekday`, `time`, `timezone`);
 * FloFi only checks that each value is the person's own: their words name it somewhere in this conversation, in any of the usual ways of
 * writing it (with or without accents, singular or plural, "toda/todo/cada", "aos", "no"). Before, the weekday and frequency had to appear in
 * one exact phrase ("todo sábado", accented) inside the open request alone, so "toda sábado às 12:00" said before the request, or "sabado"
 * typed without an accent, was asked for again and again.
 */
const plain = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const DAILY = /\b(?:daily|every ?day|each day|per day|a day|todos os dias|todo dia|todo o dia|diariamente|diari[ao]s?|por dia|cada dia)\b/;
const WEEKLY = /(?<![\w-])(?:weekly|every week|each week|once a week|per week|a week|semanal(?:mente)?|toda(?:s)? (?:as )?semanas?|todas as semanas|a cada semana|uma vez por semana|por semana|cada semana)\b/;
const RECURRING = /\b(?:recorrentes?|recurring|recurrent|repeat\w*|repet\w*|dca)\b/;
const WEEKDAY_WORDS = ['monday|segunda(?:-feira)?', 'tuesday|terca(?:-feira)?', 'wednesday|quarta(?:-feira)?', 'thursday|quinta(?:-feira)?',
  'friday|sexta(?:-feira)?', 'saturday|sabado', 'sunday|domingo'];
const named = (day: number) => new RegExp(`\\b(?:${WEEKDAY_WORDS[day]})s?\\b`);
/** Every N-th weekday ("toda sábado", "todo sábado", "cada sábado", "every Saturday", "aos sábados", "on Saturdays"): a recurring weekday by itself. */
const everyDay = (day: number) => new RegExp(`\\b(?:(?:todo|toda|todos|todas|cada|every|each)\\s+(?:(?:o|a|os|as)\\s+)?(?:${WEEKDAY_WORDS[day]})s?|(?:aos|on)\\s+(?:${WEEKDAY_WORDS[day]})s|(?:${WEEKDAY_WORDS[day]})s)\\b`);
/** A weekday the person excluded ("except Monday", "menos segunda", "não na segunda"): never the schedule's day. */
const negated = (day: number) => new RegExp(`\\b(?:except|excluding|not|exceto|menos|nao|sem|fora)\\s+(?:(?:on|the|o|a|na|no|aos?|as)\\s+)?(?:${WEEKDAY_WORDS[day]})s?\\b`);
/** A rhythm FloFi does not schedule ("every other week", "bi-weekly", "a cada duas semanas", "quinzenal"): asked, never narrowed to weekly. */
const INTERVAL = /\b(?:every other|each other|bi-?weekly|fortnight\w*|every (?:two|2|three|3) weeks|a cada (?:duas|2|tres|3) semanas|quinzena\w*|quinzenal\w*|semana sim)\b/;
/** Two weekdays written as a list ("segunda e terça", "Monday and Tuesday", "Monday, Tuesday"). */
const LIST = new RegExp(`\\b(?:${WEEKDAY_WORDS.join('|')})s?\\s*(?:,|\\be\\b|\\band\\b|\\bou\\b|\\bor\\b|&|\\/)\\s*(?:(?:every|each|toda|todo|cada|on|a|o|na|no)\\s+)?(?:${WEEKDAY_WORDS.join('|')})s?\\b`);
/**
 * A place's common English or Portuguese name where it differs from the zone's own place (`Lisbon` is the zone's, `Lisboa` is not): data FloFi
 * checks the model's zone against, never a default.
 */
const ZONE_PLACES: Readonly<Record<string, readonly string[]>> = {
  'Europe/Lisbon': ['lisboa', 'portugal'], 'Europe/London': ['londres'], 'Europe/Madrid': ['madri', 'espanha', 'spain'], 'Europe/Paris': ['franca', 'france'],
  'Europe/Berlin': ['berlim', 'alemanha', 'germany'], 'Europe/Rome': ['roma', 'italia', 'italy'], 'America/Sao_Paulo': ['brasilia', 'brasil', 'brazil'],
  'America/New_York': ['nova york', 'nova iorque'], 'America/Mexico_City': ['cidade do mexico'], 'Asia/Tokyo': ['toquio', 'japao', 'japan'],
  'Asia/Dubai': ['dubai'], 'Asia/Singapore': ['singapura'],
};
const GENERIC_ZONE_WORDS = new Set(['time', 'standard', 'daylight', 'summer', 'horario', 'hora', 'padrao', 'de', 'da', 'do', 'verao', 'gmt', 'utc']);
/**
 * Whether the person's words name `zone` itself: its id, its place, a common name of that place, its localized name (the distinctive part of an
 * English or Portuguese name, as a whole phrase: "Brasília", "Portugal", "Eastern"), its abbreviation (BRT, WET, EST), or "UTC"/"GMT" for UTC. A
 * mere mention of time zones ("no meu fuso", "hora de comprar") names none: the device's zone is kept.
 */
function zoneNamed(zone: string, words: string): boolean {
  const text = plain(words), place = plain(zone.split('/').at(-1)!.replace(/_/g, ' '));
  const escaped = (phrase: string) => phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const whole = (phrase: string) => phrase.length > 2 && new RegExp(`\\b${escaped(phrase)}\\b`).test(text);
  // A place that is also an ordinary word ("nome", "christmas", "easter") counts only as a time: next to "horário de", "hora de", "fuso", "time".
  const timed = (phrase: string) => phrase.length > 2 && new RegExp(`\\b(?:horario|hora|fuso(?: horario)?|time ?zone|time)\\s+(?:de|da|do|of|in)?\\s*${escaped(phrase)}\\b|\\b${escaped(phrase)}\\s+(?:time|time ?zone)\\b`).test(text);
  if (text.includes(plain(zone)) || timed(place) || (ZONE_PLACES[zone] ?? []).some(whole)) return true;
  if (/^(?:UTC|Etc\/UTC|Etc\/GMT|GMT)$/.test(zone) && /\b(?:utc|gmt)\b/.test(text)) return true;
  const names = ['en', 'pt-BR', 'pt-PT'].flatMap(locale => (['long', 'longGeneric', 'short'] as const).map(style => {
    try { return new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: style }).formatToParts(0).find(part => part.type === 'timeZoneName')?.value ?? ''; } catch { return ''; }
  }));
  return names.some(name => {
    if (/^[A-Z]{3,5}$/.test(name)) return new RegExp(`\\b${name}\\b`).test(words);
    const phrase = plain(name).split(/[^a-z]+/).filter(word => word && !GENERIC_ZONE_WORDS.has(word)).join(' ');
    return phrase.length > 3 && timed(phrase);
  });
}
/** The times the person wrote ("12:00", "às 12h", "15h30", "at 9", "3pm", "meio-dia", "8 e meia da noite"), as HH:mm. */
const timesIn = (words: string): Set<string> => new Set(clocksIn(words).flatMap(({ time }) => time ?? []));
const BUY = /\b(?:buy|purchase|compr\w*)\b/i, SELL = /\b(?:sell|vend\w*)\b/i;
/** A purchase said with another verb ("invest 10 USDC a day", "aportar", "DCA"), and a trade whose side is not said yet ("swap", "prepare a trade", "preparar uma operação"), on words without accents. */
const INVESTS = /\b(?:invest\w*|invist\w*|accumulat\w*|acumul\w*|aport\w*|dca)\b/i, TRADES = /\b(?:swap\w*|trades?|trading|troc\w*|negoci\w*|operac\w*|aplic(?:ar|a|o|ue))\b/;
const buys = (words: string) => BUY.test(words) || INVESTS.test(words), trades = (words: string) => buys(words) || SELL.test(words) || TRADES.test(words);
const BELOW = /\b(?:below|under|abaixo|menos de)\b/i, ABOVE = /\b(?:above|over|acima|mais de)\b/i;
const DROP = /\b(?:drops?|dropped|falls?|fell|declines?|cai|cair|caiu|desce|descer|desceu)\b/i, RISE = /\b(?:rises?|rose|climbs?|gains?|sobe|subir|subiu)\b/i;
/** Asking to be told, on words without accents: "monitore", "me avise", "notificação de preço", "price report". */
const TOLD = /\b(?:watch\w*|check\w*|monitor\w*|track\w*|verific\w*|acompanh\w*|observ\w*|notif\w*|avis\w*|alert\w*|inform\w*|report\w*|relatori\w*|remind\w*|lembr\w*|chec\w*|olh\w*|consult\w*|mostr\w*|updates?|tell|prices?|precos?|cotac\w*)\b/;
/** Being told and nothing else: the trade it also names is the one the person does not want ("não quero comprar, só me avisa"). */
const ONLY_TOLD = /\b(?:only|just|apenas|somente)\b|\bso\s+(?:me\s+|o\s+|a\s+)?(?:avis|notif|acompanh|monitor|verific|observ|inform|lembr|chec|olh|consult|mostr)\w*/;
const WAITS = /\b(?:when|once|if|quando|assim que|se|caso)\b/;
/** "No trades", "sem operações", "não quero comprar": the trade is named to be left out. */
const NO_TRADE = /\b(?:no|not|don'?t|never|without|sem|nao|nunca|nada de)\s+(?:\w+\s+){0,2}(?:trad|swap|buy|sell|purchas|compr|vend|troc|oper|negoci|invest|invist)\w*/, MONEY = /\d\s*(?:usd[a-z]*|dolar|dollar|w?eth\b|sol\b|btc\b)/;
/**
 * Whether the latest of these words that says either asks to be told, or for a trade. A scheduled check never trades, so it may never stand for one. Beside words that ask to be told, only buying, selling or an
 * amount is a trade: "the trading price", "my investment" and "so I can trade" are not.
 */
export const askedToTell = (words: string): boolean => {
  const said = plain(words).split('\n').findLast(line => TOLD.test(line) || trades(line)) ?? '';
  return NO_TRADE.test(said) || TOLD.test(said) && (!BUY.test(said) && !SELL.test(said) && !(trades(said) && MONEY.test(said)) || ONLY_TOLD.test(said));
};
/** A message without the trade it says not to make ("monitore, sem comprar nada"), in the same places: what is left is what the person asks for. */
export const withoutRefusedTrade = (text: string): string => [...foldText(text).matchAll(new RegExp(String.raw`${NO_TRADE.source}(?:\s+(?:nada|anything|any|nenhum\w*))?`, 'g'))]
  .reduce((left, m) => left.slice(0, m.index) + ' '.repeat(m[0].length) + left.slice(m.index + m[0].length), text);
/** A symbol as people write it, also right after its amount ("1USDC"), never inside another word ("cbBTC" is not BTC). */
const symbolIn = (symbol: string, text: string) => new RegExp(`(?<![\\p{L}_])${symbol}(?![\\p{L}\\p{N}_])`, 'iu').test(text);
/** Whether a ticker is written that is none of the assets and coins FloFi reads by themselves ("cbBTC", "BONK"); "1USDC" is an amount. */
const otherTicker = (text: string): boolean => OTHER_TICKER.test(text.replace(/\d+(?:[.,]\d+)?\s*(?:(?:dev)?USD[CGT]|W?ETH|SOL|BTC)(?![\p{L}\p{N}])/giu, ' '));
const OTHER_TICKER = /(?<![\p{L}\p{N}])\$?(?!(?:W?ETH|SOL|BTC|USD[CGT]?|DEVUSDC|devUSDC|UTC|GMT|BRT|EST|PST|CET|WET|DCA|AM|PM|OK)(?![\p{L}\p{N}]))(?=[A-Za-z0-9]*[A-Z][A-Za-z0-9]*[A-Z])[A-Za-z0-9]{2,20}(?![\p{L}\p{N}])/u;
/**
 * Whether the latest message says a choice the model read for an automation that is still open. These values are FloFi's own names ("SCHEDULED_DCA", "WEEKLY"), which nobody writes: looked for as they are,
 * they were never found and the first reading stood for ever, so "prepare a purchase" could not answer "only check, or prepare a trade?". Null: a value people do write, looked for as any other.
 */
export function automationChoiceStated(field: string, value: unknown, text: string): boolean | null {
  const words = plain(text);
  switch (field) {
    case 'kind': return value === 'DAILY_WATCH' ? askedToTell(text) : value === 'SCHEDULED_DCA' ? trades(words) || RECURRING.test(words) : [BELOW, ABOVE, DROP, RISE, WAITS].some(pattern => pattern.test(words));
    case 'side': return value === 'BUY' ? buys(words) : SELL.test(words);
    case 'condition': return (value === 'PRICE_BELOW' ? BELOW : value === 'PRICE_ABOVE' ? ABOVE : value === 'PERCENT_DROP' ? DROP : RISE).test(words);
    case 'frequency': return value === 'DAILY' ? DAILY.test(words) : WEEKLY.test(words) || WEEKDAYS.some((_, day) => named(day).test(words));
    case 'weekday': return named(WEEKDAYS.indexOf(value as (typeof WEEKDAYS)[number])).test(words);
    case 'time': return timesIn(text).has(String(value)) || null;
    case 'timezone': return zoneNamed(String(value), text);
    case 'asset': return value === 'OTHER' ? otherTicker(text) : value === 'BTC' && /\bbitcoin\b/.test(words) || null;
    default: return null;
  }
}

/** What a trade can spend. */
const SPENT = ['USDC', 'USDG', 'USDT', 'BTC', 'devUSDC', 'ETH', 'WETH', 'SOL'] as const;
export type TradeAction = Extract<PriceTrigger['action'], { kind: 'ROUTE' }> & { asset: 'ETH' | 'WETH' | 'SOL' | 'BTC' };
/** What a draft trades, each value checked against the person's words: the side, the amount and what it spends, the network, and for Bitcoin its stablecoin and address. */
function groundTrade(raw: AutomationDraft, request: string, language: CopilotLanguage): { ok: true; action: TradeAction } | { ok: false; grounding: AutomationGrounding } {
  const ask = (message: string, ...missing: import('./copilot-draft').DraftField[]) => ({ ok: false as const, grounding: { kind: 'CLARIFICATION' as const, message, missing } });
  const refuse = (message: string) => ({ ok: false as const, grounding: { kind: 'UNSUPPORTED' as const, message } });
  if (!raw.side || !(raw.side === 'BUY' ? buys(request) : SELL.test(request))) return ask('Should FloFi prepare a buy or a sell?', 'side');
  let bitcoin: { quote: string; recipient: string } | null = null;
  if (!raw.amount || !groundedAmount(request, raw.amount) || !raw.spendAsset || !symbolIn(raw.spendAsset, request)) return ask('What amount and input asset should each proposal spend?', 'amount', 'spendAsset');
  const lines = request.split('\n').map(line => amountMoved(line, SPENT)), money = [...lines.join('\n').matchAll(/(\d+(?:[.,]\d+)*)\s*(USDC|USDG|USDT|BTC|devUSDC|ETH|WETH|SOL)\b/gi)];
  if (!money.some(m => m[2]!.toUpperCase() === raw.spendAsset && groundedAmount(m[1]!, raw.amount!))) return ask('What amount and input asset should each proposal spend?', 'amount', 'spendAsset');
  // The latest message that says one amount says the amount ("muda para 20 USDC"), whatever a draft kept. All of the purchases together, a month of them or what the person has is not what each one spends.
  const spends = SPENT.filter(unit => unit.toUpperCase() === raw.spendAsset!.toUpperCase()), line = lines.findLast(own => amountsWritten(own, spends).length > 0) ?? '', said = amountsWritten(line, spends);
  const own = said.filter(({ digits }) => groundedAmount(digits, raw.amount!)), repeats = raw.kind === 'SCHEDULED_DCA', daily = repeats && DAILY.test(plain(request));
  if (said.length === 1 && !own.length || repeats && own.length > 0 && own.every(({ whole, weekly }) => whole || weekly && daily)) return ask('What amount and input asset should each proposal spend?', 'amount', 'spendAsset');
  if (raw.network && !(raw.network in NETWORK) && (raw.network === 'OTHER' || mentionedNetworks(request).includes(raw.network))) return refuse('This automation route is not supported.');
  if (!raw.network || !(raw.network in NETWORK) || !mentionedNetworks(request).includes(raw.network as Exclude<AutomationDraft['network'], 'OTHER' | null>) ||
    (['BASE', 'SOLANA', 'ETHEREUM', 'ARBITRUM', 'ROBINHOOD'].includes(raw.network) && TESTNET_WORDS.test(request))) return ask('Which network should this automation use? Name the test network or mainnet explicitly.', 'network');
  const network = NETWORK[raw.network as keyof typeof NETWORK];
  // BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: a purchase spends the network's stablecoin; a sale spends exactly the asset named (selling ETH spends
  // native ETH, selling WETH spends WETH): one is never accepted for the other.
  if (raw.asset === 'BTC') {
    if (TESTNET_WORDS.test(request)) return refuse('Bitcoin Mainnet only.');
    const stable = new Set((request.match(/\b(?:USDC|USDG|USDT)\b/gi) ?? []).map(x => x.toUpperCase()));
    if (stable.size !== 1) return ask(language === 'PT' ? 'Qual stablecoin pretende usar?' : 'Which stablecoin should this use?', 'outputAsset');
    const addresses = request.match(/\b(?:0x[a-fA-F0-9]{40}|bc1[02-9ac-hj-np-z]{11,71}|BC1[02-9AC-HJ-NP-Z]{11,71}|[1-9A-HJ-NP-Za-km-z]{26,44})\b/g);
    if (addresses?.length !== 1) return ask(language === 'PT' ? 'Qual é o endereço de destino?' : 'Which address should receive the funds?', 'recipient');
    bitcoin = { quote: [...stable][0]!, recipient: addresses[0]! };
  }
  const expected = raw.side === 'BUY' ? bitcoin?.quote ?? quoteOf(network).toUpperCase() : raw.asset;
  if (expected !== raw.spendAsset) return refuse('The input asset does not match this automation route.');
  return { ok: true, action: { kind: 'ROUTE', ...bitcoin, asset: raw.asset as TradeAction['asset'], side: raw.side, network, amount: raw.amount, slippageBps: DEFAULT_SLIPPAGE_BPS } };
}
/** Why FloFi has no route for a trade, or null. */
export function routeIssue(action: TradeAction): string | null {
  const route = routeStrategy(action);
  // BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: native ETH where only WETH trades (the test networks) is said as such, never traded as WETH.
  if (!route.ok && action.asset === 'ETH' && routeStrategy({ ...action, asset: 'WETH' }).ok) return 'This network has no native ETH automation route; it trades WETH. Ask for WETH to use it.';
  return route.ok ? null : 'The input asset does not match this automation route.';
}

/** The name FloFi gives an automation of one asset. */
export function automationName(kind: AutomationInput['kind'], asset: string, side: 'BUY' | 'SELL' | null, language: CopilotLanguage): string {
  const label = kind === 'DAILY_WATCH' ? 'Daily watch' : kind === 'SCHEDULED_DCA' ? side === 'SELL' ? 'Recurring sale' : 'Recurring buy' : 'Price trigger';
  return `${asset} ${language === 'PT' ? portugueseAutomations[label] ?? label : label}`;
}
/** The stablecoin a purchase spends on a network. */
export const purchaseQuote = (network: string): string => quoteOf(network);
/** A time zone a rule may be put on: one this runtime knows, and never an Etc/GMT±N, whose sign is the opposite of what people write. */
export const ruleTimeZone = (value: string): boolean => ZONE.test(value) && validTimeZone(value);

/**
 * Untrusted interpretation → grounded input of the existing Automation domain. No IO or authority. BUILD-FLOFI-UX-AUTOMATION-001: `text` is the
 * person's words in this request, asides included (where the schedule's weekday, time and time zone may be said); `request` is the open request
 * with, for a change to the proposal shown, that proposal's values: the asset, side, amount, network and conditions come from it only.
 * `timezone`: their device's time zone, used unless they explicitly asked for another one.
 */
function groundOne(raw: AutomationDraft, text: string, timezone: string, now: number, language: CopilotLanguage,
  /** The open request (and the shown proposal's values): its financial fields, a schedule read without the model, a bare-number time, exclusions. */
  request: string, /** The person's own clock, where `timezone` is the one of the proposal being changed. */ device = timezone): AutomationGrounding {
  const ask = (message: string, ...missing: import('./copilot-draft').DraftField[]): AutomationGrounding => ({ kind: 'CLARIFICATION', message, missing });
  const refuse = (message: string): AutomationGrounding => ({ kind: 'UNSUPPORTED', message });
  if (raw.asset === 'BTC') request = request.replace(/\bbitcoin\b/gi, 'BTC');
  // Any other token is read by its exact network and address (`market-monitoring-chat.ts`), from one complete request.
  if (raw.asset === 'OTHER') return ask('Which exact token? Write the whole request with its symbol or address and its network, for example "Buy 10 USDC of BONK on Solana every Monday at 9:00".', 'asset');
  if (!raw.asset || !symbolIn(raw.asset, request)) return ask('Which asset should this automation watch or trade?', 'asset');
  const traded = raw.asset;
  // The frequency and weekday the model read must be the person's: a daily schedule needs their "every day"; a weekly one needs the weekday
  // they named and their own sign that it repeats (a weekly word, "every/toda/cada Saturday", a plural, "recorrente"): a one-time date or
  // an arbitrary weekday mention never becomes a recurring schedule.
  const words = plain(text), own = plain(request);
  let frequency = raw.frequency ?? (raw.weekday ? 'WEEKLY' : null), day = raw.weekday ? WEEKDAYS.indexOf(raw.weekday) : -1;
  if (!frequency) {
    // The model read no schedule: the open request's own words alone decide, only when they say one thing (every day, or exactly one weekday).
    const days = WEEKDAYS.flatMap((_, i) => named(i).test(own) ? [i] : []), saysDaily = DAILY.test(own);
    if (saysDaily && !days.length) frequency = 'DAILY';
    else if (!saysDaily && days.length === 1) { frequency = 'WEEKLY'; day = days[0]!; }
  }
  // The latest message that states a schedule must state one ("Monday and Tuesday", "Monday or Tuesday", "every day and every Monday", "every day
  // except Sunday" are asked, never narrowed), and it is the schedule: a change ("muda para domingo") wins over what the model may have kept.
  const latest = words.split('\n').findLast(line => DAILY.test(line) || WEEKDAYS.some((_, i) => named(i).test(line))) ?? '';
  const latestDays = WEEKDAYS.flatMap((_, i) => named(i).test(latest) && !negated(i).test(latest) ? [i] : []);
  const excluded = WEEKDAYS.some((_, i) => negated(i).test(latest));
  const listed = latestDays.length > 1 && LIST.test(latest), mixed = DAILY.test(latest) && (latestDays.length > 0 || excluded);
  if (raw.kind !== 'PRICE_TRIGGER' && (listed || mixed || INTERVAL.test(latest))) return ask('Should this automation repeat daily or on which weekday?', 'schedule');
  const latestSays = DAILY.test(latest) ? 'DAILY' : latestDays.length === 1 ? latestDays[0]! : null;
  // "Every day", or a generic sign that it repeats ("weekly", "por semana", "recorrente", "DCA"), counts in the open request or the latest schedule
  // message only; an aside ("pode repetir?") never turns a one-time date into a weekly rule. "Toda/every Saturday" names its own weekday.
  const daily = frequency === 'DAILY' && (DAILY.test(own) || DAILY.test(latest)) && (latestSays === null || latestSays === 'DAILY');
  const weekly = frequency === 'WEEKLY' && day >= 0 && named(day).test(words) && !negated(day).test(latest) && (latestSays === null || latestSays === day)
    && (everyDay(day).test(words) || WEEKLY.test(own) || RECURRING.test(own) || WEEKLY.test(latest) || RECURRING.test(latest));
  if (raw.kind !== 'PRICE_TRIGGER' && !daily && !weekly) return ask('Should this automation repeat daily or on which weekday?', 'schedule');
  const weekdays = weekly ? [day + 1] : [];
  // The clock is the one the person's own words name, beside the hour where they name two; then one the draft read in them; then `timezone`. A question of theirs ("what time is it in UTC?") names none, and
  // UTC nobody asked for is what a reader writes where it knows no time zone.
  const asked = new Set(request.split('\n')), clock = clockOf(text.split('\n').filter(line => asked.has(line) || !/\?\s*$/.test(line)), raw.time), read = raw.timezone && raw.timezone !== timezone && !(timezone === OWN_CLOCK_ZONE && raw.timezone === 'UTC') ? raw.timezone : null;
  // One the draft read and nobody wrote is asked about, but where the proposal being changed was put on another clock than the person's own: that one stays.
  const written = !read || clock !== null && clock !== 'UNCLEAR' && clock.zone === read || zoneNamed(read, text);
  if (clock === 'UNCLEAR' || !written && timezone === device) return ask('Which time zone should this automation use?', 'schedule');
  const zone = clock ? clock.zone ?? device : read && written ? read : timezone;
  const watch = raw.kind === 'DAILY_WATCH';
  if (watch && !askedToTell(request)) return ask('Should FloFi only check the asset, or prepare a trade?', 'kind');
  const trade = watch ? null : groundTrade(raw, request, language);
  if (trade && !trade.ok) return trade.grounding;
  const schedule = { frequency: daily ? 'DAILY' as const : 'WEEKLY' as const, weekday: daily ? null : weekdays[0] ?? null, time: raw.time ?? '', timezone: zone };
  if (raw.kind !== 'PRICE_TRIGGER') {
    const bareTime = /(?:^|\n)(\d{1,2})(?::([0-5]\d)|h)?[.!]?(?:$|\n)/.exec(request);
    // The latest message that gives a time is the time ("prefiro às 15h" wins over an earlier 12:00 the model may have kept).
    const latestTimes = text.split('\n').map(hoursRead).findLast(hours => hours !== null);
    if (!raw.time || !(bareTime && `${bareTime[1]!.padStart(2, '0')}:${bareTime[2] ?? '00'}` === raw.time) && !timesIn(text).has(raw.time)
      || latestTimes && !latestTimes.has(raw.time)) return ask('At what time should FloFi check this routine?', 'time');
  }
  const percentMove = raw.kind === 'PRICE_TRIGGER' && (raw.condition === 'PERCENT_DROP' || raw.condition === 'PERCENT_RISE');
  if (percentMove) {
    // Both the percentage and the reference price must be in the user's words; FloFi never infers a reference from the current price.
    const percents = [...request.matchAll(/(\d+(?:[.,]\d+)?)\s*%/g)];
    if (!raw.percent || !percents.some(m => groundedAmount(m[1]!, raw.percent!)) || !(raw.condition === 'PERCENT_DROP' ? DROP : RISE).test(request))
      return ask('By what percentage, and in which direction, should the price move?', 'percent', 'condition');
    const references = [...request.matchAll(/\b(?:from|de|a partir de)\s*(\$|USD\s*)?\s*(\d+(?:[.,]\d+)*)(?:\s*(USD|dollars?|d[oó]lares?))?/gi)];
    if (!raw.threshold || !references.some(m => (m[1] || m[3]) && groundedAmount(m[2]!, raw.threshold!)))
      return ask('From which USD reference price should the percentage be measured?', 'threshold');
  } else if (raw.kind === 'PRICE_TRIGGER') {
    // The threshold is a price of the asset the action trades, or of the asset whose price it follows (WETH follows ETH's).
    const thresholds = [...request.matchAll(/\b(ETH|WETH|SOL|BTC)\b[^,;\n]*?\b(below|under|abaixo(?: de)?|menos de|above|over|acima(?: de)?|mais de)\s*(\$|USD\s*)?\s*(\d+(?:[.,]\d+)*)(?:\s*(USD|dollars?|d[oó]lares?))?/gi)];
    if (!raw.condition || !raw.threshold || !thresholds.some(match => observedOf(match[1]!.toUpperCase() as 'ETH' | 'WETH' | 'SOL' | 'BTC') === observedOf(traded) &&
      (raw.condition === 'PRICE_BELOW' ? BELOW : ABOVE).test(match[2]!) && (match[3] || match[5]) && groundedAmount(match[4]!, raw.threshold!)))
      return ask('What USD price threshold and direction should trigger the proposal?', 'threshold', 'condition');
  }
  const action = trade?.action ?? null, routed = action && routeIssue(action);
  if (routed) return refuse(routed);
  const limits = { maxAmountPerExecution: raw.amount, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null };
  const name = automationName(raw.kind, raw.asset, raw.side, language);
  // The price observed is the traded asset's own (WETH follows ETH/USD); the action trades exactly the asset named.
  const observed = observedOf(raw.asset);
  const input: AutomationInput = raw.kind === 'DAILY_WATCH' ? { version: 1, kind: raw.kind, name, schedule, watch: { assets: [observed] }, expiresAt: null }
    : raw.kind === 'SCHEDULED_DCA' ? { version: 1, kind: raw.kind, name, schedule, action: action!, limits, expiresAt: null }
    : { version: 1, kind: raw.kind, name, timezone: zone, condition: percentMove
      ? { type: raw.condition as 'PERCENT_DROP' | 'PERCENT_RISE', asset: observed, reference: raw.threshold!, percent: raw.percent!, checkEveryMinutes: 15 }
      : { type: raw.condition as 'PRICE_BELOW' | 'PRICE_ABOVE', asset: observed, threshold: raw.threshold!, checkEveryMinutes: 15 }, action, limits, expiresAt: null };
  const validated = validateAutomationInput(input, now);
  return validated.ok ? { kind: 'PROPOSAL', input } : ask('Check the automation amount, schedule and threshold.', 'amount', 'schedule', 'threshold');
}
// ── BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): conditions ──────────────────────────────────────────────────────────────────────────────────
/** What a condition is read with: what the surface can look up, the person's own messages of this request, and the proposal on screen this may be a change to. */
export type ConditionOptions = { readonly ctx: ConditionContext; readonly messages: readonly string[]; readonly shown: PriceTrigger | null };
export const NO_LIMIT = { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null } as const;
/** The kind of wallet whose assets or positions a condition compares, or null when it reads no particular one; 'BOTH' when it asks for two, which no rule has. */
export function walletOf(expression: Expression): 'solana' | 'eip155' | 'BOTH' | null {
  const kinds = new Set(predicatesOf(expression.root).flatMap(p => 'network' in p.subject ? [p.subject.network === 'solana' ? 'solana' as const : 'eip155' as const] : []));
  return kinds.size > 1 ? 'BOTH' : [...kinds][0] ?? null;
}
/** What one comparison is called in the name of its automation: no number, holding or position. */
const metricName = (language: CopilotLanguage) => (p: Predicate): string => {
  const label = translate(language, METRIC_LABEL[p.metric]), market = 'kind' in p.subject ? p.subject.kind === 'MARKET' ? marketName(p.subject, language) : p.subject.asset : null;
  return market ? `${p.metric.startsWith('APY') ? 'APY' : label} · ${market}` : label;
};
/** The name FloFi gives an automation of a whole condition. `traded`: what its trade buys or sells, by symbol. */
export const conditionRuleName = (expression: Expression, traded: string | null, language: CopilotLanguage): string => (traded ? `${traded} ${translate(language, 'Condition trigger')}` : translate(language, 'Alert: {0}', conditionName(expression, metricName(language)))).slice(0, 80).trim();
/** The name FloFi gave an automation follows a change of its condition: a notification is titled with it. */
export function renamed(before: PriceTrigger, after: AutomationInput, language: CopilotLanguage): AutomationInput {
  if (after.kind !== 'PRICE_TRIGGER' || !after.expression) return after;
  const traded = before.action?.kind === 'ROUTE' ? before.action.asset : null, given = before.expression ? (['EN', 'PT'] as const).find(own => before.name === conditionRuleName(before.expression!, traded, own)) : language;
  return given ? { ...after, name: conditionRuleName(after.expression, traded, given) } : after;
}
type RouteRequest = Extract<PriceTrigger['action'], { kind: 'ROUTE' }>;
/** A whole condition with what it prepares, or nothing: an alert. The amount of the trade is the most it ever spends at once. */
export const conditionInput = ({ expression, action, timezone, name }: { readonly expression: Expression; readonly action: RouteRequest | null; readonly timezone: string; readonly name: string }): AutomationInput =>
  ({ version: 1, kind: 'PRICE_TRIGGER', name, timezone, expression, action, limits: { ...NO_LIMIT, maxAmountPerExecution: action?.amount ?? null }, expiresAt: null });
const NOTIFY_ONLY = 'Only notify me', REFUSED = 'You said what FloFi should not do. Say what it should do, and when.';
/**
 * A condition in the person's words as a proposal, one question, or what has to be looked up. `trade`: what the model read of the trade, checked here against the words beside the
 * condition and never against the condition's own. Null: the words ask for a trade and nobody has read it yet, or they state no condition.
 */
export function authorCondition(request: string, ctx: ConditionContext, options: { readonly trade?: { readonly raw: AutomationDraft; /** The person's other words about it. */ readonly words?: string } | null; /** They already asked to be told. */ readonly alert?: boolean } = {}): AutomationGrounding | null {
  const { language } = ctx, t = (key: string, ...params: string[]) => translate(language, key, ...params), reading = readCondition(request, ctx), more = options.trade?.words ?? '', slippage = reading.trade?.slippageBps ?? statedSlippage(more, language);
  const refuse = (message: string): AutomationGrounding => ({ kind: 'UNSUPPORTED', message });
  const ask = (text: string, choices: ConditionQuestion['choices'] = []): AutomationGrounding => ({ kind: 'CLARIFICATION', message: text, missing: ['condition'], condition: { request, needs: [], question: { text, choices, options: choices.map(choice => choice.label), drop: [] } } });
  if (reading.refused) return ask(t(REFUSED));
  // Another step of funds is another automation: said before anything of the condition is asked.
  if (reading.trade && reading.trade.steps > 1 && !reading.needs.some(need => need.code === 'ONE_RESULT')) return ask(t('An automation prepares one trade. Which one should it be? Write the whole request with only that one.'));
  if (reading.lookup) return { kind: 'LOOKUP', lookup: reading.lookup, message: t('FloFi could not look this up now. Try again in a moment.') };
  const question = conditionQuestion(reading, ctx);
  if (question) return { kind: 'CLARIFICATION', message: question.text, missing: ['condition'], condition: { question, needs: reading.needs, request } };
  if (!reading.root) return null;
  const { trade } = reading, told = { label: t(NOTIFY_ONLY), request: `${language === 'PT' ? 'Me avise: ' : 'Notify me: '}${trade ? request.replace(trade.text, ' ') : request}` };
  let action: TradeAction | null = null;
  if (trade?.other && !trade.side) return ask(t('An automation notifies you, or prepares a buy or a sell. It cannot prepare “{0}”. Should it only notify you?', trade.text.replace(/\s+/g, ' ').trim()), [told]);
  const traded = trade ? `${trade.text}\n${more}` : BUY.test(more) || SELL.test(more) ? more : null;
  if (traded !== null) {
    if (!options.trade) return null;
    const words = traded.replace(/\bbitcoin\b/gi, 'BTC'), { raw } = options.trade;
    if (raw.asset !== 'OTHER') {
      // The asset it trades is one the trade names, never one that is only in the condition.
      if (!raw.asset || !new RegExp(`\\b${raw.asset}\\b`, 'i').test(words)) return { kind: 'CLARIFICATION', message: 'Which asset should this automation watch or trade?', missing: ['asset'] };
      const grounded = groundTrade(raw, words, language), issue = grounded.ok ? routeIssue(grounded.action) : null;
      if (!grounded.ok) return grounded.grounding;
      if (issue) return refuse(issue);
      // The limit the person wrote is theirs; without one it is FloFi's usual one.
      action = slippage === null ? grounded.action : { ...grounded.action, slippageBps: slippage };
    }
  } else if (!reading.alert && !options.alert) return ask(t('Should FloFi only notify you, or prepare a buy or a sell?'), [told]);
  const timezone = reading.zone ?? ctx.timezone, namespace = action ? action.network.startsWith('solana') ? 'solana' : 'eip155' : undefined, unlisted = traded !== null && !action;
  const caps = capNotes([...trade?.caps ?? [], ...more.split('\n').flatMap(line => tradeAnswer(line, language)?.caps ?? [])], language);
  if (reading.choose.length || unlisted) {
    const every = readyCondition({ ...reading, choose: [] }, ctx), checkEveryMinutes = every.ok ? every.value.expression.checkEveryMinutes : reading.every ?? 15, choose = [...reading.choose.map(part => `“${part}”`), ...unlisted ? [`“${traded!.replace(/\s+/g, ' ').trim()}”`] : []];
    const name = action ? `${action.asset} ${t('Condition trigger')}` : t('Alert with a condition'), sentence = draftSentence(reading.root, checkEveryMinutes, language, timezone).text;
    return { kind: 'FORM', path: automationHandoffPath({ name, timezone, checkEveryMinutes, root: reading.root, action }), message: [t('FloFi understood: {0}.', sentence),
      reading.choose.length ? t('Choose what is yours in the form: {0}.', choose.join(', ')) : t('Choose the exact token of the trade in the form: {0}.', choose.join(', ')), ...caps.notes ?? []].join('\n') };
  }
  const ready = readyCondition(reading, ctx, namespace);
  if (!ready.ok) return ask(t(ready.message ?? ERROR_TEXT.AUTOMATION_CONDITION_INVALID!));
  const { expression } = ready.value;
  if (walletOf(expression) === 'BOTH') return ask(t('One automation reads one wallet. Write one alert for Solana and one for the other network.'));
  const input = conditionInput({ expression, action, timezone, name: conditionRuleName(expression, action?.asset ?? null, language) });
  const validated = validateAutomationInput(input, ctx.now);
  return validated.ok ? { kind: 'PROPOSAL', input, ...caps } : ask(t(ERROR_TEXT[validated.code] ?? ERROR_TEXT.AUTOMATION_CONDITION_INVALID!));
}
/** A limit over time is never set from words in passing, nor left out in silence. */
const capNotes = (caps: readonly string[], language: CopilotLanguage): { notes?: readonly string[] } => caps.length ? { notes: [translate(language, 'Not included: {0}. Set limits on the Automations page.', caps.map(cap => `“${cap.trim()}”`).join(', '))] } : {};
/** What only a reading of the whole condition can ask: how its parts go together, or which result is whose. */
const WHOLE: ReadonlySet<string> = new Set(['ONE_RESULT', 'CONNECTIVE', 'GROUPING', 'SCOPE', 'EACH', 'TIMES', 'HOURS', 'HOLD', 'SIDE']);
/** Whether the one price condition a draft gives is the one the words state: the same asset, number, reference and direction. */
function sameComparison(input: AutomationInput, reading: ConditionReading): boolean {
  if (input.kind !== 'PRICE_TRIGGER' || !input.condition || reading.root?.op !== 'IS') return false;
  const said = reading.root, drafted = expressionOfInput(input).root as Predicate, direction = (comparison: string) => comparison.slice(0, 2);
  return said.metric === drafted.metric && Number(said.value) === Number(drafted.value) && direction(said.comparison) === direction(drafted.comparison) && 'asset' in (said.subject ?? {}) && (said.subject as { asset: string }).asset === (drafted.subject as { asset: string }).asset
    && (drafted.metric !== 'PRICE_CHANGE' || Number(said.reference) === Number(drafted.reference));
}
/**
 * The proposal of an automation draft, or what is missing. A schedule or a watch is grounded as before (`groundOne`). A condition is read from the person's words by FloFi itself: a draft
 * can neither add to it, lose a part of it nor turn it round. Exactly one price comparison with a trade keeps its own form and its own questions, once every other word is accounted for.
 */
export function groundAutomationDraft(raw: AutomationDraft, text: string, timezone: string, now = Date.now(), language: CopilotLanguage = 'EN', request: string = text, conditions?: ConditionOptions): AutomationGrounding {
  const one = (draft = raw) => groundOne(draft, text, timezone, now, language, request, conditions?.ctx.timezone);
  if (raw.kind !== 'PRICE_TRIGGER') return one();
  const ctx: ConditionContext = conditions?.ctx ?? { language, timezone, now, reads: { markets: false, portfolio: false, tokens: false }, owners: [], market: null }, messages = conditions?.messages ?? [request], shown = conditions?.shown ?? null;
  // One line, one message: the lines that state a condition are read together, and the ones that only answer FloFi's question about the trade ("10 USDC", "on Base") never are. A whole request
  // written again takes the place of the one before it; anything else that adds to a condition is read beside it, so the first part is never lost behind the second.
  const lines = messages.flatMap(message => message.split('\n')).map(line => line.replace(/^\s*[-•*]\s+/, '').trim()).filter(Boolean), read = lines.map(line => { const answer = tradeAnswer(line, language), reading = answer ? null : readCondition(line, { ...ctx, wrapped: true });
    return { line, answer, reading: reading && (reading.root || reading.needs.length || reading.odd.length || reading.lookup || reading.choose.length) ? reading : null }; });
  const from = Math.max(0, read.findLastIndex(({ reading }) => reading && (reading.trade || reading.alert) && reading.clauses + reading.needs.length > 0)), stating = read.filter(({ reading }, i) => reading && i >= from), stated = stating.map(({ line }) => line).join('\n');
  const own = stating.length > 1 ? readCondition(stated, { ...ctx, wrapped: true }) : stating[0]?.reading ?? null, asides = read.filter(item => !stating.includes(item));
  const others = asides.map(({ line }) => line).join('\n'), unclear = (condition: PriceTrigger): AutomationGrounding => {
    // The sentence may name a holding or a position, so it is FloFi's own question and never a model's to say again.
    const message = translate(language, 'Which part should change? The condition is: {0}', `${language === 'PT' ? 'Se' : 'If'} ${expressionText(expressionOfInput(condition), language, condition.timezone)}.`);
    return { kind: 'CLARIFICATION', missing: ['condition'], message, condition: { request, needs: [], question: { text: message, options: [], choices: [], drop: [] } } };
  };
  // "10 USDC every week": the amount is the answer, and how often is a limit no automation of this kind has. Asked once, of the message that says it.
  const limits = asides.includes(read.at(-1)!) ? read.at(-1)!.answer?.odd ?? [] : [], slippage = own?.trade?.slippageBps ?? statedSlippage(others, language);
  if (limits.length) { const message = translate(language, 'FloFi did not understand {0}. Say that part in other words.', limits.map(part => `“${part}”`).join(', ')); return { kind: 'CLARIFICATION', missing: ['condition'], message }; }
  const caps = capNotes([...own?.trade?.caps ?? [], ...asides.flatMap(({ answer }) => answer?.caps ?? [])], language);
  /** The old form of a proposal with what the person said beside it: the slippage limit is theirs, and a limit over time is said not to be in it. */
  const slipped = (grounding: AutomationGrounding): AutomationGrounding => grounding.kind !== 'PROPOSAL' ? grounding : slippage !== null && 'action' in grounding.input && grounding.input.action?.kind === 'ROUTE'
    ? { ...grounding, input: { ...grounding.input, action: { ...grounding.input.action, slippageBps: slippage } } as AutomationInput, ...caps } : { ...grounding, ...caps };
  if (!own) {
    if (!shown?.expression) return slipped(one());
    // Only the trade changes: the condition on screen stays whole.
    const words = [...shown.action?.kind === 'ROUTE' && shown.action.asset !== 'TOKEN' ? [tradeWords(shown.action)] : [], ...messages].join('\n').replace(/\bbitcoin\b/gi, 'BTC');
    if (!raw.side || !raw.asset || raw.asset === 'OTHER' || !new RegExp(`\\b${raw.asset}\\b`, 'i').test(words)) return unclear(shown);
    const grounded = groundTrade(raw, words, language), issue = grounded.ok ? routeIssue(grounded.action) : null;
    if (!grounded.ok) return grounded.grounding;
    if (issue) return { kind: 'UNSUPPORTED', message: issue };
    const input = { ...shown, action: grounded.action, limits: { ...shown.limits, maxAmountPerExecution: grounded.action.amount } } as AutomationInput;
    return validateAutomationInput(input, now).ok ? { kind: 'PROPOSAL', input } : unclear(shown);
  }
  if (own.refused) return { kind: 'CLARIFICATION', message: translate(language, REFUSED), missing: ['condition'] };
  // A few words about a longer condition are a change to a part of it, never the whole of it from now on.
  if (shown?.expression && !own.alert && !own.trade && own.clauses < predicatesOf(shown.expression.root).length) return unclear(shown);
  const p = own.root?.op === 'IS' ? own.root : null, priced = p && (p.metric === 'PRICE' || p.metric === 'PRICE_CHANGE') && p.subject && 'asset' in p.subject && isObservedAsset(p.subject.asset), wants = Boolean(own.trade || raw.side && (BUY.test(others) || SELL.test(others)));
  // "Notify me about ETH" and then "when it falls below $3,000": the one asset the person already named is what "it" is, and they already asked to be told.
  const earlier = conditionWords(others, language), assets = [...new Set(earlier.flatMap(w => w.k === 'ASSET' && !/^USD[A-Z]$/i.test(w.symbol) ? [w.symbol] : []))], it = own.needs.length > 0 && own.needs.every(need => need.code === 'SUBJECT') && assets.length === 1;
  let asked: AutomationGrounding | null = null;
  if (!it && !own.odd.length && !own.lookup && own.every === null && own.zone === null && wants && (own.trade?.steps ?? 1) <= 1 && !own.trade?.other && (priced || !own.root) && !own.needs.some(need => WHOLE.has(need.code))) {
    // A draft that left the condition empty is given what the words say; one that states another is refused below.
    const empty = raw.condition === null && raw.threshold === null && raw.percent === null && priced && !own.needs.length && (p.metric === 'PRICE' ? p.comparison === 'LT' || p.comparison === 'GT' : true);
    const drafted = one(!empty ? raw : p.metric === 'PRICE' ? { ...raw, condition: p.comparison === 'LT' ? 'PRICE_BELOW' : 'PRICE_ABOVE', threshold: p.value } : { ...raw, condition: p.value.startsWith('-') ? 'PERCENT_DROP' : 'PERCENT_RISE', threshold: p.reference, percent: p.value.replace('-', '') });
    // What the old checks could not find in the words ("when $3,000 is above ETH") is read whole below, once nothing of it is missing.
    // A draft that says another condition than they do is asked about, as before.
    const agrees = p && p.subject && 'asset' in p.subject && (p.metric === 'PRICE' ? raw.condition === (p.comparison.startsWith('LT') ? 'PRICE_BELOW' : 'PRICE_ABOVE') && Number(raw.threshold) === Number(p.value)
      : raw.condition === (p.value.startsWith('-') ? 'PERCENT_DROP' : 'PERCENT_RISE') && Number(raw.threshold) === Number(p.reference) && Number(raw.percent) === Math.abs(Number(p.value)));
    const unfound = drafted.kind === 'CLARIFICATION' && !own.needs.length && own.root && (drafted.missing.includes('asset') || (empty || agrees) && drafted.missing.some(field => field === 'threshold' || field === 'percent' || field === 'condition'));
    if (drafted.kind !== 'PROPOSAL' && !unfound || drafted.kind === 'PROPOSAL' && !own.needs.length && sameComparison(drafted.input, own)) return slipped(drafted);
    if (drafted.kind === 'CLARIFICATION' && !drafted.missing.includes('asset')) asked = drafted;
  }
  const whole = it ? answeredRequest({ request: stated, needs: own.needs, choices: [], drop: [] }, assets[0]!, ctx)?.request : undefined;
  const authored = authorCondition(whole ?? stated, ctx, { trade: { raw, ...others ? { words: others } : {} }, alert: earlier.some(w => w.k === 'ALERT') }) ?? one();
  // Where FloFi has no such trade either way, the question it asked before stands.
  if (asked && authored.kind === 'UNSUPPORTED') return asked;
  return authored.kind === 'CLARIFICATION' && authored.condition ? { ...authored, condition: { ...authored.condition, words: others } } : authored;
}
/**
 * BUILD-FLOFI-UX-AUTOMATION-001: the kind of wallet that owns an automation's proposals: a Solana route (or a Solana token) is claimed and signed by a
 * Solana wallet, an EVM route by an EVM wallet (the server refuses another: AUTOMATION_WALLET_NAMESPACE_MISMATCH). Null: no route (a watch or a
 * notify-only alert), which any wallet of the person may own.
 */
export function automationWalletKind(input: AutomationInput | null | undefined): 'solana' | 'eip155' | null {
  const action = input && 'action' in input ? input.action : null;
  // An alert about what a wallet holds belongs to that wallet: a Solana position is not read by an EVM one.
  if (action === null && input?.kind === 'PRICE_TRIGGER' && input.expression) { const wallet = walletOf(input.expression); return wallet === 'BOTH' ? null : wallet; }
  // Aave V3 is on EVM networks only.
  if (action?.kind === 'SUPPLY') return 'eip155';
  if (action?.kind !== 'ROUTE') return null;
  return action.network.startsWith('solana') ? 'solana' : 'eip155';
}
/** An asset without a price source, by name (catalog messages): the others can still be watched. */
const NO_PRICE_SOURCE = { BTC: 'FloFi has no price source for Bitcoin right now. Choose another asset.', ETH: 'FloFi has no price source for Ethereum right now. Choose another asset.',
  SOL: 'FloFi has no price source for Solana right now. Choose another asset.', TOKEN: 'FloFi has no price source for this token right now. Choose another asset.' } as const;
/** Same deployment capabilities shown in the Automations workspace; the server rechecks on create. */
export function automationCapabilityIssue(input: AutomationInput, capabilities: CapabilityView): string | null {
  const condition = input.kind === 'PRICE_TRIGGER' ? input.condition ?? null : null, comparisons = input.kind === 'PRICE_TRIGGER' && input.expression ? predicatesOf(input.expression.root) : [];
  // BUILD-FLOFI-DEFI-INTELLIGENCE-001: every comparison of a condition needs a value this deployment reads; one it does not offer is refused by the server too.
  if (comparisons.some(p => !capabilities.conditionMetrics?.includes(p.metric))) return ERROR_TEXT.CONDITION_METRIC_UNAVAILABLE!;
  const priced = comparisons.flatMap(p => p.metric === 'PRICE' || p.metric === 'PRICE_CHANGE' ? [p.subject.asset] : p.metric === 'PRICE_DIFFERENCE' ? [p.subject.asset, p.right.asset] : []);
  const assets = input.kind === 'DAILY_WATCH' ? input.watch.assets : condition && condition.asset !== 'TOKEN' ? [condition.asset] : priced.filter(isObservedAsset);
  const unread = assets.find(a => !capabilities.observable.includes(a));
  if (unread) return NO_PRICE_SOURCE[unread];
  // CG-008: a token by exact network and address is observable only where this deployment reads CoinGecko.
  const tokens = condition?.asset === 'TOKEN' || priced.includes('TOKEN') || (input.kind === 'DAILY_WATCH' && 'tokens' in input.watch);
  if (tokens && !capabilities.tokenPrices) return NO_PRICE_SOURCE.TOKEN;
  const action = 'action' in input ? input.action : null;
  // BUILD-FLOFI-UX-AUTOMATION-001: a route this deployment does not hand off says why, from the server's own closed reason (real funds off by
  // policy, a wallet of the other kind, a flow not enabled), instead of one sentence for every cause.
  const blocked = (reason: string | null | undefined) => reason && Object.hasOwn(ERROR_TEXT, reason) && ERROR_TEXT[reason] || 'This action is not enabled on this deployment.';
  // An operation or a workflow repeated whole: the server names the step it cannot hand over; here only whether it repeats them at all.
  if (action?.kind === 'PLAN') return capabilities.plans?.executable || !runsAsWorkflow(action.strategy) ? null : blocked(capabilities.plans?.reason ?? 'WORKFLOW_RUNS_NOT_ENABLED');
  if (action?.kind === 'SUPPLY') {
    const market = capabilities.supplies?.find(item => item.network === action.network);
    return !market?.executable ? blocked(market?.reason) : market.assets.includes(action.asset) ? null : ERROR_TEXT.AUTOMATION_SUPPLY_ASSET_UNSUPPORTED!;
  }
  if (action?.kind === 'ROUTE' && action.asset === 'TOKEN') {
    const route = tokenRouteOf(capabilities, action.network);
    if (!route?.executable) return blocked(route?.reason);
    return action.side === 'SELL' ? tokenSaleIssue(action.token) : null;
  }
  const route = action?.kind === 'ROUTE' ? capabilities.routes.find(r => r.asset === action.asset && r.network === action.network && (action.asset !== 'BTC' || r.quote === action.quote && r.side === action.side)) : null;
  if (action?.kind === 'ROUTE' && !route?.executable) return blocked(route?.reason);
  return null;
}

/**
 * BUILD-FLOFI-UNIFIED-COPILOT-001: the Copilot's view of automation behaviour, routed through this adapter so the pure conversation engine never imports
 * the automations domain directly (the purity invariant in copilot-eval.test.ts). FAQ copy is FloFi's own (`automations/explain.ts`).
 */
export { automationFaq, matchAutomationFaq } from '../automations/explain';
/** CG-008: the Automations definition's own validation, for the chat's market monitoring proposals (`market-monitoring-chat.ts`). */
export { validateAutomationInput };
/** A proposal the owner has not created yet, with the schedule the user just asked for, or null when the text is no schedule change or the result is invalid. */
const WEEKDAY_EN = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const NETWORK_WORDS: Readonly<Record<string, string>> = { base: 'Base', ethereum: 'Ethereum', 'base-sepolia': 'Base Sepolia', 'ethereum-sepolia': 'Ethereum Sepolia',
  solana: 'Solana', 'solana-devnet': 'Solana Devnet', 'arbitrum-one': 'Arbitrum One', robinhood: 'Robinhood Chain' };
/**
 * BUILD-FLOFI-UX-AUTOMATION-001: the values of a proposal FloFi showed (already grounded in the person's words when it was made), written as words
 * the same checks read. A change to that proposal ("prefiro às 15h") keeps what the person did not change, with no copy of what they wrote.
 */
export function proposalWords(input: AutomationInput): string {
  const parts: string[] = [];
  if ('schedule' in input && input.schedule) {
    const s = input.schedule;
    parts.push(s.frequency === 'DAILY' ? 'every day' : `every ${WEEKDAY_EN[(s.weekday ?? 1) - 1]}`, `at ${s.time}`, ...s.timezone === OWN_CLOCK_ZONE ? [] : [s.timezone]);
  }
  const action = 'action' in input ? input.action : null;
  if (action?.kind === 'ROUTE' && action.asset !== 'TOKEN') parts.push(tradeWords(action));
  if (input.kind === 'DAILY_WATCH') parts.push('check', ...input.watch.assets);
  // A condition with several parts is said whole, in the one wording every surface uses, or a change to the proposal would keep only a part of it.
  if (input.kind === 'PRICE_TRIGGER' && input.expression) parts.push(expressionText(input.expression, 'EN', input.timezone), `checked every ${input.expression.checkEveryMinutes} minutes`);
  if (input.kind === 'PRICE_TRIGGER' && input.condition && input.condition.asset !== 'TOKEN') {
    const c = input.condition;
    parts.push('percent' in c ? `${c.asset} ${c.type === 'PERCENT_DROP' ? 'drops' : 'rises'} ${c.percent}% from $${c.reference}`
      : `${c.asset} ${c.type === 'PRICE_BELOW' ? 'below' : 'above'} $${c.threshold}`);
  }
  return parts.join(' ');
}
/**
 * What a new request takes from the proposal on screen when it names no asset ("now prepare a purchase of 1 USDC a day", right after a daily report on BTC): the asset, and the time it had. Never an amount,
 * a side, a network or how often it repeats: those are the person's to say. Nothing when the request names an asset of its own, and no time when it was said on another clock than `timezone`, the one a new
 * request is read on.
 */
export function proposalSubject(input: AutomationInput, request: string, timezone: string): readonly string[] {
  if (/(?<![\p{L}\p{N}])(?:W?ETH|SOL|W?BTC|ethereum|bitcoin)(?![\p{L}\p{N}])/iu.test(request) || otherTicker(request)) return [];
  const action = 'action' in input ? input.action : null, traded = action?.kind === 'ROUTE' && action.asset !== 'TOKEN' ? action.asset : null, watched = input.kind === 'DAILY_WATCH' && !('tokens' in input.watch) && input.watch.assets.length === 1 ? input.watch.assets[0]! : null;
  const asset = traded ?? watched;
  return asset ? [`${asset}${'schedule' in input && input.schedule && timeZoneOf(input) === timezone ? ` at ${input.schedule.time}` : ''}`] : [];
}
/** What a proposal trades, in the words `groundTrade` reads. */
function tradeWords(action: Exclude<Extract<PriceTrigger['action'], { kind: 'ROUTE' }>, { asset: 'TOKEN' }>): string {
  const spend = action.side === 'BUY' ? action.quote ?? quoteOf(action.network) : action.asset;
  return [...action.asset === 'BTC' && action.quote && action.recipient ? [action.quote, action.recipient] : [], action.side === 'BUY' ? 'buy' : 'sell', action.asset, `${action.amount} ${spend}`, `on ${NETWORK_WORDS[action.network] ?? action.network}`].join(' ');
}
/** Where a trade runs, not what it trades: "melhor na Ethereum", "rede Solana", "Ethereum" as the whole answer. */
const RUNS_ON = /(?<![\p{L}\p{N}])(?:(?:on|in|via|to|na|no|em|pra|para)\s+(?:(?:the|a|o)\s+)?(?:(?:rede|network)\s+)?|(?:rede|network)\s+(?:d[aeo]\s+)?)(?:ethereum|solana)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:ethereum|solana)\s+(?:network|chain|mainnet)(?![\p{L}\p{N}])|^\s*(?:ethereum|solana)\s*[.!]?\s*$/giu;
/** An amount to spend alone ("muda para 20 USDC") changes the proposal on screen, and so does its network where it trades (`trades`); neither is a request of its own. */
export const newAutomationRequest = (text: string, trades = false): boolean => NEW_REQUEST.test((trades ? text.replace(RUNS_ON, ' ') : text).replace(/\d+(?:[.,]\d+)*\s*(?:USDC|USDG|USDT)(?![\p{L}\p{N}])/giu, ' '));
/** "No mesmo horário": the hour of the proposal on screen. */
export const SAME_TIME = /(?<![\p{L}\p{N}])(?:mesm[oa]\s+(?:hor[áa]rio|hora)|same\s+(?:time|hour))(?![\p{L}\p{N}])/iu;
/** BUILD-FLOFI-UX-AUTOMATION-001: words that make a message a new request, not a change to the proposal shown (`rescheduleDraft`'s own rule). */
const NEW_REQUEST = /\b(?:buy|sell|swap|send|transfer|bridge|supply|deposit|borrow|withdraw|watch|alert|compr\w*|vend\w*|envi\w*|mand\w*|transfer\w*|deposit\w*|empresta\w*|sac\w*|fornec\w*|monitor\w*|eth|weth|usdc|usdg|usdt|btc|wbtc|sol|arb|dai|ethereum|bitcoin|solana)\b/i;
export function rescheduleDraft(current: AutomationInput, text: string, now = Date.now()): AutomationInput | null {
  // "Buy ETH every day" after a proposal is a new request (its own amount and asset come from the user's words), not a new schedule for this one.
  if (!('schedule' in current) || !current.schedule || NEW_REQUEST.test(text)) return null;
  const change = parseScheduleChange(text, current.schedule);
  if (!change) return null;
  const patched = { ...current, schedule: { ...current.schedule, ...change } } as AutomationInput;
  return validateAutomationInput(patched, now).ok ? patched : null;
}
