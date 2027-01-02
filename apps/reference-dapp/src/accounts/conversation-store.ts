// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CONVERSATION-HISTORY-001: an account's conversation history on PostgreSQL (migration 0042), sealed by the application.
 *
 * Every statement is scoped by the deployment tenant AND the verified account id: another account's conversation is indistinguishable from one
 * that does not exist (CONVERSATION_NOT_FOUND). Content — titles, messages and the restorable state — is sealed with AES-256-GCM (the channel
 * implementation, `channels/core/crypto.ts`) under a key derived from the dedicated `FLOFI_CONVERSATION_SECRET`, and bound to tenant, table, row
 * and column, so a value copied to another row, account or tenant does not open. There is no plaintext copy or index: a title search opens the
 * account's own titles in this process's memory and keeps nothing. Identifiers, times, counts, the pin time and the two flags are in clear.
 *
 * Opt-in: the account's own choice (`flofi_account_conversation_settings`; absent means never chosen, which is off). While it is off, nothing new
 * is written (CONVERSATION_HISTORY_DISABLED) and nothing kept is deleted: the person can still list, open, rename, pin, delete and download.
 * Turning it off and deleting need no sealing key (`erasable`): they keep working when the key is withdrawn.
 *
 * Concurrency: a write reads the choice under a share lock (turning history off waits for writes in progress, and later writes see it); a
 * conversation's appends are serialized on its row, each message gets the next place in arrival order, and a writer's reference (`client_ref`)
 * makes a retried append a no-op — several devices interleave, none is lost or duplicated. A state write is a compare-and-set on `state_version`
 * (CONVERSATION_STATE_CONFLICT with the current version); rename and pin write only their own columns.
 *
 * Release A for 0042 (docs/deploy/RELEASE-CONVERSATION-HISTORY-0042.md): available only when `schema_migrations` holds exactly the certified 0042
 * identity and this connection holds the grants the store needs; otherwise every method fails with CONVERSATIONS_UNAVAILABLE. It never creates
 * or alters a table at runtime. Nothing here is financial authority: no flow reads these tables to simulate, review, sign or execute.
 */
import { hkdfSync } from 'node:crypto';
import { CERTIFIED_FORWARD_MIGRATIONS, SHIPPED_MIGRATIONS, type Database, type MigrationIdentity, type Queryable } from '@defi-workflow-engine/cloud-runtime';
import { open, seal, sealContext } from '../channels/core/crypto.ts';
import { CLIENT_REF, CONVERSATION_ID, CONVERSATION_LIMITS, CONVERSATION_NOTICE_VERSION, foldTitle, keptMessage, keptTitle, stateShape, WORKFLOW_ID, writableTitle,
  type ConversationExport, type ConversationHeader, type ConversationState } from '../domain/conversation-history.ts';
import { storedMessage } from '../domain/conversation-persistence.ts';
import type { ChatMessage } from '../domain/chat-message.ts';
import { validateSavedWorkflow } from '../domain/saved-workflow.ts';
import { started } from '../platform/bounded-reads.ts';
import { ACCOUNT_ID } from './account-model.ts';

type Env = Readonly<Record<string, string | undefined>>;
/** Closed codes this store fails with (as `Error.message`). */
export type ConversationStoreCode = 'CONVERSATIONS_UNAVAILABLE' | 'CONVERSATION_HISTORY_DISABLED' | 'CONVERSATION_NOT_FOUND' | 'CONVERSATION_INVALID'
  | 'CONVERSATION_TITLE_INVALID' | 'CONVERSATION_STATE_INVALID' | 'CONVERSATION_STATE_CONFLICT' | 'ACCOUNT_NOT_FOUND';
export type ConversationSettings = { readonly enabled: boolean; readonly noticeVersion: number | null; readonly changedAt: string | null };
/** One page of a conversation: its header, a page of its messages (`next`: the place to continue after), and its state on the first page only. */
export type ConversationRecord = ConversationHeader & { readonly messages: readonly ChatMessage[]; readonly next: number | null; readonly state: ConversationState | null };
export type NewMessage = { readonly ref: string; readonly message: ChatMessage };
/** One page of the person's download: whole conversations, or a conversation's messages continued (`continued`); `next` resumes it. */
export type ConversationExportPage = { readonly settings: ConversationSettings; readonly items: readonly (ConversationExport & { readonly continued: boolean })[];
  readonly next: string | null };

const KNOWN_MIGRATIONS: readonly MigrationIdentity[] = [...SHIPPED_MIGRATIONS, ...CERTIFIED_FORWARD_MIGRATIONS.flatMap(c => c.migrations)];
/** The one migration identity that makes conversation history available: 0042 as certified. */
export const CONVERSATION_HISTORY_MIGRATION: MigrationIdentity | null = KNOWN_MIGRATIONS.find(m => m.version === 42 && m.name === 'conversation_history') ?? null;
/** How long one database's availability answer is reused (per process). Release B becomes visible within this window. */
export const CONVERSATIONS_AVAILABILITY_TTL_MS = 30_000;
const availability = new WeakMap<Database, { readonly at: number; readonly value: Promise<boolean> }>();
/** The same for what turning history off, counting and deleting need. Beside `availability`, not inside a store: a store is made for each request. */
const erasability = new WeakMap<Database, { readonly at: number; readonly value: Promise<boolean> }>();

/**
 * Every other secret FloFi reads (the Admin console's list, `admin/config.ts`, its own key, and the remaining provider, wallet and operator
 * secrets found in the code, e.g. Privy's app secret, which a third party also holds): the conversation key must equal none of them, so no one who
 * holds another secret can derive it.
 */
// Every other server secret FloFi reads, except the provider secrets only their own modules may name (the Privy app secret, the Mercado Pago
// token and the 0x key: `server/provider-boundary.test.ts`); the runbook has the key generated fresh, never another value reused.
const SECRETS_THAT_MUST_DIFFER = ['FLOFI_SESSION_SECRET', 'API_AUTH_TOKEN', 'FLOFI_CHANNEL_SECRET', 'FLOFI_AUTOMATION_SECRET', 'FLOFI_DEVELOPER_SECRET',
  'FLOFI_MCP_OAUTH_SECRET', 'FLOFI_WEBHOOK_SECRET', 'FLOFI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET',
  'WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_APP_SECRET', 'WHATSAPP_APP_SECRET_PREVIOUS', 'WHATSAPP_WEBHOOK_VERIFY_TOKEN', 'OBJECT_STORE_SECRET_ACCESS_KEY', 'LIFI_API_KEY',
  'ACROSS_API_KEY', 'JUPITER_API_KEY', 'GRYLOO_ALCHEMY_API_KEY', 'VERCEL_AUTOMATION_BYPASS_SECRET', 'CRON_SECRET', 'FLOFI_FINOPS_OPENAI_ADMIN_KEY',
  'FLOFI_ADMIN_SESSION_SECRET', 'RESEND_API_KEY', 'FLOFI_LEARNING_SECRET', 'FLOFI_FLIGHT_ACCESS_SECRET', 'FLOFI_READINESS_TOKEN',
  'FLOFI_GOOGLE_CLIENT_SECRET', 'FLOFI_WALLET_GOOGLE_CLIENT_SECRET', 'FLOFI_TURNKEY_API_PRIVATE_KEY', 'FLOFI_SOLANA_SPONSOR_SECRET_KEY',
  'RELAY_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'DATABASE_URL', 'DATABASE_MIGRATION_URL', 'FLOFI_FINOPS_ALCHEMY_USAGE_KEY', 'FLOFI_FINOPS_ANTHROPIC_ADMIN_KEY', 'FLOFI_FINOPS_CIRCLECI_BILLING_TOKEN',
  'FLOFI_FINOPS_NEON_API_KEY', 'FLOFI_FINOPS_RAILWAY_API_TOKEN', 'FLOFI_FINOPS_VERCEL_BILLING_TOKEN'] as const;
/**
 * The sealing key, derived from the dedicated `FLOFI_CONVERSATION_SECRET` (32–512 characters, no surrounding spaces, equal to no other FloFi
 * secret); null when it is absent or unusable, and the feature is then unavailable (fail closed: never another secret, never a default).
 */
/**
 * Final review (DP-5): the authenticated data each sealed column is bound to (tenant, table, the account and conversation, a message's place,
 * column). A kept conversation opens only under exactly these, for as long as it is kept: `conversation-seal.test.ts` pins them with values
 * sealed once, so a change here fails there before it makes kept conversations unreadable.
 */
export const conversationSeals = Object.freeze({
  title: (tenantId: string, account: string, id: string) => sealContext(tenantId, 'flofi_account_conversations', `${account}/${id}`, 'title'),
  state: (tenantId: string, account: string, id: string) => sealContext(tenantId, 'flofi_account_conversations', `${account}/${id}`, 'state'),
  message: (tenantId: string, account: string, id: string, seq: number) => sealContext(tenantId, 'flofi_account_conversation_messages', `${account}/${id}/${seq}`, 'content'),
});
export function conversationSealKey(env: Env): Buffer | null {
  const secret = env.FLOFI_CONVERSATION_SECRET ?? '';
  if (secret.length < 32 || secret.length > 512 || secret.trim() !== secret || SECRETS_THAT_MUST_DIFFER.some(name => env[name] === secret)) return null;
  return Buffer.from(hkdfSync('sha256', secret, 'flofi', 'flofi/conversations/seal/v1', 32));
}

const fail = (code: ConversationStoreCode): never => { throw new Error(code); };
const iso = (value: unknown) => (value instanceof Date ? value : new Date(String(value))).toISOString();
const accountOf = (accountId: string) => (typeof accountId === 'string' && ACCOUNT_ID.test(accountId) ? accountId : fail('ACCOUNT_NOT_FOUND'));
const idOf = (conversationId: unknown) => (typeof conversationId === 'string' && CONVERSATION_ID.test(conversationId) ? conversationId : fail('CONVERSATION_NOT_FOUND'));
const isForeignKeyViolation = (error: unknown) => (error as { code?: string } | null)?.code === '23503';
const utf8 = (text: string) => Buffer.byteLength(text, 'utf8');
type Row = { conversation_id: string; title_sealed: Buffer; title_custom: boolean; pinned_at: Date | null; created_at: Date; last_activity_at: Date;
  message_count: number; state_version: string | number };
const HEADER = 'conversation_id, title_sealed, title_custom, pinned_at, created_at, last_activity_at, message_count, state_version';
/** A cursor for the list's next page: the last item's activity time and id. */
const cursorOf = (row: Pick<Row, 'last_activity_at' | 'conversation_id'>) => `${iso(row.last_activity_at)}|${row.conversation_id}`;
function readCursor(cursor: unknown): { readonly at: Date; readonly id: string } | null {
  if (typeof cursor !== 'string' || cursor.length > 80) return null;
  const [at, id] = cursor.split('|'), time = new Date(at ?? '');
  return !Number.isNaN(time.getTime()) && typeof id === 'string' && CONVERSATION_ID.test(id) ? { at: time, id } : null;
}
/** The download's cursor: the conversation it stopped in (by creation, which never changes) and the place after which its messages continue. */
function readExportCursor(cursor: unknown): { readonly at: Date; readonly id: string; readonly after: number } | null {
  if (typeof cursor !== 'string' || cursor.length > 100) return null;
  const [at, id, after] = cursor.split('|'), time = new Date(at ?? ''), place = Number(after);
  // `-1`: resume strictly after that conversation (a page ends at a batch boundary).
  return !Number.isNaN(time.getTime()) && typeof id === 'string' && CONVERSATION_ID.test(id) && Number.isSafeInteger(place) && place >= -1 ? { at: time, id, after: place } : null;
}
/** Whether the ledger holds exactly 0042 and the table exists; the caller adds the privileges it needs. */
const LEDGER_0042 = `SELECT 1 FROM schema_migrations WHERE version=$1 AND name=$2 AND sha256=$3 AND to_regclass('public.flofi_account_conversation_messages') IS NOT NULL`;

export function createConversationStore(db: Database, tenantId: string, key: Buffer | null) {
  const CONVERSATIONS = 'flofi_account_conversations', MESSAGES = 'flofi_account_conversation_messages', SETTINGS = 'flofi_account_conversation_settings';
  const titleAad = (account: string, id: string) => conversationSeals.title(tenantId, account, id);
  const stateAad = (account: string, id: string) => conversationSeals.state(tenantId, account, id);
  const messageAad = (account: string, id: string, seq: number) => conversationSeals.message(tenantId, account, id, seq);
  const sealed = (text: string, aad: string) => seal(key!, text, aad);
  /** A sealed value that does not open (altered, moved or sealed under another key) is treated as absent, never guessed. */
  const opened = (value: Buffer | null | undefined, aad: string) => open(key!, value, aad);
  const header = (account: string, row: Row): ConversationHeader | null => {
    const title = opened(row.title_sealed, titleAad(account, row.conversation_id));
    return title === null ? null : { id: row.conversation_id, title, titleCustom: row.title_custom, pinned: row.pinned_at !== null, createdAt: iso(row.created_at),
      lastActivityAt: iso(row.last_activity_at), messageCount: Number(row.message_count), stateVersion: Number(row.state_version) };
  };

  /**
   * Whether the ledger holds exactly 0042 and this connection holds every grant `privileges` names; false on any doubt or error. The database's answer is kept
   * for the TTL. A check that failed answered nothing: whoever waited for it is told false, and the next request asks again.
   */
  function holds(kept: WeakMap<Database, { readonly at: number; readonly value: Promise<boolean> }>, privileges: string, now: number): Promise<boolean> {
    const hit = kept.get(db);
    if (hit && now - hit.at < CONVERSATIONS_AVAILABILITY_TTL_MS) return hit.value;
    const migration = CONVERSATION_HISTORY_MIGRATION;
    if (!migration) return Promise.resolve(false);
    const value: Promise<boolean> = Promise.resolve().then(() => db.query(`${LEDGER_0042} AND ${privileges}`, [migration.version, migration.name, migration.sha256]))
      .then(result => result.rowCount === 1, () => { if (kept.get(db)?.value === value) kept.delete(db); return false; });
    kept.set(db, { at: now, value });
    return value;
  }
  const table = (name: string, privilege: string) => `has_table_privilege('public.${name}', '${privilege}')`;
  const columns = (name: string, list: readonly string[]) => list.map(column => `has_column_privilege('public.${name}', '${column}', 'UPDATE')`).join(' AND ');
  /** Every grant the store uses (the least-privilege policy's runtime set for 0042). */
  const ALL = [table(SETTINGS, 'SELECT'), table(SETTINGS, 'INSERT'), columns(SETTINGS, ['history_enabled', 'notice_version', 'changed_at']),
    table(CONVERSATIONS, 'SELECT'), table(CONVERSATIONS, 'INSERT'), table(CONVERSATIONS, 'DELETE'),
    columns(CONVERSATIONS, ['title_sealed', 'title_custom', 'pinned_at', 'state_sealed', 'state_version', 'message_count', 'last_activity_at', 'updated_at']),
    table(MESSAGES, 'SELECT'), table(MESSAGES, 'INSERT')].join(' AND ');
  /** What reading the choice, turning history off, counting and deleting use (no sealed column is read or written). */
  const ERASE = [table(SETTINGS, 'SELECT'), table(SETTINGS, 'INSERT'), columns(SETTINGS, ['history_enabled', 'notice_version', 'changed_at']),
    table(CONVERSATIONS, 'SELECT'), table(CONVERSATIONS, 'DELETE')].join(' AND ');

  const ready = async () => { if (!await store.available()) fail('CONVERSATIONS_UNAVAILABLE'); };
  const erasableReady = async () => { if (!await store.erasable()) fail('CONVERSATIONS_UNAVAILABLE'); };
  /** One account's choice (absent: never chosen, which is off). */
  async function settingsOf(q: Queryable, account: string, lock = false): Promise<ConversationSettings> {
    const row = (await q.query<{ history_enabled: boolean; notice_version: number; changed_at: Date }>(
      `SELECT history_enabled, notice_version, changed_at FROM ${SETTINGS} WHERE tenant_id=$1 AND account_id=$2${lock ? ' FOR SHARE' : ''}`, [tenantId, account])).rows[0];
    return row ? { enabled: row.history_enabled, noticeVersion: Number(row.notice_version), changedAt: iso(row.changed_at) } : { enabled: false, noticeVersion: null, changedAt: null };
  }
  /** Inside a write: the choice under a share lock, so turning history off waits for this write and every later write sees it. */
  const enabled = async (q: Queryable, account: string) => { if (!(await settingsOf(q, account, true)).enabled) fail('CONVERSATION_HISTORY_DISABLED'); };
  /** A plan's state as it may be kept: the exact shape (a clean copy), a plan that passes the saved-workflow rules, nothing secret, within the bound. */
  function writableState(value: unknown): ConversationState {
    const state = stateShape(value) ?? fail('CONVERSATION_STATE_INVALID');
    if (state.workflow) {
      try { validateSavedWorkflow(state.workflow); } catch { fail('CONVERSATION_STATE_INVALID'); }
      if (state.workflow.workflowId !== state.workflowId) fail('CONVERSATION_STATE_INVALID');
    }
    return state;
  }
  function readState(account: string, id: string, value: Buffer | null): ConversationState | null {
    const text = value ? opened(value, stateAad(account, id)) : null;
    if (!text) return null;
    try {
      const state = stateShape(JSON.parse(text));
      if (state?.workflow) validateSavedWorkflow(state.workflow);
      return state;
    } catch { return null; }
  }

  /**
   * A page of a conversation's messages after place `after`, in place order, each with when it was kept and numbered by its place (`seq - 1`,
   * stable across pages and devices); at most `pageBytes` of JSON (always at least one). A message that does not open or read is left out, never
   * repaired. `next`: the last place read, when more follow.
   */
  async function entries(account: string, id: string, after: number): Promise<{ readonly list: { readonly message: ChatMessage; readonly at: string; readonly ref: string }[];
    readonly next: number | null; /** The last place read. */ readonly through: number }> {
    const list: { message: ChatMessage; at: string; ref: string }[] = [];
    let place = after, bytes = 0;
    for (;;) {
      const rows = (await db.query<{ seq: number; content_sealed: Buffer; created_at: Date; client_ref: string }>(`SELECT seq, content_sealed, created_at, client_ref FROM ${MESSAGES}
        WHERE tenant_id=$1 AND account_id=$2 AND conversation_id=$3 AND seq > $4 ORDER BY seq LIMIT 200`, [tenantId, account, id, place])).rows;
      for (const row of rows) {
        const text = opened(row.content_sealed, messageAad(account, id, row.seq));
        let parsed: ChatMessage | null;
        try { parsed = text ? storedMessage({ ...JSON.parse(text) as object, id: row.seq - 1 }) : null; } catch { parsed = null; }
        const entry = parsed ? { message: parsed, at: iso(row.created_at), ref: row.client_ref } : null;
        // Final review (DP-6): each entry counts as it is sent (its time and reference too), so a page of many short messages stays in bound.
        const size = entry ? utf8(JSON.stringify(entry)) : 0;
        if (list.length && bytes + size > CONVERSATION_LIMITS.pageBytes) return { list, next: place, through: place };
        place = row.seq;
        if (entry) { list.push(entry); bytes += size; }
      }
      if (rows.length < 200) return { list, next: null, through: place };
    }
  }

  const store = {
    /** True only with the sealing key, the exact certified 0042 in the ledger and every grant the store uses (cached briefly per process). */
    async available(now = Date.now()): Promise<boolean> {
      return key ? holds(availability, ALL, now) : false;
    },
    /** True with the exact 0042 and the grants to read the choice, turn history off, count and delete: no sealing key is needed for those. */
    async erasable(now = Date.now()): Promise<boolean> {
      return holds(erasability, ERASE, now);
    },
    async settings(accountId: string): Promise<ConversationSettings> {
      const account = accountOf(accountId);
      await erasableReady();
      return settingsOf(db, account);
    },
    /** How many conversations the account keeps (without opening any): what Privacy & memory offers to delete. */
    async count(accountId: string): Promise<number> {
      const account = accountOf(accountId);
      await erasableReady();
      return Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM ${CONVERSATIONS} WHERE tenant_id=$1 AND account_id=$2`, [tenantId, account])).rows[0]?.n ?? 0);
    },
    /**
     * Records the person's choice and the disclosure version it was made under. Turning it on needs the whole feature; turning it off needs no
     * sealing key, and deletes nothing.
     */
    async setEnabled(accountId: string, on: boolean, now = new Date()): Promise<ConversationSettings> {
      const account = accountOf(accountId);
      if (on) await ready(); else await erasableReady();
      await db.query(`INSERT INTO ${SETTINGS} (tenant_id, account_id, history_enabled, notice_version, changed_at) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (tenant_id, account_id) DO UPDATE SET history_enabled=EXCLUDED.history_enabled, notice_version=EXCLUDED.notice_version, changed_at=EXCLUDED.changed_at`,
      [tenantId, account, on, CONVERSATION_NOTICE_VERSION, now]).catch((error: unknown) => { if (isForeignKeyViolation(error)) fail('ACCOUNT_NOT_FOUND'); throw error; });
      return settingsOf(db, account);
    },
    /**
     * The sidebar: every pinned conversation, then a page of the others by latest activity (`cursor`: the previous page's last item). A row
     * whose title does not open is left out, never repaired.
     */
    async list(accountId: string, cursor?: string | null): Promise<{ readonly items: readonly ConversationHeader[]; readonly next: string | null }> {
      const account = accountOf(accountId), after = readCursor(cursor);
      await ready();
      const [pinned, page] = await Promise.all([after ? [] : db.query<Row>(`SELECT ${HEADER} FROM ${CONVERSATIONS} WHERE tenant_id=$1 AND account_id=$2 AND pinned_at IS NOT NULL
        ORDER BY last_activity_at DESC, conversation_id`, [tenantId, account]).then(read => read.rows),
      db.query<Row>(`SELECT ${HEADER} FROM ${CONVERSATIONS} WHERE tenant_id=$1 AND account_id=$2 AND pinned_at IS NULL
        AND ($3::timestamptz IS NULL OR (last_activity_at, conversation_id) < ($3::timestamptz, $4::text))
        ORDER BY last_activity_at DESC, conversation_id DESC LIMIT $5`, [tenantId, account, after?.at ?? null, after?.id ?? '', CONVERSATION_LIMITS.page + 1]).then(read => read.rows)]);
      const more = page.length > CONVERSATION_LIMITS.page, shown = page.slice(0, CONVERSATION_LIMITS.page);
      return { items: [...pinned, ...shown].map(row => header(account, row)).filter((item): item is ConversationHeader => item !== null),
        next: more ? cursorOf(shown.at(-1)!) : null };
    },
    /** Conversations whose title contains `query` (case, accents and spacing folded), latest first. Titles are opened in memory only. */
    async search(accountId: string, query: unknown): Promise<readonly ConversationHeader[]> {
      const account = accountOf(accountId);
      const wanted = typeof query === 'string' ? foldTitle(query.slice(0, CONVERSATION_LIMITS.searchChars)) : '';
      await ready();
      if (!wanted) return [];
      const found: ConversationHeader[] = [];
      let after: { at: Date; id: string } | null = null;
      for (;;) {
        const rows: Row[] = (await db.query<Row>(`SELECT ${HEADER} FROM ${CONVERSATIONS} WHERE tenant_id=$1 AND account_id=$2
          AND ($3::timestamptz IS NULL OR (last_activity_at, conversation_id) < ($3::timestamptz, $4::text))
          ORDER BY last_activity_at DESC, conversation_id DESC LIMIT 500`, [tenantId, account, after?.at ?? null, after?.id ?? ''])).rows;
        for (const row of rows) {
          const item = header(account, row);
          if (item && foldTitle(item.title).includes(wanted)) found.push(item);
          if (found.length >= CONVERSATION_LIMITS.searchResults) return found;
        }
        if (rows.length < 500) return found;
        const last = rows.at(-1)!;
        after = { at: last.last_activity_at, id: last.conversation_id };
      }
    },
    /**
     * KAN-158: the latest conversation that keeps this workflow, for a saved execution to lead back to it; null when none of the latest `workflowScan` does.
     * The plans are opened in memory only, like the titles a search reads, and nothing but the conversation's id is answered.
     */
    async ofWorkflow(accountId: string, workflowId: unknown): Promise<string | null> {
      const account = accountOf(accountId);
      if (typeof workflowId !== 'string' || !WORKFLOW_ID.test(workflowId)) return null;
      await ready();
      const { workflowScan, workflowBatch } = CONVERSATION_LIMITS;
      for (let from = 0; from < workflowScan; from += workflowBatch) {
        const rows = (await db.query<{ conversation_id: string; state_sealed: Buffer }>(`SELECT conversation_id, state_sealed FROM ${CONVERSATIONS}
          WHERE tenant_id=$1 AND account_id=$2 AND state_sealed IS NOT NULL ORDER BY last_activity_at DESC, conversation_id DESC LIMIT $3 OFFSET $4`, [tenantId, account, workflowBatch, from])).rows;
        const held = rows.find(row => readState(account, row.conversation_id, row.state_sealed)?.workflowId === workflowId);
        if (held || rows.length < workflowBatch) return held?.conversation_id ?? null;
      }
      return null;
    },
    /**
     * One conversation: its header and a page of its messages (in place order, after place `after`; the restorable state with the first page
     * only). Continue with `next` until it is null. The two are read together, each by the account and the id, and nothing of a conversation without a
     * readable header is answered; a continued page does not read the state again.
     */
    async get(accountId: string, conversationId: unknown, after: unknown = 0): Promise<ConversationRecord> {
      const account = accountOf(accountId), id = idOf(conversationId);
      const from = typeof after === 'number' && Number.isSafeInteger(after) && after >= 0 ? after : fail('CONVERSATION_INVALID');
      await ready();
      const messages = started(entries(account, id, from));
      const row = (await db.query<Row & { state_sealed?: Buffer | null }>(`SELECT ${HEADER}${from === 0 ? ', state_sealed' : ''} FROM ${CONVERSATIONS}
        WHERE tenant_id=$1 AND account_id=$2 AND conversation_id=$3`, [tenantId, account, id])).rows[0] ?? fail('CONVERSATION_NOT_FOUND');
      const view = header(account, row!) ?? fail('CONVERSATION_NOT_FOUND');
      let page = await messages();
      // Another device kept a message between the two reads: the state read with the header may speak of it, so the messages are read again, now after the header.
      if (page.next === null && page.through < Number(row!.message_count)) page = await entries(account, id, from);
      return { ...view!, messages: page.list.map(entry => entry.message), next: page.next, state: from === 0 ? readState(account, id, row!.state_sealed ?? null) : null };
    },
    /**
     * Begins a conversation (the person's first message that may be kept): idempotent — the same id of the same account answers the existing
     * record, unchanged. Only while history is on.
     */
    async create(accountId: string, conversationId: unknown, title: unknown, now = new Date()): Promise<{ readonly conversation: ConversationHeader; readonly created: boolean }> {
      const account = accountOf(accountId);
      const id = typeof conversationId === 'string' && CONVERSATION_ID.test(conversationId) ? conversationId : fail('CONVERSATION_INVALID');
      const text = typeof title === 'string' ? keptTitle(title) : null;
      if (!text) fail('CONVERSATION_TITLE_INVALID');
      await ready();
      return db.transaction(async tx => {
        await enabled(tx, account);
        const inserted = (await tx.query<Row>(`INSERT INTO ${CONVERSATIONS} (tenant_id, account_id, conversation_id, key_version, title_sealed, title_custom, pinned_at,
            state_sealed, state_version, message_count, created_at, last_activity_at, updated_at)
          VALUES ($1,$2,$3,1,$4,false,NULL,NULL,0,0,$5,$5,$5) ON CONFLICT (tenant_id, account_id, conversation_id) DO NOTHING RETURNING ${HEADER}`,
        [tenantId, account, id, sealed(text!, titleAad(account, id)), now]).catch((error: unknown) => { if (isForeignKeyViolation(error)) fail('ACCOUNT_NOT_FOUND'); throw error; })).rows[0];
        const row = inserted ?? (await tx.query<Row>(`SELECT ${HEADER} FROM ${CONVERSATIONS} WHERE tenant_id=$1 AND account_id=$2 AND conversation_id=$3`,
          [tenantId, account, id])).rows[0] ?? fail('CONVERSATION_NOT_FOUND');
        return { conversation: header(account, row!) ?? fail('CONVERSATION_NOT_FOUND'), created: Boolean(inserted) };
      });
    },
    /**
     * Appends messages in order, each under its writer reference: a reference already kept is skipped (a retry), a message that may hold a secret
     * or does not fit is skipped too. Serialized per conversation, so concurrent writers interleave and none is lost. Only while history is on.
     */
    async append(accountId: string, conversationId: unknown, list: readonly NewMessage[], now = new Date()): Promise<{ readonly appended: number; readonly messageCount: number }> {
      const account = accountOf(accountId), id = idOf(conversationId);
      if (!Array.isArray(list) || list.length > CONVERSATION_LIMITS.appendBatch
        || list.some(item => !item || typeof item.ref !== 'string' || !CLIENT_REF.test(item.ref) || !storedMessage(item.message))
        // The request's bound is the server's too, not only the writer's: at most `appendBytes` of the messages' JSON.
        || list.reduce((bytes, item) => bytes + utf8(JSON.stringify(item.message)), 0) > CONVERSATION_LIMITS.appendBytes) fail('CONVERSATION_INVALID');
      await ready();
      return db.transaction(async tx => {
        await enabled(tx, account);
        const held = (await tx.query<{ message_count: number }>(`SELECT message_count FROM ${CONVERSATIONS} WHERE tenant_id=$1 AND account_id=$2 AND conversation_id=$3
          FOR NO KEY UPDATE`, [tenantId, account, id])).rows[0] ?? fail('CONVERSATION_NOT_FOUND');
        const before = (await tx.query<{ seq: number; refs: string[] }>(`SELECT (SELECT coalesce(max(seq), 0)::int FROM ${MESSAGES}
            WHERE tenant_id=$1 AND account_id=$2 AND conversation_id=$3) AS seq,
          ARRAY(SELECT client_ref FROM ${MESSAGES} WHERE tenant_id=$1 AND account_id=$2 AND conversation_id=$3 AND client_ref = ANY($4::text[])) AS refs`,
        [tenantId, account, id, list.map(item => item.ref)])).rows[0]!, known = new Set(before.refs);
        const rows: { readonly seq: number; readonly ref: string; readonly content: Buffer }[] = [];
        let seq = before.seq;
        for (const item of list) {
          if (known.has(item.ref)) continue;
          known.add(item.ref);
          const kept = keptMessage(item.message);
          if (!kept) continue;
          seq += 1;
          rows.push({ seq, ref: item.ref, content: sealed(JSON.stringify(kept), messageAad(account, id, seq)) });
        }
        // One statement for the whole request, however many messages it holds: each is sealed under its own place, as before.
        const appended = rows.length;
        if (appended) await tx.query(`INSERT INTO ${MESSAGES} (tenant_id, account_id, conversation_id, seq, client_ref, key_version, content_sealed, created_at)
          SELECT $1, $2, $3, m.seq, m.ref, 1, m.content, $7 FROM unnest($4::int[], $5::text[], $6::bytea[]) AS m (seq, ref, content) ORDER BY m.seq`,
        [tenantId, account, id, rows.map(row => row.seq), rows.map(row => row.ref), rows.map(row => row.content), now]);
        const count = Number(held!.message_count) + appended;
        if (appended) await tx.query(`UPDATE ${CONVERSATIONS} SET message_count=$4, last_activity_at=greatest(last_activity_at, $5::timestamptz),
          updated_at=greatest(updated_at, $5::timestamptz) WHERE tenant_id=$1 AND account_id=$2 AND conversation_id=$3`, [tenantId, account, id, count, now]);
        return { appended, messageCount: count };
      });
    },
    /**
     * Replaces the restorable state when `expectedVersion` is the current one (CONVERSATION_STATE_CONFLICT otherwise, with nothing written). Only
     * while history is on. A plan change is activity. What is kept is the clean copy (`stateShape`), never the value as sent.
     */
    async saveState(accountId: string, conversationId: unknown, value: unknown, expectedVersion: unknown, now = new Date()): Promise<{ readonly stateVersion: number }> {
      const account = accountOf(accountId), id = idOf(conversationId), state = writableState(value);
      if (typeof expectedVersion !== 'number' || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0) fail('CONVERSATION_INVALID');
      await ready();
      return db.transaction(async tx => {
        await enabled(tx, account);
        const row = (await tx.query<{ state_version: string }>(`UPDATE ${CONVERSATIONS} SET state_sealed=$4, state_version=state_version+1,
            last_activity_at=greatest(last_activity_at, $6::timestamptz), updated_at=greatest(updated_at, $6::timestamptz)
          WHERE tenant_id=$1 AND account_id=$2 AND conversation_id=$3 AND state_version=$5 RETURNING state_version`,
        [tenantId, account, id, sealed(JSON.stringify(state), stateAad(account, id)), expectedVersion, now])).rows[0];
        if (row) return { stateVersion: Number(row.state_version) };
        const exists = (await tx.query(`SELECT 1 FROM ${CONVERSATIONS} WHERE tenant_id=$1 AND account_id=$2 AND conversation_id=$3`, [tenantId, account, id])).rowCount;
        return fail(exists ? 'CONVERSATION_STATE_CONFLICT' : 'CONVERSATION_NOT_FOUND');
      });
    },
    /** The current state version (after a conflict). */
    async stateVersion(accountId: string, conversationId: unknown): Promise<number> {
      const account = accountOf(accountId), id = idOf(conversationId);
      await ready();
      const row = (await db.query<{ state_version: string }>(`SELECT state_version FROM ${CONVERSATIONS} WHERE tenant_id=$1 AND account_id=$2 AND conversation_id=$3`,
        [tenantId, account, id])).rows[0] ?? fail('CONVERSATION_NOT_FOUND');
      return Number(row!.state_version);
    },
    /** Renames: the title only, now the person's own. Its identity, messages, state and place in the list do not change. */
    async rename(accountId: string, conversationId: unknown, title: unknown, now = new Date()): Promise<ConversationHeader> {
      const account = accountOf(accountId), id = idOf(conversationId), text = writableTitle(title) ?? fail('CONVERSATION_TITLE_INVALID');
      await ready();
      const row = (await db.query<Row>(`UPDATE ${CONVERSATIONS} SET title_sealed=$4, title_custom=true, updated_at=greatest(updated_at, $5::timestamptz)
        WHERE tenant_id=$1 AND account_id=$2 AND conversation_id=$3 RETURNING ${HEADER}`, [tenantId, account, id, sealed(text, titleAad(account, id)), now])).rows[0];
      return header(account, row ?? fail('CONVERSATION_NOT_FOUND')) ?? fail('CONVERSATION_NOT_FOUND');
    },
    /** Pins or unpins. Nothing of the conversation's content or state changes. */
    async pin(accountId: string, conversationId: unknown, pinned: unknown, now = new Date()): Promise<ConversationHeader> {
      const account = accountOf(accountId), id = idOf(conversationId);
      if (typeof pinned !== 'boolean') fail('CONVERSATION_INVALID');
      await ready();
      const row = (await db.query<Row>(`UPDATE ${CONVERSATIONS} SET pinned_at=CASE WHEN $4 THEN coalesce(pinned_at, $5::timestamptz) ELSE NULL END,
          updated_at=greatest(updated_at, $5::timestamptz) WHERE tenant_id=$1 AND account_id=$2 AND conversation_id=$3 RETURNING ${HEADER}`,
      [tenantId, account, id, pinned, now])).rows[0];
      return header(account, row ?? fail('CONVERSATION_NOT_FOUND')) ?? fail('CONVERSATION_NOT_FOUND');
    },
    /** Deletes one conversation and its messages (no sealing key needed). No saved plan, execution record, evidence or operation is a row here. */
    async remove(accountId: string, conversationId: unknown): Promise<void> {
      const account = accountOf(accountId), id = idOf(conversationId);
      await erasableReady();
      const removed = await db.query(`DELETE FROM ${CONVERSATIONS} WHERE tenant_id=$1 AND account_id=$2 AND conversation_id=$3`, [tenantId, account, id]);
      if (!removed.rowCount) fail('CONVERSATION_NOT_FOUND');
    },
    /** Deletes every conversation of the account, readable or not (no sealing key needed; the choice itself is kept). */
    async removeAll(accountId: string): Promise<{ readonly removed: number }> {
      const account = accountOf(accountId);
      await erasableReady();
      return { removed: (await db.query(`DELETE FROM ${CONVERSATIONS} WHERE tenant_id=$1 AND account_id=$2`, [tenantId, account])).rowCount ?? 0 };
    },
    /**
     * A page of the person's own download, at most `pageBytes` of JSON (always at least one message or conversation): the choice, then every
     * conversation by creation with everything kept of it, opened. A conversation larger than a page continues on the next (`continued`).
     */
    async exportPage(accountId: string, cursor?: string | null): Promise<ConversationExportPage> {
      const account = accountOf(accountId), from = cursor === null || cursor === undefined ? null : readExportCursor(cursor) ?? fail('CONVERSATION_INVALID');
      await ready();
      const settings = await settingsOf(db, account);
      const items: (ConversationExport & { continued: boolean })[] = [];
      let bytes = 0, after = from;
      for (;;) {
        const rows = (await db.query<Row & { state_sealed: Buffer | null; pin: Date | null; updated_at: Date }>(`SELECT ${HEADER}, state_sealed, pinned_at AS pin, updated_at FROM ${CONVERSATIONS}
          WHERE tenant_id=$1 AND account_id=$2 AND ($3::timestamptz IS NULL OR (created_at, conversation_id) >= ($3::timestamptz, $4::text))
          ORDER BY created_at, conversation_id LIMIT 50`, [tenantId, account, after?.at ?? null, after?.id ?? ''])).rows;
        for (const row of rows) {
          const continuing = after && after.id === row.conversation_id ? after.after : 0;
          if (after && row.conversation_id === after.id && after.after === -1) continue;
          const view = header(account, row);
          const page = await entries(account, row.conversation_id, continuing);
          const item = { id: row.conversation_id, title: view?.title ?? '', titleCustom: row.title_custom, pinnedAt: row.pin ? iso(row.pin) : null,
            createdAt: iso(row.created_at), lastActivityAt: iso(row.last_activity_at), updatedAt: iso(row.updated_at), messageCount: Number(row.message_count),
            stateVersion: Number(row.state_version),
            messages: page.list.map(({ at, ref, message }) => ({ at, ref, message })), state: continuing === 0 ? readState(account, row.conversation_id, row.state_sealed) : null,
            continued: continuing > 0 };
          const size = utf8(JSON.stringify(item));
          if (items.length && bytes + size > CONVERSATION_LIMITS.pageBytes) return { settings, items, next: `${iso(row.created_at)}|${row.conversation_id}|${continuing}` };
          items.push(item); bytes += size;
          if (page.next !== null) return { settings, items, next: `${iso(row.created_at)}|${row.conversation_id}|${page.next}` };
          after = null;
        }
        if (rows.length < 50) return { settings, items, next: null };
        const last = rows.at(-1)!;
        // Resume strictly after the last conversation read (the `>=` above re-reads it; it is skipped by its `-1` place). A page holds at most one
        // batch of conversations (each its own message read), so its work is bounded as well as its bytes.
        if (items.length) return { settings, items, next: `${iso(last.created_at)}|${last.conversation_id}|-1` };
        after = { at: last.created_at, id: last.conversation_id, after: -1 };
      }
    },
  };
  return store;
}
export type ConversationStore = ReturnType<typeof createConversationStore>;
