// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-ONRAMP-001: a request to add funds with money of a country ("quero depositar 500 reais"), in closed fields, and what FloFi answers. The model names what the person said; what
 * can be bought is the registry's (`ramp/providers.ts`), and the one thing that is not there is named instead of being replaced. Nothing here starts a payment: the answer is a button that opens the
 * same dialog as everywhere else. Pure.
 */
import type { Language } from '../i18n/language';
import { RAMP_PROVIDERS, rampChoice, type RampProvider } from '../ramp/providers';
import { fiatText } from '../ramp/text';
import { canonicalDecimal, amountReadings, spokenNumbers } from './written-number';

const say = (language: Language, en: string, pt: string): string => language === 'PT' ? pt : en;
export const FUNDS_DIRECTIONS = ['ADD', 'WITHDRAW'] as const, FUNDS_CURRENCIES = ['BRL', 'USD', 'EUR', 'OTHER'] as const, FUNDS_METHODS = ['PIX', 'CARD', 'BANK_TRANSFER', 'OTHER'] as const;
export const FUNDS_NETWORKS = ['BASE', 'SOLANA', 'ETHEREUM', 'ARBITRUM', 'OTHER'] as const;
/** What is absent was not said. `amount`: money paid, of `currency`. */
export type FundsAsk = { readonly area: 'FUNDS'; readonly op: (typeof FUNDS_DIRECTIONS)[number]; readonly amount?: string; readonly currency?: (typeof FUNDS_CURRENCIES)[number]; readonly method?: (typeof FUNDS_METHODS)[number]; readonly asset?: string; readonly network?: (typeof FUNDS_NETWORKS)[number] };
/** The button that opens Add funds with what was said. */
export type FundsCard = { readonly kind: 'FUNDS'; readonly amount: string | null; readonly routeId: string | null };
export const FUNDS_AMOUNT = /^(?!0+(?:\.0+)?$)\d{1,9}(?:\.\d{1,2})?$/;

/** Whether the person wrote this amount, in figures or in words, in this request or the message before it. An older figure was about something else. */
export const fundsAmountSaid = (amount: string, words: readonly string[]): boolean => { const wanted = canonicalDecimal(amount);
  return words.slice(-2).some(text => (text.match(/\d(?:[\d.,]*\d)?(?!\s*%)/g) ?? []).some(token => amountReadings(token).includes(wanted)) || spokenNumbers(text).some(number => !number.percent && number.value === wanted)); };

/** Where the change of the plan stands among the other calls of its answer, in the text that holds them. */
export const PLAN_HERE = '{"plan":true}';
/** The purchase that another call of the same answer is, from that call's own closed fields (`CopilotEnvironment.beside`, in lower case), or null. */
export type PurchaseBeside = { readonly asset: string | null; readonly amount: string | null; readonly currency: string | null; readonly network: string | null; /** It was asked for after the change of the plan, which then is of what the wallet holds. */ readonly after: boolean };
export function purchaseBeside(beside: string | undefined): PurchaseBeside | null {
  for (const { 0: text, index } of (beside ?? '').matchAll(/\{[^{}]*"area":"funds"[^{}]*\}/g)) {
    let call: Readonly<Record<string, unknown>>;
    try { call = JSON.parse(text) as Readonly<Record<string, unknown>>; } catch { continue; }
    const field = (name: string) => typeof call[name] === 'string' ? call[name] as string : null, amount = field('amount');
    if (call.op === 'add') return { asset: field('asset'), amount: amount && FUNDS_AMOUNT.test(amount) ? canonicalDecimal(amount) : null, currency: field('currency'), network: field('network'), after: beside!.slice(0, index).includes(PLAN_HERE) };
  }
  return null;
}
const ROUTES = RAMP_PROVIDERS.flatMap(({ routes }) => routes), isOf = ({ symbol, asset }: (typeof ROUTES)[number], name: string): boolean => symbol.toLowerCase() === name.toLowerCase() || asset.toLowerCase() === name.toLowerCase();
/** What purchases deliver, where a request names no token. */
export const PURCHASED = ROUTES[0]!.symbol;
/** A coin by one name, whichever token of it is meant: bitcoin is BTC, WBTC and cbBTC. */
const coinOf = (name: string): string => name.toLowerCase().replace(/^bitcoin$/, 'btc').replace(/^ether(?:eum)?$/, 'eth').replace(/^solana$/, 'sol').replace(/^(?:w|cb|t)(?=(?:btc|eth|sol)$)/, '');
/**
 * Whether what a purchase delivers may be this asset (its symbol or its address) on this network. What is not said may be it. One of a coin nobody here sells is refused, and what follows it was still about
 * that coin.
 */
export function mayDeliver(purchase: Pick<PurchaseBeside, 'asset' | 'network'>, asset: string | null | undefined, network: string | null | undefined): boolean {
  if (purchase.asset && !ROUTES.some(route => isOf(route, purchase.asset!))) return !asset || coinOf(asset) === coinOf(purchase.asset);
  return ROUTES.some(route => (!asset || isOf(route, asset)) && [network, purchase.network].every(place => !place || route.networkName.toLowerCase() === place.toLowerCase()));
}
/** Whether this is a money that purchases are made with. */
export const buysWith = (currency: string): boolean => RAMP_PROVIDERS.some(({ fiat }) => fiat.some(known => known === currency));

export const FUNDS_RECALL = 'Flofi showed the user a button to add funds with money. Nothing was paid and nothing has arrived yet.';
export type FundsAnswer = { readonly card: FundsCard; readonly text: string } | { readonly card: null; readonly text: string };
/** `state`: OFF where no provider is on. */
export function answerFunds(asked: FundsAsk, { state, words, providers }: { readonly state: 'OFFERED' | 'SIGNED_OUT' | 'OFF'; readonly words: readonly string[]; readonly providers: readonly RampProvider[] }, language: Language): FundsAnswer {
  const no = (en: string, pt: string): FundsAnswer => ({ card: null, text: say(language, en, pt) });
  if (state === 'OFF') return no('Adding funds isn’t available here yet.', 'Adicionar fundos ainda não está disponível aqui.');
  const choice = rampChoice({ direction: asked.op === 'WITHDRAW' ? 'OFF' : 'ON', fiat: asked.currency ?? null, method: asked.method ?? null, symbol: asked.asset?.toUpperCase() ?? null, network: asked.network ?? null }, providers);
  if ('missing' in choice) switch (choice.missing) {
    case 'DIRECTION': return no('FloFi can’t turn crypto into money yet.', 'A FloFi ainda não converte cripto em dinheiro.');
    case 'FIAT': return no('You can add funds only with reais (BRL).', 'Só dá para adicionar fundos em reais (BRL).');
    case 'METHOD': return no('You can add funds only with PIX.', 'Só dá para adicionar fundos com PIX.');
    case 'ASSET': return no('With PIX you can buy only USDC.', 'Com PIX dá para comprar só USDC.');
    case 'NETWORK': return no('USDC bought with PIX arrives on Base or Solana.', 'USDC comprado com PIX chega na Base ou na Solana.');
  }
  if (state === 'SIGNED_OUT') return no('Sign in to your FloFi account to add funds.', 'Entre na sua conta FloFi para adicionar fundos.');
  const [offer] = choice.offers, only = offer && offer.routes.length === 1 && asked.network ? offer.routes[0]! : null;
  // A figure counts as money only with its currency, and only when the person wrote it.
  const amount = asked.amount && asked.currency && fundsAmountSaid(asked.amount, words) ? asked.amount : null, money = amount && offer ? fiatText(amount, offer.fiat, language) : null;
  return { card: { kind: 'FUNDS', amount, routeId: only?.id ?? null }, text: money ? only ? say(language, `${money} in ${only.symbol} on ${only.networkName}, paid with PIX.`, `${money} em ${only.symbol} na ${only.networkName}, pagos com PIX.`)
    : say(language, `${money} in USDC, paid with PIX. Choose the network and wallet.`, `${money} em USDC, pagos com PIX. Escolha a rede e a carteira.`) : say(language, 'Choose how much to add with PIX.', 'Escolha quanto adicionar com PIX.') };
}
/** A card read back from a stored message, or null. */
export const fundsCardOf = ({ amount, routeId }: Readonly<Record<string, unknown>>, providers: readonly RampProvider[]): FundsCard | null =>
  (amount === null || typeof amount === 'string' && FUNDS_AMOUNT.test(amount)) && (routeId === null || typeof routeId === 'string' && providers.some(({ routes }) => routes.some(({ id }) => id === routeId))) ? { kind: 'FUNDS', amount, routeId } : null;
