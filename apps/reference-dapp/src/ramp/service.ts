// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-ONRAMP-001: a person's purchases with fiat money, for the verified account of the request.
 *
 *   start    writes the purchase down, with the block the network is at, before the provider is asked for anything
 *   bind     the provider's reference, once
 *   report   what the person's own session with the provider read of it. A hint: it never makes a delivery
 *   settle   looks on the network for the payments that are confirmed and due (at most once each `next_check_at`, whoever asks)
 *   overview what there is
 *
 * The destination is always an address of this account, read from its verified wallets and never taken from the browser's word. FloFi pays nothing, receives nothing and adds no fee.
 */
import type { EnabledRamp } from './config.ts';
import type { Delivery, DeliveryReader } from './delivery.ts';
import { afterSignal, AWAITING_TTL_MS, CREATED_TTL_MS, DELIVERY_WATCH_MS, fiatDecimal, fiatMinor, lapsed, nextDeliveryCheck, plausible, PROCESSING_TTL_MS, UNREAD_WATCH_MS } from './operation.ts';
import type { RampOperation, RampStore } from './pg-store.ts';
import { rampProvider, rampRoute, rampRouteOf } from './providers.ts';
import type { RampOverview, RampReport, RampRequest, RampView } from './views.ts';

export type AccountWallet = { readonly namespace: 'eip155' | 'solana'; readonly address: string; /** The name its owner knows it by. */ readonly label: string };
type Log = (event: string, fields: Readonly<Record<string, string | number | undefined>>) => void;
export type RampDeps = { readonly store: RampStore; readonly ramps: readonly EnabledRamp[]; readonly reader: DeliveryReader; readonly now: () => Date; readonly log: Log };
const SHOWN_OVER = 10, SETTLED_AT_ONCE = 3, SWEPT_AT_ONCE = 20;
/** The most one read of a network takes. The lease outlives it, so nobody else makes the same read. */
const READ_MS = 120_000, LEASE_MS = READ_MS + 60_000;
const UNREAD_AGAIN_MS = 30 * 60_000;
/** How long the person who pressed the button waits for the network's position. */
const POSITION_MS = 8_000;
/** The most one purchase may be written down for. The provider has its own limits, and says so on its page. */
const MOST_MINOR = 10_000_000;
const fail = (code: string): never => { throw new Error(code); };
/** Only a closed code is logged: the message of a driver or of a node may hold anything. */
const codeOf = (cause: unknown): string => cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'UNKNOWN';
/** What a transaction is called on each network. Another name the provider has for it says nothing here. */
const HASH = { evm: /^0x[0-9a-fA-F]{64}$/, solana: /^[1-9A-HJ-NP-Za-km-z]{86,88}$/ } as const;

/** What `work` answers, or `code` when it takes longer. */
async function within<T>(ms: number, code: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work, new Promise<never>((_, refuse) => { timer = setTimeout(() => refuse(new Error(code)), ms); })]); } finally { clearTimeout(timer); }
}
export function rampView(o: RampOperation): RampView {
  const route = rampRouteOf(o.network, o.asset) ?? fail('RAMP_ROUTE_UNKNOWN');
  return { id: o.operationId, provider: o.provider, providerName: rampProvider(o.provider)?.name ?? o.provider, test: o.environment === 'sandbox', state: o.state, code: o.code, fiat: o.fiat, amount: fiatDecimal(o.fiatMinor), method: o.method, route,
    wallet: o.wallet, received: o.delivery?.amount ?? null, tx: o.delivery?.tx ?? null, reference: o.providerRef, createdAt: o.createdAt.toISOString(), updatedAt: o.updatedAt.toISOString() };
}

/** Looks for one confirmed payment on the network. It is delivered by the transaction the provider named and by no other, or, when it named none, by the only transfer it can be. Anything else stays undecided and says so. */
export async function settleRamp({ store, reader, now, log }: Pick<RampDeps, 'store' | 'reader' | 'now' | 'log'>, o: RampOperation): Promise<'DELIVERED' | 'WAITING' | 'GIVEN_UP' | 'UNREAD'> {
  const route = rampRouteOf(o.network, o.asset) ?? fail('RAMP_ROUTE_UNKNOWN'), paidAt = o.paidAt ?? fail('RAMP_STATE_INVALID');
  const later = () => nextDeliveryCheck(o.checks + 1, paidAt, now());
  const wait = async (next: Date | null, through: number | null, code: string | null) => {
    await store.wait(o, { next, through, code: next ? null : code, counted: true });
    if (!next) log('ramp.delivery_undecided', { operation: o.operationId, code: code ?? undefined });
    return next ? 'WAITING' as const : 'GIVEN_UP' as const;
  };
  const named = o.providerTx !== null && HASH[route.ecosystem].test(o.providerTx) ? route.ecosystem === 'evm' ? o.providerTx.toLowerCase() : o.providerTx : null, from = o.scannedPosition === null ? o.fromPosition ?? fail('RAMP_STATE_INVALID') : o.scannedPosition + 1;
  const read = await within(READ_MS, 'RAMP_NETWORK_UNAVAILABLE', reader.read(route, { wallet: o.wallet, from, fits: (units, tx) => named === null ? plausible(o.fiat, o.fiatMinor, units, route.decimals) : tx === named })).catch((cause: unknown) => {
    log('ramp.delivery_read_failed', { operation: o.operationId, code: codeOf(cause) });
    return null;
  });
  if (!read) { const at = now().getTime(); await wait(later() ?? (at - paidAt.getTime() < UNREAD_WATCH_MS ? new Date(at + UNREAD_AGAIN_MS) : null), null, 'RAMP_DELIVERY_NOT_SEEN'); return 'UNREAD'; }
  /** Whether another purchase that waits may be the one this transfer is of: by the transaction its provider named, or by its amount. */
  const mayBe = (other: RampOperation, { tx, amount }: Delivery): boolean => other.providerTx !== null && HASH[route.ecosystem].test(other.providerTx) ? (route.ecosystem === 'evm' ? other.providerTx.toLowerCase() : other.providerTx) === tx : plausible(other.fiat, other.fiatMinor, BigInt(amount), route.decimals);
  const taken = read.found.length ? await store.claimed(o.network, read.found.map(item => item.tx)) : new Set<string>(), found = read.found.filter(item => !taken.has(`${item.tx}:${item.index}`));
  if (!found.length) return wait(later(), read.through, 'RAMP_DELIVERY_NOT_SEEN');
  const last = Math.max(read.through, ...found.map(item => item.position));
  const only = found.length === 1 ? found[0]! : null, one = only && (named !== null || !(await store.rivals(o, only.position)).some(other => mayBe(other, only))) ? only : null;
  // Two transfers that fit, or two payments that wait for one: it is not FloFi's to choose. The money is in the wallet either way, and the Portfolio shows it.
  if (!one) return wait(null, last, 'RAMP_DELIVERY_AMBIGUOUS');
  if (!await store.deliver(o, one, now())) return wait(later(), null, 'RAMP_DELIVERY_NOT_SEEN');
  log('ramp.delivered', { operation: o.operationId, provider: o.provider, seconds: Math.round((now().getTime() - paidAt.getTime()) / 1000) });
  return 'DELIVERED';
}

export function createRampService(deps: RampDeps) {
  const { store, ramps, reader, now, log } = deps;
  /** An operation that time ended is over from the first read on, and a late answer of the provider still moves it. */
  const current = async (o: RampOperation): Promise<RampOperation> => {
    // Confirmed long ago and never looked for to the end, as where nothing here can search its network: it says so, and stands in nobody's way.
    if (o.state === 'PAID' && o.nextCheckAt && o.paidAt && now().getTime() - o.paidAt.getTime() > UNREAD_WATCH_MS + DELIVERY_WATCH_MS) { await store.wait(o, { next: null, through: null, code: 'RAMP_DELIVERY_NOT_SEEN', counted: false }); return store.find(o.accountId, o.operationId); }
    return lapsed(o.state, o.updatedAt, now()) && await store.move(o, 'EXPIRED', now(), { code: o.state === 'PROCESSING' ? 'RAMP_NOT_CONFIRMED' : 'RAMP_NO_PAYMENT_SEEN' }) ? store.find(o.accountId, o.operationId) : o;
  };
  return {
    /** Looks on the network for the confirmed payments of an account that are due, each at its own time. It takes seconds, so nobody waits for it: the next list has what it found. */
    async settle(accountId: string): Promise<void> {
      // What this process cannot search is left to the one that can: a read that fails here would only put off the next.
      const due = await store.due(now(), SETTLED_AT_ONCE, LEASE_MS, accountId, reader.blind).catch((cause: unknown) => { log('ramp.settle_failed', { code: codeOf(cause) }); return []; });
      await Promise.all(due.map(o => settleRamp(deps, o).catch((cause: unknown) => { log('ramp.settle_failed', { operation: o.operationId, code: codeOf(cause) }); })));
    },
    /** What can be bought here and the purchases of an account, as they are written down. */
    async overview(accountId: string, wallets: readonly AccountWallet[], appId: string | null): Promise<RampOverview> {
      const operations = await Promise.all((await store.list(accountId, SHOWN_OVER)).map(current));
      return { appId, wallets: wallets.map(({ namespace, address, label }) => ({ ecosystem: namespace === 'eip155' ? 'evm' as const : 'solana' as const, address, label })), operations: operations.map(rampView),
        providers: ramps.map(({ provider, environment }) => ({ id: provider.id, name: provider.name, test: environment === 'sandbox', fiat: provider.fiat, methods: provider.methods, routes: provider.routes })) };
    },
    async start(accountId: string, requestKey: string, asked: RampRequest, wallets: readonly AccountWallet[]): Promise<RampView> {
      const { provider, environment } = ramps.find(item => item.provider.id === asked.provider) ?? fail('RAMP_PROVIDER_NOT_ENABLED'), route = rampRoute(provider, asked.route) ?? fail('RAMP_COMBINATION_UNSUPPORTED');
      const fiat = provider.fiat.find(known => known === asked.fiat) ?? fail('RAMP_COMBINATION_UNSUPPORTED'), method = provider.methods.find(known => known === asked.method) ?? fail('RAMP_COMBINATION_UNSUPPORTED');
      const minor = fiatMinor(asked.amount) ?? fail('RAMP_AMOUNT_INVALID');
      if (minor > MOST_MINOR) fail('RAMP_AMOUNT_TOO_HIGH');
      const namespace = route.ecosystem === 'evm' ? 'eip155' : 'solana', address = route.ecosystem === 'evm' ? asked.wallet.toLowerCase() : asked.wallet;
      if (!wallets.some(wallet => wallet.namespace === namespace && wallet.address === address)) fail('RAMP_WALLET_NOT_YOURS');
      // Without the network's position a delivery could not be told from an older transfer, so nothing starts. A test sends nothing to a network.
      const fromPosition = environment === 'production' ? await within(POSITION_MS, 'RAMP_NETWORK_UNAVAILABLE', reader.position(route)).catch(() => fail('RAMP_NETWORK_UNAVAILABLE')) : null;
      const { operation, created } = await store.create(accountId, requestKey, { direction: 'ON', provider: provider.id, environment, fiat, fiatMinor: minor, method, network: route.network, asset: route.asset, wallet: address, fromPosition }, now());
      if (created) log('ramp.started', { operation: operation.operationId, provider: provider.id, environment, route: route.id });
      return rampView(operation);
    },
    async bind(accountId: string, operationId: string, reference: string): Promise<RampView> { return rampView(await store.bind(accountId, operationId, reference, now())); },
    async report(accountId: string, operationId: string, { signal, transaction }: RampReport): Promise<RampView> {
      const found = await store.find(accountId, operationId);
      // Nothing can have been paid for an operation the provider never opened.
      const to = found.providerRef === null ? null : afterSignal(found.state, signal);
      if (to && await store.move(found, to, now(), { providerTx: transaction })) log('ramp.reported', { operation: operationId, provider: found.provider, from: found.state, to });
      return rampView(await store.find(accountId, operationId));
    },
    /** The person gives up on a payment they did not make. What the provider already has goes on. */
    async cancel(accountId: string, operationId: string): Promise<RampView> {
      const found = await store.find(accountId, operationId);
      if (found.state !== 'CREATED' && found.state !== 'AWAITING_PAYMENT') fail('RAMP_CANNOT_CANCEL');
      await store.move(found, 'CANCELLED', now(), { code: 'RAMP_CANCELLED_BY_PERSON' });
      return rampView(await store.find(accountId, operationId));
    },
  };
}
export type RampService = ReturnType<typeof createRampService>;

/** The worker's pass: the confirmed payments whose owner may not be looking, what time ended, and the message of each delivery. */
export async function sweepRamps(deps: Pick<RampDeps, 'store' | 'reader' | 'now' | 'log'>, tell: ((o: RampOperation) => Promise<boolean>) | null): Promise<{ readonly read: number; readonly told: number }> {
  const { store, now, log } = deps, at = now(), down = new Set<string>();
  let read = 0;
  // One at a time, each leased when it starts. A network that did not answer is left for the next pass, so it holds back neither the other one nor the messages.
  for (; read < SWEPT_AT_ONCE; read++) {
    const [o] = await store.due(now(), 1, LEASE_MS, null, [...down]);
    if (!o) break;
    if (await settleRamp(deps, o).catch((cause: unknown) => { log('ramp.settle_failed', { operation: o.operationId, code: codeOf(cause) }); return null; }) === 'UNREAD') down.add(o.network);
  }
  await store.lapse(at, new Date(at.getTime() - CREATED_TTL_MS), new Date(at.getTime() - AWAITING_TTL_MS), new Date(at.getTime() - PROCESSING_TTL_MS));
  let told = 0;
  // A message waits for a channel that answers, for a day. One without a chat to go to has nobody to wait for.
  for (const o of tell ? await store.untold(new Date(at.getTime() - 86_400_000), 20) : []) if (await tell!(o).catch((cause: unknown) => { log('ramp.notification_failed', { operation: o.operationId, code: codeOf(cause) }); return false; })) { await store.told(o.operationId, now()); told++; }
  return { read, told };
}
