// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-ONRAMP-001: MoonPay through Privy's on-ramp, in the person's browser.
 *
 * The three requests are the ones Privy's own React SDK makes (`useFiatOnramp`, 3.53.1), with the types Privy publishes in `@privy-io/node` and the person's own Privy session, which Privy requires along
 * with an allowed origin: FloFi's server cannot make them and never sees that session's token. The SDK's hook is not used because it answers only `submitted` or `confirmed`: no reference, no refund, and it
 * falls back to another payment method without saying so. Privy documents the hook and not these requests, so any answer of another shape is refused here and nothing starts (docs/deploy/RAMP.md).
 *
 * PIX means PIX: a purchase goes on only with a quote whose own payment method is PIX, from MoonPay directly, and the page opened is the one for that method. Any other method is never taken in its place.
 */
import type { FiatOnrampQuote, FiatOnrampTransactionStatus, GetFiatOnrampQuotesInput, GetFiatOnrampTransactionStatusInput, GetFiatOnrampURLInput } from '@privy-io/node/resources';
import type { RampEnvironment, RampMethod, RampRoute } from './providers';
import type { RampReport } from './views';
import type { RampSignal } from './operation';

const API = 'https://auth.privy.io/api/v1/onramp/fiat/', TIMEOUT_MS = 20_000;
/** Where MoonPay's own payment page is. A page anywhere else is never opened. */
const PAYMENT_HOSTS: Readonly<Record<RampEnvironment, readonly string[]>> = { production: ['buy.moonpay.com'], sandbox: ['buy-sandbox.moonpay.com'] };
/** Whether an address is the provider's own payment page (`environment` absent: of either). */
export function isPaymentPage(address: string, environment?: RampEnvironment): boolean {
  let url: URL;
  try { url = new URL(address); } catch { return false; }
  return url.protocol === 'https:' && !url.username && !url.password && !url.port && (environment ? PAYMENT_HOSTS[environment] : Object.values(PAYMENT_HOSTS).flat()).includes(url.hostname);
}
const PROVIDER: Readonly<Record<RampEnvironment, 'moonpay' | 'moonpay-sandbox'>> = { production: 'moonpay', sandbox: 'moonpay-sandbox' };
const REFERENCE = /^[A-Za-z0-9._:-]{1,200}$/;
const SIGNAL: Readonly<Record<FiatOnrampTransactionStatus, RampSignal | null>> = { pending: 'AWAITING_PAYMENT', processing: 'PROCESSING', completed: 'PAID', failed: 'FAILED', cancelled: 'CANCELLED', refunded: 'REFUNDED', unknown: null };

export type PrivyRampDeps = { readonly appId: string; /** The person's own access token, from Privy's SDK in this page. */ readonly token: () => Promise<string | null>; readonly fetch?: typeof fetch };
export type PrivyPurchase = { readonly environment: RampEnvironment; readonly fiat: string; /** A canonical decimal. */ readonly amount: string; readonly method: RampMethod; readonly route: RampRoute; readonly wallet: string };
/** AVAILABLE: this method can pay for exactly this now. NOT_OFFERED: the provider answered, and not with this method. UNAVAILABLE: no answer FloFi can use (the on-ramp may be off in the app's settings at Privy). */
export type PrivyQuote = { readonly status: 'AVAILABLE'; readonly paymentMethod: string } | { readonly status: 'NOT_OFFERED' | 'UNAVAILABLE' };

const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
/** Privy's own category of a quote's method, or the method itself where an older answer has none. MoonPay's name for it is `pix_instant_payment`. */
const isMethod = (quote: Pick<FiatOnrampQuote, 'payment_method' | 'payment_method_category'>, method: RampMethod): boolean => method === 'PIX' && (quote.payment_method_category ?? (/^pix(_instant_payment)?$/i.test(quote.payment_method) ? 'PIX' : '')) === 'PIX';

export function createPrivyRamp({ appId, token, fetch: send = fetch }: PrivyRampDeps) {
  async function ask(path: string, method: 'PUT' | 'POST' | 'GET', body: unknown, signal?: AbortSignal): Promise<{ readonly status: number; readonly body: Record<string, unknown> | null }> {
    const access = await token();
    if (!access) throw new Error('RAMP_SIGN_IN_REQUIRED');
    // By hand: `AbortSignal.any` is missing in browsers people still use.
    const own = new AbortController(), stop = () => own.abort(), timer = setTimeout(stop, TIMEOUT_MS);
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
    try {
    const response = await send(API + path, { method, cache: 'no-store', redirect: 'error', referrerPolicy: 'strict-origin', signal: own.signal,
      headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${access}`, 'privy-app-id': appId }, ...body === undefined ? {} : { body: JSON.stringify(body) } });
    return { status: response.status, body: object(await response.json().catch(() => null)) };
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', stop); }
  }
  const source = ({ fiat, amount }: PrivyPurchase) => ({ asset: fiat, amount }), destination = ({ route, wallet }: PrivyPurchase) => ({ asset: route.asset, chain: route.network, address: wallet });
  return {
    /** Whether the provider takes this payment now. It says nothing of its rate or fees: Privy's answer has none. */
    async quote(purchase: PrivyPurchase, signal?: AbortSignal): Promise<PrivyQuote> {
      const input: GetFiatOnrampQuotesInput = { source: source(purchase), destination: destination(purchase), environment: purchase.environment };
      const answer = await ask('quotes', 'PUT', input, signal);
      if (answer.status !== 200 || !Array.isArray(answer.body?.quotes)) return { status: 'UNAVAILABLE' };
      const quotes = answer.body.quotes.map(object).filter((quote): quote is Record<string, unknown> & FiatOnrampQuote => quote !== null && typeof quote.payment_method === 'string' && quote.provider === PROVIDER[purchase.environment]);
      const own = quotes.find(quote => isMethod(quote, purchase.method) && (quote.source_currency_code == null || quote.source_currency_code.toUpperCase() === purchase.fiat));
      return own ? { status: 'AVAILABLE', paymentMethod: own.payment_method } : { status: 'NOT_OFFERED' };
    },
    /** The provider's payment page for exactly this purchase and method, and the reference its status is read with. */
    async session(purchase: PrivyPurchase, paymentMethod: string, returnTo: string): Promise<{ readonly url: string; readonly reference: string }> {
      const input: GetFiatOnrampURLInput = { source: source(purchase), destination: destination(purchase), provider: PROVIDER[purchase.environment], payment_method: paymentMethod, redirect_url: returnTo };
      const { status, body } = await ask('provider_session_url', 'POST', input);
      if (status < 200 || status > 299 || body?.type !== 'url' || typeof body.url !== 'string' || typeof body.session_id !== 'string' || !REFERENCE.test(body.session_id)) throw new Error('RAMP_SESSION_UNAVAILABLE');
      if (!isPaymentPage(body.url, purchase.environment)) throw new Error('RAMP_PAYMENT_PAGE_REFUSED');
      return { url: new URL(body.url).href, reference: body.session_id };
    },
    /** What the provider says of it now; null when it says nothing FloFi can use. */
    /** What the provider says now. Null: it answered, and it is nothing new. Throws when it did not answer. */
    async status(environment: RampEnvironment, reference: string, signal?: AbortSignal): Promise<RampReport | null> {
      const input: GetFiatOnrampTransactionStatusInput = { session_id: reference, provider: PROVIDER[environment] };
      const { status, body } = await ask(`status?${new URLSearchParams({ ...input }).toString()}`, 'GET', undefined, signal);
      if (status !== 200 || body?.session_id !== reference || typeof body.status !== 'string' || !Object.hasOwn(SIGNAL, body.status)) throw new Error('RAMP_STATUS_UNAVAILABLE');
      const read = SIGNAL[body.status as FiatOnrampTransactionStatus];
      return read && { signal: read, transaction: typeof body.transaction_id === 'string' && REFERENCE.test(body.transaction_id) ? body.transaction_id : null };
    },
  };
}
export type PrivyRamp = ReturnType<typeof createPrivyRamp>;
