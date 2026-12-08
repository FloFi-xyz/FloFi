// SPDX-License-Identifier: AGPL-3.0-only
/**
 * V2-UX-TRANSFERS-002: private transfer messages on PostgreSQL (migration 0043), sealed by the application.
 *
 * A message belongs to one of the sender's own transfer runs (`run_id`) and is read by verified wallet ownership only, never by an account id:
 *   - the sender's wallet reads it from the moment it is attached (Review, the record's details);
 *   - the recipient's wallet reads it only once `transaction_id` is set, which happens only from the sender's own execution record when it shows
 *     the transfer reconciled (`confirm`, called by the sender's request). A recipient who has no FloFi account yet reads it once they verify the
 *     receiving wallet. Any other wallet — or any request for a transaction the viewer is not a party to — finds nothing.
 * Every statement is scoped by the deployment tenant and the verified wallet. Content is sealed with AES-256-GCM (the channel implementation,
 * `channels/core/crypto.ts`) under a key derived from the dedicated `FLOFI_TRANSFER_MESSAGE_SECRET`, bound to tenant, table, run and column, so a
 * value copied to another row or tenant does not open. A message can be changed only by its sender and only before its transfer is confirmed.
 *
 * Release A for 0043 (docs/deploy/RELEASE-TRANSFER-MESSAGES-0043.md): available only when `schema_migrations` holds exactly the certified 0043
 * identity, this connection holds the grants the store needs and the sealing key is configured; otherwise every method fails with
 * TRANSFER_MESSAGES_UNAVAILABLE and transfers behave exactly as before. It never creates or alters a table at runtime. Nothing here is financial
 * authority: no flow reads this table to simulate, review, sign or execute, and nothing here is logged.
 */
import { hkdfSync } from 'node:crypto';
import { CERTIFIED_FORWARD_MIGRATIONS, SHIPPED_MIGRATIONS, type Database, type MigrationIdentity } from '@defi-workflow-engine/cloud-runtime';
import { open, seal, sealContext } from '../channels/core/crypto.ts';
import { transferMessageOf, transferMessageProblem } from '../domain/transfer-message.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type MessageWallet = { readonly namespace: 'eip155' | 'solana'; readonly address: string };
export type TransferMessageCode = 'TRANSFER_MESSAGES_UNAVAILABLE' | 'TRANSFER_MESSAGE_INVALID' | 'TRANSFER_MESSAGE_LOCKED';
/** What the sender reads for one of their runs. */
export type SentTransferMessage = { readonly text: string; readonly recipient: MessageWallet; readonly chain: string; readonly transaction: string | null };
/** What a party reads for a confirmed transaction: the text, and whether the viewer sent or received it. */
export type TransferMessageView = { readonly text: string; readonly role: 'SENDER' | 'RECIPIENT' };

const KNOWN_MIGRATIONS: readonly MigrationIdentity[] = [...SHIPPED_MIGRATIONS, ...CERTIFIED_FORWARD_MIGRATIONS.flatMap(c => c.migrations)];
/** The one migration identity that makes private transfer messages available: 0043 as certified. */
export const TRANSFER_MESSAGES_MIGRATION: MigrationIdentity | null = KNOWN_MIGRATIONS.find(m => m.version === 43 && m.name === 'transfer_messages') ?? null;
const TABLE = 'flofi_transfer_messages';
export const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const EVM = /^0x[0-9a-f]{40}$/, SOLANA = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CHAIN = /^(?:eip155:[1-9][0-9]{0,11}|solana:[1-9A-HJ-NP-Za-km-z]{32})$/;
const TRANSACTION = /^(?:0x[0-9a-f]{64}|[1-9A-HJ-NP-Za-km-z]{64,88})$/;
/** At most this many transactions are looked up for one page of wallet activity. */
export const TRANSFER_MESSAGE_LOOKUP = 100;

/** Every other FloFi secret (the conversation key's list, and that key itself): the message key must equal none of them. */
const SECRETS_THAT_MUST_DIFFER = ['FLOFI_CONVERSATION_SECRET', 'FLOFI_SESSION_SECRET', 'API_AUTH_TOKEN', 'FLOFI_CHANNEL_SECRET', 'FLOFI_AUTOMATION_SECRET',
  'FLOFI_DEVELOPER_SECRET', 'FLOFI_MCP_OAUTH_SECRET', 'FLOFI_WEBHOOK_SECRET', 'FLOFI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_WEBHOOK_SECRET', 'WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_APP_SECRET', 'WHATSAPP_APP_SECRET_PREVIOUS', 'WHATSAPP_WEBHOOK_VERIFY_TOKEN',
  'OBJECT_STORE_SECRET_ACCESS_KEY', 'LIFI_API_KEY', 'ACROSS_API_KEY', 'JUPITER_API_KEY', 'GRYLOO_ALCHEMY_API_KEY', 'VERCEL_AUTOMATION_BYPASS_SECRET', 'CRON_SECRET',
  'FLOFI_FINOPS_OPENAI_ADMIN_KEY', 'FLOFI_ADMIN_SESSION_SECRET', 'RESEND_API_KEY', 'FLOFI_LEARNING_SECRET', 'FLOFI_FLIGHT_ACCESS_SECRET', 'FLOFI_READINESS_TOKEN',
  'FLOFI_GOOGLE_CLIENT_SECRET', 'FLOFI_WALLET_GOOGLE_CLIENT_SECRET', 'FLOFI_TURNKEY_API_PRIVATE_KEY', 'FLOFI_SOLANA_SPONSOR_SECRET_KEY', 'RELAY_API_KEY',
  'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'DATABASE_URL', 'DATABASE_MIGRATION_URL', 'FLOFI_FINOPS_ALCHEMY_USAGE_KEY', 'FLOFI_FINOPS_ANTHROPIC_ADMIN_KEY',
  'FLOFI_FINOPS_CIRCLECI_BILLING_TOKEN', 'FLOFI_FINOPS_NEON_API_KEY', 'FLOFI_FINOPS_RAILWAY_API_TOKEN', 'FLOFI_FINOPS_VERCEL_BILLING_TOKEN'] as const;
/**
 * The sealing key, derived from the dedicated `FLOFI_TRANSFER_MESSAGE_SECRET` (32–512 characters, no surrounding spaces, equal to no other FloFi
 * secret); null when it is absent or unusable, and the feature is then unavailable (fail closed: never another secret, never a default).
 */
export function transferMessageSealKey(env: Env): Buffer | null {
  const secret = env.FLOFI_TRANSFER_MESSAGE_SECRET ?? '';
  if (secret.length < 32 || secret.length > 512 || secret.trim() !== secret || SECRETS_THAT_MUST_DIFFER.some(name => env[name] === secret)) return null;
  return Buffer.from(hkdfSync('sha256', secret, 'flofi', 'flofi/transfer-messages/seal/v1', 32));
}
/** The authenticated data of a message: tenant, table, run and column. Pinned by the store's tests (a change would make kept messages unreadable). */
export const transferMessageSeal = (tenantId: string, runId: string) => sealContext(tenantId, TABLE, runId, 'content');

const fail = (code: TransferMessageCode): never => { throw new Error(code); };
/** A verified wallet as the table keeps it (EVM in lower case); anything else is refused. */
export function messageWallet(value: { readonly namespace: string; readonly address: string }): MessageWallet {
  if (value.namespace === 'eip155' && EVM.test(value.address.toLowerCase())) return { namespace: 'eip155', address: value.address.toLowerCase() };
  if (value.namespace === 'solana' && SOLANA.test(value.address)) return { namespace: 'solana', address: value.address };
  return fail('TRANSFER_MESSAGE_INVALID');
}
export const messageTransaction = (value: string) => /^0x[0-9a-fA-F]{64}$/.test(value) ? value.toLowerCase() : value;
const LEDGER_0043 = `SELECT 1 FROM schema_migrations WHERE version=$1 AND name=$2 AND sha256=$3 AND to_regclass('public.${TABLE}') IS NOT NULL`;
const GRANTS = [`has_table_privilege('public.${TABLE}', 'SELECT')`, `has_table_privilege('public.${TABLE}', 'INSERT')`,
  ...['content_sealed', 'updated_at', 'transaction_id', 'confirmed_at'].map(column => `has_column_privilege('public.${TABLE}', '${column}', 'UPDATE')`)].join(' AND ');

export function createTransferMessageStore(db: Database, tenantId: string, key: Buffer | null) {
  const opened = (runId: string, value: Buffer | null | undefined) => open(key!, value, transferMessageSeal(tenantId, runId));
  /** Whether 0043 is applied as certified, this connection holds every grant the store uses, and the sealing key is configured. */
  async function available(): Promise<boolean> {
    const migration = TRANSFER_MESSAGES_MIGRATION;
    if (!migration || !key) return false;
    try { return (await db.query(`${LEDGER_0043} AND ${GRANTS}`, [migration.version, migration.name, migration.sha256])).rowCount === 1; } catch { return false; }
  }
  const ready = async () => { if (!await available()) fail('TRANSFER_MESSAGES_UNAVAILABLE'); };
  return {
    available,
    /**
     * The sender attaches (or, before confirmation, replaces) the message of one of their transfer runs. Refused (TRANSFER_MESSAGE_LOCKED) when
     * the run already has a message from another wallet, to another recipient or network, or one whose transfer is confirmed.
     */
    async attach(input: { readonly runId: string; readonly sender: MessageWallet; readonly recipient: MessageWallet; readonly chain: string; readonly text: string;
      readonly now: Date }): Promise<void> {
      const sender = messageWallet(input.sender), recipient = messageWallet(input.recipient), text = transferMessageOf(input.text);
      if (!RUN_ID.test(input.runId) || !CHAIN.test(input.chain) || transferMessageProblem(text) || !input.chain.startsWith(`${recipient.namespace}:`)
        || recipient.namespace !== sender.namespace) fail('TRANSFER_MESSAGE_INVALID');
      await ready();
      const sealed = seal(key!, text, transferMessageSeal(tenantId, input.runId));
      const result = await db.query(`INSERT INTO ${TABLE} (tenant_id, run_id, sender_namespace, sender_address, recipient_namespace, recipient_address, chain, key_version,
          content_sealed, transaction_id, created_at, updated_at, confirmed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,1,$8,NULL,$9,$9,NULL)
        ON CONFLICT (tenant_id, run_id) DO UPDATE SET content_sealed=EXCLUDED.content_sealed, updated_at=EXCLUDED.updated_at
        WHERE ${TABLE}.transaction_id IS NULL AND ${TABLE}.sender_namespace=EXCLUDED.sender_namespace AND ${TABLE}.sender_address=EXCLUDED.sender_address
          AND ${TABLE}.recipient_namespace=EXCLUDED.recipient_namespace AND ${TABLE}.recipient_address=EXCLUDED.recipient_address AND ${TABLE}.chain=EXCLUDED.chain`,
        [tenantId, input.runId, sender.namespace, sender.address, recipient.namespace, recipient.address, input.chain, sealed, input.now]);
      if (result.rowCount !== 1) fail('TRANSFER_MESSAGE_LOCKED');
    },
    /** The sender's own message of one run (null: none, or the run is not this wallet's). */
    async forSender(sender: MessageWallet, runId: string): Promise<SentTransferMessage | null> {
      const wallet = messageWallet(sender);
      if (!RUN_ID.test(runId)) return null;
      await ready();
      const { rows } = await db.query<{ content_sealed: Buffer; recipient_namespace: 'eip155' | 'solana'; recipient_address: string; chain: string; transaction_id: string | null }>(
        `SELECT content_sealed, recipient_namespace, recipient_address, chain, transaction_id FROM ${TABLE}
          WHERE tenant_id=$1 AND run_id=$2 AND sender_namespace=$3 AND sender_address=$4`, [tenantId, runId, wallet.namespace, wallet.address]);
      const row = rows[0], text = row ? opened(runId, row.content_sealed) : null;
      return row && text !== null ? { text, recipient: { namespace: row.recipient_namespace, address: row.recipient_address }, chain: row.chain, transaction: row.transaction_id } : null;
    },
    /**
     * Records the confirmed transaction of the sender's run, once. The caller has read it from the sender's own execution record (reconciled);
     * a message already confirmed keeps its transaction. Returns whether the message is confirmed with this transaction now.
     */
    async confirm(sender: MessageWallet, runId: string, transaction: string, now: Date): Promise<boolean> {
      const wallet = messageWallet(sender), id = messageTransaction(transaction);
      if (!RUN_ID.test(runId) || !TRANSACTION.test(id)) fail('TRANSFER_MESSAGE_INVALID');
      await ready();
      await db.query(`UPDATE ${TABLE} SET transaction_id=$5, confirmed_at=$6, updated_at=$6
        WHERE tenant_id=$1 AND run_id=$2 AND sender_namespace=$3 AND sender_address=$4 AND transaction_id IS NULL`, [tenantId, runId, wallet.namespace, wallet.address, id, now]);
      const { rows } = await db.query<{ transaction_id: string | null }>(`SELECT transaction_id FROM ${TABLE} WHERE tenant_id=$1 AND run_id=$2 AND sender_namespace=$3 AND sender_address=$4`,
        [tenantId, runId, wallet.namespace, wallet.address]);
      return rows[0]?.transaction_id === id;
    },
    /**
     * The messages of confirmed transfers among `transactions` that the viewer's wallet sent or received (at most TRANSFER_MESSAGE_LOOKUP). A
     * transaction the viewer is not a party to, or one not confirmed yet, is absent.
     */
    async forTransactions(viewer: MessageWallet, transactions: readonly string[]): Promise<ReadonlyMap<string, TransferMessageView>> {
      const wallet = messageWallet(viewer);
      const ids = [...new Set(transactions.map(messageTransaction).filter(id => TRANSACTION.test(id)))].slice(0, TRANSFER_MESSAGE_LOOKUP);
      const found = new Map<string, TransferMessageView>();
      if (!ids.length) return found;
      await ready();
      const { rows } = await db.query<{ run_id: string; content_sealed: Buffer; transaction_id: string; sent: boolean }>(
        `SELECT run_id, content_sealed, transaction_id, (sender_namespace=$2 AND sender_address=$3) AS sent FROM ${TABLE}
          WHERE tenant_id=$1 AND transaction_id = ANY($4::text[])
            AND ((recipient_namespace=$2 AND recipient_address=$3) OR (sender_namespace=$2 AND sender_address=$3))`, [tenantId, wallet.namespace, wallet.address, ids]);
      for (const row of rows) {
        const text = opened(row.run_id, row.content_sealed);
        if (text !== null) found.set(row.transaction_id, { text, role: row.sent ? 'SENDER' : 'RECIPIENT' });
      }
      return found;
    },
  };
}
export type TransferMessageStore = ReturnType<typeof createTransferMessageStore>;
