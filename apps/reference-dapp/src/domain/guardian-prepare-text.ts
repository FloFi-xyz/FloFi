// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: the words of what a Guardian prepares, for every surface that shows it. A refusal is a closed code with one sentence, so nobody reads a
 * half-built workflow as a whole one; a limit is a closed code with a short label of what the workflow does not do. Their Portuguese is in `i18n/pt-guardian-prepare.ts`.
 *
 * Steps and figures carry values, so their two languages are written side by side here: as catalog templates they would also match other pages' text ("Swap {0} for {1}").
 * Amounts are cut for reading by the product's one rule (`token-amount-display.ts`); the exact ones are in the command. No word says that one choice is better than another. Pure.
 */
import type { PreparedWorkflowView } from '../automations/views.ts';
import type { Language } from '../i18n/language.ts';
import { translate } from '../i18n/translate.ts';
import { displayTokenAmount } from './token-amount-display.ts';

const REFUSALS = Object.freeze({
  GUARDIAN_PREPARE_TARGET_INVALID: 'FloFi cannot prepare this for what you chose.',
  GUARDIAN_PREPARE_WORKFLOW_UNFINISHED: 'The workflow in Build is not finished, so it was left as it is. Finish it or start a new one, then open this one.',
  GUARDIAN_PREPARE_UNAVAILABLE: 'FloFi could not prepare this now. Try again in a moment.',
  GUARDIAN_PREPARE_BUSY: 'FloFi is reading many wallets now. Try again in a moment.',
  GUARDIAN_PREPARE_STEP_NOT_ENABLED: 'One of the steps this needs is not available here now.',
  GUARDIAN_PREPARE_STEP_UNSUPPORTED: 'FloFi cannot build one of the steps this needs.',
  GUARDIAN_PREPARE_ASSET_UNSUPPORTED: 'FloFi cannot use this token in a workflow.',
  GUARDIAN_PREPARE_CATALOG_UNAVAILABLE: 'The token list of this network could not be read. Try again in a moment.',
  GUARDIAN_PREPARE_RUNS_UNREADABLE: 'Your earlier transactions could not be read. Try again in a moment.',
  // The position and the wallet
  GUARDIAN_PREPARE_POSITION_NOT_FOUND: 'This position is no longer in this wallet.',
  GUARDIAN_PREPARE_POSITION_UNREADABLE: 'This position could not be read in full. Try again in a moment.',
  GUARDIAN_PREPARE_POSITION_READ_ONLY: 'FloFi can show this position and cannot change it.',
  GUARDIAN_PREPARE_POSITION_LIQUIDATED: 'This position was liquidated.',
  GUARDIAN_PREPARE_BALANCE_UNREADABLE: 'The balance of this wallet could not be read. Try again in a moment.',
  GUARDIAN_PREPARE_WALLET_SHORT: 'This wallet does not have enough of the token this needs.',
  // Portfolio allocations
  GUARDIAN_PREPARE_NO_SWAP: 'No swap FloFi can make brings this portfolio closer to its target now.',
  GUARDIAN_PREPARE_CHOOSE_PLACE: 'Each network is a workflow of its own. Choose which to prepare first.',
  GUARDIAN_PREPARE_PLACE_GONE: 'The balances changed and this is not part of the adjustments any more. Compare again.',
  GUARDIAN_PREPARE_PLAN_OLD: 'These adjustments are from a while ago. Compare again to use the balances and prices of now.',
  // Loans
  GUARDIAN_PREPARE_GOAL_INVALID: 'Choose the target again.',
  GUARDIAN_PREPARE_METRIC_UNSUPPORTED: 'Only Aave has a health factor. Choose a loan-to-value target for this position.',
  GUARDIAN_PREPARE_EMODE: 'This Aave account uses E-Mode, which FloFi does not support yet.',
  GUARDIAN_PREPARE_NO_DEBT: 'This position owes nothing.',
  GUARDIAN_PREPARE_TARGET_REACHED: 'This position is already at your target.',
  GUARDIAN_PREPARE_TARGET_UNREACHABLE: 'No single step takes this position to your target.',
  GUARDIAN_PREPARE_CHOOSE_ASSET: 'More than one token can do this. Choose one.',
  // Withdrawals
  GUARDIAN_PREPARE_NOTHING_TO_WITHDRAW: 'There is nothing to withdraw from this position.',
  GUARDIAN_PREPARE_WITHDRAW_MARGIN: 'This deposit backs your loan. Withdrawing now would leave the loan too close to liquidation.',
  GUARDIAN_PREPARE_MARKET_EMPTY: 'This market has nothing available to withdraw now.',
  // Pools
  GUARDIAN_PREPARE_NOTHING_TO_COLLECT: 'There are no fees to collect now.',
  GUARDIAN_PREPARE_POOL_UNREADABLE: 'The price of this pool could not be read. Try again in a moment.',
  GUARDIAN_PREPARE_POOL_UNSUPPORTED: 'FloFi cannot open a position in this pool.',
  GUARDIAN_PREPARE_RANGE_FULL: 'This position covers the full range, so there is nothing to move.',
  GUARDIAN_PREPARE_RANGE_UNCHANGED: 'The new range would be the same as the current one.',
  GUARDIAN_PREPARE_RANGE_OUT_OF_BOUNDS: 'The pool does not accept a range this wide at the current price.',
  GUARDIAN_PREPARE_RANGE_NOT_OPEN: 'The pool has not opened this price range yet. Choose another range.',
  GUARDIAN_PREPARE_AMOUNT_TOO_SMALL: 'The amounts are too small for a new position.',
  GUARDIAN_PREPARE_EXIT_PENDING: 'The exit of this position is not confirmed yet. Step 2 opens when it is.',
  GUARDIAN_PREPARE_EXIT_UNPROVEN: 'FloFi could not confirm what the exit delivered, so it cannot build step 2 from it.',
  GUARDIAN_PREPARE_EXIT_NOT_FOUND: 'This position was not closed by a FloFi transaction of this wallet, so there is nothing to build step 2 from.',
  GUARDIAN_PREPARE_EXIT_SPENT: 'This wallet no longer has all that the exit delivered.',
  GUARDIAN_PREPARE_EXIT_SWAPPED: 'This wallet already started a swap of a token the exit delivered. Step 2 is not built again. You can open the new position by hand.',
  GUARDIAN_PREPARE_EXIT_SWAP_UNKNOWN: 'A swap was asked for after the exit and its result is not known. Step 2 is not built again. You can open the new position by hand.',
  GUARDIAN_PREPARE_REOPENED: 'A new position was already opened in this pool after the exit.',
  GUARDIAN_PREPARE_REOPEN_PENDING: 'A new position in this pool is being confirmed.',
  // Collected fees sent to another network
  GUARDIAN_PREPARE_COLLECT_PENDING: 'The collection is not confirmed yet. Step 2 opens when it is.',
  GUARDIAN_PREPARE_COLLECT_UNPROVEN: 'FloFi could not confirm what the collection paid, so it cannot build step 2 from it.',
  GUARDIAN_PREPARE_COLLECT_NONE: 'No fees were collected in the last 72 hours that are still to be sent.',
  GUARDIAN_PREPARE_COLLECT_MOVED: 'One of these coins was sent or swapped after the collection, so FloFi does not offer to send it again.',
  GUARDIAN_PREPARE_COLLECT_MOVING: 'A bridge of one of these coins was started and is not finished. Follow it in its own workflow.',
  GUARDIAN_PREPARE_COLLECT_SPENT: 'This wallet no longer has all that was collected, and FloFi does not use the rest of the balance.',
  GUARDIAN_PREPARE_SEND_NO_ROUTE: 'No bridge takes these amounts now. Try again later.',
  // Coins, deposits and balances
  GUARDIAN_PREPARE_NOTHING_HELD: 'This wallet has none of this token to convert.',
  GUARDIAN_PREPARE_DESTINATION_MISSING: 'This Guardian has no token to convert to on this network. Edit it to add one.',
  GUARDIAN_PREPARE_SAME_ASSET: 'This is already the token you want to convert to.',
  GUARDIAN_PREPARE_DEPOSIT_BACKS_DEBT: 'This deposit backs a loan, so FloFi does not move it.',
  GUARDIAN_PREPARE_NO_MARKET: 'FloFi has no market for this token on this network.',
  GUARDIAN_PREPARE_NO_OTHER_MARKET: 'FloFi has no other market for this token on this network.',
  GUARDIAN_PREPARE_MARKET_UNSUPPORTED: 'FloFi cannot move this token to that market.',
  GUARDIAN_PREPARE_CHOOSE_MARKET: 'This token has markets on other networks. Choose where it goes.',
  GUARDIAN_PREPARE_SEVERAL_POSITIONS: 'This wallet has more than one position in that market, so FloFi cannot say which one takes the deposit.',
  GUARDIAN_PREPARE_MARKET_CLOSED: 'This market does not take this deposit now.',
  GUARDIAN_PREPARE_RATES_UNREADABLE: 'The rates of these markets could not be read. Try again in a moment.',
  GUARDIAN_PREPARE_OTHER_WALLET_NEEDED: 'That market needs a wallet of another network, so FloFi cannot build this in one workflow.',
  GUARDIAN_PREPARE_NOTHING_AVAILABLE: 'Nothing is free to supply after what you keep, network fees and your open workflows.',
  GUARDIAN_PREPARE_COMMITMENTS_UNREADABLE: 'FloFi could not read what your open workflows need. Try again in a moment.',
} as const);
const LIMITS = Object.freeze({
  GUARDIAN_LIMIT_COSTS_AT_SIMULATE: 'Network fees are known when you simulate.',
  GUARDIAN_LIMIT_SWAP_AT_SIMULATE: 'The swap rate is known when you simulate.',
  GUARDIAN_LIMIT_BRIDGE: 'Goes through a bridge. Its cost and time are known when you simulate.',
  GUARDIAN_LIMIT_DEBT_LEFT: 'Part of the debt stays open.',
  GUARDIAN_LIMIT_DUST: 'A very small amount stays in the market.',
  GUARDIAN_LIMIT_MARGIN_KEPT: 'Part of the deposit stays to back the loan.',
  GUARDIAN_LIMIT_MARKET_LIQUIDITY: 'The market can pay only part of the deposit now.',
  GUARDIAN_LIMIT_OTHER_POSITION_ASSETS: 'Only what is in the wallet is converted.',
  GUARDIAN_LIMIT_STEP_2_LATER: 'Step 2 opens when the exit is confirmed.',
  GUARDIAN_LIMIT_EMPTY_NFT: 'The empty position stays in the wallet.',
  GUARDIAN_LIMIT_FEES_MAY_BE_MORE: 'The fees can be more than what is recorded.',
  GUARDIAN_LIMIT_LEFTOVERS: 'What does not fit the new range stays in the wallet.',
  GUARDIAN_LIMIT_SEND_LATER: 'Step 2 sends only what this collection pays. It opens when the collection is confirmed, and you sign it too.',
  GUARDIAN_LIMIT_SIGN_EACH: 'You sign one transaction for each token sent. FloFi signs nothing for you.',
  GUARDIAN_LIMIT_PART_STAYS: 'Part of it has no bridge now, or pays network fees, and stays in the wallet.',
  GUARDIAN_LIMIT_REST_USED: 'The other token was already sent or used.',
  GUARDIAN_LIMIT_RATE_CHANGES: 'Rates change at any time.',
  GUARDIAN_LIMIT_BACKS_LOAN: 'It will also back the loan you have there.',
  GUARDIAN_LIMIT_OPEN_WORK_NOT_READ: 'What your open workflows need was not checked.',
  GUARDIAN_LIMIT_ONE_NETWORK: 'Only what is in this wallet on this network is swapped.',
} as const);
export type GuardianPrepareCode = keyof typeof REFUSALS;
export type GuardianLimitCode = keyof typeof LIMITS;
/** Every refusal and every limit there is, for whoever checks that none is left without words. */
export const GUARDIAN_PREPARE_CODES = Object.keys(REFUSALS) as readonly GuardianPrepareCode[];
export const GUARDIAN_LIMIT_CODES = Object.keys(LIMITS) as readonly GuardianLimitCode[];
export const isGuardianPrepareCode = (code: string): code is GuardianPrepareCode => Object.hasOwn(REFUSALS, code);
/** Why nothing was prepared, as one sentence. A code this version does not know is said as "not now", never shown. */
export const guardianPrepareText = (code: string, language: Language): string => translate(language, isGuardianPrepareCode(code) ? REFUSALS[code] : REFUSALS.GUARDIAN_PREPARE_UNAVAILABLE);
/** What a prepared workflow does not do, or null for a code this version does not know. */
export const guardianLimitText = (code: string, language: Language): string | null => Object.hasOwn(LIMITS, code) ? translate(language, LIMITS[code as GuardianLimitCode]) : null;

/**
 * Why a prepared workflow does not take the place of the one on the Canvas now, or null when it can. `standing`: how that one stands (`workflowStanding`, `domain/execution-result.ts`);
 * null: nothing of it ran. One that is waiting for its owner, and one with steps that nobody ran, is its owner's to finish or to leave: it is never replaced by a click on another page.
 * Neither is a card that is still being set up, wherever the workflow beside it stands.
 */
export const openingRefusal = ({ executing, standing, steps, settingUp }: { readonly executing: boolean; readonly standing: 'ENDED' | 'SETTLING' | 'WALLET' | 'OPEN' | null; /** Whether it has any. */ readonly steps: boolean;
  /** Whether a card is being set up or waits to be: it is not a step yet. */ readonly settingUp: boolean }):
  'POSITION_WORKFLOW_EXECUTING' | 'GUARDIAN_PREPARE_WORKFLOW_UNFINISHED' | null => executing || standing === 'WALLET' || standing === 'SETTLING' ? 'POSITION_WORKFLOW_EXECUTING'
  : settingUp || standing === 'OPEN' || standing === null && steps ? 'GUARDIAN_PREPARE_WORKFLOW_UNFINISHED' : null;

// ── Steps and figures ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type BothLanguages = { readonly EN: string; readonly PT: string };
export type PreparedFigure = PreparedWorkflowView['figures'][number];
/** The same text in both languages, or one written for each. */
type Part = string | BothLanguages;
const STEPS = Object.freeze({
  REPAY: ['Repay {0} on {1}', 'Pagar {0} em {1}'], ADD_COLLATERAL: ['Add {0} as collateral on {1}', 'Adicionar {0} como garantia em {1}'],
  WITHDRAW: ['Withdraw {0} from {1}', 'Sacar {0} de {1}'], SUPPLY: ['Supply {0} to {1}', 'Depositar {0} em {1}'],
  BRIDGE: ['Bridge {0} from {1} to {2}', 'Levar {0} de {1} para {2}'], SWAP: ['Swap {0} for {1}', 'Trocar {0} por {1}'],
  COLLECT: ['Collect the fees of {0}', 'Coletar as taxas de {0}'], SEND_AS: ['Bridge {0} from {1} to {2}, where it arrives as {3}', 'Enviar {0} por ponte de {1} para {2}, onde chega como {3}'], EXIT: ['Remove all liquidity from {0} and collect the fees', 'Retirar toda a liquidez de {0} e coletar as taxas'],
  CLOSE: ['Close {0} and collect the fees', 'Encerrar {0} e coletar as taxas'], OPEN: ['Open {0} from {1} to {2} {3}', 'Abrir {0} de {1} a {2} {3}'],
} as const);
const FIGURES = Object.freeze({
  AMOUNT: ['Amount', 'Valor'], NEEDED: ['Needed', 'Necessário'], HELD: ['In the wallet', 'Na carteira'], MISSING: ['Missing', 'Falta'], FLOFI_FEE: ['FloFi fee', 'Taxa do FloFi'],
  // Loans and deposits
  HEALTH_NOW: ['Health factor now', 'Fator de saúde agora'], HEALTH_AFTER: ['Health factor after', 'Fator de saúde depois'],
  LTV_NOW: ['Loan-to-value now', 'LTV agora'], LTV_AFTER: ['Loan-to-value after', 'LTV depois'], DEBT_LEFT: ['Debt left', 'Dívida restante'],
  DEPOSIT_LEFT: ['Deposit left', 'Depósito restante'], RATE_NOW: ['APY now', 'APY agora'], RATE_THERE: ['APY there', 'APY lá'],
  // Pools
  FEES: ['Fees to collect', 'Taxas a coletar'], RETURNS: ['You get back', 'Você recebe de volta'], DELIVERED: ['The exit delivered', 'A saída entregou'],
  COLLECTED: ['The collection paid', 'A coleta pagou'], SENT: ['Goes to the other network', 'Vai para a outra rede'], ARRIVES: ['Arrives', 'Chega'], BRIDGE_COST: ['Cost of the bridge', 'Custo da ponte'],
  PRICE_NOW: ['Price now', 'Preço agora'], OLD_RANGE: ['Current range', 'Faixa atual'], NEW_RANGE: ['New range', 'Nova faixa'], SWAPPED: ['Swapped', 'Trocado'],
  BOUGHT: ['Received from the swap', 'Recebido da troca'], DEPOSITED: ['Goes into the position', 'Entra na posição'], LEFT: ['Stays in the wallet', 'Fica na carteira'],
  SLIPPAGE: ['Max price difference', 'Diferença máxima de preço'],
  // Idle balances
  KEPT: ['Kept by you', 'Mantido por você'], KEPT_FOR_FEES: ['Kept for network fees', 'Reservado para taxas de rede'], COMMITTED: ['Needed by open workflows', 'Usado por fluxos abertos'],
} as const);
export type StepWords = keyof typeof STEPS;
export type FigureWords = keyof typeof FIGURES;
const inLanguage = (part: Part, language: Language): string => typeof part === 'string' ? part : part[language];
const filled = ([en, pt]: readonly [string, string], parts: readonly Part[]): BothLanguages => {
  const fill = (text: string, language: Language) => text.replace(/\{([0-9])\}/g, (_, index: string) => inLanguage(parts[Number.parseInt(index, 10)] ?? '', language));
  return { EN: fill(en, 'EN'), PT: fill(pt, 'PT') };
};
/** What its owner agrees to sign, said before a Guardian that sends the collected fees on is saved. */
export const COLLECT_BRIDGE_SIGNATURES = 'Each time, you sign the collection on Solana and then one bridge for each token it paid. The ETH goes to the Ethereum wallet you connect. FloFi never signs for you, and nothing moves until you do.';
export const preparedStep = (step: StepWords, ...parts: readonly Part[]): BothLanguages => filled(STEPS[step], parts);
/** `kind` ESTIMATE: from the pool or an oracle at the prices of now. EXACT: read as it is, or what the workflow itself names. */
export const preparedFigure = (label: FigureWords, value: Part, kind: PreparedFigure['kind']): PreparedFigure =>
  ({ label: filled(FIGURES[label], []), value: { EN: inLanguage(value, 'EN'), PT: inLanguage(value, 'PT') }, kind });
/** Base units of a token as a person reads them: "1,234.5 USDC". */
export const amountWords = (units: bigint, token: { readonly decimals: number; readonly symbol: string }): BothLanguages => {
  const text = (language: Language) => displayTokenAmount({ units, decimals: token.decimals }, { language, symbol: token.symbol })!.text;
  return { EN: text('EN'), PT: text('PT') };
};
export const amountsWords = (list: readonly { readonly units: bigint; readonly token: { readonly decimals: number; readonly symbol: string } }[]): BothLanguages => {
  const shown = list.filter(item => item.units > 0n), all = (shown.length ? shown : list.slice(0, 1)).map(item => amountWords(item.units, item.token));
  return { EN: all.map(item => item.EN).join(' + '), PT: all.map(item => item.PT).join(' + ') };
};
/** A decimal string in each language's separators, with what follows it ("1.6", "72.5%"). */
export const decimalWords = (value: string, unit = ''): BothLanguages => ({ EN: `${value}${unit}`, PT: `${value.replace('.', ',')}${unit}` });
/** "2,850.1 to 3,120.4 USDC per WETH". */
export const rangeWords = (range: { readonly lower: string; readonly upper: string; readonly base: string; readonly quote: string }): BothLanguages => ({
  EN: `${range.lower} to ${range.upper} ${pairWords(range).EN}`, PT: `${range.lower.replace('.', ',')} a ${range.upper.replace('.', ',')} ${pairWords(range).PT}` });
export const pairWords = ({ base, quote }: { readonly base: string; readonly quote: string }): BothLanguages => ({ EN: `${quote} per ${base}`, PT: `${quote} por ${base}` });
