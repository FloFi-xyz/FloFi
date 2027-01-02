// SPDX-License-Identifier: AGPL-3.0-only
'use server';
/**
 * BUILD-FLOFI-UNIVERSAL-ONRAMP-001: server actions of purchases with fiat money. The account is the verified FloFi session of this request (sealed HttpOnly cookie and its server-side record), never an
 * argument; `scope` is only compared with it (`accounts/account-scope.ts`). The wallets are that account's own, read here. None of these actions pays, signs or moves anything, and none receives a token,
 * a document or a payment detail: the person pays on the provider's page.
 *
 * Closed codes: RAMP_NOT_ENABLED (no provider is configured, or 0053 is not applied), ACCOUNT_SESSION_REQUIRED, ACCOUNT_SESSION_CHANGED, RAMP_RATE_LIMITED, and those of `ramp/service.ts` and `ramp/pg-store.ts`.
 */
import { headers } from 'next/headers';
import { after } from 'next/server';
import { accountHost, currentAccountSession } from '../accounts/account-host';
import { isLegacyWallet } from '../accounts/account-model';
import { assertAccountScope } from '../accounts/account-scope';
import { privyBrowserConfig } from '../accounts/privy-server';
import { fixedWindow } from '../platform';
import { enabledRamps, rampsConfigured } from '../ramp/config';
import { deploymentDeliveries } from '../ramp/delivery';
import { isRampSignal } from '../ramp/operation';
import { createRampStore } from '../ramp/pg-store';
import { createRampService, type AccountWallet, type RampService } from '../ramp/service';
import type { RampOverview, RampReport, RampRequest, RampView } from '../ramp/views';
import { EMBEDDED_APPROVAL_PATH } from '../server/embedded-approval';
import { platformStateHost } from '../server/platform-state-host';

type Result<T> = { ok: true; value: T } | { ok: false; code: string };
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/, OPERATION = /^ramp_[a-z2-7]{26}$/, KEY = /^[A-Za-z0-9-]{16,64}$/, REFERENCE = /^[A-Za-z0-9._:-]{1,200}$/;
const fail = (code: string): never => { throw new Error(code); };
/** Per account: starting a purchase, and everything else this page asks while one is open (a read every few seconds). */
const LIMITS = { start: [12, 600], read: [240, 600] } as const;
let reader: ReturnType<typeof deploymentDeliveries> | null = null;

async function signedIn(kind: keyof typeof LIMITS, scope: unknown): Promise<{ readonly service: RampService; readonly accountId: string; readonly wallets: () => Promise<readonly AccountWallet[]> }> {
  // Turned off again (`disabled`), nothing new starts, and what there is can still be read, followed and cancelled.
  const ramps = enabledRamps(process.env);
  if (!rampsConfigured(process.env) || (await headers()).get('x-flofi-pathname') === EMBEDDED_APPROVAL_PATH) fail('RAMP_NOT_ENABLED');
  const host = await accountHost().catch(() => null) ?? fail('RAMP_NOT_ENABLED'), session = await currentAccountSession(host) ?? fail('ACCOUNT_SESSION_REQUIRED'), { db, tenantId } = await platformStateHost();
  assertAccountScope(scope, tenantId, session.accountId);
  const store = createRampStore(db, tenantId), [limit, seconds] = LIMITS[kind];
  if (!await store.installed()) fail('RAMP_NOT_ENABLED');
  if (!await fixedWindow(db, tenantId).allow(`ramp:${kind}:${session.accountId}`, limit, seconds, new Date())) fail('RAMP_RATE_LIMITED');
  const service = createRampService({ store, ramps, reader: reader ??= deploymentDeliveries(process.env), now: () => new Date(), log: (event, fields) => console.info(JSON.stringify({ event, ...fields })) });
  return { service, accountId: session.accountId, wallets: async () => {
    const [addresses, saved] = await Promise.all([host.store.walletAddresses(session.accountId), host.store.wallets(session.accountId)]), same = (namespace: string, address: string) => saved.find(wallet => (wallet.ecosystem === 'evm' ? 'eip155' : 'solana') === namespace && wallet.address === address);
    // One that FloFi only keeps for export cannot use what it would receive.
    return addresses.flatMap(({ namespace, address }) => { const wallet = same(namespace, address); return wallet && isLegacyWallet(wallet) ? [] : [{ namespace, address, label: wallet?.label ?? '' }]; });
  } };
}
async function answer<T>(work: () => Promise<T>): Promise<Result<T>> {
  try { return { ok: true, value: await work() }; } catch (cause) { return { ok: false, code: cause instanceof Error && CODE.test(cause.message) ? cause.message : 'RAMP_UNAVAILABLE' }; }
}
const operation = (id: unknown): string => typeof id === 'string' && OPERATION.test(id) ? id : fail('RAMP_OPERATION_NOT_FOUND');
const word = (value: unknown, most: number): string => typeof value === 'string' && value.length > 0 && value.length <= most ? value : fail('RAMP_INPUT_INVALID');

/**
 * What can be bought here, where it can go, and the person's purchases. What is due is looked for on the network after the answer: the actions of a tab wait for one another, and a signature must never wait
 * behind that.
 */
export async function rampOverview(scope?: string | null): Promise<Result<RampOverview>> {
  return answer(async () => {
    const { service, accountId, wallets } = await signedIn('read', scope), overview = await service.overview(accountId, await wallets(), privyBrowserConfig(process.env)?.appId ?? null);
    try { after(() => service.settle(accountId)); } catch { /* No request to outlive: the worker looks for it. */ }
    return overview;
  });
}
/** Writes a purchase down. `requestKey`: one for each press of the button, so that pressing it twice is one purchase. */
export async function startRamp(requestKey: string, request: RampRequest, scope?: string | null): Promise<Result<RampView>> {
  return answer(async () => {
    const asked: RampRequest = { provider: word(request?.provider, 40), fiat: word(request?.fiat, 3), amount: word(request?.amount, 16), method: word(request?.method, 40), route: word(request?.route, 40), wallet: word(request?.wallet, 64) };
    const { service, accountId, wallets } = await signedIn('start', scope);
    return service.start(accountId, KEY.test(word(requestKey, 64)) ? requestKey : fail('RAMP_INPUT_INVALID'), asked, await wallets());
  });
}
export async function bindRamp(id: string, reference: string, scope?: string | null): Promise<Result<RampView>> {
  return answer(async () => { const { service, accountId } = await signedIn('read', scope); return service.bind(accountId, operation(id), REFERENCE.test(word(reference, 200)) ? reference : fail('RAMP_INPUT_INVALID')); });
}
/** What the person's own session with the provider read. It moves the purchase on and can never make it delivered. */
export async function reportRamp(id: string, report: RampReport, scope?: string | null): Promise<Result<RampView>> {
  return answer(async () => {
    const signal = isRampSignal(report?.signal) ? report.signal : fail('RAMP_INPUT_INVALID'), transaction = report.transaction === null ? null : REFERENCE.test(word(report.transaction, 200)) ? report.transaction : fail('RAMP_INPUT_INVALID');
    const { service, accountId } = await signedIn('read', scope);
    return service.report(accountId, operation(id), { signal, transaction });
  });
}
export async function cancelRamp(id: string, scope?: string | null): Promise<Result<RampView>> {
  return answer(async () => { const { service, accountId } = await signedIn('read', scope); return service.cancel(accountId, operation(id)); });
}
