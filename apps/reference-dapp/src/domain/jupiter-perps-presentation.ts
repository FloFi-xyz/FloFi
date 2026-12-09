// SPDX-License-Identifier: AGPL-3.0-only
import type { JupiterPerpsPositions, JupiterPerpsPositionView, JupiterPerpsReview } from '@defi-workflow-engine/reference-compiler';
import { formatTokenAmount } from './jupiter-authoring';
import { translate } from '../i18n/translate';

/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: how a Jupiter Perps Review, refusal and position read are said (display only). Every figure is the
 * protocol's own (its quote, its position read) or FloFi's read-only simulation of the protocol's transaction; nothing is computed here beyond
 * formatting. Review figures are estimates until the transaction is reconciled, and are labelled as such.
 *
 * Labels and sentences are English catalog keys (the interface translates them); values are numbers with their unit, so they read the same in
 * both languages.
 */
type Language = 'EN' | 'PT';
const SIGNED = /^-?(0|[1-9][0-9]*)$/;
/** A raw USD value (6 decimals) with `places` decimals, rounded half up; "--" for anything that is not such a value. */
export function perpsUsdAmount(raw: string, places = 2): string {
  if (typeof raw !== 'string' || !SIGNED.test(raw) || places < 0 || places > 6) return '--';
  const negative = raw.startsWith('-'), units = BigInt(negative ? raw.slice(1) : raw), scale = 10n ** BigInt(6 - places);
  const rounded = (units + scale / 2n) / scale, base = 10n ** BigInt(places);
  const text = places ? `${rounded / base}.${(rounded % base).toString().padStart(places, '0')}` : rounded.toString();
  return `${negative && rounded !== 0n ? '-' : ''}${text}`;
}
const usd = (raw: string, places = 2) => `${perpsUsdAmount(raw, places)} USD`;
/** A fee can be far below a cent: four decimals, so a real fee never reads as zero. */
const feeUsd = (raw: string) => usd(raw, 4);
const signedUsd = (raw: string) => `${SIGNED.test(raw) && !raw.startsWith('-') && raw !== '0' ? '+' : ''}${usd(raw)}`;
const sideLabel = (side: 'long' | 'short') => side === 'long' ? 'Long' : 'Short';
/** "2.5%" from basis points. */
const percentOfBps = (bps: number) => `${(bps / 100).toFixed(2).replace(/\.?0+$/, '')}%`;
/** Leverage as the protocol reports it ("2.0134" → "2.01x"): at most two decimals, never rounded up to a rounder number. */
export function perpsLeverage(value: string): string {
  const match = /^([0-9]+)(?:\.([0-9]+))?$/.exec(value);
  if (!match) return '--';
  const fraction = (match[2] ?? '').slice(0, 2).replace(/0+$/, '');
  return `${match[1]}${fraction ? `.${fraction}` : ''}x`;
}
export type PerpsDetail = { readonly label: string; readonly value: string };
export type PerpsWarning = { readonly severity: 'info' | 'attention'; readonly message: string };
export type PerpsReviewView = { readonly action: string; readonly input: string | null; readonly result: string | null; readonly minimum: string | null;
  readonly details: readonly PerpsDetail[]; readonly warnings: readonly PerpsWarning[] };
/** The labels of the rows the compact Review keeps visible (the rest of a step's details stay under Technical details). */
export const JUPITER_PERPS_MATERIAL_DETAILS: readonly string[] = Object.freeze(['Perp market', 'Position size (estimated)', 'Leverage', 'Entry price (estimated)',
  'Liquidation price (estimated)', 'Max slippage', 'Protocol fees (open · price impact)', 'Borrow fee (hourly rate, variable)', 'Existing position (size · collateral)',
  'Position after (size · collateral · leverage)', 'Size closed (full position)', 'PnL after fees (estimated)', 'Protocol fees (close · price impact · borrow)']);
export const JUPITER_PERPS_LIQUIDATION_WARNING = 'Leveraged position with real funds: if the mark price reaches the liquidation price, Jupiter Perps closes the position and the collateral is lost. Borrow fees accrue hourly and move the liquidation price.';
export const JUPITER_PERPS_ESTIMATE_NOTE = 'Prices, size and fees are estimates from Jupiter’s quote and a read-only simulation. The final values are the ones reconciled after execution.';
/**
 * The Review of one perps step: what the owner pays or receives, the position terms and the protocol's fees. `details` are in display order;
 * rows whose label is in `JUPITER_PERPS_MATERIAL_DETAILS` are the compact Review's.
 */
export function jupiterPerpsReviewView(q: JupiterPerpsReview): PerpsReviewView {
  const market = `${q.marketLabel} · ${sideLabel(q.side)} · Solana Mainnet`, details: PerpsDetail[] = [{ label: 'Perp market', value: market }];
  const warnings: PerpsWarning[] = [];
  if (q.operation === 'open' && q.open) {
    const o = q.open;
    details.push({ label: 'Position size (estimated)', value: usd(o.sizeUsdDelta) }, { label: 'Leverage', value: `${o.leverage}x` },
      { label: 'Entry price (estimated)', value: usd(o.entryPriceUsd) }, { label: 'Liquidation price (estimated)', value: usd(o.liquidationPriceUsd) },
      { label: 'Max slippage', value: percentOfBps(q.slippageBps) },
      { label: 'Protocol fees (open · price impact)', value: `${feeUsd(o.openFeeUsd)} · ${feeUsd(o.priceImpactFeeUsd)}` });
    if (o.borrowRateHourlyPercent !== null) details.push({ label: 'Borrow fee (hourly rate, variable)', value: `${o.borrowRateHourlyPercent}%` });
    if (o.existing) {
      details.push({ label: 'Existing position (size · collateral)', value: `${usd(o.existing.sizeUsd)} · ${usd(o.existing.collateralUsd)}` },
        { label: 'Position after (size · collateral · leverage)', value: `${usd(o.resultingSizeUsd)} · ${usd(o.resultingCollateralUsd)} · ${perpsLeverage(o.resultingLeverage)}` });
      warnings.push({ severity: 'attention', message: 'You already hold a position on this market and side. Jupiter Perps keeps one position per market and side, so this adds to it: check the position after this transaction before you sign.' });
      if (o.outstandingBorrowFeeUsd !== '0') details.push({ label: 'Borrow fees settled from the existing position', value: feeUsd(o.outstandingBorrowFeeUsd) });
    }
    // Under Technical details: the collateral the position holds, the worst acceptable price and the resulting average entry.
    details.push({ label: 'Collateral value added (estimated)', value: usd(o.collateralUsdDelta) }, { label: 'Worst entry price accepted on chain', value: usd(o.priceLimitUsd) },
      { label: 'Position size in market token (estimated)', value: `${formatTokenAmount(o.sizeTokenDelta, tokenDecimals(q.market))} ${q.market}` },
      { label: 'Position account', value: q.position });
    if (o.existing) details.push({ label: 'Average entry price after (estimated)', value: usd(o.resultingEntryPriceUsd) });
    if (o.collateral.conversion === 'SWAPPED_IN_TRANSACTION') {
      warnings.push({ severity: 'info', message: 'A long is collateralised by the market token: Jupiter swaps your USDC to it inside this same transaction, and the collateral value then moves with the market.' });
      if (o.collateral.minimumConvertedAmount !== null) details.push({ label: 'Minimum collateral after conversion',
        value: `${formatTokenAmount(o.collateral.minimumConvertedAmount, o.collateral.decimals)} ${o.collateral.symbol}` });
    }
    warnings.push({ severity: 'attention', message: JUPITER_PERPS_LIQUIDATION_WARNING }, { severity: 'info', message: JUPITER_PERPS_ESTIMATE_NOTE });
    return { action: `Open ${sideLabel(q.side)}`, input: `${formatTokenAmount(o.input.amount, o.input.decimals)} ${o.input.symbol}`, result: null, minimum: null, details, warnings };
  }
  if (q.operation === 'close' && q.close) {
    const c = q.close, amount = (units: string) => `${formatTokenAmount(units, c.receive.decimals)} ${c.receive.symbol}`;
    details.push({ label: 'Size closed (full position)', value: usd(c.sizeUsd) }, { label: 'PnL after fees (estimated)', value: signedUsd(c.pnlAfterFeesUsd) },
      { label: 'Max slippage', value: percentOfBps(q.slippageBps) },
      { label: 'Protocol fees (close · price impact · borrow)', value: `${feeUsd(c.closeFeeUsd)} · ${feeUsd(c.priceImpactFeeUsd)} · ${feeUsd(c.outstandingBorrowFeeUsd)}` },
      { label: 'PnL before fees (estimated)', value: signedUsd(c.pnlBeforeFeesUsd) }, { label: 'Collateral value', value: usd(c.collateralUsd) },
      { label: 'Entry price', value: usd(c.entryPriceUsd) }, { label: 'Mark price', value: usd(c.markPriceUsd) },
      { label: 'Worst exit price accepted on chain', value: usd(c.priceLimitUsd) }, { label: 'Position account', value: q.position });
    if (c.conversion === 'SWAPPED_IN_TRANSACTION') warnings.push({ severity: 'info',
      message: 'This position’s collateral is the market token: Jupiter swaps it back to USDC inside this same transaction. FloFi checks the proceeds in simulation before you sign and again when it reconciles.' });
    warnings.push({ severity: 'info', message: 'This closes the whole position. Nothing is closed until you sign in your wallet.' }, { severity: 'info', message: JUPITER_PERPS_ESTIMATE_NOTE });
    return { action: `Close ${sideLabel(q.side)}`, input: null, result: amount(c.estimatedReceive), minimum: amount(c.minimumReceive), details, warnings };
  }
  return { action: 'Perpetual', input: null, result: null, minimum: null, details, warnings };
}
const tokenDecimals = (market: string) => market === 'SOL' ? 9 : 8;

const REFUSALS: Readonly<Record<string, string>> = Object.freeze({
  // Build 003: the wallet returned bytes other than the prepared transaction (never Jupiter's answer), and FloFi's own last steps failing after a
  // verified signature (never a wallet change). Nothing was sent in either case.
  TRANSACTION_CHANGED: 'Your wallet returned a different transaction than the one you reviewed. FloFi did not send it, and nothing reached Solana. Prepare it again for a fresh Review.',
  SUBMISSION_CHECK_UNAVAILABLE: 'Your wallet signed the transaction you reviewed, but FloFi could not record it before sending, so FloFi did not send it and nothing reached Solana. Prepare it again for a fresh Review.',
  COLLATERAL_BELOW_MINIMUM: 'Jupiter Perps needs at least 10 USD of collateral for a new position. Nothing was prepared.',
  LEVERAGE_OUT_OF_RANGE: 'Jupiter Perps refused this leverage: it is outside the range this market allows. Nothing was prepared.',
  TRADE_SIZE_ABOVE_MAXIMUM: 'Jupiter Perps refused this size: it is above what the market accepts right now. Nothing was prepared.',
  POSITION_NOT_FOUND: 'This position is no longer open on Jupiter Perps, so nothing was prepared. Ask for your open positions again.',
  POSITION_CHANGED: 'This position changed since it was read, so nothing was prepared. Simulate again.',
  POSITION_NOT_OWNED: 'The connected wallet does not own this position, so nothing was prepared.',
  POSITION_MISMATCH: 'This position does not match the market and direction requested, so nothing was prepared.',
  PROTOCOL_REFUSED: 'Jupiter Perps refused this request, so nothing was prepared.',
  INSUFFICIENT_FUNDS: 'Jupiter Perps reports that this wallet does not hold enough USDC or SOL for this request. Nothing was prepared.',
  INSUFFICIENT_COLLATERAL_BALANCE: 'Your wallet does not hold enough USDC for this collateral. Nothing was prepared.',
  INSUFFICIENT_SOL_FOR_FEES: 'Your wallet does not hold enough SOL for the network fee and account rent. Nothing was prepared.',
  QUOTE_DRIFTED: 'The market moved beyond what you reviewed, so nothing was signed or sent. Simulate again for a fresh Review.',
  PRICE_LIMIT_OUTSIDE_SLIPPAGE: 'Jupiter’s transaction did not respect your slippage limit, so nothing was signed or sent. Simulate again.',
  REVIEW_EXPIRED: 'This Review expired (perpetual quotes are short-lived), so nothing was signed or sent. Simulate again for a fresh Review.',
  SIGN_WINDOW_EXPIRED: 'The signature arrived after the transaction’s short validity window, so it was not sent. Review again and sign promptly.',
  REQUEST_STALE: 'Jupiter’s answer was too old to use safely, so nothing was signed or sent. Simulate again.',
  WALLET_REJECTED: 'You declined the request in your wallet. Nothing was sent.',
  WALLET_SIGN_FAILED: 'Your wallet could not sign the transaction. Nothing was sent.',
  WALLET_CHANGED: 'The connected wallet changed, so nothing was sent. Simulate again with the wallet you want to use.',
  WRONG_OWNER: 'The connected wallet is not the one this Review was prepared for. Simulate again with this wallet.',
  WRONG_CLUSTER: 'Connect your wallet on Solana mainnet to continue.',
  SOLANA_WALLET_SELECTION_REQUIRED: 'Connect a Solana wallet to use Jupiter Perps.',
  PUBLIC_MAINNET_NOT_ENABLED: 'Jupiter Perps is not enabled on this FloFi deployment.',
  MAINNET_EXECUTION_NOT_ENABLED: 'Jupiter Perps is available here for positions, simulation and Review only: execution is not enabled on this FloFi deployment.',
  WORKFLOW_HAS_OTHER_STEPS: 'A perpetual position is always its own workflow. Start a new workflow for it; nothing was changed.',
  ISOLATED_ONLY: 'A perpetual position is always its own workflow. Start a new workflow for it; nothing was changed.',
  SEMANTIC_REVISION_CHANGED: 'The workflow changed while this was being prepared. Simulate again.',
  EXISTING_ATTEMPT_OBSERVE_ONLY: 'This request was already handed to the network. FloFi keeps checking it and never sends it twice.',
  TRANSACTION_FAILED: 'The transaction failed on chain, and the position did not change. Simulate again for a fresh Review.',
  TRANSACTION_EXPIRED_NOT_EXECUTED: 'The transaction expired without being executed, and the position did not change. Simulate again for a fresh Review.',
  DUPLICATE_SIGNATURE_NOT_SUBMITTED: 'This signed transaction is already tracked by another FloFi execution, so it was not sent again.',
  BUSY: 'Another Jupiter Perps request of yours is still being prepared. Try again in a moment.',
  READ_TIMEOUT: 'Jupiter Perps did not answer in time. Nothing was prepared; try again shortly.',
  POSITIONS_INVALID: 'Jupiter Perps returned position data FloFi could not verify, so it is not shown. Try again shortly.',
});
const PROVIDER_UNAVAILABLE = 'Jupiter Perps did not answer, so nothing was prepared, signed or sent. Try again shortly.';
const PROVIDER_INVALID = 'Jupiter Perps returned an answer FloFi could not verify, so nothing was prepared, signed or sent.';
/** The owner-facing sentence of a closed `JUPITER_PERPS_*` code (an English catalog key), or null for any other code. */
export function jupiterPerpsRefusal(error: string): string | null {
  const suffix = /^JUPITER_PERPS_([A-Z0-9_]+)$/.exec(error)?.[1];
  if (!suffix) return null;
  if (REFUSALS[suffix]) return REFUSALS[suffix]!;
  if (/^(?:API_(?:UNAVAILABLE|TIMEOUT)|RPC_UNAVAILABLE|SERVICE_UNAVAILABLE)$/.test(suffix)) return PROVIDER_UNAVAILABLE;
  if (/^(?:API_|RPC_|TRANSACTION_INVALID|TRANSACTION_CHANGED|API_SIGNATURE_INVALID|LOOKUP_TABLE_UNVERIFIED|SIMULATION_)/.test(suffix)) return PROVIDER_INVALID;
  if (/^(?:COLLATERAL|LEVERAGE|SLIPPAGE|INPUT|FIELDS|DECLARATION)_/.test(suffix)) return 'This perpetual request is not valid, so nothing was prepared. Check the market, direction, collateral and leverage.';
  return null;
}

/** The same sentence in the conversation's language (the Copilot's rejection text for a perps code). */
export const jupiterPerpsCodeText = (code: string, language: Language): string | null => { const sentence = jupiterPerpsRefusal(code); return sentence ? translate(language, sentence) : null; };

/** One position line of the chat's positions answer: protocol values only (display), in both languages. */
export type PerpsPositionLine = { readonly title: string; readonly facts: readonly PerpsDetail[] };
export function jupiterPerpsPositionLine(p: JupiterPerpsPositionView): PerpsPositionLine {
  return { title: `${p.marketLabel} · ${sideLabel(p.side)}`, facts: [
    { label: 'Size', value: usd(p.sizeUsd) }, { label: 'Collateral', value: usd(p.collateralUsd) }, { label: 'Leverage', value: perpsLeverage(p.leverage) },
    { label: 'Entry price', value: usd(p.entryPriceUsd) }, { label: 'Mark price', value: usd(p.markPriceUsd) },
    { label: 'Unrealized PnL (after fees)', value: `${signedUsd(p.pnlAfterFeesUsd)} (${/^-/.test(p.pnlAfterFeesPct) || /^0(\.0+)?$/.test(p.pnlAfterFeesPct) ? '' : '+'}${p.pnlAfterFeesPct}%)` },
    { label: 'Liquidation price', value: usd(p.liquidationPriceUsd) }] };
}
const COPY = {
  EN: { none: 'You have no open positions on Jupiter Perps for this wallet.', heading: (n: number) => n === 1 ? 'You have 1 open position on Jupiter Perps (Solana mainnet).' : `You have ${n} open positions on Jupiter Perps (Solana mainnet).`,
    source: (time: string) => `Values reported by Jupiter Perps at ${time}. They change with the market.`,
    labels: { Size: 'size', Collateral: 'collateral', Leverage: 'leverage', 'Entry price': 'entry', 'Mark price': 'mark', 'Unrealized PnL (after fees)': 'unrealized PnL after fees', 'Liquidation price': 'liquidation' } },
  PT: { none: 'Você não tem posições abertas na Jupiter Perps nesta carteira.', heading: (n: number) => n === 1 ? 'Você tem 1 posição aberta na Jupiter Perps (Solana mainnet).' : `Você tem ${n} posições abertas na Jupiter Perps (Solana mainnet).`,
    source: (time: string) => `Valores informados pela Jupiter Perps às ${time}. Eles mudam com o mercado.`,
    labels: { Size: 'tamanho', Collateral: 'colateral', Leverage: 'alavancagem', 'Entry price': 'entrada', 'Mark price': 'marcação', 'Unrealized PnL (after fees)': 'PnL não realizado após taxas', 'Liquidation price': 'liquidação' } },
} as const;
/**
 * The chat's answer to "show my open perpetual positions": one line per position with the protocol's own values, and when they were read. A
 * value the protocol did not report is never invented (the read refuses a row it cannot verify).
 */
export function jupiterPerpsPositionsAnswer(read: Pick<JupiterPerpsPositions, 'positions' | 'observedAt'>, language: Language): { readonly text: string; readonly notes: readonly string[] } {
  const c = COPY[language];
  if (!read.positions.length) return { text: c.none, notes: [] };
  const time = (() => { const at = new Date(read.observedAt); return Number.isFinite(at.getTime()) ? at.toLocaleTimeString(language === 'PT' ? 'pt-BR' : 'en-US', { timeZoneName: 'short' }) : read.observedAt; })();
  const lines = read.positions.map(position => { const line = jupiterPerpsPositionLine(position);
    return `${line.title}: ${line.facts.map(fact => `${c.labels[fact.label as keyof typeof c.labels] ?? fact.label} ${fact.value}`).join(' · ')}`; });
  return { text: c.heading(read.positions.length), notes: [...lines, c.source(time)] };
}

// ── V2 Build 001: answers to questions about the actual positions ─────────────────────────────────────────────────────────────────────────
export type PerpsInfoTopicId = 'LIQUIDATED' | 'LIQUIDATION_PRICE' | 'NEAR_LIQUIDATION' | 'PNL' | 'OPEN_STATUS' | 'COLLATERAL' | 'LEVERAGE' | 'ENTRY';
/**
 * What the conversation itself proves about a position no longer listed: a close of it this conversation sent and reconciled (`closedHere`), or that
 * FloFi read it open earlier in this conversation (`seen`). Neither is a liquidation record: FloFi holds no Jupiter Perps trade history.
 */
export type PerpsPositionEvidence = { readonly closedHere: readonly { readonly market: string; readonly side: 'long' | 'short' }[];
  readonly seen: readonly { readonly market: string; readonly side: 'long' | 'short'; readonly observedAt: string }[] };
const at = (iso: string, language: Language) => { const when = new Date(iso); return Number.isFinite(when.getTime()) ? when.toLocaleTimeString(language === 'PT' ? 'pt-BR' : 'en-US', { timeZoneName: 'short' }) : iso; };
const RAW = /^-?(0|[1-9][0-9]*)$/;
/** How far the mark price is from the liquidation price, in percent of the mark price (two decimals, half up), from the protocol's own two values. */
function liquidationDistance(p: JupiterPerpsPositionView): { readonly percent: string; readonly reached: boolean } | null {
  if (!RAW.test(p.markPriceUsd) || !RAW.test(p.liquidationPriceUsd)) return null;
  const mark = BigInt(p.markPriceUsd), liquidation = BigInt(p.liquidationPriceUsd);
  if (mark <= 0n || liquidation <= 0n) return null;
  const gap = p.side === 'long' ? mark - liquidation : liquidation - mark;
  if (gap <= 0n) return { percent: '0', reached: true };
  const hundredths = (gap * 10000n + mark / 2n) / mark;
  return { percent: `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, '0')}`, reached: false };
}
const INFO_COPY = {
  EN: {
    title: (p: JupiterPerpsPositionView) => `${p.marketLabel} ${sideLabel(p.side)}`,
    noneOpen: 'You have no open position on Jupiter Perps for this wallet right now.',
    noneMatching: (wanted: string, held: string) => `You have no open ${wanted} position on Jupiter Perps. Open positions: ${held}.`,
    noneReferenced: (wanted: string, held: string) => `The ${wanted} position discussed here is no longer reported open on Jupiter Perps. Open positions: ${held}.`,
    notProof: 'A position that is no longer open is not proof of a liquidation: it may also have been closed.',
    closedHere: (what: string) => `This conversation's close of your ${what} was confirmed on Solana, so it was closed by you, not liquidated.`,
    seen: (what: string, time: string) => `FloFi read your ${what} open at ${time}.`,
    noHistory: 'FloFi has no Jupiter Perps trade history here, so it cannot confirm how it ended. Your wallet\'s transaction history shows it.',
    liquidatedNo: (t: string, mark: string, liq: string) => `No. Your ${t} is still open: mark price ${mark}, liquidation price ${liq}. Jupiter Perps liquidates it only if the mark price reaches the liquidation price.`,
    liquidationPrice: (t: string, liq: string, mark: string) => `Your ${t} liquidation price is ${liq} (mark price ${mark}). Borrow fees accrue hourly and move it.`,
    distance: (t: string, mark: string, liq: string, pct: string, side: 'long' | 'short') => `Your ${t}: mark price ${mark}, liquidation price ${liq}. The price would have to ${side === 'long' ? 'fall' : 'rise'} about ${pct}% to reach it.`,
    reached: (t: string, mark: string, liq: string) => `Your ${t} is reported with a mark price of ${mark} at or past its liquidation price of ${liq}. Jupiter Perps may liquidate it at any moment.`,
    pnl: (t: string, value: string, pct: string, sign: number) => `Your ${t} is ${sign > 0 ? 'in profit' : sign < 0 ? 'at a loss' : 'at break-even'} right now: unrealized PnL after fees ${value} (${pct}%).`,
    open: (t: string, size: string, collateral: string) => `Yes. Your ${t} is still open: size ${size}, collateral ${collateral}.`,
    notOpen: 'No.',
    collateral: (t: string, value: string) => `Your ${t} holds ${value} of collateral.`,
    leverage: (t: string, value: string) => `Your ${t} is at ${value} leverage.`,
    entry: (t: string, value: string) => `Your ${t} entry price is ${value}.`,
    readOnly: 'Read only: nothing was prepared, signed or sent.',
    source: (time: string) => `Values reported by Jupiter Perps at ${time}. They change with the market.`,
  },
  PT: {
    title: (p: JupiterPerpsPositionView) => `${sideLabel(p.side)} em ${p.marketLabel}`,
    noneOpen: 'Você não tem posição aberta na Jupiter Perps nesta carteira agora.',
    noneMatching: (wanted: string, held: string) => `Você não tem posição ${wanted} aberta na Jupiter Perps. Posições abertas: ${held}.`,
    noneReferenced: (wanted: string, held: string) => `A posição ${wanted} desta conversa já não aparece aberta na Jupiter Perps. Posições abertas: ${held}.`,
    notProof: 'Uma posição que não está mais aberta não prova uma liquidação: ela também pode ter sido fechada.',
    closedHere: (what: string) => `O fechamento do seu ${what} feito nesta conversa foi confirmado na Solana, então ela foi fechada por você, não liquidada.`,
    seen: (what: string, time: string) => `A FloFi leu o seu ${what} aberto às ${time}.`,
    noHistory: 'A FloFi não tem o histórico de operações da Jupiter Perps aqui, então não consegue confirmar como ela terminou. O histórico de transações da sua carteira mostra isso.',
    liquidatedNo: (t: string, mark: string, liq: string) => `Não. O seu ${t} continua aberto: preço de marcação ${mark}, preço de liquidação ${liq}. A Jupiter Perps só liquida a posição se o preço de marcação chegar ao preço de liquidação.`,
    liquidationPrice: (t: string, liq: string, mark: string) => `O preço de liquidação do seu ${t} é ${liq} (preço de marcação ${mark}). As taxas de empréstimo acumulam por hora e o movem.`,
    distance: (t: string, mark: string, liq: string, pct: string, side: 'long' | 'short') => `O seu ${t}: preço de marcação ${mark}, preço de liquidação ${liq}. O preço precisaria ${side === 'long' ? 'cair' : 'subir'} cerca de ${pct.replace('.', ',')}% para chegar lá.`,
    reached: (t: string, mark: string, liq: string) => `O seu ${t} aparece com preço de marcação ${mark}, no preço de liquidação de ${liq} ou além dele. A Jupiter Perps pode liquidá-lo a qualquer momento.`,
    pnl: (t: string, value: string, pct: string, sign: number) => `O seu ${t} está ${sign > 0 ? 'no lucro' : sign < 0 ? 'no prejuízo' : 'no zero a zero'} agora: PnL não realizado após taxas ${value} (${pct.replace('.', ',')}%).`,
    open: (t: string, size: string, collateral: string) => `Sim. O seu ${t} continua aberto: tamanho ${size}, colateral ${collateral}.`,
    notOpen: 'Não.',
    collateral: (t: string, value: string) => `O seu ${t} tem ${value} de colateral.`,
    leverage: (t: string, value: string) => `O seu ${t} está com alavancagem de ${value}.`,
    entry: (t: string, value: string) => `O preço de entrada do seu ${t} é ${value}.`,
    readOnly: 'Somente leitura: nada foi preparado, assinado nem enviado.',
    source: (time: string) => `Valores informados pela Jupiter Perps às ${time}. Eles mudam com o mercado.`,
  },
} as const;
/**
 * V2 Build 001: the chat's answer to a question about the owner's actual Jupiter Perps positions ("fui liquidada?", "what is my current PnL?",
 * "minha posição continua aberta?"), from a fresh protocol read only. A liquidation price is never said as a liquidation, and an absent position is
 * never said as liquidated: only what this conversation proves (a close it sent and reconciled) is said, otherwise that it cannot be confirmed.
 */
export function jupiterPerpsInfoAnswer(read: Pick<JupiterPerpsPositions, 'positions' | 'observedAt'>, request: { readonly topic: PerpsInfoTopicId; readonly market: string | null; readonly side: 'long' | 'short' | null;
  readonly references?: readonly (Pick<JupiterPerpsPositionView, 'position' | 'market' | 'side'> & { readonly createdTime?: number })[] },
  evidence: PerpsPositionEvidence, language: Language): { readonly text: string; readonly notes: readonly string[] } {
  const c = INFO_COPY[language];
  const matches = read.positions.filter(p => (request.market === null || p.market === request.market) && (request.side === null || p.side === request.side)
    && (!request.references?.length || request.references.some(ref => ref.position === p.position && ref.market === p.market && ref.side === p.side
      && (ref.createdTime === undefined || ref.createdTime === p.createdTime))));
  const source = c.source(at(read.observedAt, language));
  if (!matches.length) {
    const wanted = request.references?.length ? request.references.map(ref => `${ref.market} ${sideLabel(ref.side)}`).join(', ')
      : [request.market, request.side ? sideLabel(request.side) : null].filter(Boolean).join(' ');
    const absent = request.references?.length ? c.noneReferenced : c.noneMatching;
    const lead = read.positions.length && wanted ? absent(wanted, read.positions.map(p => `${p.market} ${sideLabel(p.side)}`).join(', ')) : c.noneOpen;
    if (request.topic !== 'LIQUIDATED' && request.topic !== 'OPEN_STATUS') return { text: lead, notes: [c.readOnly, source] };
    const fits = (p: { readonly market: string; readonly side: 'long' | 'short' }) => (request.market === null || p.market === request.market) && (request.side === null || p.side === request.side)
      && !read.positions.some(open => open.market === p.market && open.side === p.side);
    const name = (p: { readonly market: string; readonly side: 'long' | 'short' }) => language === 'PT' ? `${sideLabel(p.side)} em ${p.market}-PERP` : `${p.market}-PERP ${sideLabel(p.side)}`;
    const closed = evidence.closedHere.filter(fits), seen = evidence.seen.filter(fits).filter(p => !closed.some(k => k.market === p.market && k.side === p.side));
    const facts = [...closed.map(p => c.closedHere(name(p))), ...seen.map(p => c.seen(name(p), at(p.observedAt, language)))];
    const unknown = !closed.length || seen.length > 0;
    return { text: [request.topic === 'OPEN_STATUS' ? `${c.notOpen} ${lead}` : lead, ...facts, ...unknown ? [c.notProof, c.noHistory] : []].join(' '), notes: [c.readOnly, source] };
  }
  const lines = matches.map(p => {
    const t = c.title(p), mark = usd(p.markPriceUsd), liq = usd(p.liquidationPriceUsd);
    switch (request.topic) {
      case 'LIQUIDATED': return c.liquidatedNo(t, mark, liq);
      case 'LIQUIDATION_PRICE': return c.liquidationPrice(t, liq, mark);
      case 'NEAR_LIQUIDATION': { const d = liquidationDistance(p); return !d ? c.liquidationPrice(t, liq, mark) : d.reached ? c.reached(t, mark, liq) : c.distance(t, mark, liq, d.percent, p.side); }
      case 'PNL': { const sign = !RAW.test(p.pnlAfterFeesUsd) || p.pnlAfterFeesUsd === '0' ? 0 : p.pnlAfterFeesUsd.startsWith('-') ? -1 : 1;
        return c.pnl(t, signedUsd(p.pnlAfterFeesUsd), `${sign > 0 ? '+' : ''}${p.pnlAfterFeesPct}`, sign); }
      case 'OPEN_STATUS': return c.open(t, usd(p.sizeUsd), usd(p.collateralUsd));
      case 'COLLATERAL': return c.collateral(t, usd(p.collateralUsd));
      case 'LEVERAGE': return c.leverage(t, perpsLeverage(p.leverage));
      case 'ENTRY': return c.entry(t, usd(p.entryPriceUsd));
    }
  });
  return { text: lines.join(' '), notes: [c.readOnly, source] };
}
