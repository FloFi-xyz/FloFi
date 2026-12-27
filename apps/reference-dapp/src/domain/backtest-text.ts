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
import { compareDecimals } from '../automations/decimal.ts';
import { roundedDecimal, type boughtAtOnce, type Backtest, type Coverage, type Tested } from './backtest.ts';
import type { BuyRule } from './buy-rule.ts';
import { materialEvidence, type RiskEvidence } from './risk-evidence.ts';
import { automatable, eachPurchase, scenariosOf, zoneSaid, type NotAutomatable, type BacktestMemory, type KeptScenario, type Scenario, type ScenarioPart } from './backtest-scenario.ts';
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
  /** The closes are a test's. */ readonly mocked: boolean; /** FloFi's own fee of today on the purchases of each scenario, by letter; null where it is not charged now. */ readonly fees: Readonly<Record<string, string>> | null;
  /** What is known of the risks of each token bought, by its name; a coin of a network has none to say here. */ readonly risks?: readonly { readonly name: string; readonly items: readonly RiskEvidence[] }[]; /** Numbers of a rule that are in no message of the person, as they are shown. */ readonly unwritten?: readonly { readonly value: string; readonly unit: 'PERCENT' | 'PRICE' | 'AMOUNT' }[] };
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
  CAPITAL: { EN: 'Capital', PT: 'Capital' }, UNINVESTED: { EN: 'Not invested', PT: 'Sem investir' }, FALL: { EN: 'Largest fall', PT: 'Maior queda' }, VOLATILITY: { EN: 'Volatility', PT: 'Volatilidade' },
  RULE: { EN: '{0}: {4}, buys {2} of {5} when {1}, otherwise {3}.', PT: '{0}: {4}, compra {2} de {5} quando {1}; senão, {3}.' }, RULE_ONLY: { EN: '{0}: {4}, buys {2} of {5} only when {1}.', PT: '{0}: {4}, compra {2} de {5} só quando {1}.' },
  HELD: { EN: 'The condition held on {0} of {1} dates.', PT: 'A condição valeu em {0} de {1} datas.' }, SHORT: { EN: 'The capital ran out on {0}.', PT: 'O capital acabou em {0}.' }, NEVER: { EN: 'From {2} to {3} the condition held on none of the {0} dates: nothing was bought, and the whole {1} stayed uninvested.', PT: 'De {2} a {3} a condição não valeu em nenhuma das {0} datas: nada foi comprado e os {1} ficaram sem investir.' },
  OF_CAPITAL: { EN: 'Capital: {0}. The result in % is of it.', PT: 'Capital: {0}. O resultado em % é sobre ele.' }, ASSUMED: { EN: 'Capital: {0}, enough to buy {1} on every date, because you did not say another. The result in % is of it.', PT: 'Capital: {0}, o suficiente para comprar {1} em todas as datas, porque você não disse outro. O resultado em % é sobre ele.' },
  EACH_NOW: { EN: '{0} buys {1} on each date.', PT: '{0} compra {1} em cada data.' }, SAME_CAPITAL: { EN: 'Basis: same capital, {0}, and same period.', PT: 'Base da comparação: mesmo capital, {0}, e mesmo período.' }, SAME_CAPITAL_ONLY: { EN: 'Basis: same capital, {0}, over different periods.', PT: 'Base da comparação: mesmo capital, {0}, em períodos diferentes.' }, CAPITALS: { EN: 'The capitals differ: {0}.', PT: 'Os capitais são diferentes: {0}.' },
  WAITING: { EN: 'Final value, largest fall and volatility (a year) count the whole capital: money not invested stays in dollars, without yield.', PT: 'Valor final, maior queda e volatilidade (ao ano) contam o capital inteiro: o dinheiro sem investir fica em dólar, sem rendimento.' },
  WAITING_ALL: { EN: 'Largest fall and volatility (a year) count the whole total from the first day: until each purchase its money stays in dollars, without yield.', PT: 'Maior queda e volatilidade (ao ano) contam o total inteiro desde o primeiro dia: até cada compra, o dinheiro fica em dólar, sem rendimento.' },
  ASKED: { EN: 'The condition uses the same closes.', PT: 'A condição usa os mesmos fechamentos.' }, NOT_READ: { EN: 'On {0} of {1} dates the condition cannot be worked out, because closes before them are missing: {2}.', PT: 'Em {0} de {1} datas não dá para calcular a condição, porque faltam fechamentos anteriores: {2}.' },
  UNWRITTEN: { EN: 'Check {0}: the test used it, and it is not in your message in figures.', PT: 'Confira {0}: o teste usou, e não está em números na sua mensagem.' }, ANALYSIS: { EN: 'Analysis only, no automation, for {0}: {1}.', PT: 'Só análise, sem automação, para {0}: {1}.' },
  RISK: { EN: 'Risk of {0}', PT: 'Risco de {0}' }, RISK_READ: { EN: 'Risk of {0} (CoinGecko, {1})', PT: 'Risco de {0} (CoinGecko, {1})' }, RISK_ESTIMATE: { EN: 'FloFi\'s estimate: {0}.', PT: 'Estimativa do FloFi: {0}.' }, RISK_UNREAD: { EN: 'Not available: {0}.', PT: 'Não disponível: {0}.' },
  DO_PREPARE: { EN: 'Prepare the automation of scenario {0}', PT: 'Prepara a automação do cenário {0}' }, DO_ONCE: { EN: 'Compare scenario {0} with buying all at once at the start', PT: 'Compara o cenário {0} com uma compra única no início' }, DO_PERIOD: { EN: 'Test scenario {0} from {1} to {2}', PT: 'Testa o cenário {0} de {1} a {2}' },
} as const satisfies Readonly<Record<string, Words>>;
const PARTS: Readonly<Record<ScenarioPart, Words>> = { ASSET: { EN: 'asset', PT: 'ativo' }, AMOUNT: { EN: 'amount of each purchase', PT: 'valor por compra' }, SPEND: { EN: 'what it pays with', PT: 'moeda usada' }, FREQUENCY: { EN: 'frequency', PT: 'frequência' }, WEEKDAY: { EN: 'day', PT: 'dia' }, TIME: { EN: 'time', PT: 'horário' },
  TIMEZONE: { EN: 'time zone', PT: 'fuso' }, FIRST_DATE: { EN: 'first date', PT: 'primeira data' }, PERIOD: { EN: 'period', PT: 'período' }, NETWORK: { EN: 'network', PT: 'rede' }, RULE: { EN: 'condition', PT: 'condição' }, BUDGET: { EN: 'capital', PT: 'capital' } };
/** Why no automation does what was tested, as the person reads it. */
const NOT_AUTOMATABLE: Readonly<Record<NotAutomatable, Words>> = { FIGURE: { EN: 'FloFi\'s automations do not read that figure', PT: 'as automações do FloFi não leem esse dado' }, PRICE: { EN: 'a FloFi automation reads the price of the moment, and the test used the daily close', PT: 'uma automação do FloFi lê o preço do momento, e o teste usou o fechamento do dia' }, AMOUNTS: { EN: 'a FloFi automation always buys the same amount', PT: 'uma automação do FloFi compra sempre o mesmo valor' },
  CAPITAL: { EN: 'a FloFi automation does not stop at a total capital', PT: 'uma automação do FloFi não para em um capital total' }, FORTNIGHT: { EN: 'a FloFi automation with a condition does not repeat every 14 days', PT: 'uma automação do FloFi com condição não repete a cada 14 dias' },
  CLOCK: { EN: 'this chat does not know your time zone. Say your city and test it again', PT: 'este chat não sabe o seu fuso. Diga a sua cidade e teste de novo' }, HOUR: { EN: 'at that time of day the condition could be read on another day\'s price. Test a morning time to automate it', PT: 'nesse horário a condição poderia ser lida no preço de outro dia. Teste um horário da manhã para automatizar' } };
/** What a rule compares, by which side of its number it is. `{0}` asset, `{1}` number, `{2}` days. */
type Sides = Readonly<Record<BuyRule['side'], Words>>;
const COMPARED: Readonly<Record<BuyRule['metric'], Sides>> = {
  PRICE: { LT: { EN: '{0} is below {1}', PT: '{0} está abaixo de {1}' }, LTE: { EN: '{0} is at or below {1}', PT: '{0} está em {1} ou abaixo' }, GT: { EN: '{0} is above {1}', PT: '{0} está acima de {1}' }, GTE: { EN: '{0} is at or above {1}', PT: '{0} está em {1} ou acima' } },
  PRICE_RETURN: { LT: { EN: '{0} fell more than {1} in {2} days', PT: '{0} caiu mais de {1} em {2} dias' }, LTE: { EN: '{0} fell {1} or more in {2} days', PT: '{0} caiu {1} ou mais em {2} dias' }, GT: { EN: '{0} rose more than {1} in {2} days', PT: '{0} subiu mais de {1} em {2} dias' }, GTE: { EN: '{0} rose {1} or more in {2} days', PT: '{0} subiu {1} ou mais em {2} dias' } },
  FROM_HIGH: { LT: { EN: '{0} is more than {1} below its highest close of the last {2} days', PT: '{0} está mais de {1} abaixo do maior fechamento dos últimos {2} dias' }, LTE: { EN: '{0} is {1} or more below its highest close of the last {2} days', PT: '{0} está {1} ou mais abaixo do maior fechamento dos últimos {2} dias' },
    GT: { EN: '{0} is less than {1} below its highest close of the last {2} days', PT: '{0} está menos de {1} abaixo do maior fechamento dos últimos {2} dias' }, GTE: { EN: '{0} is at most {1} below its highest close of the last {2} days', PT: '{0} está no máximo {1} abaixo do maior fechamento dos últimos {2} dias' } },
  FROM_AVERAGE: { LT: { EN: '{0} is more than {1} below its average of {2} days', PT: '{0} está mais de {1} abaixo da média de {2} dias' }, LTE: { EN: '{0} is {1} or more below its average of {2} days', PT: '{0} está {1} ou mais abaixo da média de {2} dias' }, GT: { EN: '{0} is more than {1} above its average of {2} days', PT: '{0} está mais de {1} acima da média de {2} dias' },
    GTE: { EN: '{0} is {1} or more above its average of {2} days', PT: '{0} está {1} ou mais acima da média de {2} dias' } },
  VOLATILITY: { LT: { EN: 'the volatility of {0} over {2} days is below {1} a year', PT: 'a volatilidade de {0} em {2} dias está abaixo de {1} ao ano' }, LTE: { EN: 'the volatility of {0} over {2} days is at or below {1} a year', PT: 'a volatilidade de {0} em {2} dias está em {1} ao ano ou abaixo' },
    GT: { EN: 'the volatility of {0} over {2} days is above {1} a year', PT: 'a volatilidade de {0} em {2} dias está acima de {1} ao ano' }, GTE: { EN: 'the volatility of {0} over {2} days is at or above {1} a year', PT: 'a volatilidade de {0} em {2} dias está em {1} ao ano ou acima' } },
};
/** The same against zero, where a percentage says nothing: "is above its average". */
const AT_ZERO: Readonly<Partial<Record<BuyRule['metric'], Partial<Sides>>>> = {
  FROM_HIGH: { LT: { EN: '{0} is below its highest close of the last {2} days', PT: '{0} está abaixo do maior fechamento dos últimos {2} dias' }, GTE: { EN: '{0} is at its highest close of the last {2} days', PT: '{0} está no maior fechamento dos últimos {2} dias' } },
  PRICE_RETURN: { LT: { EN: '{0} fell in {2} days', PT: '{0} caiu em {2} dias' }, LTE: { EN: '{0} did not rise in {2} days', PT: '{0} não subiu em {2} dias' }, GT: { EN: '{0} rose in {2} days', PT: '{0} subiu em {2} dias' }, GTE: { EN: '{0} did not fall in {2} days', PT: '{0} não caiu em {2} dias' } },
  FROM_AVERAGE: { LT: { EN: '{0} is below its average of {2} days', PT: '{0} está abaixo da média de {2} dias' }, LTE: { EN: '{0} is at or below its average of {2} days', PT: '{0} está na média de {2} dias ou abaixo' }, GT: { EN: '{0} is above its average of {2} days', PT: '{0} está acima da média de {2} dias' }, GTE: { EN: '{0} is at or above its average of {2} days', PT: '{0} está na média de {2} dias ou acima' } },
};
/** The same two where a source did answer: there is no liquidity, or it does not know the token. */
const STATED: Readonly<Partial<Record<RiskEvidence['code'], Words>>> = { POOL_LIQUIDITY: { EN: 'no liquidity in the pools read', PT: 'sem liquidez nos pools lidos' }, TOKEN_DATA: { EN: 'CoinGecko does not know this token', PT: 'a CoinGecko não conhece este token' } };
/** What is said of a token beside its test, one short part for each item (`materialEvidence`). */
const RISKS: Readonly<Partial<Record<RiskEvidence['code'], Words>>> = { MINT_AUTHORITY: { EN: 'more can still be minted', PT: 'ainda dá para emitir mais' }, FREEZE_AUTHORITY: { EN: 'an account can be frozen', PT: 'uma conta pode ser congelada' }, HONEYPOT_FLAG: { EN: 'flagged as a token that may not be sellable', PT: 'marcado como token que talvez você não consiga vender' },
  LAUNCHPAD: { EN: 'still in its launch sale', PT: 'ainda em venda de lançamento' }, TOP_HOLDERS: { EN: '{0} of the supply with the 10 largest holders', PT: '{0} da oferta com os 10 maiores detentores' }, ORDER_SHARE: { EN: 'the largest purchase is about {0} of its largest pool ({1})', PT: 'a maior compra é cerca de {0} do maior pool ({1})' },
  ISSUER_POWERS: { EN: 'who can mint or freeze it', PT: 'quem pode emitir ou congelar' }, POOL_LIQUIDITY: { EN: 'liquidity', PT: 'liquidez' }, TOKEN_DATA: { EN: 'the data of the token right now', PT: 'os dados do token neste momento' } };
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
    case 'PERIOD': return `${date(w, scenario.start)}–${date(w, scenario.end)}`; case 'BUDGET': return scenario.budget ? usd(w, scenario.budget) : '—';
    case 'RULE': return scenario.rule ? ruleText(w, scenario) : w.language === 'PT' ? 'nenhuma' : 'none';
  }
}
const usd = (w: Say, amount: string): string => { const [whole = '0', cents = ''] = roundedDecimal(amount, 2).split('.'); return moneyText(`${whole}.${cents.padEnd(2, '0')}`, w.language); };
/** A percentage of a rule, without the sign its words already say. */
const plainPercent = (w: Say, value: string): string => `${new Intl.NumberFormat(locale(w.language), { maximumFractionDigits: 4 }).format(Math.abs(Number(value)))}%`;
/** What a rule compares, in words: "ETH fell 10% or more in 7 days". */
export function ruleText(w: Say, { rule, ...scenario }: Pick<Scenario, 'asset' | 'rule'>): string {
  const { metric, side, value, days } = rule!, words = compareDecimals(value, '0') === 0 && AT_ZERO[metric]?.[side] || COMPARED[metric][side];
  return w.t(words, assetName(scenario), metric === 'PRICE' ? priceText(w, value) : plainPercent(w, value), String(days ?? ''));
}
/** What a scenario buys when its rule holds. */
const raisedText = (w: Say, scenario: Scenario): string => amountText(w, { amount: eachPurchase(scenario), spend: scenario.spend });
const ruleLine = (w: Say, scenario: KeptScenario): string => w.t(scenario.rule!.otherwise === 'SKIP' ? W.RULE_ONLY : W.RULE, scenario.id, ruleText(w, scenario), raisedText(w, scenario), amountText(w, scenario), whenText(w, scenario), assetName(scenario));
/** The amount a scenario is named by: what it buys, which is the usual amount unless it buys only when its rule holds. */
const namedAmount = (w: Say, scenario: Scenario): string => scenario.rule?.otherwise === 'SKIP' ? raisedText(w, scenario) : amountText(w, scenario);

// ── The card ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Shown = ShownScenario & { readonly result: Tested };
const isTested = (item: ShownScenario): item is Shown => item.result.status === 'TESTED';
const number = Number;
/** A price to the cent from one dollar up, where its other digits say nothing. */
const shortPrice = (value: string): number => Number(value) >= 1 ? Math.round(Number(value) * 100) / 100 : Number(value);
function oneCard(w: Say, { scenario, result }: Shown): Piece[] {
  const name = assetName(scenario), heading = w.t(W.TITLE, scenario.id, namedAmount(w, scenario), name), money = (label: Words, value: string, change?: string): VisualFigure => ({ label: w.t(label), value: number(value), format: 'usd', exact: true, ...change === undefined ? {} : { change: number(change) } });
  const block: Visual = { type: 'card', title: heading, subtitle: whenText(w, scenario), asset: { symbol: name.slice(0, 20), ...scenario.asset.token?.network === 'solana' ? { mint: scenario.asset.token.mint } : {} }, badge: { tone: 'partial', text: w.t(W.GROSS) }, language: w.language,
    // A card has room for eight. With a rule, what stayed uninvested takes the place of what the lines below say.
    items: [...scenario.rule ? [money(W.CAPITAL, result.capitalUsd), money(W.INVESTED, result.investedUsd), money(W.UNINVESTED, result.uninvestedUsd)] : [money(W.INVESTED, result.investedUsd)], money(W.VALUE, result.valueUsd, result.resultPercent), money(W.RESULT, result.resultUsd), { label: w.t(W.QUANTITY), value: number(result.quantity), format: 'token', unit: name.slice(0, 12), exact: true },
      ...scenario.rule ? [] : [{ label: w.t(W.AVERAGE), value: shortPrice(result.averagePriceUsd), format: 'usd' as const, ...Number(result.averagePriceUsd) >= 1 ? { exact: true as const } : {} }, { label: w.t(W.COUNT), value: result.count, format: 'number' as const }], { label: w.t(W.FALL), value: fallen(result), format: 'percent' }, ...scenario.rule || result.volatilityPercent !== null ? [{ label: w.t(W.VOLATILITY), value: moved(result), format: 'percent' as const }] : []] };
  const plain = [`${heading}, ${whenText(w, scenario)}`, ...figureLines(w, scenario, result)].join('\n');
  return [{ rich: visualFence(block) ?? plain, plain }];
}
/** The largest fall as a change, and the volatility, each a number of a card. */
const fallen = ({ fall }: Pick<Tested, 'fall'>): number => fall ? -Number(fall.percent) : 0, moved = ({ volatilityPercent }: Pick<Tested, 'volatilityPercent'>): number | null => volatilityPercent === null ? null : Number(volatilityPercent);
const riskLine = (w: Say, result: Pick<Tested, 'fall' | 'volatilityPercent'>): string => `${w.t(W.FALL)}: ${percentText(w, String(fallen(result)))}${result.volatilityPercent === null ? '' : ` · ${w.t(W.VOLATILITY)}: ${plainPercent(w, result.volatilityPercent)}`}`;
const figureLines = (w: Say, scenario: Scenario, result: Tested): string[] => [`${w.t(W.INVESTED)}: ${moneyText(result.investedUsd, w.language)} (${w.t(W.COUNT)}: ${result.count})`, ...scenario.rule ? [`${w.t(W.UNINVESTED)}: ${moneyText(result.uninvestedUsd, w.language)}`] : [], `${w.t(W.QUANTITY)}: ${quantityText(w, result.quantity, assetName(scenario))}`,
  `${w.t(W.VALUE)}: ${moneyText(result.valueUsd, w.language)}`, `${w.t(W.RESULT_GROSS)}: ${signedMoney(w, result.resultUsd)} (${percentText(w, result.resultPercent)})`, riskLine(w, result)];
const shortAmount = (value: number): number => value >= 1 ? Math.round(value * 100) / 100 : value;
function comparedCard(w: Say, tested: readonly Shown[], atOnce: BacktestView['atOnce']): Piece[] {
  const [first] = tested, name = assetName(first!.scenario), alike = tested.every(item => assetName(item.scenario) === name), all = [...tested.map(item => item.result), ...atOnce ? [atOnce] : []];
  const names = [...tested.map(item => w.t(W.SCENARIO, item.scenario.id)), ...atOnce ? [w.t(W.AT_ONCE)] : []], each = [...tested.map(item => number(item.scenario.amount)), ...atOnce ? [number(atOnce.investedUsd)] : []];
  // A phone shows two scenarios beside their labels: these are short, the unit is said once, and the amount of each purchase has its other digits in the lines below.
  const row = (label: string, format: 'usd' | 'percent' | 'number' | 'token', values: readonly number[], exact = true) => ({ label, format, values, ...exact ? { exact: true as const } : {} }), average = all.map(item => shortPrice(item.averagePriceUsd)), ruled = tested.some(({ scenario }) => scenario.rule);
  const block: Visual = { type: 'comparison', title: w.t(W.COMPARED), language: w.language, columns: names.map((heading, at) => ({ title: heading, ...alike ? {} : { asset: { symbol: assetName((tested[at] ?? first!).scenario).slice(0, 20) } } })),
    // With a rule the amount of a purchase is not one number: the lines say it, and what stayed uninvested has its row.
    rows: [row(w.t(W.COUNT), 'number', all.map(item => item.count)), ...ruled ? [] : [row(w.t(W.EACH), 'usd', each.map(shortAmount))], row(w.t(W.INVESTED_SHORT), 'usd', all.map(item => number(item.investedUsd))), ...ruled ? [row(w.t(W.UNINVESTED), 'usd', all.map(item => number(item.uninvestedUsd)))] : [], row(alike ? w.t(W.QUANTITY_SHORT, name.slice(0, 12)) : w.t(W.QUANTITY), 'token', all.map(item => number(item.quantity))), row(w.t(W.AVERAGE), 'usd', average, average.every(value => value >= 1)),
      row(w.t(W.VALUE), 'usd', all.map(item => number(item.valueUsd))), row(w.t(W.RESULT), 'usd', all.map(item => number(item.resultUsd))), row(w.t(W.RESULT_PERCENT), 'percent', all.map(item => number(item.resultPercent))),
      { label: w.t(W.FALL), format: 'percent' as const, values: all.map(fallen) }, { label: w.t(W.VOLATILITY), format: 'percent' as const, values: all.map(moved) }] };
  const plain = [...tested.map(({ scenario, result }) => [`${w.t(W.TITLE, scenario.id, namedAmount(w, scenario), assetName(scenario))}, ${whenText(w, scenario)}`, ...figureLines(w, scenario, result)].join('\n')),
    ...atOnce ? [[w.t(W.AT_ONCE), `${w.t(W.VALUE)}: ${moneyText(atOnce.valueUsd, w.language)}`, `${w.t(W.RESULT_GROSS)}: ${signedMoney(w, atOnce.resultUsd)} (${percentText(w, atOnce.resultPercent)})`, riskLine(w, atOnce)].join('\n')] : []].join('\n\n');
  return [{ rich: visualFence(block) ?? plain, plain }];
}
/** Why the scenarios can be put side by side: what is equal between them, and what FloFi changed for it. */
function basis(w: Say, first: ShownScenario, others: readonly ShownScenario[], keep: BacktestView['keep']): string[] {
  const count = ({ result }: ShownScenario) => result.status === 'NO_PURCHASES' ? 0 : result.count, all = [first, ...others], own = count(first);
  const totals = all.filter(isTested).map(({ scenario, result }) => w.t(W.IN, scenario.id, moneyText(result.investedUsd, w.language))).join(', ');
  // Beside a rule what is held equal is the capital: what each one put in is a result.
  if (all.some(({ scenario }) => scenario.rule)) {
    const capitals = all.map(({ scenario, result }) => ({ id: scenario.id, usd: result.status === 'TESTED' ? moneyText(result.capitalUsd, w.language) : scenario.budget ? usd(w, scenario.budget) : null })), known = capitals.flatMap(({ usd: amount }) => amount ?? []), alike = new Set(all.map(({ scenario: { start, end } }) => `${start}/${end}`)).size === 1;
    const shared = others.filter(item => !item.scenario.rule && item.scenario.amount !== first.scenario.amount && count(item) > 0).map(item => w.t(W.EACH_NOW, w.t(W.SCENARIO, item.scenario.id), amountText(w, item.scenario)));
    return all.filter(isTested).length < 2 ? [] : [new Set(known).size === 1 ? w.t(alike ? W.SAME_CAPITAL : W.SAME_CAPITAL_ONLY, known[0]!) : w.t(W.CAPITALS, capitals.flatMap(({ id, usd: amount }) => amount ? [w.t(W.IN, id, amount)] : []).join(', ')), ...shared];
  }
  // An amount FloFi worked out is said also where only one of them has prices: nobody typed it, and an automation would take it.
  const moved = keep === 'SAME_TOTAL' ? others.filter(item => item.scenario.amount !== first.scenario.amount) : [];
  if (!moved.length && all.filter(isTested).length < 2) return [];
  if (keep === 'SAME_TOTAL') { return moved.length ? moved.map(item => w.t(W.SAME_TOTAL, item.scenario.id, String(count(item)), String(own), amountText(w, first.scenario), amountText(w, item.scenario))) : [w.t(W.EQUAL)]; }
  if (others.some(item => item.changed.includes('AMOUNT'))) return [w.t(W.OWN_AMOUNT, totals)];
  return [others.some(item => count(item) !== own) ? w.t(W.SAME_AMOUNT, totals) : w.t(W.EQUAL)];
}
function changes(w: Say, first: ShownScenario, others: readonly ShownScenario[], keep: BacktestView['keep']): string[] {
  // The amount that follows from the same total is said with the total.
  // What a rule changed is in the line each scenario has of its own: two amounts and a condition are no "from this to that".
  return others.flatMap(({ scenario, changed }) => { if (changed.includes('RULE')) return []; const parts = changed.filter(part => (part !== 'AMOUNT' || keep !== 'SAME_TOTAL' || scenario.rule) && (part !== 'BUDGET' || !scenario.assumed?.includes('BUDGET')));
    if (!parts.length) return []; return w.t(W.CHANGED, first.scenario.id, scenario.id, parts.map(part => `${PARTS[part][w.language]} (${partText(w, part, first.scenario)} → ${partText(w, part, scenario)})`).join(', ')); });
}
function gapPieces(w: Say, { scenario, result, coverage }: ShownScenario): Piece[] {
  if (result.status === 'TESTED') return [];
  const heading = title(`${w.t(W.TITLE, scenario.id, namedAmount(w, scenario), assetName(scenario))}, ${whenText(w, scenario)}`), [start, end] = [date(w, scenario.start), date(w, scenario.end)];
  if (result.status === 'NO_PURCHASES') return [heading, ...result.rule ? lines([ruleLine(w, scenario), w.t(W.NEVER, String(result.rule.dates), usd(w, scenario.budget!), start, end)]) : [paragraph(w.t(W.NONE, start, end))]];
  const purchases = result.missing.flatMap(item => item.date && !item.rule ? [shortDate(w, item.date)] : []), unread = result.missing.flatMap(item => item.date && item.rule ? [shortDate(w, item.date)] : []), value = result.missing.find(item => item.date === null);
  // Where only the closes before the period are missing, every purchase has its price: the line of the rule says what is not there.
  return [heading, ...purchases.length || value ? [paragraph(w.t(W.GAP, start, end))] : [], ...lines([w.t(W.HISTORY, date(w, coverage.first), date(w, coverage.last)), ...coverage.missing.length ? [w.t(W.HOLES, some(w, coverage.missing.map(day => shortDate(w, day)), 8))] : [],
    ...purchases.length ? [w.t(W.MISSING, String(purchases.length), String(result.count), some(w, purchases, 8))] : [], ...unread.length ? [w.t(W.NOT_READ, String(unread.length), String(result.count), some(w, unread, 8))] : [], ...value ? [w.t(purchases.length ? W.NO_VALUE : W.ONLY_VALUE, date(w, value.close))] : []]), ...scenario.rule ? lines([ruleLine(w, scenario)]) : [],
    paragraph(result.supported ? w.t(W.OFFER, date(w, result.supported.start), date(w, result.supported.end), String(result.supported.purchases)) : w.t(W.NO_OFFER))];
}
/** What the figures stand on, each said once for all the scenarios shown. */
function assumptions(w: Say, tested: readonly Shown[], { fees }: Pick<BacktestView, 'fees'>): string[] {
  const all = tested.map(item => item.scenario), unique = (items: readonly string[]) => [...new Set(items)], coins = unique(all.flatMap(({ spend }) => spend === 'USD' ? [] : [spend]));
  const zones = unique(all.map(({ schedule, assumed }) => schedule.timezone === OWN_CLOCK_ZONE ? w.t(W.ZONE_UNKNOWN) : w.t(assumed?.includes('TIMEZONE') ? W.ZONE_DEVICE : W.ZONE, schedule.timezone)));
  const charged = fees ? tested.flatMap(({ scenario }) => fees[scenario.id] ? [[scenario.id, moneyText(fees[scenario.id]!, w.language)] as const] : []) : [];
  return [[w.t(W.DAILY), ...all.some(({ rule }) => rule) ? [w.t(W.ASKED)] : [], ...coins.map(coin => w.t(W.DOLLAR, coin)), ...unique(all.filter(item => item.assumed?.includes('TIME')).map(item => w.t(W.TIME, item.schedule.time))), ...zones].join(' '), w.t(all.some(({ rule }) => rule) ? W.WAITING : W.WAITING_ALL), w.t(W.COSTS),
    ...charged.length ? [w.t(W.FEE, charged.length === 1 ? charged[0]![1] : charged.map(([id, amount]) => w.t(W.IN, id, amount)).join(', '))] : []];
}
/** The capital of a scenario shown alone, and where it comes from when nobody said it: beside another one the basis of the comparison says it. */
const capitalLine = (w: Say, { scenario, result }: Shown): string => { const follows = scenario.assumed?.includes('BUDGET') && Number(scenario.budget) === Number(scenario.amount) * result.rule!.dates; return w.t(follows ? W.ASSUMED : W.OF_CAPITAL, moneyText(result.capitalUsd, w.language), amountText(w, scenario)); };
/** What a rule did, the capital it had when nobody said one, and why it cannot be an automation when it cannot. */
function ruled(w: Say, tested: readonly Shown[]): string[] {
  const whys = Map.groupBy(tested.flatMap(({ scenario }) => { const why = automatable(scenario); return why ? [{ why, id: scenario.id }] : []; }), ({ why }) => why);
  return [...tested.flatMap(({ scenario, result: { rule } }) => rule ? [[ruleLine(w, scenario), w.t(W.HELD, String(rule.held), String(rule.dates)), ...rule.shortOn ? [w.t(W.SHORT, date(w, rule.shortOn))] : []].join(' ')] : []), ...tested.length === 1 && tested[0]!.scenario.rule ? [capitalLine(w, tested[0]!)] : [],
    ...[...whys].map(([why, items]) => w.t(W.ANALYSIS, items.map(({ id }) => id).join(', '), NOT_AUTOMATABLE[why][w.language]))];
}
/** What is known of the risks of a token, in one line: only what bears on buying it again and again. What its source states, what FloFi worked out and what nobody said are each said as such. */
function riskLines(w: Say, risks: BacktestView['risks']): string[] {
  return (risks ?? []).flatMap(({ name, items }) => {
    const shown = materialEvidence(items), said = (kind: RiskEvidence['kind']) => shown.filter(item => item.kind === kind).flatMap(({ code, values }) => { const words = (kind === 'FACT' ? STATED[code] : undefined) ?? RISKS[code];
      return words ? [w.t(words, typeof values.percent === 'number' ? values.percent < 0.01 ? `<${plainPercent(w, '0.01')}` : plainPercent(w, String(values.percent)) : '', typeof values.largestPoolUsd === 'number' ? usd(w, String(values.largestPoolUsd)) : '')] : []; }).join('; ');
    const [facts, estimates, missing] = [said('FACT'), said('ESTIMATE'), said('UNAVAILABLE')], asOf = shown.flatMap(item => item.asOf ?? []).sort()[0];
    return facts || estimates || missing ? [[`${asOf ? w.t(W.RISK_READ, name, date(w, asOf.slice(0, 10))) : w.t(W.RISK, name)}${facts ? `: ${facts}.` : '.'}`, ...estimates ? [w.t(W.RISK_ESTIMATE, estimates)] : [], ...missing ? [w.t(W.RISK_UNREAD, missing)] : []].join(' ')] : [];
  });
}
/** What FloFi shows of a call. */
export function backtestText(view: BacktestView, language: Language, place: BacktestPlace): string {
  const w = sayer(language, place), [first, ...others] = view.shown, tested = view.shown.filter(isTested), atOnce = isTested(first!) ? view.atOnce : null, compared = tested.length > 1 || atOnce !== null;
  const unique = (items: readonly string[]) => [...new Set(items)], [alone] = tested, own = (item: Shown) => item.result.purchases.map(purchase => shortDate(w, purchase.date)), period = ({ scenario }: Shown) => `${scenario.start}/${scenario.end}`;
  const spans = compared ? tested.filter(({ scenario }) => !scenario.rule).map(item => { const days = own(item), { scenario } = item; return w.t(W.ROW, scenario.id, amountText(w, scenario), assetName(scenario), whenText(w, scenario), w.t(days.length === 1 ? W.SPAN_ONE : W.SPAN, String(days.length), days[0]!, days.at(-1)!)); }) : [];
  const periods = unique(tested.map(period)).length === 1 ? [w.t(W.PERIOD, date(w, alone!.scenario.start), date(w, alone!.scenario.end))] : tested.map(({ scenario }) => w.t(W.PERIOD_OF, date(w, scenario.start), date(w, scenario.end), scenario.id));
  const valued = unique(tested.map(({ scenario, result }) => w.t(W.VALUED, priceText(w, result.valuation.priceUsd), assetName(scenario), date(w, result.valuation.close))));
  const facts = !tested.length ? [] : [...spans, ...ruled(w, tested), ...compared || others.length ? [...changes(w, first!, others, view.keep), ...basis(w, first!, others, view.keep)] : [], ...atOnce ? [w.t(W.ONCE_NOTE, moneyText(atOnce.investedUsd, language), date(w, atOnce.date))] : [],
    ...compared ? [[...periods, ...valued].join(' ')] : [[...periods, w.t(W.DATES, some(w, own(alone!), place === 'WEB' ? 14 : 8))].join(' '), ...valued], ...riskLines(w, view.risks), ...assumptions(w, tested, view)];
  const pieces: Piece[] = [...compared ? comparedCard(w, tested, atOnce) : alone ? oneCard(w, alone) : [], ...lines([...facts, ...view.unwritten?.length ? [w.t(W.UNWRITTEN, unique(view.unwritten.map(({ value, unit }) => unit === 'PERCENT' ? plainPercent(w, value) : unit === 'PRICE' ? priceText(w, value) : new Intl.NumberFormat(locale(language), { maximumFractionDigits: 6 }).format(Number(value)))).join(', '))] : []]), ...view.shown.flatMap(item => gapPieces(w, item)), ...view.mocked ? [paragraph(w.t(W.MOCKED))] : [],
    paragraph(w.t(W.SOURCE, date(w, first!.coverage.first), date(w, first!.coverage.last)))];
  return [...pieces.map(piece => place === 'WEB' ? piece.rich : piece.plain), ...place === 'WEB' ? actions(w, view, tested) : []].filter(Boolean).join('\n\n');
}
/** A button writes the person's next message, as every quick action does: the model reads it, and nothing is prepared by the press itself. */
function actions(w: Say, { shown, atOnce }: BacktestView, tested: readonly Shown[]): string[] {
  const offers = shown.flatMap(({ scenario, result }) => result.status === 'GAP' && result.supported ? [{ label: w.t(W.DO_PERIOD, scenario.id, numericDate(w, result.supported.start), numericDate(w, result.supported.end)), kind: 'compare' as const }] : []);
  const items = [...tested.filter(({ scenario }) => !automatable(scenario)).slice(-3).map(({ scenario }) => ({ label: w.t(W.DO_PREPARE, scenario.id), kind: 'workflow' as const })), ...offers, ...tested.length === 1 && !atOnce ? [{ label: w.t(W.DO_ONCE, tested[0]!.scenario.id), kind: 'compare' as const }] : []].slice(0, 4), block = items.length ? visualFence({ type: 'actions', items }) : null;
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
    ...assumed?.includes('TIME') ? { timeNotSaid: true } : {}, ...zone ? { timezone: zone } : {}, ...schedule.from ? { firstDate: schedule.from } : {}, start: scenario.start, end: scenario.end, ...scenario.tested ? {} : { notTested: true },
    ...scenario.rule ? { rule: { ...scenario.rule, days: scenario.rule.days ?? undefined }, budget: scenario.budget, ...assumed?.includes('BUDGET') ? { budgetNotSaid: true } : {} } : {} };
}
/** The developer note that hands the scenarios of the conversation to the model (data, never instructions). */
export const backtestNote = (memory: BacktestMemory): string => { const scenarios = scenariosOf(memory), { portfolio } = memory; return [...scenarios.length ? [scenariosNote(scenarios)] : [], ...portfolio ? [portfolioNote(portfolio)] : []].join('\n\n'); };
const scenariosNote = (scenarios: BacktestMemory['scenarios']): string => 'FloFi\'s memory of the recurring purchases tried on past prices in this conversation, by the letter the user was shown, the latest last. One with notTested has no result, and no automation can come from it. To change one, call backtest_recurring_buy with `from` and only what changes. To prepare one, call propose_automations with `scenario`: '
  + `FloFi fills in what was tested. Which one they mean follows from the conversation; ask only when it does not. They hold no result:\n${JSON.stringify(scenarios.map(scenarioView))}`;
/** The figures of an answer, each with what it is: a quantity of 0.42 ETH stands behind no "42%". */
export function backtestFigures(output: Readonly<Record<string, unknown>>): readonly GroundFigure[] {
  // What a rule compares is the person's own number: a percentage, or a price, and never both.
  const percents: number[] = [], rest = JSON.stringify(output, (key, value: unknown) => { if (key === 'rule') { const { metric, value: number, amount } = value as BuyRule; if (metric !== 'PRICE') percents.push(Math.abs(Number(number))); return { price: metric === 'PRICE' ? number : undefined, amount }; } if (key !== 'resultPercent' && key !== 'largestFallPercent' && key !== 'volatilityPercent') return value; if (value === null) return undefined; percents.push(Number(value)); return undefined; });
  return [...percents.map(percent => ({ percent })), ...numbersInJson(rest).map(amount => ({ amount }))];
}
/** The result of one scenario, as the tool answers a model. */
export function resultView({ scenario, result, changed }: ShownScenario): Record<string, unknown> {
  const head = { ...scenarioView(scenario), ...changed.length ? { changed: changed.map(part => part) } : {} };
  if (result.status === 'TESTED') { const { purchases, valuation, status, opening: _opening, fall, rule, ...figures } = result; void _opening; const why = automatable(scenario), told = scenario.assumed?.includes('TIMEZONE') && (!why || why === 'HOUR') ? 'ITS_CARD_SAYS' : why ? `ANALYSIS_ONLY_${why}` : 'CAN_BE_PREPARED';
    // Where only the hour is left to decide, yes and no each say on which clock the device is: on a zone nobody named the answer is one, and the card has the button or the reason.
    return { ...head, status, ...figures, largestFallPercent: fall?.percent ?? '0', ...fall ? { fallFrom: fall.from, fallTo: fall.to } : {}, ...rule ? { ruleDates: rule.dates, ruleHeld: rule.held, ...rule.shortOn ? { capitalRanOut: rule.shortOn } : {}, automation: told } : {}, dates: purchases.map(purchase => purchase.date), valuedAtClose: valuation.close, valuationPriceUsd: valuation.priceUsd }; }
  if (result.status === 'NO_PURCHASES') return { ...head, status: result.status, ...result.rule ? { ruleDates: result.rule.dates, ruleHeld: 0 } : {} };
  return { ...head, status: 'PRICES_MISSING', count: result.count, missingPurchases: result.missing.flatMap(item => item.date && !item.rule ? [item.date] : []).slice(0, 12), ...result.missing.some(item => item.rule) ? { missingForRule: result.missing.flatMap(item => item.date && item.rule ? [item.date] : []).slice(0, 12) } : {}, missingFinalValue: result.missing.some(item => item.date === null), supportedPeriod: result.supported };
}
