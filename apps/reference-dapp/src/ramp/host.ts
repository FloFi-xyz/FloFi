// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UNIVERSAL-ONRAMP-001: the worker's pass over purchases (`service.ts`), with the deployment's network endpoints and its Telegram notifier, when there is one. */
import type { Database, Logger } from '@defi-workflow-engine/cloud-runtime';
import { RETENTION } from '../channels/core/store.ts';
import type { ChannelReply } from '../channels/core/types.ts';
import { channelNotifier } from '../automations/runtime.ts';
import type { ChannelNotifier } from '../automations/notify.ts';
import { accountTargetOf } from '../automations/subscriptions.ts';
import { publicOrigin } from '../server/deployment.ts';
import { rampsConfigured } from './config.ts';
import { deploymentDeliveries, type DeliveryReader } from './delivery.ts';
import { createRampStore, type RampOperation } from './pg-store.ts';
import { rampRouteOf } from './providers.ts';
import { sweepRamps } from './service.ts';
import { arrivedText } from './text.ts';

type Env = Readonly<Record<string, string | undefined>>;
type Seams = { readonly reader?: DeliveryReader; readonly notifier?: ChannelNotifier | null; readonly now?: () => Date };
/** One message for one delivery, in the account's linked chat: that it arrived and where. No amount, wallet, payment or reference: a link to notifications is no permission to show the owner's money there. */
export function rampTeller(db: Database, tenantId: string, notifier: ChannelNotifier, origin: string, now: () => Date, log: (event: string, fields: Readonly<Record<string, string>>) => void) {
  return async (o: RampOperation): Promise<boolean> => {
    const target = await accountTargetOf(db, tenantId, o.accountId, 'TELEGRAM', now()), route = rampRouteOf(o.network, o.asset);
    // Nobody to tell in Telegram: the app shows it.
    if (!target || !route || !o.delivery) return true;
    const reply = (language: 'EN' | 'PT'): ChannelReply => ({ text: arrivedText(route, language), choices: [], link: { label: language === 'PT' ? 'Ver no Portfólio' : 'See in Portfolio', url: `${origin}/app/dashboard` } });
    const result = await notifier.send(target.conversationId, `ramp:${o.operationId}:delivered`, reply);
    // A chat that left or has no address is nobody to tell. One this process cannot open yet, and a message Telegram did not take yet, are tried again: the message is the same one, so it is never sent twice.
    // Queued, and nothing was done with it in this pass: it stands behind another message or its next try is later. That lasts as long as the channel keeps a message.
    const idle = result.report !== null && Object.values(result.report).every(count => count === 0) && now().getTime() - o.updatedAt.getTime() < RETENTION.transientMs;
    const waits = result.queued ? idle || (result.report?.retrying ?? 0) > 0 : result.code === 'SUBSCRIBER_ADDRESS_UNREADABLE';
    log('ramp.notification_attempted', { operation: o.operationId, status: waits ? 'RETRYING' : result.queued ? result.report?.failed ? 'FAILED' : 'QUEUED' : 'SKIPPED', ...result.code ? { code: result.code } : {} });
    return !waits;
  };
}
export async function rampSweep(env: Env, db: Database, tenantId: string, logger: Pick<Logger, 'info' | 'warn'>, seams: Seams = {}): Promise<{ readonly sweep: () => Promise<unknown>; /** Whether this worker can tell anybody in Telegram. */ readonly messages: 'TELEGRAM' | 'NONE'; /** The networks it has no endpoint to search. */ readonly blind: string } | { readonly disabled: string; readonly reason: string | null }> {
  if (!rampsConfigured(env)) return { disabled: 'RAMP_NOT_ENABLED', reason: null };
  const store = createRampStore(db, tenantId), now = seams.now ?? (() => new Date());
  if (!await store.installed()) return { disabled: 'RAMP_SCHEMA_REQUIRED', reason: null };
  const notifier = seams.notifier === undefined ? channelNotifier(env, { db, tenantId }, now) : seams.notifier, origin = notifier ? publicOrigin(env) : null;
  const deps = { store, reader: seams.reader ?? deploymentDeliveries(env), now, log: (event: string, fields: Readonly<Record<string, string | number | undefined>>) => { if (event.endsWith('_failed')) logger.warn(event, fields); else logger.info(event, fields); } };
  let running: Promise<unknown> | null = null;
  const tell = notifier && origin ? rampTeller(db, tenantId, notifier, origin, now, deps.log) : null;
  return { messages: tell ? 'TELEGRAM' : 'NONE', blind: [...new Set(deps.reader.blind ?? [])].join(' '), sweep: () => running ??= sweepRamps(deps, tell).finally(() => { running = null; }) };
}
