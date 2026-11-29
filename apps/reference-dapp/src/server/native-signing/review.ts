// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: the financial Review a conversation shows before the owner's wallet is asked — taken only from the flow's
 * own fresh simulation of this owner's exact transaction (the same record the FloFi signing page reviews), never from a model, a quote or the
 * proposal text. Amounts use FloFi's one display rule (six significant digits, `≈` only on an estimate, a minimum rounded down).
 */
import { formatDisplayTokenAmount } from '../../domain/token-amount-display.ts';
import type { NativeFlow, NativeLendingAction, NativeLendingTerms, NativeReview } from './session-store.ts';

type Json = Readonly<Record<string, unknown>>;
const obj = (value: unknown): Json => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};
const fail = (code: string): never => { throw new Error(code); };
const units = (value: unknown): string => typeof value === 'string' && /^(0|[1-9][0-9]{0,30})$/.test(value) ? value : fail('NATIVE_REVIEW_INVALID');
const decimals = (value: unknown): number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 18 ? value : fail('NATIVE_REVIEW_INVALID');
const symbol = (value: unknown): string => typeof value === 'string' && /^[A-Za-z0-9.$_-]{1,24}$/.test(value) ? value : fail('NATIVE_REVIEW_INVALID');
const account = (value: unknown): string => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value) ? value : fail('NATIVE_REVIEW_INVALID');
const text = (value: unknown, pattern: RegExp): string => typeof value === 'string' && pattern.test(value) ? value : fail('NATIVE_REVIEW_INVALID');
const bps = (value: unknown): number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000 ? value : fail('NATIVE_REVIEW_INVALID');
const LENDING_FLOWS: Readonly<Partial<Record<NativeFlow, { readonly protocol: string; readonly provider: NativeLendingTerms['provider'] }>>> = Object.freeze({
  'kamino-lending': { protocol: 'kamino-lend', provider: 'Kamino Lend' }, 'jupiter-lend': { protocol: 'jupiter-lend', provider: 'Jupiter Lend' } });
const LENDING_ACTIONS: readonly NativeLendingAction[] = ['supply', 'borrow', 'repay', 'withdraw'];

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend run's Review (the flow's `gryloo.solana-lending-review.v1`). Supply and repay
 * spend at most `maximumSpend` (Repay all: the owner's ceiling); borrow and withdraw spend nothing but fees and receive `simulatedAmount` with the
 * floor `minimumReceive` (Withdraw all: the authored amount). The fee line is the reviewed network fee ceiling plus account rent. Risk is FloFi's
 * protocol-native margin (debt at most half the liquidation limit) only where the Review applies it; never an Aave health factor.
 */
function nativeLendingReview(flow: NativeFlow, review: Json, base: Omit<NativeReview, 'action' | 'pay' | 'receive' | 'recipient' | 'maximumNetworkCostLamports' | 'lending'>): NativeReview {
  const venue = LENDING_FLOWS[flow]!;
  if (review.format !== 'gryloo.solana-lending-review.v1' || review.protocol !== venue.protocol || review.providerLabel !== venue.provider || base.network !== 'Solana')
    fail('NATIVE_REVIEW_INVALID');
  const action = LENDING_ACTIONS.find(candidate => candidate === review.operation) ?? fail('NATIVE_REVIEW_INVALID');
  const mode = review.mode === 'EXACT' || review.mode === 'FULL' ? review.mode : fail('NATIVE_REVIEW_INVALID');
  const asset = obj(review.asset), position = obj(review.position), risk = obj(review.risk);
  const token = { symbol: symbol(asset.symbol), decimals: decimals(asset.decimals) };
  const spends = action === 'supply' || action === 'repay';
  const address = position.address === null ? null : account(position.address);
  if (typeof position.created !== 'boolean') fail('NATIVE_REVIEW_INVALID');
  const measured = risk.applies === true && (risk.model === 'KAMINO_LTV' || risk.model === 'JUPITER_VAULT_RATIO')
    ? { measure: risk.model === 'KAMINO_LTV' ? 'LTV' as const : 'DEBT_RATIO' as const, measuredBps: bps(risk.measuredBps), limitBps: bps(risk.limitBps), liquidationBps: bps(risk.liquidationBps) }
    : null;
  return { ...base, action, recipient: null, feeToken: null,
    pay: spends ? { ...token, amount: units(review.maximumSpend) } : null,
    receive: spends ? null : { ...token, amount: units(review.simulatedAmount), minimum: units(review.minimumReceive) },
    maximumNetworkCostLamports: units(review.maximumNetworkCostLamports),
    lending: { provider: venue.provider, market: text(review.marketLabel, /^[A-Za-z0-9 ·/().-]{1,80}$/), mode, position: { created: position.created as boolean, address }, risk: measured } };
}

/** The Review of a simulated run of one of the native flows (`record` as the flow's `simulate` returned it). */
export function nativeReviewOf(flow: NativeFlow, record: unknown): NativeReview {
  const r = obj(record), review = obj(r.review), gas = review.gas ? obj(review.gas) : null, token = gas ? obj(gas.token) : null;
  const base = { flow, runId: text(r.id, /^[a-z]{4,8}-[a-f0-9]{32}$/), commitment: text(review.commitment, /^[A-Za-z0-9:_-]{8,200}$/),
    expiresAt: text(review.expiresAt, /^\d{4}-\d{2}-\d{2}T/), owner: account(review.owner), network: text(review.network ?? 'Solana', /^Solana( Devnet)?$/),
    feeToken: gas && token ? { symbol: symbol(token.symbol), amount: units(gas.amount), decimals: decimals(token.decimals) } : null };
  if (LENDING_FLOWS[flow]) return nativeLendingReview(flow, review, base);
  if (flow === 'jupiter-swap') {
    const input = obj(review.input), output = obj(review.output), quote = obj(review.quote);
    return { ...base, network: 'Solana', action: 'swap', pay: { symbol: symbol(input.symbol), amount: units(review.amount), decimals: decimals(input.decimals) },
      receive: { symbol: symbol(output.symbol), amount: units(quote.outAmount), decimals: decimals(output.decimals), minimum: units(quote.otherAmountThreshold) },
      recipient: null, maximumNetworkCostLamports: gas ? null : units(String(BigInt(units(review.estimatedFeeLamports))
        + BigInt(units(obj(review.simulationResult).accountCreationLamports ?? '0')))) };
  }
  const asset = obj(review.asset);
  return { ...base, action: 'transfer', pay: { symbol: symbol(asset.symbol), amount: units(review.amount), decimals: decimals(asset.decimals) }, receive: null,
    recipient: account(review.recipient), maximumNetworkCostLamports: gas ? null : units(review.maximumNetworkCostLamports) };
}

const WORDS = {
  EN: { title: { transfer: 'Review: transfer on', swap: 'Review: swap on', supply: 'Review: supply on', borrow: 'Review: borrow on', repay: 'Review: repay on',
    withdraw: 'Review: withdraw on' }, send: 'You send', pay: 'You pay', receive: 'You receive (estimated)', minimum: 'Minimum received',
    to: 'To', from: 'From your wallet', fee: 'Network fee and account deposits, at most', feeToken: 'Network fee, paid in', valid: 'Valid until',
    note: 'Nothing is signed or sent yet. Your wallet shows this exact transaction next; only your approval there sends it.',
    lending: { protocol: 'Protocol', supply: 'You supply', repay: 'You repay', repayAll: 'Repay all, at most', borrow: 'You borrow', withdraw: 'You withdraw (estimated)',
      withdrawAll: 'Withdraw all, expected', minimum: 'You receive at least', newPosition: 'Position: new (created by this transaction)', position: 'Position',
      LTV: 'LTV after', DEBT_RATIO: 'Debt ratio after', limit: 'FloFi limit (half of the liquidation limit)', liquidation: 'liquidation',
      rates: 'Rates are variable and read on chain; they can change after this Review.' } },
  PT: { title: { transfer: 'Revisão: transferência na', swap: 'Revisão: troca na', supply: 'Revisão: supply na', borrow: 'Revisão: empréstimo tomado na', repay: 'Revisão: pagamento na',
    withdraw: 'Revisão: retirada na' }, send: 'Você envia', pay: 'Você paga', receive: 'Você recebe (estimado)', minimum: 'Mínimo recebido',
    to: 'Para', from: 'Da sua carteira', fee: 'Taxa de rede e depósitos de conta, no máximo', feeToken: 'Taxa de rede, paga em', valid: 'Válida até',
    note: 'Nada foi assinado nem enviado ainda. A sua carteira mostra esta transação exata em seguida; só a sua aprovação lá a envia.',
    lending: { protocol: 'Protocolo', supply: 'Você deposita (supply)', repay: 'Você paga', repayAll: 'Pagar tudo, no máximo', borrow: 'Você toma emprestado', withdraw: 'Você retira (estimado)',
      withdrawAll: 'Retirar tudo, esperado', minimum: 'Você recebe no mínimo', newPosition: 'Posição: nova (criada por esta transação)', position: 'Posição',
      LTV: 'LTV depois', DEBT_RATIO: 'Razão de dívida depois', limit: 'Limite da FloFi (metade do limite de liquidação)', liquidation: 'liquidação',
      rates: 'As taxas são variáveis e lidas on-chain; podem mudar depois desta revisão.' } },
} as const;
/** Basis points as a percent with two decimals in the conversation's language. */
const percent = (value: number, language: 'EN' | 'PT') => { const shown = (value / 100).toFixed(2); return `${language === 'PT' ? shown.replace('.', ',') : shown}%`; };
/** A Solana account as `Abcd…wxyz` (a conversation can be a group, or kept in a host's history: the owner's own wallet is recognisable shortened). */
export const shortAccount = (account: string) => account.length > 12 ? `${account.slice(0, 4)}…${account.slice(-4)}` : account;
/**
 * The Review as plain-text lines in the conversation's language (no markup: every channel shows them as text). `shortOwner`: the owner's wallet
 * shortened (the conversation and the panel); the signer's own page shows it in full. The recipient is always in full: it is what the owner checks.
 */
export function nativeReviewLines(review: NativeReview, language: 'EN' | 'PT', options: { readonly shortOwner?: boolean } = {}): string[] {
  const w = WORDS[language], lang = language === 'PT' ? 'PT' as const : 'EN' as const;
  const amount = (value: string, decimalsOf: number, sym: string, rounding: 'nearest' | 'down' | 'up', marker = false) =>
    formatDisplayTokenAmount({ units: value, decimals: decimalsOf }, { rounding, marker, symbol: sym, language: lang });
  const time = new Date(review.expiresAt).toISOString().slice(11, 19) + ' UTC';
  if (review.lending) return nativeLendingLines(review, review.lending, language, amount, time, options);
  if (!review.pay) fail('NATIVE_REVIEW_INVALID');
  const pay = review.pay!;
  return [`${w.title[review.action]} ${review.network}`,
    `${review.action === 'transfer' ? w.send : w.pay}: ${amount(pay.amount, pay.decimals, pay.symbol, 'nearest')}`,
    ...review.receive ? [`${w.receive}: ${amount(review.receive.amount, review.receive.decimals, review.receive.symbol, 'nearest', true)}`,
      ...review.receive.minimum ? [`${w.minimum}: ${amount(review.receive.minimum, review.receive.decimals, review.receive.symbol, 'down')}`] : []] : [],
    ...review.recipient ? [`${w.to}: ${review.recipient}`] : [], `${w.from}: ${options.shortOwner ? shortAccount(review.owner) : review.owner}`,
    review.feeToken ? `${w.feeToken} ${review.feeToken.symbol}: ${amount(review.feeToken.amount, review.feeToken.decimals, review.feeToken.symbol, 'up')}`
      : review.maximumNetworkCostLamports ? `${w.fee}: ${amount(review.maximumNetworkCostLamports, 9, 'SOL', 'up')}` : '',
    `${w.valid} ${time}`, w.note].filter(Boolean);
}

/**
 * A Kamino Lend / Jupiter Lend Review in the conversation: the operation and venue, what the wallet spends at most (supply, repay; Repay all: the
 * ceiling, never "amount + 1") or receives (borrow, withdraw: the estimate and the floor), the position, FloFi's margin in the protocol's own terms
 * where it applies, the fee ceiling with account rent, the validity, and that nothing is signed yet. Never a health factor; never "safe".
 */
function nativeLendingLines(review: NativeReview, lending: NativeLendingTerms, language: 'EN' | 'PT',
  amount: (value: string, decimals: number, symbol: string, rounding: 'nearest' | 'down' | 'up', marker?: boolean) => string, time: string,
  options: { readonly shortOwner?: boolean }): string[] {
  const w = WORDS[language], l = w.lending, full = lending.mode === 'FULL';
  const moved = review.action === 'supply' || review.action === 'repay'
    ? review.pay ? [`${review.action === 'supply' ? l.supply : full ? l.repayAll : l.repay}: ${amount(review.pay.amount, review.pay.decimals, review.pay.symbol, 'up')}`] : []
    : review.receive ? [review.action === 'borrow' ? `${l.borrow}: ${amount(review.receive.amount, review.receive.decimals, review.receive.symbol, 'down')}`
        : `${full ? l.withdrawAll : l.withdraw}: ${amount(review.receive.amount, review.receive.decimals, review.receive.symbol, 'down', true)}`,
      ...review.receive.minimum && review.receive.minimum !== '0' ? [`${l.minimum}: ${amount(review.receive.minimum, review.receive.decimals, review.receive.symbol, 'down')}`] : []] : [];
  const position = lending.position.created ? l.newPosition : `${l.position}: ${lending.position.address ? shortAccount(lending.position.address) : '—'}`;
  const risk = lending.risk ? [`${l[lending.risk.measure]}: ${percent(lending.risk.measuredBps, language)} · ${l.limit} ${percent(lending.risk.limitBps, language)} · `
    + `${l.liquidation} ${percent(lending.risk.liquidationBps, language)}`] : [];
  return [`${w.title[review.action]} ${review.network}`, `${l.protocol}: ${lending.provider} · ${lending.market}`, ...moved, position, ...risk,
    `${w.from}: ${options.shortOwner ? shortAccount(review.owner) : review.owner}`,
    ...review.maximumNetworkCostLamports ? [`${w.fee}: ${amount(review.maximumNetworkCostLamports, 9, 'SOL', 'up')}`] : [],
    ...review.action === 'borrow' ? [l.rates] : [], `${w.valid} ${time}`, w.note];
}
