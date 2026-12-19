// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { createPrivacyJournalStore } from '../accounts/privacy-journal-store';
import { privateCommand, type PrivateCommand } from '../automations/private-schedules';
import { fixedWindow } from '../platform/fixed-window';
import { platformStateHost } from '../server/platform-state-host';
import { currentPrivacyScope } from '../privacy/session';

/**
 * BUILD-PRIVACY-008 (P03/P07): the signed-in account's sealed Cloak journal. The account comes from the verified session, never from
 * the browser; names and values are opaque to this server. Unavailable (missing tables, no session, disabled) leaves the browser journal alone.
 */
type Result<T> = { ok: true; value: T } | { ok: false; code: string };
type Op = { op: 'replace'; key: string; previous: string; value: string } | { op: 'reserve'; entries: [string,string][] }
  | { op: 'schedule'; command: PrivateCommand } | { op: 'available' } | { op: 'get'; key: string } | { op: 'add'; key: string; value: string } | { op: 'put'; key: string; value: string }
  | { op: 'delete'; keys: string[] } | { op: 'keys'; prefix: string };
const WRITE_LIMIT = 600, WINDOW_SECONDS = 600;

export async function cloakJournal(request: Op, scope: string): Promise<Result<unknown>> {
  try {
    if (!scope || await currentPrivacyScope() !== scope) return { ok: false, code: 'CLOAK_JOURNAL_UNAVAILABLE' };
    const [{ accountHost, currentAccountSession }, host] = await Promise.all([import('../accounts/account-host'), platformStateHost()]);
    const session = await currentAccountSession(await accountHost());
    if (!session) return { ok: false, code: 'CLOAK_JOURNAL_UNAVAILABLE' };
    const store = createPrivacyJournalStore(host.db, host.tenantId), account = session.accountId;
    if (!await store.available()) return request.op === 'available' && process.env.VERCEL_ENV !== 'production' ? { ok: true, value: false } : { ok: false, code: 'CLOAK_JOURNAL_UNAVAILABLE' };
    if (request.op !== 'get' && request.op !== 'keys' && request.op !== 'available'
        && !await fixedWindow(host.db, host.tenantId).allow(`cloak-journal:${account}`, WRITE_LIMIT, WINDOW_SECONDS, new Date())) return { ok: false, code: 'CLOAK_JOURNAL_RATE_LIMITED' };
    switch (request?.op) {
      case 'replace': return { ok: true, value: await store.replace(account, request.key, request.previous, request.value) };
      case 'reserve': await store.reserve(account, request.entries); return { ok: true, value: null };
      case 'schedule': return { ok: true, value: await privateCommand(host.db, host.tenantId, account, request.command, new Date()) };
      case 'available': return { ok: true, value: true };
      case 'get': return { ok: true, value: await store.get(account, request.key) };
      case 'add': return { ok: true, value: await store.add(account, request.key, request.value) };
      case 'put': await store.put(account, request.key, request.value); return { ok: true, value: null };
      case 'delete': await store.delete(account, request.keys); return { ok: true, value: null };
      case 'keys': return { ok: true, value: await store.keys(account, request.prefix) };
      default: return { ok: false, code: 'CLOAK_JOURNAL_RECORD_INVALID' };
    }
  } catch (cause) {
    return { ok: false, code: cause instanceof Error && /^CLOAK_JOURNAL_[A-Z_]+$/.test(cause.message) ? cause.message : 'CLOAK_JOURNAL_UNAVAILABLE' };
  }
}
