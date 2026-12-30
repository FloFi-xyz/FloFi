// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): the owner's operations as one closed contract, run where the deployment's runtime is (the pattern of `delegation/operations.ts`). The owner is the Solana wallet this
 * request proved, never an argument; arguments are checked here, before the service sees them.
 */
import { createHmac } from 'node:crypto';
import { executionRefusal } from '../server/execution-guard.ts';
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import type { WorkflowOwner } from '../domain/saved-workflow.ts';
import { REPEATS, type PaymentDates, type Repeat } from './calendar.ts';
import { type recoveryNetwork, type ScheduledPaymentsConfig } from './config.ts';
import { scheduledPaymentRpc, type SolanaRpc } from './network.ts';
import { createScheduledPaymentStore } from './pg-store.ts';
import { createScheduledPaymentService, type ScheduledPaymentService } from './service.ts';
import { paymentVault } from './vault.ts';
import type { PaymentInput } from './views.ts';

export const SCHEDULED_PAYMENT_OPERATIONS = Object.freeze(['overview', 'preview', 'create', 'prepare', 'signing', 'submit', 'status', 'pause', 'resume', 'stop'] as const);
export type ScheduledPaymentOperation = (typeof SCHEDULED_PAYMENT_OPERATIONS)[number];
export const isScheduledPaymentOperation = (value: unknown): value is ScheduledPaymentOperation => typeof value === 'string' && (SCHEDULED_PAYMENT_OPERATIONS as readonly string[]).includes(value);
type On = Extract<ScheduledPaymentsConfig, { enabled: true }>;
export type ScheduledPaymentSeams = { readonly rpc?: SolanaRpc; readonly now?: () => Date };
export const workerKey = (config: On, tenantId: string) => createHmac('sha256', config.key).update('scheduled-payment-worker/' + tenantId).digest('hex');
export async function paymentAvailability(config: ScheduledPaymentsConfig, db: Database, tenantId: string) {
  const store = createScheduledPaymentStore(db, tenantId), installed = await store.installed();
  return { recovery: installed, enabled: installed && config.enabled && !executionRefusal() && await store.workerAvailable(workerKey(config, tenantId)) };
}
export const scheduledPaymentParts = (config: On, db: Database, tenantId: string, seams: ScheduledPaymentSeams = {}) => ({ store: createScheduledPaymentStore(db, tenantId), vault: paymentVault(config.key, tenantId),
  rpc: seams.rpc ?? scheduledPaymentRpc(config.rpc, config.mocked), now: seams.now ?? (() => new Date()) });

const invalid = (): never => { throw new Error('SCHEDULED_PAYMENT_INPUT_INVALID'); };
function closed(value: unknown, keys: readonly string[]): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)) ? value as Record<string, unknown> : invalid();
}
const word = (value: unknown, most: number): string => typeof value === 'string' && value.length <= most ? value : invalid();
export function paymentInput(value: unknown): PaymentInput {
  const { recipient, mint, amount, dates } = closed(value, ['recipient', 'mint', 'amount', 'dates']), d = closed(dates, ['first', 'time', 'timezone', 'repeat', 'count']);
  return { recipient: word(recipient, 44), mint: mint === null ? null : word(mint, 44), amount: word(amount, 40),
    dates: { first: word(d.first, 10), time: word(d.time, 5), timezone: word(d.timezone, 64), repeat: REPEATS.includes(d.repeat as Repeat) ? d.repeat as Repeat : invalid(), count: Number.isInteger(d.count) ? d.count as number : invalid() } satisfies PaymentDates };
}
export async function runScheduledPaymentOperation(service: ScheduledPaymentService, owner: WorkflowOwner, method: ScheduledPaymentOperation, args: readonly unknown[], account: string | null = null): Promise<unknown> {
  if (owner.namespace !== 'solana') throw new Error('SCHEDULED_PAYMENT_SOLANA_WALLET_REQUIRED');
  const me = owner.address, arity = (n: number) => { if (args.length !== n) invalid(); }, plan = (): string => typeof args[0] === 'string' && /^sp_[a-z2-7]{16}$/.test(args[0]) ? args[0] : invalid();
  switch (method) {
    case 'overview': arity(0); return service.overview(me);
    case 'preview': arity(1); return service.preview(me, paymentInput(args[0]));
    case 'create': arity(1); return service.create(me, paymentInput(args[0]), account);
    case 'prepare': arity(2); return service.prepare(me, plan(), typeof args[1] === 'boolean' ? args[1] : invalid());
    case 'signing': arity(2); return service.signing(me, plan(), word(args[1], 2_000));
    case 'submit': arity(3); return service.submit(me, plan(), Number.isSafeInteger(args[1]) ? args[1] as number : invalid(), Array.isArray(args[2]) && args[2].length <= 12 ? args[2].map(raw => word(raw, 2_000)) : invalid());
    case 'status': arity(1); return service.status(me, plan());
    case 'pause': arity(1); return service.setPaused(me, plan(), true);
    case 'resume': arity(1); return service.setPaused(me, plan(), false);
    case 'stop': arity(1); return service.stop(me, plan());
  }
}
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
/** One operation, answered with its value or a closed code: the same for the API and for a web server that is its own runtime. */
export async function scheduledPaymentAnswer(config: ScheduledPaymentsConfig, db: Database, tenantId: string, owner: WorkflowOwner, method: ScheduledPaymentOperation, args: readonly unknown[], account: string | null, seams: ScheduledPaymentSeams = {}, network?: ReturnType<typeof recoveryNetwork>): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly code: string }> {
  try {
    const store = createScheduledPaymentStore(db, tenantId);
    if (!await store.installed()) return { ok: false, code: config.enabled ? 'SCHEDULED_PAYMENTS_SCHEMA_REQUIRED' : config.code };
    const parts = config.enabled ? scheduledPaymentParts(config, db, tenantId, seams) : {
      store, vault: null, now: seams.now ?? (() => new Date()),
      rpc: seams.rpc ?? (network ? scheduledPaymentRpc(network.rpc, network.mocked) : async () => { throw new Error('SCHEDULED_PAYMENTS_CONFIGURATION_INVALID'); }),
    };
    const available = async () => config.enabled && !executionRefusal() && store.workerAvailable(workerKey(config, tenantId));
    return { ok: true, value: await runScheduledPaymentOperation(createScheduledPaymentService({ ...parts, available }), owner, method, args, account) };
  } catch (cause) { return { ok: false, code: cause instanceof Error && CODE.test(cause.message) ? cause.message : 'SCHEDULED_PAYMENTS_UNAVAILABLE' }; }
}
