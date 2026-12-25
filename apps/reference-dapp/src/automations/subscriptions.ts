// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: linking a channel conversation (Telegram) to an owner's automation notifications — migration 0010.
 *
 *   1. In FloFi, the owner's verified session creates a one-time code (`XXXX-XXXX-XXXX`, ~59 bits, 10 minutes, one per owner at a
 *      time, at most 5 per hour). Only its keyed digest (HKDF of FLOFI_AUTOMATION_SECRET) is stored.
 *   2. In the chat, the owner sends `automations <code>`. Channel Core hands it to `consumeLinkCode` (at most 5 attempts per
 *      conversation per hour), which consumes the code once and links that conversation to the owner for 90 days. The conversation
 *      keeps its sealed send address while linked (`channel_conversations.retain_until`); STOP or an unlink in FloFi ends it.
 *
 * A link carries no authority: notifications only point to the owner's FloFi session, and a sender id is never a wallet identity.
 */
import { createHash, createHmac, randomInt } from 'node:crypto';
import { CERTIFIED_FORWARD_MIGRATIONS, SHIPPED_MIGRATIONS, type Database, type MigrationIdentity, type Queryable } from '@defi-workflow-engine/cloud-runtime';
import { bitcoinWalletLinkOf } from '../accounts/account-store.ts';
import type { AutomationKeys } from './config.ts';
import type { Owner } from './store.ts';

export const LINK_CODE_TTL_MS = 10 * 60_000;
export const LINK_TTL_MS = 90 * 86_400_000;
export const LINK_CODE = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const digestOf = (keys: AutomationKeys, code: string) => createHmac('sha256', keys.linkCode).update(code, 'utf8').digest();
/** An opaque, per-owner abuse-limit bucket (never an address). */
export const ownerBucket = (keys: AutomationKeys, owner: Owner) => `automation:link:${createHmac('sha256', keys.linkCode).update(`${owner.namespace}:${owner.address}`).digest('hex').slice(0, 32)}`;

export function newLinkCode(): string {
  const chars = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]!).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
}
/** A fresh code for the owner; any earlier unconsumed code of theirs stops working. */
export async function createLinkCode(db: Database, tenantId: string, keys: AutomationKeys, owner: Owner, now: Date): Promise<{ readonly code: string; readonly expiresAt: Date }> {
  const code = newLinkCode(), expiresAt = new Date(now.getTime() + LINK_CODE_TTL_MS);
  await db.transaction(async tx => {
    await tx.query(`DELETE FROM automation_link_codes WHERE tenant_id = $1 AND owner_namespace = $2 AND owner_account = $3 AND consumed_at IS NULL`,
      [tenantId, owner.namespace, owner.address]);
    await tx.query(`INSERT INTO automation_link_codes (tenant_id, code_digest, owner_namespace, owner_account, expires_at, created_at) VALUES ($1, $2, $3, $4, $5, $6)`,
      [tenantId, digestOf(keys, code), owner.namespace, owner.address, expiresAt, now]);
  });
  return { code, expiresAt };
}
/**
 * BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P06): account-level links (migration 0044). A FloFi account links ONE chat per channel; the chat
 * receives the notifications of every wallet the account verifiably holds (`flofi_account_wallets`, read at delivery: a wallet removed from the
 * account stops notifying through it at once). A wallet that belongs to no account keeps its own wallet-level link (above). Until 0044 is applied
 * as certified, everything below reports unavailable and the wallet-level behavior is unchanged.
 */
const KNOWN_MIGRATIONS: readonly MigrationIdentity[] = [...SHIPPED_MIGRATIONS, ...CERTIFIED_FORWARD_MIGRATIONS.flatMap(c => c.migrations)];
export const ACCOUNT_NOTIFICATIONS_MIGRATION: MigrationIdentity | null = KNOWN_MIGRATIONS.find(m => m.version === 44 && m.name === 'account_notification_links') ?? null;
export const ACCOUNT_ID = /^acct_[0-9a-f]{32}$/;
// Never raises (it also runs inside a worker transaction): a missing table reads as NULL (strict functions over `to_regclass`), so the answer is false.
const ACCOUNT_RELATIONS = ['automation_account_notification_targets:SELECT', 'automation_account_notification_targets:INSERT', 'automation_account_notification_targets:DELETE',
  'automation_account_link_codes:SELECT', 'automation_account_link_codes:INSERT', 'automation_account_link_codes:UPDATE', 'automation_account_link_codes:DELETE',
  'flofi_account_wallets:SELECT', 'flofi_account_identities:SELECT'].map(entry => { const [table, privilege] = entry.split(':'); return `has_table_privilege(to_regclass('public.${table}')::oid, '${privilege}')`; });
const ACCOUNT_LEDGER = `SELECT 1 FROM schema_migrations WHERE version=$1 AND name=$2 AND sha256=$3 AND coalesce(${ACCOUNT_RELATIONS.join(' AND ')}, false)`;
/** Whether 0044 is applied exactly as certified and this connection holds every grant used here (a closed answer: any failure reads as unavailable). */
export async function accountLinksAvailable(db: Queryable): Promise<boolean> {
  const migration = ACCOUNT_NOTIFICATIONS_MIGRATION;
  if (!migration) return false;
  try { return (await db.query(ACCOUNT_LEDGER, [migration.version, migration.name, migration.sha256])).rowCount === 1; } catch { return false; }
}
/**
 * P06 (BUILD-FLOFI-MULTICHAIN-AUTOMATION-001): the wallets each account verifiably holds, by the account's own ownership rule
 * (`account-store.ts` `walletAddresses`): its saved wallets AND the wallets it signs in with (verified at sign-in). Reading only the saved
 * wallets left an account that signs in with its wallet, without also saving it, with no Telegram target for that wallet's automations.
 * An address another account holds in either table is left out (fail closed), so a notification never reaches a second account.
 * Columns: account_id, ecosystem ('EVM' | 'SOLANA'), address, created_at. `$1` is the tenant.
 */
export const HELD_WALLETS = `held_wallets AS (
    SELECT h.account_id, h.ecosystem, h.address, min(h.created_at) AS created_at FROM (
      SELECT account_id, ecosystem, address, created_at FROM flofi_account_wallets WHERE tenant_id = $1
      UNION ALL SELECT account_id, CASE kind WHEN 'EIP155' THEN 'EVM' ELSE 'SOLANA' END, subject, created_at
        FROM flofi_account_identities WHERE tenant_id = $1 AND kind IN ('EIP155', 'SOLANA')) h
    GROUP BY h.account_id, h.ecosystem, h.address
    HAVING NOT EXISTS (SELECT 1 FROM flofi_account_wallets o WHERE o.tenant_id = $1 AND o.ecosystem = h.ecosystem AND o.address = h.address AND o.account_id <> h.account_id)
      AND NOT EXISTS (SELECT 1 FROM flofi_account_identities o WHERE o.tenant_id = $1 AND o.kind = CASE h.ecosystem WHEN 'EVM' THEN 'EIP155' ELSE 'SOLANA' END
        AND o.subject = h.address AND o.account_id <> h.account_id))`;
const ecosystemOf = (namespace: Owner['namespace']) => namespace === 'eip155' ? 'EVM' : 'SOLANA';
/** The FloFi account that verifiably holds this wallet (saved or signed in with; an address two accounts claim belongs to neither), or null. */
export async function accountOfWallet(db: Queryable, tenantId: string, owner: Owner): Promise<string | null> {
  const row = (await db.query<{ account_id: string }>(`WITH ${HELD_WALLETS} SELECT account_id FROM held_wallets WHERE ecosystem = $2 AND address = $3`,
    [tenantId, ecosystemOf(owner.namespace), owner.address])).rows[0];
  return row?.account_id ?? null;
}
/** A fresh code for the account; any earlier unconsumed code of the account stops working. Requires 0044. */
export async function createAccountLinkCode(db: Database, tenantId: string, keys: AutomationKeys, accountId: string, now: Date): Promise<{ readonly code: string; readonly expiresAt: Date }> {
  if (!ACCOUNT_ID.test(accountId)) throw new Error('ACCOUNT_SESSION_REQUIRED');
  const code = newLinkCode(), expiresAt = new Date(now.getTime() + LINK_CODE_TTL_MS);
  await db.transaction(async tx => {
    await tx.query(`DELETE FROM automation_account_link_codes WHERE tenant_id = $1 AND account_id = $2 AND consumed_at IS NULL`, [tenantId, accountId]);
    await tx.query(`INSERT INTO automation_account_link_codes (tenant_id, code_digest, account_id, expires_at, created_at) VALUES ($1, $2, $3, $4, $5)`,
      [tenantId, digestOf(keys, code), accountId, expiresAt, now]);
  });
  return { code, expiresAt };
}
/** An opaque, per-account abuse-limit bucket (never an account id). */
/** BUILD-FLOFI-PRODUCT-FIX-008: an owner's price checks at rule creation, counted apart from their link codes. */
export const priceCheckBucket = (keys: AutomationKeys, owner: Owner) => ownerBucket(keys, owner).replace('automation:link:', 'automation:price:');
export const accountBucket = (keys: AutomationKeys, accountId: string) => `automation:link:${createHmac('sha256', keys.linkCode).update(`account:${accountId}`).digest('hex').slice(0, 32)}`;

/** `repeated` (P11): the code was used before, by this very conversation, and the link it made is still in place: nothing changed now. */
export type LinkResult = { readonly ok: true; readonly owner: Owner | null; readonly account: boolean; readonly expiresAt: Date; readonly repeated?: true } | { readonly ok: false; readonly code: 'AUTOMATION_LINK_CODE_INVALID' };
/**
 * Consumes a code once and links the conversation: a wallet code to its owner (moving the conversation from any earlier owner), an account code
 * (0044) to its account (moving the conversation from any earlier account, and the account from any earlier chat).
 */
export async function consumeLinkCode(db: Database, tenantId: string, keys: AutomationKeys, input: { readonly channel: string; readonly conversationId: string;
  readonly code: string; readonly now: Date }): Promise<LinkResult> {
  const code = input.code.toUpperCase();
  if (!LINK_CODE.test(code)) return { ok: false, code: 'AUTOMATION_LINK_CODE_INVALID' };
  const accounts = await accountLinksAvailable(db);
  return db.transaction(async tx => {
    const row = (await tx.query<{ owner_namespace: Owner['namespace']; owner_account: string }>(`UPDATE automation_link_codes SET consumed_at = $3
      WHERE tenant_id = $1 AND code_digest = $2 AND consumed_at IS NULL AND expires_at > $3 RETURNING owner_namespace, owner_account`,
    [tenantId, digestOf(keys, code), input.now])).rows[0];
    if (!row) {
      const linked = accounts ? await linkAccount(tx, tenantId, keys, code, input) : { ok: false, code: 'AUTOMATION_LINK_CODE_INVALID' } as const;
      return linked.ok ? linked : await linkedByCode(tx, tenantId, keys, code, input, accounts) ?? linked;
    }
    const owner: Owner = { namespace: row.owner_namespace, address: row.owner_account }, expiresAt = new Date(input.now.getTime() + LINK_TTL_MS);
    const released = (await tx.query<{ conversation_id: string }>(`DELETE FROM automation_notification_targets WHERE tenant_id = $1
      AND (conversation_id = $2 OR (owner_namespace = $3 AND owner_account = $4 AND channel = $5)) RETURNING conversation_id`,
    [tenantId, input.conversationId, owner.namespace, owner.address, input.channel])).rows.map(r => r.conversation_id).filter(id => id !== input.conversationId);
    if (released.length) await tx.query(`UPDATE channel_conversations c SET retain_until = NULL WHERE c.tenant_id = $1 AND c.conversation_id = ANY($2::text[])${accounts ? STILL_ACCOUNT_LINKED : ''}`, [tenantId, released]);
    await tx.query(`INSERT INTO automation_notification_targets (tenant_id, owner_namespace, owner_account, channel, conversation_id, linked_at, expires_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`, [tenantId, owner.namespace, owner.address, input.channel, input.conversationId, input.now, expiresAt]);
    await tx.query(`UPDATE channel_conversations SET retain_until = $3 WHERE tenant_id = $1 AND conversation_id = $2`, [tenantId, input.conversationId, expiresAt]);
    return { ok: true, owner, account: false, expiresAt } as const;
  });
}
async function linkAccount(tx: Queryable, tenantId: string, keys: AutomationKeys, code: string, input: { readonly channel: string; readonly conversationId: string; readonly now: Date }): Promise<LinkResult> {
  const row = (await tx.query<{ account_id: string }>(`UPDATE automation_account_link_codes SET consumed_at = $3
    WHERE tenant_id = $1 AND code_digest = $2 AND consumed_at IS NULL AND expires_at > $3 RETURNING account_id`, [tenantId, digestOf(keys, code), input.now])).rows[0];
  if (!row) return { ok: false, code: 'AUTOMATION_LINK_CODE_INVALID' };
  const expiresAt = new Date(input.now.getTime() + LINK_TTL_MS);
  const released = (await tx.query<{ conversation_id: string }>(`DELETE FROM automation_account_notification_targets WHERE tenant_id = $1
    AND (conversation_id = $2 OR (account_id = $3 AND channel = $4)) RETURNING conversation_id`,
  [tenantId, input.conversationId, row.account_id, input.channel])).rows.map(r => r.conversation_id).filter(id => id !== input.conversationId);
  // A released chat keeps its sealed address only while a wallet-level link still uses it.
  if (released.length) await tx.query(`UPDATE channel_conversations c SET retain_until = NULL WHERE c.tenant_id = $1 AND c.conversation_id = ANY($2::text[])
    AND NOT EXISTS (SELECT 1 FROM automation_notification_targets t WHERE t.tenant_id = c.tenant_id AND t.conversation_id = c.conversation_id)`, [tenantId, released]);
  await tx.query(`INSERT INTO automation_account_notification_targets (tenant_id, account_id, channel, conversation_id, linked_at, expires_at)
    VALUES ($1, $2, $3, $4, $5, $6)`, [tenantId, row.account_id, input.channel, input.conversationId, input.now, expiresAt]);
  await tx.query(`UPDATE channel_conversations SET retain_until = GREATEST(coalesce(retain_until, $3), $3) WHERE tenant_id = $1 AND conversation_id = $2`,
    [tenantId, input.conversationId, expiresAt]);
  return { ok: true, owner: null, account: true, expiresAt };
}
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P11): the live link THIS conversation got from THIS code, or null. Start pressed twice (the page reopens the same open
 * code) answered "not valid" in a chat that had just been connected. A code stays single-use: this reads, links nothing and extends nothing. Any other
 * chat, a link made by another code and one ended since are told exactly what an unknown code is told, so a code says nothing about anyone's link.
 */
async function linkedByCode(tx: Queryable, tenantId: string, keys: AutomationKeys, code: string, input: { readonly channel: string; readonly conversationId: string;
  readonly now: Date }, accounts: boolean): Promise<LinkResult | null> {
  // A link is written with the instant its code was consumed: the pair names this code's own link.
  const values = [tenantId, digestOf(keys, code), input.channel, input.conversationId, input.now];
  const wallet = (await tx.query<{ owner_namespace: Owner['namespace']; owner_account: string; expires_at: Date }>(`SELECT t.owner_namespace, t.owner_account, t.expires_at
    FROM automation_link_codes c JOIN automation_notification_targets t ON t.tenant_id = c.tenant_id AND t.owner_namespace = c.owner_namespace
      AND t.owner_account = c.owner_account AND t.linked_at = c.consumed_at
    WHERE c.tenant_id = $1 AND c.code_digest = $2 AND t.channel = $3 AND t.conversation_id = $4 AND t.expires_at > $5`, values)).rows[0];
  if (wallet) return { ok: true, owner: { namespace: wallet.owner_namespace, address: wallet.owner_account }, account: false, expiresAt: new Date(wallet.expires_at), repeated: true };
  const account = accounts ? (await tx.query<{ expires_at: Date }>(`SELECT t.expires_at FROM automation_account_link_codes c
    JOIN automation_account_notification_targets t ON t.tenant_id = c.tenant_id AND t.account_id = c.account_id AND t.linked_at = c.consumed_at
    WHERE c.tenant_id = $1 AND c.code_digest = $2 AND t.channel = $3 AND t.conversation_id = $4 AND t.expires_at > $5`, values)).rows[0] : undefined;
  return account ? { ok: true, owner: null, account: true, expiresAt: new Date(account.expires_at), repeated: true } : null;
}
/** Ends the account's link on a channel (one account-level action in FloFi). Requires 0044. */
export async function unlinkAccount(db: Database, tenantId: string, accountId: string, channel: string): Promise<boolean> {
  return db.transaction(async tx => {
    const rows = (await tx.query<{ conversation_id: string }>(`DELETE FROM automation_account_notification_targets WHERE tenant_id = $1 AND account_id = $2
      AND channel = $3 RETURNING conversation_id`, [tenantId, accountId, channel])).rows;
    if (rows.length) await tx.query(`UPDATE channel_conversations c SET retain_until = NULL WHERE c.tenant_id = $1 AND c.conversation_id = ANY($2::text[])
      AND NOT EXISTS (SELECT 1 FROM automation_notification_targets t WHERE t.tenant_id = c.tenant_id AND t.conversation_id = c.conversation_id)`,
    [tenantId, rows.map(r => r.conversation_id)]);
    return rows.length > 0;
  });
}
/**
 * BUILD-FLOFI-PRODUCT-FIX-003 (P01): ends the link of the account that verifiably holds `owner` (`HELD_WALLETS`: an address two accounts claim is
 * neither's), resolved and deleted in ONE statement so a wallet moving between accounts meanwhile can never end the previous holder's link.
 * Authority: the proven wallet. Controlling a wallet the account saved (with a fresh proof) or signs in with is authority over that account's
 * notifications; ending them stops notifications for every wallet the account holds, never moves funds, and is undone by linking again. Requires 0044.
 */
export async function unlinkHolderAccount(db: Database, tenantId: string, owner: Owner, channel: string): Promise<boolean> {
  return db.transaction(async tx => {
    const rows = (await tx.query<{ conversation_id: string }>(`WITH ${HELD_WALLETS} DELETE FROM automation_account_notification_targets t USING held_wallets w
      WHERE t.tenant_id = $1 AND t.account_id = w.account_id AND w.ecosystem = $2 AND w.address = $3 AND t.channel = $4 RETURNING t.conversation_id`,
    [tenantId, ecosystemOf(owner.namespace), owner.address, channel])).rows;
    if (rows.length) await tx.query(`UPDATE channel_conversations c SET retain_until = NULL WHERE c.tenant_id = $1 AND c.conversation_id = ANY($2::text[])
      AND NOT EXISTS (SELECT 1 FROM automation_notification_targets t WHERE t.tenant_id = c.tenant_id AND t.conversation_id = c.conversation_id)`,
    [tenantId, rows.map(r => r.conversation_id)]);
    return rows.length > 0;
  });
}
/** The account's live link to an ACTIVE conversation on a channel, or null (0044 not applied reads as none). */
export async function accountTargetOf(db: Queryable, tenantId: string, accountId: string, channel: string, now: Date): Promise<Target | null> {
  if (!await accountLinksAvailable(db)) return null;
  const row = (await db.query<{ conversation_id: string; expires_at: Date }>(`SELECT t.conversation_id, t.expires_at FROM automation_account_notification_targets t
    JOIN channel_conversations c ON c.tenant_id = t.tenant_id AND c.conversation_id = t.conversation_id
    WHERE t.tenant_id = $1 AND t.account_id = $2 AND t.channel = $3 AND t.expires_at > $4 AND c.status = 'ACTIVE'`, [tenantId, accountId, channel, now])).rows[0];
  return row ? { channel, conversationId: row.conversation_id, expiresAt: new Date(row.expires_at), scope: 'ACCOUNT' } : null;
}
/** Ends a conversation's links (STOP in the chat): its wallet-level link and, with 0044, its account-level link. */
export async function unlinkConversation(db: Database, tenantId: string, conversationId: string): Promise<boolean> {
  const accounts = await accountLinksAvailable(db);
  return db.transaction(async tx => {
    let n = (await tx.query(`DELETE FROM automation_notification_targets WHERE tenant_id = $1 AND conversation_id = $2`, [tenantId, conversationId])).rowCount;
    if (accounts) n += (await tx.query(`DELETE FROM automation_account_notification_targets WHERE tenant_id = $1 AND conversation_id = $2`, [tenantId, conversationId])).rowCount;
    await tx.query(`UPDATE channel_conversations SET retain_until = NULL WHERE tenant_id = $1 AND conversation_id = $2`, [tenantId, conversationId]);
    return n > 0;
  });
}
/** A released chat keeps its sealed address while an account-level link (0044) still uses it. */
const STILL_ACCOUNT_LINKED = ` AND NOT EXISTS (SELECT 1 FROM automation_account_notification_targets a WHERE a.tenant_id = c.tenant_id AND a.conversation_id = c.conversation_id)`;
/** Ends the owner's link on a channel (unlink in FloFi). */
export async function unlinkOwner(db: Database, tenantId: string, owner: Owner, channel: string): Promise<boolean> {
  const accounts = await accountLinksAvailable(db);
  return db.transaction(async tx => {
    const rows = (await tx.query<{ conversation_id: string }>(`DELETE FROM automation_notification_targets WHERE tenant_id = $1 AND owner_namespace = $2 AND owner_account = $3
      AND channel = $4 RETURNING conversation_id`, [tenantId, owner.namespace, owner.address, channel])).rows;
    if (rows.length) await tx.query(`UPDATE channel_conversations c SET retain_until = NULL WHERE c.tenant_id = $1 AND c.conversation_id = ANY($2::text[])${accounts ? STILL_ACCOUNT_LINKED : ''}`,
      [tenantId, rows.map(r => r.conversation_id)]);
    return rows.length > 0;
  });
}
export type Target = { readonly channel: string; readonly conversationId: string; readonly expiresAt: Date; readonly scope: 'WALLET' | 'ACCOUNT' };
/**
 * Where the owner's notifications go: its own wallet-level links, and (0044) the link of the FloFi account that verifiably holds the wallet now.
 * One entry per conversation (a chat linked both ways is notified once), live links to ACTIVE conversations only.
 */
export async function targetsOf(db: Queryable, tenantId: string, owner: Owner, now: Date): Promise<readonly Target[]> {
  const wallet = (await db.query<{ channel: string; conversation_id: string; expires_at: Date }>(`SELECT t.channel, t.conversation_id, t.expires_at
    FROM automation_notification_targets t JOIN channel_conversations c ON c.tenant_id = t.tenant_id AND c.conversation_id = t.conversation_id
    WHERE t.tenant_id = $1 AND t.owner_namespace = $2 AND t.owner_account = $3 AND t.expires_at > $4 AND c.status = 'ACTIVE' ORDER BY t.channel`,
  [tenantId, owner.namespace, owner.address, now])).rows.map((r): Target => ({ channel: r.channel, conversationId: r.conversation_id, expiresAt: new Date(r.expires_at), scope: 'WALLET' }));
  if (!await accountLinksAvailable(db)) return wallet;
  const account = (await db.query<{ channel: string; conversation_id: string; expires_at: Date }>(`WITH ${HELD_WALLETS} SELECT t.channel, t.conversation_id, t.expires_at
    FROM held_wallets w
    JOIN automation_account_notification_targets t ON t.tenant_id = $1 AND t.account_id = w.account_id
    JOIN channel_conversations c ON c.tenant_id = t.tenant_id AND c.conversation_id = t.conversation_id
    WHERE w.ecosystem = $2 AND w.address = $3 AND t.expires_at > $4 AND c.status = 'ACTIVE' ORDER BY t.channel`,
  [tenantId, ecosystemOf(owner.namespace), owner.address, now])).rows.map((r): Target => ({ channel: r.channel, conversationId: r.conversation_id, expiresAt: new Date(r.expires_at), scope: 'ACCOUNT' }));
  const seen = new Set<string>();
  return [...account, ...wallet].filter(target => !seen.has(target.conversationId) && Boolean(seen.add(target.conversationId)));
}
/**
 * The wallet linked to an ACTIVE Telegram conversation for automation notifications, when the link is still within its TTL.
 * Binding proof only: it never grants Flight access or financial authority by itself.
 */
export async function ownerOfConversation(db: Database, tenantId: string, conversationId: string, now: Date): Promise<Owner | null> {
  const row = (await db.query<{ owner_namespace: Owner['namespace']; owner_account: string }>(`SELECT t.owner_namespace, t.owner_account
    FROM automation_notification_targets t
    JOIN channel_conversations c ON c.tenant_id = t.tenant_id AND c.conversation_id = t.conversation_id
    WHERE t.tenant_id = $1 AND t.conversation_id = $2 AND t.channel = 'TELEGRAM' AND t.expires_at > $3 AND c.status = 'ACTIVE'`,
  [tenantId, conversationId, now])).rows[0];
  return row ? { namespace: row.owner_namespace, address: row.owner_account } : null;
}
/**
 * P06: every wallet a live Telegram link of this conversation stands for — its wallet-level owner, and (0044) the wallets its linked account
 * verifiably holds now. Binding proof only: it never grants Flight access or financial authority by itself.
 */
export async function ownersOfConversation(db: Database, tenantId: string, conversationId: string, now: Date): Promise<readonly Owner[]> {
  const owner = await ownerOfConversation(db, tenantId, conversationId, now);
  const owners: Owner[] = owner ? [owner] : [];
  if (!await accountLinksAvailable(db)) return owners;
  const rows = (await db.query<{ ecosystem: 'EVM' | 'SOLANA'; address: string }>(`WITH ${HELD_WALLETS} SELECT w.ecosystem, w.address FROM automation_account_notification_targets t
    JOIN channel_conversations c ON c.tenant_id = t.tenant_id AND c.conversation_id = t.conversation_id
    JOIN held_wallets w ON w.account_id = t.account_id
    WHERE t.tenant_id = $1 AND t.conversation_id = $2 AND t.channel = 'TELEGRAM' AND t.expires_at > $3 AND c.status = 'ACTIVE' ORDER BY w.created_at, w.address`,
  [tenantId, conversationId, now])).rows;
  for (const row of rows) {
    const next: Owner = { namespace: row.ecosystem === 'EVM' ? 'eip155' : 'solana', address: row.address };
    if (!owners.some(known => known.namespace === next.namespace && known.address === next.address)) owners.push(next);
  }
  return owners;
}

// A notification link alone never authorizes a portfolio read. The account
// session grants it explicitly for this generation of the Telegram link.
const PORTFOLIO = KNOWN_MIGRATIONS.find(m => m.version === 47 && m.name === 'telegram_portfolio_grants');
async function portfolioAvailable(db: Queryable) {
  return PORTFOLIO && (await db.query(`SELECT 1 FROM schema_migrations WHERE version=47 AND name=$1 AND sha256=$2
    AND has_table_privilege(to_regclass('public.telegram_portfolio_grants')::oid, 'SELECT')
    AND has_table_privilege(to_regclass('public.telegram_portfolio_grants')::oid, 'INSERT')
    AND has_table_privilege(to_regclass('public.telegram_portfolio_grants')::oid, 'DELETE')`,
  [PORTFOLIO.name, PORTFOLIO.sha256])).rowCount === 1;
}
const grantTag = (keys: AutomationKeys, fields: unknown[]) =>
  createHmac('sha256', keys.linkCode).update(JSON.stringify(['telegram-portfolio-v1', ...fields])).digest('hex');
const GRANT_LINK = `FROM automation_account_notification_targets t
  JOIN channel_conversations c USING (tenant_id, conversation_id)
  LEFT JOIN telegram_portfolio_grants g USING (tenant_id, conversation_id)
  WHERE t.tenant_id=$1 AND t.channel='TELEGRAM' AND c.channel='TELEGRAM' AND t.expires_at>$3 AND c.status='ACTIVE'`;

async function portfolioLink(db: Queryable, tenant: string, keys: AutomationKeys, account: string, now: Date) {
  if (!await portfolioAvailable(db)) return null;
  const row = (await db.query<{ conversation_id: string; linked_at: string; grant_id: string | null; enabled: boolean }>(
    `SELECT t.conversation_id, extract(epoch from t.linked_at)::text AS linked_at, g.grant_id, g.granted_at IS NOT NULL AS enabled ${GRANT_LINK}
      AND t.account_id=$2`, [tenant, account, now])).rows[0];
  return row ? { conversation: row.conversation_id, id: row.grant_id, linked: row.linked_at, enabled: row.enabled,
    revision: grantTag(keys, [tenant, account, row.conversation_id, row.linked_at, row.grant_id]) } : null;
}
export async function telegramConsent(db: Queryable, tenant: string, keys: AutomationKeys, account: string, now: Date) {
  const view = await portfolioLink(db, tenant, keys, account, now);
  return view ? { enabled: view.enabled, revision: view.revision } : undefined;
}
export async function setTelegramConsent(db: Database, tenant: string, keys: AutomationKeys, account: string, now: Date, revision: string, enabled: boolean) {
  await db.transaction(async tx => {
    const link = await portfolioLink(tx, tenant, keys, account, now);
    if (!link || link.revision !== revision || link.enabled === enabled) throw new Error('AUTOMATION_INPUT_INVALID');
    // Compare-and-swap under the existing SID privileges. A disabled
    // tombstone rotates the revision, so replaying a previous grant fails.
    if (link.id && !(await tx.query('DELETE FROM telegram_portfolio_grants WHERE tenant_id=$1 AND conversation_id=$2 AND grant_id=$3',
      [tenant, link.conversation, link.id])).rowCount) throw new Error('AUTOMATION_INPUT_INVALID');
    await tx.query(`INSERT INTO telegram_portfolio_grants (tenant_id,conversation_id,grant_id,granted_at)
      VALUES ($1,$2,gen_random_uuid(),$3)`, [tenant, link.conversation, enabled ? now : null]);
    // The FK now holds the target against deletion for this transaction.
    // Check that no link replacement raced the initial read.
    const current = await portfolioLink(tx, tenant, keys, account, now);
    if (!current || current.conversation !== link.conversation || current.linked !== link.linked)
      throw new Error('AUTOMATION_INPUT_INVALID');
  });
  return { enabled };
}

/** The wallets a chat may read now: its live account link, that account's live grant and its current exclusive ownership of each wallet, in one read. Empty without 0047. */
async function grantedWallets(db: Queryable, tenant: string, conversation: string, now: Date): Promise<{ readonly grant: string; readonly wallets: readonly Owner[] }> {
  if (!await portfolioAvailable(db)) return { grant: '', wallets: [] };
  const rows = (await db.query<{ grant_id: string; ecosystem: string; address: string }>(
    `WITH ${HELD_WALLETS} SELECT g.grant_id,w.ecosystem,w.address FROM automation_account_notification_targets t
      JOIN channel_conversations c USING (tenant_id,conversation_id)
      JOIN telegram_portfolio_grants g USING (tenant_id,conversation_id)
      JOIN held_wallets w ON w.account_id=t.account_id
      WHERE t.tenant_id=$1 AND t.conversation_id=$2 AND t.channel='TELEGRAM' AND c.channel='TELEGRAM'
        AND c.status='ACTIVE' AND t.expires_at>$3 AND g.granted_at<=$3 ORDER BY w.ecosystem,w.address`,
    [tenant, conversation, now])).rows;
  return { grant: rows[0]?.grant_id ?? '', wallets: rows.map(r => ({ namespace: r.ecosystem === 'EVM' ? 'eip155' : 'solana', address: r.address })) };
}
/** No wallet or account can be named by a message. Re-check the link, grant
 * and current exclusive ownership again at delivery, including on retries. */
export async function telegramPortfolioAccess(db: Queryable, tenant: string, keys: AutomationKeys, conversation: string, now: Date) {
  const { grant, wallets } = await grantedWallets(db, tenant, conversation, now), bitcoin = await grantedBitcoin(db, tenant, conversation, now), held = bitcoin && (!grant || bitcoin.grant === grant) ? bitcoin : null;
  return wallets.length || held ? { wallets, ...held ? { bitcoin: held.address } : {}, tag: grantTag(keys, [tenant, conversation, grant || held!.grant, wallets, ...held ? [held.address] : []]) } : null;
}
/**
 * BUILD-BITCOIN-WALLET-005 (P07): the Bitcoin wallet the same grant covers. The grant is of every current and future wallet of the account, and this one is the address the
 * account proved and linked (0041). It ends with the link, the grant or the chat, as the others do. Null where links are not kept.
 */
async function grantedBitcoin(db: Queryable, tenant: string, conversation: string, now: Date): Promise<{ readonly grant: string; readonly address: string } | null> {
  if (!await portfolioAvailable(db)) return null;
  const row = (await db.query<{ grant_id: string; account_id: string }>(`SELECT g.grant_id, t.account_id ${GRANT_LINK} AND t.conversation_id=$2 AND g.granted_at<=$3`, [tenant, conversation, now])).rows[0];
  const address = row ? (await bitcoinWalletLinkOf(db, tenant, row.account_id))?.address : null;
  return row && address ? { grant: row.grant_id, address } : null;
}
/** BUILD-FLOFI-PRODUCT-FIX-010 (P13): whether this chat is connected to an account that has not allowed its portfolio here (never asked, or withdrawn). It says nothing of whose account it is. */
export async function telegramAwaitsConsent(db: Queryable, tenant: string, conversation: string, now: Date): Promise<boolean> {
  return (await portfolioAvailable(db) ?? false) && ((await db.query(`SELECT 1 ${GRANT_LINK} AND t.conversation_id=$2 AND g.granted_at IS NULL`, [tenant, conversation, now])).rowCount ?? 0) > 0;
}
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: the same answer without a key, for the process that delivers notifications and must never hold one: an opaque mark for each wallet whose figures the chat
 * may read now (for `owner` alone when it is given). A mark names nothing, belongs to one chat, one grant and one wallet, and is kept only inside a sealed message, so it needs no secret:
 * a message carries the mark it was written under and is sent with its figures only while this still returns it (`channels/core/delivery.ts`).
 */
export async function telegramGrantMarks(db: Queryable, tenant: string, conversation: string, now: Date, owner?: Owner): Promise<readonly string[]> {
  const { grant, wallets } = await grantedWallets(db, tenant, conversation, now);
  return wallets.filter(w => !owner || w.namespace === owner.namespace && w.address === owner.address)
    .map(w => createHash('sha256').update(JSON.stringify(['telegram-guardian-v1', tenant, conversation, grant, w.namespace, w.address])).digest('hex'));
}
