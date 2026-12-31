// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P06, P07): what FloFi shows of an allocation, in the web chat (its blocks and Markdown) and in Telegram (plain lines), and what a model reads of it.
 *
 *   on past prices    a portfolio nobody held, and called hypothetical: public prices and the person's own percentages, so the model reads the result too and writes none of it
 *   against a wallet  the person's own money: FloFi writes it for them, and a model only ever reads that it was shown (`ALLOCATION_RECALL`)
 *
 * Figures and short labels. A sentence is for what the person has to know to decide: what cannot be swapped, what was not read, what a purchase of bitcoin buys on a network. Pure: no read, clock, wallet or model.
 */
import type { TargetAllocation } from '../automations/allocation.ts';
import { formatAssetAmount } from '@defi-workflow-engine/action-registry';
import type { Language } from '../i18n/language.ts';
import type { MeasuredAllocation } from './portfolio-allocation.ts';
import { roundedDecimal } from './backtest.ts';
import { formatScaled } from '../automations/decimal.ts';
import { numbersInJson, visualFence, type GroundFigure, type Visual } from './copilot-visuals.ts';
import type { PortfolioBacktest, PortfolioCoverage, PortfolioTested } from './portfolio-backtest.ts';
import { lines, paragraph, table, title, type Piece } from './portfolio-chat.ts';
import { centsText } from './portfolio-intelligence.ts';
import { REBALANCE_DUST_CENTS, type RebalancePlan, type UnresolvedReason } from './portfolio-rebalance.ts';
import type { RebalanceCrossings } from './rebalance-crossing';
import { moneyText, networkName } from './portfolio-snapshot-text.ts';
import { allocationView, targetSymbol, type KeptAllocation, type PortfolioMemory, type PortfolioTest } from './portfolio-target.ts';
import { shortAddress } from './wallet-portfolio.ts';

export type StrategyPlace = 'WEB' | 'TELEGRAM';
export type PortfolioColumn = { readonly allocation: KeptAllocation; readonly result: PortfolioBacktest };
export type PortfolioTestView = { readonly columns: readonly PortfolioColumn[]; readonly test: PortfolioTest; readonly coverage: PortfolioCoverage | null; /** The closes are a test's. */ readonly mocked: boolean };

type Words = Readonly<Record<Language, string>>;
const W = {
  ALLOCATION: { EN: 'Allocation {0}', PT: 'Alocação {0}' }, IS: { EN: 'Allocation {0}: {1}.', PT: 'Alocação {0}: {1}.' }, HOLD: { EN: 'held', PT: 'mantida' }, MONTHLY: { EN: 'monthly', PT: 'mensal' }, COLUMN: { EN: '{0}, {1}', PT: '{0}, {1}' },
  TITLE: { EN: 'Hypothetical portfolio, before costs', PT: 'Carteira hipotética, bruta de custos' }, HYPOTHETICAL: { EN: 'Hypothetical', PT: 'Hipotético' }, FINAL: { EN: 'Final value', PT: 'Valor final' }, RESULT: { EN: 'Result', PT: 'Resultado' }, RETURN: { EN: 'Return', PT: 'Retorno' },
  DRAWDOWN: { EN: 'Largest fall', PT: 'Maior queda' }, VOLATILITY: { EN: 'Volatility, yearly', PT: 'Volatilidade anual' }, DRIFT: { EN: 'Drift at the end, points', PT: 'Desvio no fim, pontos' }, DRIFT_MOST: { EN: 'Largest drift, points', PT: 'Maior desvio, pontos' }, REBALANCES: { EN: 'Rebalances', PT: 'Rebalanceamentos' },
  PERIOD: { EN: '{0} to {1}, starting with {2}.', PT: '{0} a {1}, começando com {2}.' }, PERIOD_BASE: { EN: '{0} to {1}. Starts with {2} because you named no amount.', PT: '{0} a {1}. Começa com {2} porque você não disse um valor.' },
  TRADED: { EN: 'Rebalanced on {0}: {1} traded.', PT: 'Rebalanceada em {0}: {1} negociados.' }, TRADED_OF: { EN: 'Allocation {2} rebalanced on {0}: {1} traded.', PT: 'Alocação {2} rebalanceada em {0}: {1} negociados.' }, NEVER: { EN: 'No monthly rebalance falls in this period.', PT: 'Nenhum rebalanceamento mensal cai neste período.' },
  PRICES: { EN: 'One price a day (close at 00:00 UTC). Fees, gas and slippage of those days are not known and are not in it.', PT: 'Um preço por dia (fechamento às 00:00 UTC). Taxas, gas e slippage daqueles dias não são conhecidos e não estão na conta.' },
  HOLES: { EN: '{0} days without a price for every asset were left out of the fall and the volatility.', PT: '{0} dias sem preço de todos os ativos ficaram fora da queda e da volatilidade.' },
  GAP: { EN: 'There are not enough prices for {0} from {1} to {2}.', PT: 'Não há preços suficientes para {0} de {1} a {2}.' }, MISSING: { EN: 'Without a price: {0}.', PT: 'Sem preço: {0}.' }, OFFER: { EN: 'It can be tested from {0} to {1}.', PT: 'Dá para testar de {0} a {1}.' }, NO_OFFER: { EN: 'No part of this period can be tested.', PT: 'Nenhuma parte deste período pode ser testada.' },
  SOURCE: { EN: 'Source: CoinGecko, {0} to {1}.', PT: 'Fonte: CoinGecko, {0} a {1}.' }, MOCKED: { EN: 'Test prices, not the market.', PT: 'Preços de teste, não do mercado.' },
  DO_MONTHLY: { EN: 'Compare with monthly rebalancing', PT: 'Comparar com rebalanceamento mensal' }, DO_COMPARE: { EN: 'Compare my portfolio with allocation {0}', PT: 'Comparar minha carteira com a alocação {0}' }, DO_PERIOD: { EN: 'Test from {0} to {1}', PT: 'Testar de {0} a {1}' },
  DO_PREPARE: { EN: 'Prepare the adjustments to allocation {0}', PT: 'Preparar os ajustes para a alocação {0}' }, DO_MONITOR: { EN: 'Monitor allocation {0} every month', PT: 'Monitorar a alocação {0} todo mês' }, DO_TEST: { EN: 'Test allocation {0} over the last 90 days', PT: 'Testar a alocação {0} nos últimos 90 dias' },
  YOURS: { EN: 'Your portfolio and allocation {0}', PT: 'Sua carteira e a alocação {0}' }, ASSET: { EN: 'Asset', PT: 'Ativo' }, NOW: { EN: 'Now', PT: 'Agora' }, TARGET: { EN: 'Target', PT: 'Alvo' }, AWAY: { EN: 'Difference', PT: 'Diferença' }, POINTS: { EN: 'points', PT: 'pontos' }, OTHERS: { EN: 'Other assets', PT: 'Outros ativos' },
  TOTAL: { EN: 'Available in your wallets: {0}', PT: 'Disponível nas suas carteiras: {0}' }, TOTAL_ONLY: { EN: 'In these assets: {0}', PT: 'Nestes ativos: {0}' }, PARTIAL: { EN: 'partial', PT: 'parcial' }, NETWORKS: { EN: 'By network: {0}', PT: 'Por rede: {0}' }, STABLE: { EN: 'In dollar stablecoins: {0}', PT: 'Em stablecoins de dólar: {0}' },
  APART: { EN: 'Not counted: {0}', PT: 'Fora da conta: {0}' }, IN_PROTOCOLS: { EN: '{0} in protocols', PT: '{0} em protocolos' }, DEBT: { EN: '{0} of debt', PT: '{0} de dívida' }, FROZEN: { EN: '{0} frozen by the issuer', PT: '{0} congelados pelo emissor' },
  UNPRICED: { EN: '{0} tokens without a price', PT: '{0} tokens sem preço' }, UNPRICED_ONE: { EN: '1 token without a price', PT: '1 token sem preço' }, UNREAD: { EN: 'No reading now: {0}', PT: 'Sem leitura agora: {0}' },
  NO_PLAN: { EN: 'The adjustments need the whole portfolio. Ask again in a moment.', PT: 'Os ajustes precisam da carteira completa. Peça de novo em instantes.' },
  EMPTY: { EN: 'No available balance with a price was found, so there is nothing to compare with allocation {0}.', PT: 'Nenhum saldo disponível com preço foi encontrado, então não há o que comparar com a alocação {0}.' },
  ADJUST: { EN: 'Adjustments, before costs', PT: 'Ajustes, antes dos custos' }, ADJUST_TO: { EN: 'Adjustments to allocation {0}, before costs', PT: 'Ajustes para a alocação {0}, antes dos custos' }, BALANCED: { EN: 'It is at the target already.', PT: 'Já está no alvo.' }, SWAP: { EN: '{0}: {1} into {2}, about {3}', PT: '{0}: {1} em {2}, cerca de {3}' }, SWAP_WALLET: { EN: '{0} ({4}): {1} into {2}, about {3}', PT: '{0} ({4}): {1} em {2}, cerca de {3}' },
  LEFT: { EN: 'Not solved by swaps: {0}. {1}', PT: 'Não se resolve com swaps: {0}. {1}' }, AFTER: { EN: 'Largest difference after them: {0} points', PT: 'Maior diferença depois deles: {0} pontos' },
  ACROSS: { EN: 'Between networks, if you allow it: {0} on {1} to {2} on {3}, about {4}', PT: 'Entre redes, se você permitir: {0} da {1} para {2} na {3}, cerca de {4}' }, ACROSS_AFTER: { EN: 'Largest difference with these bridges too: {0} points. Each is quoted, reviewed and signed by itself.', PT: 'Maior diferença também com essas pontes: {0} pontos. Cada uma é cotada, revisada e assinada separadamente.' },
  ACROSS_LEFT: { EN: 'Still pending after them: {0}', PT: 'Ainda pendente depois delas: {0}' },
} as const satisfies Readonly<Record<string, Words>>;
const REASONS: Readonly<Record<UnresolvedReason, Words>> = {
  OTHER_NETWORK: { EN: 'What is left over is on another network, and FloFi does not bridge to rebalance.', PT: 'O que sobra está em outra rede, e o FloFi não faz ponte para rebalancear.' },
  NO_SWAP: { EN: 'Some of these assets are not swapped by a rebalance.', PT: 'Parte destes ativos não entra nos swaps de um rebalanceamento.' },
  KEPT_FOR_FEES: { EN: 'Part stays to pay network fees.', PT: 'Uma parte fica para pagar taxas de rede.' },
  TOO_SMALL: { EN: 'Amounts under $1 are left as they are.', PT: 'Valores abaixo de US$ 1 ficam como estão.' },
  TOO_MANY: { EN: 'One workflow holds 8 swaps: prepare again after it.', PT: 'Um workflow tem até 8 swaps: prepare de novo depois dele.' },
};
/** The same surplus where its owner can allow a bridge. */
const ELSEWHERE: Words = { EN: 'What is left over is on another network.', PT: 'O que sobra está em outra rede.' };
/** The whole of what a model may read of an answer about the person's own allocation. */
export const ALLOCATION_RECALL = Object.freeze({
  SHOWN: (id: number) => `Flofi showed the user how their own portfolio compares with allocation ${id}, with the adjustments it would take. The figures are private and are not repeated here.`,
  PREPARE: (id: number) => `Flofi showed the user the swaps that bring their own portfolio to allocation ${id}, with a button for each network. Nothing was prepared, signed or sent yet. The figures are private and are not repeated here.`,
  NOTHING: (id: number) => `Flofi told the user that no swap it can make brings their portfolio closer to allocation ${id}, and why. The reasons are private and are not repeated here.`,
  PARTIAL: (id: number) => `Flofi could not read the user's whole portfolio now, so it worked out no adjustment to allocation ${id}, and told them to ask again in a moment. What was missing is private and is not repeated here.`,
  MONITOR: (id: number) => `Flofi showed the user a card to watch their portfolio against allocation ${id}. It was not created yet: only its button creates it.`,
} as const);

type Say = (words: Words, ...values: readonly string[]) => string;
const sayer = (language: Language): Say => (words, ...values) => words[language].replace(/\{(\d)\}/g, (_, at: string) => values[Number(at)] ?? '');
const locale = (language: Language) => language === 'PT' ? 'pt-BR' : 'en-US';
/** At most two decimals, rounded once. A value that rounds to nothing is "0", without a sign. */
const decimalText = (value: string, language: Language): string => new Intl.NumberFormat(locale(language), { maximumFractionDigits: 2 }).format(Number(roundedDecimal(value, 2)) || 0);
const percentText = (value: string, language: Language): string => `${decimalText(value, language)}%`;
const signed = (value: string, language: Language): string => { const text = decimalText(value.replace(/^-/, ''), language); return text === '0' ? '0' : `${value.startsWith('-') ? '−' : '+'}${text}`; };
const date = (day: string, language: Language): string => new Intl.DateTimeFormat(language === 'PT' ? 'pt-BR' : 'en-GB', { timeZone: 'UTC', day: '2-digit', month: language === 'PT' ? '2-digit' : 'short', year: 'numeric' }).format(Date.parse(`${day}T00:00:00Z`));
const shortDate = (day: string, language: Language): string => new Intl.DateTimeFormat(language === 'PT' ? 'pt-BR' : 'en-GB', { timeZone: 'UTC', day: '2-digit', month: language === 'PT' ? '2-digit' : 'short' }).format(Date.parse(`${day}T00:00:00Z`));
/** The name of an asset. A provider's words that are not the shape of a symbol are not repeated: the address says it. */
const symbolText = (symbol: string): string => /^\$?[A-Za-z0-9₮.+]{1,12}$/.test(symbol) ? symbol : shortAddress(symbol);
/** "50% BTC, 30% ETH, 20% SOL". */
export const allocationText = (target: TargetAllocation, language: Language): string => target.map(item => `${percentText(formatScaled(BigInt(item.bps), 2), language)} ${symbolText(targetSymbol(item))}`).join(', ');
const placed = (pieces: readonly Piece[], place: StrategyPlace, buttons: Visual | null): string => [...pieces.map(piece => place === 'WEB' ? piece.rich : piece.plain), ...place === 'WEB' && buttons ? [visualFence(buttons) ?? ''] : []].filter(Boolean).join('\n\n');
type Action = { readonly label: string; readonly kind: 'compare' | 'workflow' };
const actionsOf = (items: readonly Action[]): Visual | null => items.length ? { type: 'actions', items: items.slice(0, 4) } : null;

// ── On past prices ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Column = PortfolioColumn & { readonly result: PortfolioTested };
const isTested = (column: PortfolioColumn): column is Column => column.result.status === 'TESTED';
const number = (value: string | null): number | null => value === null ? null : Number(value);
function resultPieces(columns: readonly Column[], language: Language, t: Say): Piece[] {
  const same = new Set(columns.map(({ result }) => result.mode)).size === 1, name = ({ allocation, result }: Column) => { const own = t(W.ALLOCATION, String(allocation.id)); return same ? own : t(W.COLUMN, own, t(W[result.mode])); };
  // A column of a phone holds one word: what tells it from the others, and the line under the table says what each allocation is.
  const single = new Set(columns.map(({ allocation }) => allocation.id)).size === 1, head = (column: Column) => { const mode = t(W[column.result.mode]); return same ? name(column) : single ? mode.charAt(0).toUpperCase() + mode.slice(1) : t(W.COLUMN, String(column.allocation.id), mode); };
  const falls = (result: PortfolioTested) => result.drawdown ? -Number(result.drawdown.percent) : 0, monthly = columns.some(({ result }) => result.mode === 'MONTHLY'), [only] = columns;
  const plain = columns.map(column => { const { result } = column; return [`${name(column)}: ${allocationText(column.allocation.target, language)}`, `${t(W.FINAL)}: ${moneyText(result.finalUsd, language)} (${signed(result.resultPercent, language)}%)`, `${t(W.DRAWDOWN)}: ${percentText(String(falls(result)), language).replace('-', '−')}`,
    ...result.volatilityPercent === null ? [] : [`${t(W.VOLATILITY)}: ${percentText(result.volatilityPercent, language)}`], `${t(W.DRIFT)}: ${decimalText(result.drift.final, language)}`].join('\n'); }).join('\n\n');
  const block: Visual = columns.length === 1 ? { type: 'card', title: name(only!), subtitle: allocationText(only!.allocation.target, language).slice(0, 80), badge: { tone: 'partial', text: t(W.HYPOTHETICAL) }, language, items: [
    { label: t(W.FINAL), value: Number(only!.result.finalUsd), format: 'usd', exact: true, change: Number(only!.result.resultPercent) }, { label: t(W.RESULT), value: Number(only!.result.resultUsd), format: 'usd', exact: true }, { label: t(W.DRAWDOWN), value: falls(only!.result), format: 'percent' },
    { label: t(W.VOLATILITY), value: number(only!.result.volatilityPercent), format: 'percent' }, { label: t(W.DRIFT), value: Number(only!.result.drift.final), format: 'number', exact: true }, { label: t(W.DRIFT_MOST), value: Number(only!.result.drift.largest), format: 'number', exact: true }, ...monthly ? [{ label: t(W.REBALANCES), value: only!.result.rebalances.length, format: 'number' as const }] : []] }
    : { type: 'comparison', title: t(W.TITLE), language, columns: columns.map(column => ({ title: head(column) })), rows: [{ label: t(W.FINAL), format: 'usd', exact: true, values: columns.map(({ result }) => Number(result.finalUsd)) }, { label: t(W.RESULT), format: 'usd', exact: true, values: columns.map(({ result }) => Number(result.resultUsd)) },
      { label: t(W.RETURN), format: 'percent', values: columns.map(({ result }) => Number(result.resultPercent)) }, { label: t(W.DRAWDOWN), format: 'percent', values: columns.map(({ result }) => falls(result)) }, { label: t(W.VOLATILITY), format: 'percent', values: columns.map(({ result }) => number(result.volatilityPercent)) },
      { label: t(W.DRIFT), format: 'number', exact: true, values: columns.map(({ result }) => Number(result.drift.final)) }, ...monthly ? [{ label: t(W.REBALANCES), format: 'number' as const, values: columns.map(({ result }) => result.rebalances.length) }] : []] };
  return [{ rich: visualFence(block) ?? plain, plain: `${t(W.TITLE)}\n${plain}` }];
}
function gapPieces({ allocation, result }: PortfolioColumn, { start, end }: PortfolioTest, language: Language, t: Say): Piece[] {
  if (result.status === 'TESTED') return [];
  const missing = [...new Set(result.missing.map(({ asset, close }) => `${symbolText(asset)} ${shortDate(close, language)}`))], more = missing.length - 6;
  return [paragraph(t(W.GAP, t(W.ALLOCATION, String(allocation.id)), date(start, language), date(end, language))), ...missing.length ? lines([t(W.MISSING, `${missing.slice(0, 6).join(', ')}${more > 0 ? ` +${more}` : ''}`)]) : [],
    paragraph(result.supported ? t(W.OFFER, date(result.supported.start, language), date(result.supported.end, language)) : t(W.NO_OFFER))];
}
/** What FloFi shows of a test of allocations. */
export function portfolioTestText({ columns, test, coverage, mocked }: PortfolioTestView, language: Language, place: StrategyPlace): string {
  const t = sayer(language), tested = columns.filter(isTested), unique = <T,>(items: readonly T[]) => [...new Set(items)], own = [...new Map(columns.map(({ allocation }) => [allocation.id, allocation])).values()], capital = moneyText(Number(test.capital).toFixed(2), language);
  // A month asks for its rebalance once, whatever allocation it is of; what each traded is its own.
  const monthly = tested.filter(({ result }) => result.mode === 'MONTHLY'), several = new Set(monthly.map(({ allocation }) => allocation.id)).size > 1, holes = Math.max(0, ...tested.map(({ result }) => result.daysWithoutClose));
  const facts = !tested.length ? [] : [...tested.length > 1 || place === 'TELEGRAM' ? place === 'WEB' ? own.map(({ id, target }) => t(W.IS, String(id), allocationText(target, language))) : [] : [], t(test.assumed?.includes('CAPITAL') ? W.PERIOD_BASE : W.PERIOD, date(test.start, language), date(test.end, language), capital),
    ...monthly.map(({ allocation, result }) => result.rebalances.length ? t(several ? W.TRADED_OF : W.TRADED, result.rebalances.map(day => shortDate(day, language)).join(', '), moneyText(result.tradedUsd, language), String(allocation.id)) : t(W.NEVER)), ...holes ? [t(W.HOLES, String(holes))] : [], t(W.PRICES)];
  const gaps = columns.filter((column, i) => !isTested(column) && columns.findIndex(other => other.allocation.id === column.allocation.id && !isTested(other)) === i);
  const supported = gaps.flatMap(({ result }) => result.status === 'GAP' && result.supported ? [result.supported] : [])[0], [first] = tested;
  const buttons: Action[] = [...supported ? [{ label: t(W.DO_PERIOD, date(supported.start, language), date(supported.end, language)), kind: 'compare' as const }] : [], ...first && !tested.some(({ result }) => result.mode === 'MONTHLY') ? [{ label: t(W.DO_MONTHLY), kind: 'compare' as const }] : [],
    ...unique(tested.map(({ allocation }) => allocation.id)).slice(0, 2).map(id => ({ label: t(W.DO_COMPARE, String(id)), kind: 'compare' as const }))];
  const pieces = [...tested.length ? resultPieces(tested, language, t) : [], ...lines(unique(facts)), ...gaps.flatMap(column => gapPieces(column, test, language, t)), ...mocked ? [paragraph(t(W.MOCKED))] : [], ...coverage ? [paragraph(t(W.SOURCE, date(coverage.first, language), date(coverage.last, language)))] : []];
  return placed(pieces, place, actionsOf(buttons));
}
/** One column, as the tool answers a model. */
export function columnView({ allocation, result }: PortfolioColumn): Record<string, unknown> {
  const head = { ...allocationView(allocation), rebalance: result.mode };
  if (result.status === 'GAP') return { ...head, status: 'PRICES_MISSING', missing: result.missing.slice(0, 12), supportedPeriod: result.supported };
  const { status, mode: _mode, drawdown, drift, shares, ...figures } = result; void _mode;
  return { ...head, status, ...figures, largestFallPercent: drawdown?.percent ?? '0', ...drawdown ? { fallFrom: drawdown.from, fallTo: drawdown.to } : {}, driftPoints: drift.final, largestDriftPoints: drift.largest, finalShares: shares };
}
const PERCENT_KEYS: ReadonlySet<string> = new Set(['percent', 'resultPercent', 'volatilityPercent', 'largestFallPercent', 'driftPoints', 'largestDriftPoints']);
/** The figures of an answer, each with what it is: a share of 40% stands behind no "$40". */
export function portfolioFigures(output: Readonly<Record<string, unknown>>): readonly GroundFigure[] {
  const percents: number[] = [], rest = JSON.stringify(output, (key, value: unknown) => { if (!PERCENT_KEYS.has(key)) return value; if (typeof value === 'string') percents.push(Number(value)); return undefined; });
  return [...percents.flatMap(percent => [{ percent }, { percent: -percent }]), ...numbersInJson(rest).map(amount => ({ amount }))];
}
/** What the transcript keeps of a card of allocations. */
export const portfolioRecall = ({ shown }: Pick<PortfolioMemory, 'shown'>): string => `Flofi showed how ${shown.length > 1 ? `allocations ${shown.join(', ')}` : `allocation ${shown[0] ?? ''}`} would have done on past prices. The figures are not repeated here: run it again for them.`;
/** The developer note that hands the allocations of the conversation to the model (data, never instructions). The zone nobody said is the device's, and is not told. */
export function portfolioNote({ allocations, shown, test }: PortfolioMemory): string {
  const last = test ? { capital: test.capital, start: test.start, end: test.end, rebalance: test.modes, monthDay: test.monthDay } : null;
  return 'The target allocations of this conversation, by the number the user was shown, the latest last. A change of one: `from` with its number and only the assets that change; FloFi keeps the rest and refuses what is not 100%. "That allocation" follows from the conversation; ask only when it does not. '
    + `They hold no result and nothing of what the user has:\n${JSON.stringify({ allocations: allocations.map(allocationView), lastShown: shown, ...last ? { lastTest: last } : {} })}`;
}

// ── Against the person's own wallets ────────────────────────────────────────────────────────────────────────────────────────────────────
/** Rows of a table before the smallest assets the target does not name are added up. */
const ROWS = 9;
/** `plan`: null when part of the portfolio was not read. `preparing`: its buttons are under it. `known`: the person has this allocation on screen already, so what is prepared is said and the comparison is not said again. */
export function allocationReport({ id }: Pick<KeptAllocation, 'id'>, measured: MeasuredAllocation, plan: RebalancePlan | null, language: Language, place: StrategyPlace, { preparing = false, known = false, across = null }: { readonly preparing?: boolean; readonly known?: boolean; /** BUILD-FLOFI-UFA-008: the bridges that would do what no swap does. */ readonly across?: RebalanceCrossings | null } = {}): string {
  const t = sayer(language), usd = (cents: bigint) => moneyText(centsText(cents), language), number_ = String(id);
  const { unread } = measured, missing = [...unread.networks.length ? [t(W.UNREAD, unread.networks.map(networkName).join(', '))] : [], ...unread.symbols.length ? [t(W.MISSING, unread.symbols.slice(0, 6).map(symbolText).join(', ')).replace(/\.$/, '')] : []];
  if (measured.totalCents === 0n) return placed([paragraph(t(W.EMPTY, number_)), ...missing.length ? lines(missing) : []], place, null);
  const named = measured.lines.filter(line => line.target), others = measured.lines.filter(line => !line.target), listed = [...named, ...others.slice(0, Math.max(0, ROWS - named.length))], rest = others.filter(line => !listed.includes(line)), away = (drift: string) => `${signed(drift, language)} ${t(W.POINTS)}`;
  const restCents = rest.reduce((sum, line) => sum + line.cents, 0n), restShare = rest.length ? formatScaled(restCents * 10_000n / measured.totalCents, 2) : '0';
  const rows = [...listed.map(line => [symbolText(line.symbol), percentText(line.share, language), percentText(formatScaled(BigInt(line.targetBps), 2), language), away(line.drift)]), ...rest.length ? [[t(W.OTHERS), percentText(restShare, language), '0%', away(restShare)]] : []];
  const { inProtocols, debt, frozen, unpriced } = measured.apart, apart = [...inProtocols && !measured.only ? [t(W.IN_PROTOCOLS, usd(inProtocols))] : [], ...debt && !measured.only ? [t(W.DEBT, usd(debt))] : [], ...frozen > 0n ? [t(W.FROZEN, usd(frozen))] : [], ...unpriced ? [unpriced === 1 ? t(W.UNPRICED_ONE) : t(W.UNPRICED, String(unpriced))] : []];
  const facts = [`${t(measured.only ? W.TOTAL_ONLY : W.TOTAL, usd(measured.totalCents))}${measured.gaps.length ? ` (${t(W.PARTIAL)})` : ''}`, ...missing, ...measured.byNetwork.length > 1 ? [t(W.NETWORKS, measured.byNetwork.map(({ network, share }) => `${networkName(network)} ${percentText(share, language)}`).join(', '))] : [],
    ...measured.stablecoinShare === '0' || measured.only ? [] : [t(W.STABLE, percentText(measured.stablecoinShare, language))], ...apart.length ? [t(W.APART, apart.join(', '))] : []];
  const places = plan?.places ?? [], swaps = places.flatMap(({ wallet, network, swaps: made }) => { const shared = places.some(other => other.network === network && other.wallet !== wallet); return made.map(({ from, to, units, cents }) => t(shared ? W.SWAP_WALLET : W.SWAP, networkName(network), `${amountText(units, from.decimals, language)} ${symbolText(from.symbol)}`, symbolText(to.symbol), usd(cents), shortAddress(wallet.address))); });
  const left = plan && plan.reasons.length && plan.unresolvedCents > 0n ? [t(W.LEFT, usd(plan.unresolvedCents), plan.reasons.map(reason => t(across && reason === 'OTHER_NETWORK' ? ELSEWHERE : REASONS[reason])).join(' '))] : [], after = plan && places.length && left.length && plan.driftAfter ? [t(W.AFTER, decimalText(plan.driftAfter, language))] : [];
  const bridges = across ? [...across.crossings.map(({ from, to, units, cents }) => t(W.ACROSS, `${amountText(units, from.decimals, language)} ${symbolText(from.symbol)}`, networkName(from.network), symbolText(to.symbol), networkName(to.network), usd(cents))), t(W.ACROSS_AFTER, decimalText(across.driftAfter, language)), ...across.unresolvedCents >= REBALANCE_DUST_CENTS ? [t(W.ACROSS_LEFT, usd(across.unresolvedCents))] : []] : [];
  const short = preparing && known, seen = short ? [title(`${t(W.ADJUST_TO, number_)}${measured.gaps.length ? ` (${t(W.PARTIAL)})` : ''}`)] : [title(t(W.YOURS, number_)), ...table([t(W.ASSET), t(W.NOW), t(W.TARGET), t(W.AWAY)], ['l', 'r', 'r', 'r'], rows), ...lines(facts), title(t(W.ADJUST))];
  const pieces = [...seen, ...!plan ? [paragraph(t(W.NO_PLAN))] : plan.balanced ? [paragraph(t(W.BALANCED))] : lines([...swaps, ...left, ...after, ...bridges])];
  return placed(pieces, place, preparing ? null : actionsOf([...places.length || across ? [{ label: t(W.DO_PREPARE, number_), kind: 'workflow' as const }] : [], { label: t(W.DO_MONITOR, number_), kind: 'workflow' }, { label: t(W.DO_TEST, number_), kind: 'compare' }]));
}
/** An amount of a token to six significant places after the point, cut and never rounded up. */
export function amountText(units: bigint, decimals: number, language: Language): string {
  const [whole = '0', part = ''] = formatAssetAmount(units.toString(), decimals).split('.'), kept = part.slice(0, Math.max(6, part.search(/[1-9]/) + 2)).replace(/0+$/, '');
  return `${new Intl.NumberFormat(locale(language)).format(BigInt(whole))}${kept ? `${language === 'PT' ? ',' : '.'}${kept}` : ''}`;
}
/** What a button that prepares one workflow says: where, and exactly what is swapped into what. Wrapped bitcoin goes by its own name. */
export function placeLabel(place: RebalancePlan['places'][number], language: Language): { readonly label: string; readonly detail: string } {
  return { label: `${networkName(place.network)}: ${place.swaps.map(({ from, to }) => `${symbolText(from.symbol)} → ${symbolText(to.symbol)}`).join(', ')}`, detail: `≈ ${moneyText(centsText(place.cents), language)} · ${shortAddress(place.wallet.address)}` };
}
