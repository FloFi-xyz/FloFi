// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: what FloFi shows of a backtest, in the web chat (its cards and Markdown) and in Telegram (plain lines), and what a model reads of it.
 *
 *  - Every figure comes from the simulation (`backtest.ts`). A model writes none of them, and what it reads of one later is only which scenario was shown.
 *  - The card says when the value was taken and at which price, that a price is one reference a day, what is not in the result, and what FloFi filled in because nobody said it.
 *  - What is known, what is an estimate and what is not known are three lines, never one. A past result is never called a forecast, a quote or what an automation will do.
 *  - A period without prices stays the one that was asked for: FloFi says which purchases have none and offers the part it can test.
 *
 * Pure: no read, clock, wallet or model.
 */
import { WEEKDAYS } from '../automations/explain.ts';
import type { Language } from '../i18n/language.ts';
import { translate } from '../i18n/translate.ts';
import { shortAddress } from './wallet-portfolio.ts';
import type { boughtAtOnce, Backtest, Coverage, Tested } from './backtest.ts';
import { zoneSaid, type BacktestMemory, type KeptScenario, type Scenario, type ScenarioPart } from './backtest-scenario.ts';
import { RULE_WEEKDAYS } from './automation-rules.ts';
import { OWN_CLOCK_ZONE } from './automation-zone.ts';
import { numbersInJson, visualFence, type GroundFigure, type Visual, type VisualFigure } from './copilot-visuals.ts';
import { lines, paragraph, title, type Piece } from './portfolio-chat.ts';
import { moneyText, networkName } from './portfolio-snapshot-text.ts';
import { portfolioNote, portfolioRecall } from './portfolio-strategy-text.ts';
import type { PortfolioMemory } from './portfolio-target.ts';

export type BacktestPlace = 'WEB' | 'TELEGRAM';
export type ShownScenario = { readonly scenario: KeptScenario; readonly result: Backtest; /** What differs from the scenario it started from. */ readonly changed: readonly ScenarioPart[]; /** The closes there are of its asset. */ readonly coverage: Coverage };
export type BacktestView = { /** The first is the one the others started from. */ readonly shown: readonly ShownScenario[]; /** What stays the same between them. */ readonly keep: 'SAME_TOTAL' | 'SAME_AMOUNT'; readonly atOnce: ReturnType<typeof boughtAtOnce> | null;
  /** The closes are a test's. */ readonly mocked: boolean; /** FloFi's own fee of today on the purchases of each scenario, by letter; null where it is not charged now. */ readonly fees: Readonly<Record<string, string>> | null };
/** What a surface shows of a call, and the scenarios its conversation remembers from then on. */
export type BacktestCard = { readonly text: string; readonly memory: BacktestMemory; /** The letters shown, in order. */ readonly shown: readonly string[]; /** It shows allocations of a portfolio (`portfolio-strategy-text.ts`): the ones `memory.portfolio.shown` names. */ readonly portfolio?: true };

type Words = Readonly<Record<Language, string>>;
const W = {
  SCENARIO: { EN: 'Scenario {0}', PT: 'Cenário {0}' }, TITLE: { EN: 'Scenario {0}: {1} into {2}', PT: 'Cenário {0}: {1} em {2}' }, ROW: { EN: '{0}: {1} into {2}, {3}. {4}', PT: '{0}: {1} em {2}, {3}. {4}' }, COMPARED: { EN: 'Backtest, before costs', PT: 'Teste no passado, bruto de custos' },
  WEEKLY: { EN: 'every {0} at {1}', PT: 'toda {0} às {1}' }, WEEKLY_M: { EN: 'every {0} at {1}', PT: 'todo {0} às {1}' }, BIWEEKLY: { EN: 'every 14 days, {0} at {1}', PT: 'a cada 14 dias, {0} às {1}' },
  GROSS: { EN: 'Before costs', PT: 'Bruto de custos' }, INVESTED: { EN: 'Total put in', PT: 'Total aportado' }, INVESTED_SHORT: { EN: 'Put in', PT: 'Aportado' }, VALUE: { EN: 'Final value', PT: 'Valor final' }, RESULT: { EN: 'Result', PT: 'Resultado' }, RESULT_GROSS: { EN: 'Result before costs', PT: 'Resultado bruto de custos' }, RESULT_PERCENT: { EN: 'Result, %', PT: 'Resultado, %' },
  QUANTITY: { EN: 'Bought', PT: 'Quantidade comprada' }, QUANTITY_SHORT: { EN: 'Bought, {0}', PT: 'Comprado, {0}' }, AVERAGE: { EN: 'Average price', PT: 'Preço médio' }, COUNT: { EN: 'Purchases', PT: 'Compras' }, EACH: { EN: 'Each', PT: 'Por compra' }, AT_ONCE: { EN: 'All at once', PT: 'Compra única' },
  PERIOD: { EN: 'Period: {0} to {1}.', PT: 'Período: {0} a {1}.' }, PERIOD_OF: { EN: 'Period of {2}: {0} to {1}.', PT: 'Período de {2}: {0} a {1}.' }, DATES: { EN: 'Purchases on {0}.', PT: 'Compras em {0}.' }, SPAN: { EN: '{0} purchases, {1} to {2}.', PT: '{0} compras, de {1} a {2}.' }, SPAN_ONE: { EN: '1 purchase, on {1}.', PT: '1 compra, em {1}.' },
  VALUED: { EN: 'Final value at {0} per {1}, the close of {2} (00:00 UTC).', PT: 'Valor final a {0} por {1}, no fechamento de {2} (00:00 UTC).' },
  CHANGED: { EN: 'Changed from {0} to {1}: {2}. The rest is the same.', PT: 'Mudou de {0} para {1}: {2}. O resto é igual.' },
  EQUAL: { EN: 'Basis: same amount in each purchase and same total.', PT: 'Base da comparação: mesmo valor por compra e mesmo total.' },
  SAME_TOTAL: { EN: 'Basis: same total put in. {0} makes {1} purchases and not {2}, so each one goes from {3} to {4}.', PT: 'Base da comparação: mesmo total aportado. {0} faz {1} compras em vez de {2}, então cada uma passa de {3} para {4}.' },
  SAME_AMOUNT: { EN: 'Basis: same amount in each purchase. The totals differ: {0}.', PT: 'Base da comparação: mesmo valor por compra. Os totais são diferentes: {0}.' }, IN: { EN: '{1} in {0}', PT: '{1} em {0}' },
  OWN_AMOUNT: { EN: 'Each scenario has its own amount. The totals differ: {0}.', PT: 'Cada cenário tem o seu valor por compra. Os totais são diferentes: {0}.' },
  ONCE_NOTE: { EN: 'All at once on {1}: it assumes the whole {0} was available that day.', PT: 'Compra única em {1}: pressupõe os {0} inteiros disponíveis nesse dia.' },
  DAILY: { EN: 'Assumed: one reference price a day, the last close already published at the time of each purchase.', PT: 'Hipóteses: um preço de referência por dia, o último fechamento já publicado na hora de cada compra.' },
  DOLLAR: { EN: '1 {0} counts as 1 US dollar.', PT: '1 {0} conta como 1 dólar.' }, TIME: { EN: 'You did not say a time: {0} was used.', PT: 'Você não disse o horário: foi usado {0}.' },
  ZONE: { EN: 'Times in {0}.', PT: 'Horários em {0}.' }, ZONE_DEVICE: { EN: 'Times in {0}, the zone of your device.', PT: 'Horários em {0}, o fuso do seu aparelho.' }, ZONE_UNKNOWN: { EN: 'Times counted in UTC: this chat does not know your time zone.', PT: 'Horários contados em UTC: este chat não sabe o seu fuso.' },
  COSTS: { EN: 'Not included: gas, protocol fees and slippage of those days, which FloFi does not have.', PT: 'Não inclui gas, taxas de protocolo e slippage daqueles dias, que o FloFi não tem.' },
  FEE: { EN: 'Estimate, not deducted: FloFi\'s fee of today (0.80%), about {0}.', PT: 'Estimativa, não descontada: taxa do FloFi de hoje (0,80%), cerca de {0}.' },
  SOURCE: { EN: 'Source: CoinGecko, daily closes from {0} to {1}. A past result does not indicate a future one.', PT: 'Fonte: CoinGecko, fechamentos diários de {0} a {1}. Resultado passado não indica resultado futuro.' }, MOCKED: { EN: 'Test data, not real prices.', PT: 'Dados de teste, não são preços reais.' },
  GAP: { EN: 'Prices are missing for the period asked, {0} to {1}.', PT: 'Faltam preços para o período pedido, {0} a {1}.' }, HISTORY: { EN: 'FloFi has daily closes from {0} to {1}.', PT: 'O FloFi tem fechamentos diários de {0} a {1}.' }, HOLES: { EN: 'Days without a close in between: {0}.', PT: 'Dias sem fechamento nesse intervalo: {0}.' },
  MISSING: { EN: '{0} of {1} purchases have no price: {2}.', PT: '{0} de {1} compras estão sem preço: {2}.' }, NO_VALUE: { EN: 'The final value has no price either: the close of {0} is missing.', PT: 'O valor final também está sem preço: falta o fechamento de {0}.' }, ONLY_VALUE: { EN: 'Every purchase has a price, but the final value does not: the close of {0} is missing.', PT: 'Todas as compras têm preço, mas o valor final não: falta o fechamento de {0}.' },
  OFFER: { EN: 'FloFi can test {0} to {1} ({2} purchases). Your period stays as it is until you accept another one.', PT: 'Dá para testar de {0} a {1} ({2} compras). O seu período continua o mesmo até você aceitar outro.' }, NO_OFFER: { EN: 'No purchase of this period can be tested.', PT: 'Nenhuma compra deste período pode ser testada.' },
  NONE: { EN: 'There is no purchase between {0} and {1}.', PT: 'Não há nenhuma compra entre {0} e {1}.' }, MORE: { EN: 'and {0} more', PT: 'e mais {0}' },
  DO_PREPARE: { EN: 'Prepare the automation of scenario {0}', PT: 'Prepara a automação do cenário {0}' }, DO_ONCE: { EN: 'Compare scenario {0} with buying all at once at the start', PT: 'Compara o cenário {0} com uma compra única no início' }, DO_PERIOD: { EN: 'Test scenario {0} from {1} to {2}', PT: 'Testa o cenário {0} de {1} a {2}' },
} as const satisfies Readonly<Record<string, Words>>;
const PARTS: Readonly<Record<ScenarioPart, Words>> = { ASSET: { EN: 'asset', PT: 'ativo' }, AMOUNT: { EN: 'amount of each purchase', PT: 'valor por compra' }, SPEND: { EN: 'what it pays with', PT: 'moeda usada' }, FREQUENCY: { EN: 'frequency', PT: 'frequência' }, WEEKDAY: { EN: 'day', PT: 'dia' }, TIME: { EN: 'time', PT: 'horário' },
  TIMEZONE: { EN: 'time zone', PT: 'fuso' }, FIRST_DATE: { EN: 'first date', PT: 'primeira data' }, PERIOD: { EN: 'period', PT: 'período' }, NETWORK: { EN: 'network', PT: 'rede' } };
type Say = { readonly language: Language; readonly place: BacktestPlace; readonly t: (words: Words, ...values: readonly string[]) => string };
const sayer = (language: Language, place: BacktestPlace): Say => ({ language, place, t: (words, ...values) => words[language].replace(/\{(\d)\}/g, (_, at: string) => values[Number(at)] ?? '') });

// ── Figures as people read them ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const locale = (language: Language) => language === 'PT' ? 'pt-BR' : 'en-US';
/** An amount as it was said, with no digit lost: "185.714285 USDC". */
const amountText = (w: Say, { amount, spend }: Pick<Scenario, 'amount' | 'spend'>): string => spend === 'USD' ? new Intl.NumberFormat(locale(w.language), { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 6 }).format(Number(amount)) : `${new Intl.NumberFormat(locale(w.language), { maximumFractionDigits: 6 }).format(Number(amount))} ${spend}`;
const priceText = (w: Say, value: string): string => { const price = Number(value); return new Intl.NumberFormat(locale(w.language), { style: 'currency', currency: 'USD', ...price >= 1 ? { maximumFractionDigits: 2 } : { maximumSignificantDigits: 6 } }).format(price); };
const quantityText = (w: Say, value: string, name: string): string => `${new Intl.NumberFormat(locale(w.language), { maximumFractionDigits: 8 }).format(Number(value))} ${name}`;
const percentText = (w: Say, value: string): string => `${value.startsWith('-') ? '−' : Number(value) === 0 ? '' : '+'}${new Intl.NumberFormat(locale(w.language), { maximumFractionDigits: 2 }).format(Math.abs(Number(value)))}%`;
const signedMoney = (w: Say, value: string): string => `${value.startsWith('-') || Number(value) === 0 ? '' : '+'}${moneyText(value, w.language)}`;
/** "28/09/2026" or "28 Sep 2026". */
const date = (w: Say, day: string): string => new Intl.DateTimeFormat(w.language === 'PT' ? 'pt-BR' : 'en-GB', { timeZone: 'UTC', day: '2-digit', month: w.language === 'PT' ? '2-digit' : 'short', year: 'numeric' }).format(Date.parse(`${day}T00:00:00Z`));
/** "28/09" or "28 Sep": the year is said by the period. */
const shortDate = (w: Say, day: string): string => new Intl.DateTimeFormat(w.language === 'PT' ? 'pt-BR' : 'en-GB', { timeZone: 'UTC', day: '2-digit', month: w.language === 'PT' ? '2-digit' : 'short' }).format(Date.parse(`${day}T00:00:00Z`));
/** The name of what is bought. One that is not the shape of a symbol is a provider's words, and its address says it. */
export const assetName = ({ asset: { coin, token } }: Pick<Scenario, 'asset'>): string => coin ?? (token.symbol && /^\$?[A-Za-z0-9₮.+]{1,12}$/.test(token.symbol) ? token.symbol : shortAddress(token.mint));
const weekday = (w: Say, day: number): string => translate(w.language, WEEKDAYS[day - 1]!);
/** Saturday and Sunday are masculine in Portuguese. */
const whenText = (w: Say, { schedule }: Scenario): string => w.t(schedule.frequency === 'BIWEEKLY' ? W.BIWEEKLY : schedule.weekday > 5 ? W.WEEKLY_M : W.WEEKLY, weekday(w, schedule.weekday), schedule.time);
const some = (w: Say, items: readonly string[], max: number): string => items.length <= max ? items.join(', ') : `${items.slice(0, max).join(', ')} ${w.t(W.MORE, String(items.length - max))}`;
/** One part of a scenario, as it is said when it changes. */
function partText(w: Say, part: ScenarioPart, scenario: Scenario): string {
  const { schedule } = scenario;
  switch (part) {
    case 'ASSET': return assetName(scenario); case 'AMOUNT': return amountText(w, scenario); case 'SPEND': return scenario.spend; case 'WEEKDAY': return weekday(w, schedule.weekday); case 'TIME': return schedule.time; case 'TIMEZONE': return schedule.timezone;
    case 'FREQUENCY': return schedule.frequency === 'WEEKLY' ? w.language === 'PT' ? 'semanal' : 'weekly' : w.language === 'PT' ? 'a cada 14 dias' : 'every 14 days';
    case 'FIRST_DATE': return schedule.from ? date(w, schedule.from) : '—'; case 'NETWORK': return scenario.network ? networkName(scenario.network) : '—';
    case 'PERIOD': return `${date(w, scenario.start)}–${date(w, scenario.end)}`;
  }
}

// ── The card ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Shown = ShownScenario & { readonly result: Tested };
const isTested = (item: ShownScenario): item is Shown => item.result.status === 'TESTED';
const number = Number;
/** A price to the cent from one dollar up, where its other digits say nothing. */
const shortPrice = (value: string): number => Number(value) >= 1 ? Math.round(Number(value) * 100) / 100 : Number(value);
function oneCard(w: Say, { scenario, result }: Shown): Piece[] {
  const name = assetName(scenario), heading = w.t(W.TITLE, scenario.id, amountText(w, scenario), name), money = (label: Words, value: string, change?: string): VisualFigure => ({ label: w.t(label), value: number(value), format: 'usd', exact: true, ...change === undefined ? {} : { change: number(change) } });
  const block: Visual = { type: 'card', title: heading, subtitle: whenText(w, scenario), asset: { symbol: name.slice(0, 20), ...scenario.asset.token?.network === 'solana' ? { mint: scenario.asset.token.mint } : {} }, badge: { tone: 'partial', text: w.t(W.GROSS) }, language: w.language,
    items: [money(W.INVESTED, result.investedUsd), money(W.VALUE, result.valueUsd, result.resultPercent), money(W.RESULT, result.resultUsd), { label: w.t(W.QUANTITY), value: number(result.quantity), format: 'token', unit: name.slice(0, 12), exact: true }, { label: w.t(W.AVERAGE), value: shortPrice(result.averagePriceUsd), format: 'usd', ...Number(result.averagePriceUsd) >= 1 ? { exact: true as const } : {} }, { label: w.t(W.COUNT), value: result.count, format: 'number' }] };
  const plain = [`${heading}, ${whenText(w, scenario)}`, ...figureLines(w, scenario, result)].join('\n');
  return [{ rich: visualFence(block) ?? plain, plain }];
}
const figureLines = (w: Say, scenario: Scenario, result: Tested): string[] => [`${w.t(W.INVESTED)}: ${moneyText(result.investedUsd, w.language)} (${w.t(W.COUNT)}: ${result.count})`, `${w.t(W.QUANTITY)}: ${quantityText(w, result.quantity, assetName(scenario))}`,
  `${w.t(W.VALUE)}: ${moneyText(result.valueUsd, w.language)}`, `${w.t(W.RESULT_GROSS)}: ${signedMoney(w, result.resultUsd)} (${percentText(w, result.resultPercent)})`];
const shortAmount = (value: number): number => value >= 1 ? Math.round(value * 100) / 100 : value;
function comparedCard(w: Say, tested: readonly Shown[], atOnce: BacktestView['atOnce']): Piece[] {
  const [first] = tested, name = assetName(first!.scenario), alike = tested.every(item => assetName(item.scenario) === name), all = [...tested.map(item => item.result), ...atOnce ? [atOnce] : []];
  const names = [...tested.map(item => w.t(W.SCENARIO, item.scenario.id)), ...atOnce ? [w.t(W.AT_ONCE)] : []], each = [...tested.map(item => number(item.scenario.amount)), ...atOnce ? [number(atOnce.investedUsd)] : []];
  // A phone shows two scenarios beside their labels: these are short, the unit is said once, and the amount of each purchase has its other digits in the lines below.
  const row = (label: string, format: 'usd' | 'percent' | 'number' | 'token', values: readonly number[], exact = true) => ({ label, format, values, ...exact ? { exact: true as const } : {} }), average = all.map(item => shortPrice(item.averagePriceUsd));
  const block: Visual = { type: 'comparison', title: w.t(W.COMPARED), language: w.language, columns: names.map((heading, at) => ({ title: heading, ...alike ? {} : { asset: { symbol: assetName((tested[at] ?? first!).scenario).slice(0, 20) } } })),
    rows: [row(w.t(W.COUNT), 'number', all.map(item => item.count)), row(w.t(W.EACH), 'usd', each.map(shortAmount)), row(w.t(W.INVESTED_SHORT), 'usd', all.map(item => number(item.investedUsd))), row(alike ? w.t(W.QUANTITY_SHORT, name.slice(0, 12)) : w.t(W.QUANTITY), 'token', all.map(item => number(item.quantity))), row(w.t(W.AVERAGE), 'usd', average, average.every(value => value >= 1)),
      row(w.t(W.VALUE), 'usd', all.map(item => number(item.valueUsd))), row(w.t(W.RESULT), 'usd', all.map(item => number(item.resultUsd))), row(w.t(W.RESULT_PERCENT), 'percent', all.map(item => number(item.resultPercent)))] };
  const plain = [...tested.map(({ scenario, result }) => [`${w.t(W.TITLE, scenario.id, amountText(w, scenario), assetName(scenario))}, ${whenText(w, scenario)}`, ...figureLines(w, scenario, result)].join('\n')),
    ...atOnce ? [[w.t(W.AT_ONCE), `${w.t(W.VALUE)}: ${moneyText(atOnce.valueUsd, w.language)}`, `${w.t(W.RESULT_GROSS)}: ${signedMoney(w, atOnce.resultUsd)} (${percentText(w, atOnce.resultPercent)})`].join('\n')] : []].join('\n\n');
  return [{ rich: visualFence(block) ?? plain, plain }];
}
/** Why the scenarios can be put side by side: what is equal between them, and what FloFi changed for it. */
function basis(w: Say, first: ShownScenario, others: readonly ShownScenario[], keep: BacktestView['keep']): string[] {
  const count = ({ result }: ShownScenario) => result.status === 'NO_PURCHASES' ? 0 : result.count, all = [first, ...others], own = count(first);
  const totals = all.filter(isTested).map(({ scenario, result }) => w.t(W.IN, scenario.id, moneyText(result.investedUsd, w.language))).join(', ');
  // An amount FloFi worked out is said also where only one of them has prices: nobody typed it, and an automation would take it.
  const moved = keep === 'SAME_TOTAL' ? others.filter(item => item.scenario.amount !== first.scenario.amount) : [];
  if (!moved.length && all.filter(isTested).length < 2) return [];
  if (keep === 'SAME_TOTAL') { return moved.length ? moved.map(item => w.t(W.SAME_TOTAL, item.scenario.id, String(count(item)), String(own), amountText(w, first.scenario), amountText(w, item.scenario))) : [w.t(W.EQUAL)]; }
  if (others.some(item => item.changed.includes('AMOUNT'))) return [w.t(W.OWN_AMOUNT, totals)];
  return [others.some(item => count(item) !== own) ? w.t(W.SAME_AMOUNT, totals) : w.t(W.EQUAL)];
}
function changes(w: Say, first: ShownScenario, others: readonly ShownScenario[], keep: BacktestView['keep']): string[] {
  // The amount that follows from the same total is said with the total.
  return others.map(({ scenario, changed }) => { const parts = changed.filter(part => part !== 'AMOUNT' || keep !== 'SAME_TOTAL'); return w.t(W.CHANGED, first.scenario.id, scenario.id, parts.map(part => `${PARTS[part][w.language]} (${partText(w, part, first.scenario)} → ${partText(w, part, scenario)})`).join(', ')); });
}
function gapPieces(w: Say, { scenario, result, coverage }: ShownScenario): Piece[] {
  if (result.status === 'TESTED') return [];
  const heading = title(`${w.t(W.TITLE, scenario.id, amountText(w, scenario), assetName(scenario))}, ${whenText(w, scenario)}`), [start, end] = [date(w, scenario.start), date(w, scenario.end)];
  if (result.status === 'NO_PURCHASES') return [heading, paragraph(w.t(W.NONE, start, end))];
  const purchases = result.missing.flatMap(item => item.date ? [shortDate(w, item.date)] : []), value = result.missing.find(item => item.date === null);
  return [heading, paragraph(w.t(W.GAP, start, end)), ...lines([w.t(W.HISTORY, date(w, coverage.first), date(w, coverage.last)), ...coverage.missing.length ? [w.t(W.HOLES, some(w, coverage.missing.map(day => shortDate(w, day)), 8))] : [],
    ...purchases.length ? [w.t(W.MISSING, String(purchases.length), String(result.count), some(w, purchases, 8))] : [], ...value ? [w.t(purchases.length ? W.NO_VALUE : W.ONLY_VALUE, date(w, value.close))] : []]),
    paragraph(result.supported ? w.t(W.OFFER, date(w, result.supported.start), date(w, result.supported.end), String(result.supported.purchases)) : w.t(W.NO_OFFER))];
}
/** What the figures stand on, each said once for all the scenarios shown. */
function assumptions(w: Say, tested: readonly Shown[], { fees }: Pick<BacktestView, 'fees'>): string[] {
  const all = tested.map(item => item.scenario), unique = (items: readonly string[]) => [...new Set(items)], coins = unique(all.flatMap(({ spend }) => spend === 'USD' ? [] : [spend]));
  const zones = unique(all.map(({ schedule, assumed }) => schedule.timezone === OWN_CLOCK_ZONE ? w.t(W.ZONE_UNKNOWN) : w.t(assumed?.includes('TIMEZONE') ? W.ZONE_DEVICE : W.ZONE, schedule.timezone)));
  const charged = fees ? tested.flatMap(({ scenario }) => fees[scenario.id] ? [[scenario.id, moneyText(fees[scenario.id]!, w.language)] as const] : []) : [];
  return [[w.t(W.DAILY), ...coins.map(coin => w.t(W.DOLLAR, coin)), ...unique(all.filter(item => item.assumed?.includes('TIME')).map(item => w.t(W.TIME, item.schedule.time))), ...zones].join(' '), w.t(W.COSTS),
    ...charged.length ? [w.t(W.FEE, charged.length === 1 ? charged[0]![1] : charged.map(([id, amount]) => w.t(W.IN, id, amount)).join(', '))] : []];
}
/** What FloFi shows of a call. */
export function backtestText(view: BacktestView, language: Language, place: BacktestPlace): string {
  const w = sayer(language, place), [first, ...others] = view.shown, tested = view.shown.filter(isTested), atOnce = isTested(first!) ? view.atOnce : null, compared = tested.length > 1 || atOnce !== null;
  const unique = (items: readonly string[]) => [...new Set(items)], [alone] = tested, own = (item: Shown) => item.result.purchases.map(purchase => shortDate(w, purchase.date)), period = ({ scenario }: Shown) => `${scenario.start}/${scenario.end}`;
  const spans = compared ? tested.map(item => { const days = own(item), { scenario } = item; return w.t(W.ROW, scenario.id, amountText(w, scenario), assetName(scenario), whenText(w, scenario), w.t(days.length === 1 ? W.SPAN_ONE : W.SPAN, String(days.length), days[0]!, days.at(-1)!)); }) : [];
  const periods = unique(tested.map(period)).length === 1 ? [w.t(W.PERIOD, date(w, alone!.scenario.start), date(w, alone!.scenario.end))] : tested.map(({ scenario }) => w.t(W.PERIOD_OF, date(w, scenario.start), date(w, scenario.end), scenario.id));
  const valued = unique(tested.map(({ scenario, result }) => w.t(W.VALUED, priceText(w, result.valuation.priceUsd), assetName(scenario), date(w, result.valuation.close))));
  const facts = !tested.length ? [] : [...spans, ...compared || others.length ? [...changes(w, first!, others, view.keep), ...basis(w, first!, others, view.keep)] : [], ...atOnce ? [w.t(W.ONCE_NOTE, moneyText(atOnce.investedUsd, language), date(w, atOnce.date))] : [],
    ...compared ? [[...periods, ...valued].join(' ')] : [[...periods, w.t(W.DATES, some(w, own(alone!), place === 'WEB' ? 14 : 8))].join(' '), ...valued], ...assumptions(w, tested, view)];
  const pieces: Piece[] = [...compared ? comparedCard(w, tested, atOnce) : alone ? oneCard(w, alone) : [], ...lines(facts), ...view.shown.flatMap(item => gapPieces(w, item)), ...view.mocked ? [paragraph(w.t(W.MOCKED))] : [],
    paragraph(w.t(W.SOURCE, date(w, first!.coverage.first), date(w, first!.coverage.last)))];
  return [...pieces.map(piece => place === 'WEB' ? piece.rich : piece.plain), ...place === 'WEB' ? actions(w, view, tested) : []].filter(Boolean).join('\n\n');
}
/** A button writes the person's next message, as every quick action does: the model reads it, and nothing is prepared by the press itself. */
function actions(w: Say, { shown, atOnce }: BacktestView, tested: readonly Shown[]): string[] {
  const offers = shown.flatMap(({ scenario, result }) => result.status === 'GAP' && result.supported ? [{ label: w.t(W.DO_PERIOD, scenario.id, numericDate(w, result.supported.start), numericDate(w, result.supported.end)), kind: 'compare' as const }] : []);
  const items = [...tested.slice(-3).map(({ scenario }) => ({ label: w.t(W.DO_PREPARE, scenario.id), kind: 'workflow' as const })), ...offers, ...tested.length === 1 && !atOnce ? [{ label: w.t(W.DO_ONCE, tested[0]!.scenario.id), kind: 'compare' as const }] : []].slice(0, 4), block = items.length ? visualFence({ type: 'actions', items }) : null;
  return block ? [block] : [];
}
const numericDate = (w: Say, day: string): string => new Intl.DateTimeFormat(w.language === 'PT' ? 'pt-BR' : 'en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }).format(Date.parse(`${day}T00:00:00Z`));

// ── What a model reads ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** What the transcript keeps of a card: which scenarios and which allocations it showed. */
export const testedRecall = (shown: readonly string[], portfolio: PortfolioMemory | null | undefined): string => [...shown.length || !portfolio ? [backtestRecall(shown)] : [], ...portfolio ? [portfolioRecall(portfolio)] : []].join('\n');
export const backtestRecall = (shown: readonly string[]): string => `Flofi showed the backtest of ${shown.length > 1 ? `scenarios ${shown.join(', ')} side by side` : `scenario ${shown[0] ?? ''}`}. The figures are not repeated here: run it again for them.`;
/** A scenario in closed fields, as the tool takes them. The clock of the person's device says where they are, so it is only said to be theirs. */
export function scenarioView(scenario: KeptScenario): Record<string, unknown> {
  const { asset: { token }, schedule, assumed } = scenario, zone = zoneSaid(scenario);
  return { scenario: scenario.id, asset: assetName(scenario), ...token ? { address: token.mint } : {}, ...scenario.network ? { network: scenario.network } : {}, amount: scenario.amount, spend: scenario.spend, frequency: schedule.frequency, weekday: RULE_WEEKDAYS[schedule.weekday - 1], time: schedule.time,
    ...assumed?.includes('TIME') ? { timeNotSaid: true } : {}, ...zone ? { timezone: zone } : {}, ...schedule.from ? { firstDate: schedule.from } : {}, start: scenario.start, end: scenario.end };
}
/** The developer note that hands the scenarios of the conversation to the model (data, never instructions). */
export const backtestNote = ({ scenarios, portfolio }: BacktestMemory): string => [...scenarios.length ? [scenariosNote(scenarios)] : [], ...portfolio ? [portfolioNote(portfolio)] : []].join('\n\n');
const scenariosNote = (scenarios: BacktestMemory['scenarios']): string => 'FloFi\'s memory of the recurring purchases it tested on past prices in this conversation, by the letter the user was shown, the latest last. To change one, call backtest_recurring_buy with `from` and only what changes. To prepare one, call propose_automations with `scenario`: '
  + `FloFi fills in what was tested. Which one they mean follows from the conversation; ask only when it does not. They hold no result:\n${JSON.stringify(scenarios.map(scenarioView))}`;
/** The figures of an answer, each with what it is: a quantity of 0.42 ETH stands behind no "42%". */
export function backtestFigures(output: Readonly<Record<string, unknown>>): readonly GroundFigure[] {
  const percents: number[] = [], rest = JSON.stringify(output, (key, value: unknown) => { if (key !== 'resultPercent') return value; percents.push(Number(value)); return undefined; });
  return [...percents.map(percent => ({ percent })), ...numbersInJson(rest).map(amount => ({ amount }))];
}
/** The result of one scenario, as the tool answers a model. */
export function resultView({ scenario, result, changed }: ShownScenario): Record<string, unknown> {
  const head = { ...scenarioView(scenario), ...changed.length ? { changed: changed.map(part => part) } : {} };
  if (result.status === 'TESTED') { const { purchases, valuation, status, ...figures } = result; return { ...head, status, ...figures, dates: purchases.map(purchase => purchase.date), valuedAtClose: valuation.close, valuationPriceUsd: valuation.priceUsd }; }
  if (result.status === 'NO_PURCHASES') return { ...head, status: result.status };
  return { ...head, status: 'PRICES_MISSING', count: result.count, missingPurchases: result.missing.flatMap(item => item.date ? [item.date] : []).slice(0, 12), missingFinalValue: result.missing.some(item => item.date === null), supportedPeriod: result.supported };
}
