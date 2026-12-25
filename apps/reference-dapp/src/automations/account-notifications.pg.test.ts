// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P06): Telegram linked ONCE per FloFi account, through the EXISTING Channel Core and Telegram adapter,
 * on a disposable loopback PostgreSQL at schema 44 (the certified 0044), with the Bot API double behind a fake `fetch` (nothing leaves the process):
 *
 *   the signed-in account's one-time code → `automations <CODE>` in the chat → the chat covers every wallet the account verifiably holds
 *   (`flofi_account_wallets`), whichever wallet the page shows → a wallet linked to the account later is covered without reconnecting → its
 *   due occurrence is one Telegram message naming its wallet and network → a wallet removed from the account stops notifying through it →
 *   one account-level unlink ends it; STOP in the chat ends it too. Without an account session the code is the wallet's own, as before.
 */
import { CERTIFIED_FORWARD_MIGRATIONS, createLogger, createPostgresWorkQueue, forwardMigrationSqlUrl, loadMigrations, migrate, type Migration } from '@defi-workflow-engine/cloud-runtime';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { botApi, textUpdate, telegramEnv, telegramRequest, TELEGRAM_OTHER_USER, TELEGRAM_USER, visibleText } from '../channels/telegram/fixtures.test-harness.ts';
import { telegramUserDigest } from '../channels/telegram/config.ts';
import { handleTelegramWebhook } from '../channels/telegram/handler.ts';
import { applyApproval, claimApproval, resumeApproval, createPgHandoffStore, fixedWindow } from '../platform/index.ts';
import { automationHarness, enabledRuntime, OWNER_A, OWNER_B, scriptedPrices, weeklyDca } from './automation.test-harness.ts';
import { readAutomationConfig, type AutomationConfig } from './config.ts';
import { dispatchAutomations } from './dispatch.ts';
import { automationLogger } from './log.ts';
import { automationRuntime, newAutomationId } from './runtime.ts';
import { createPgAutomationStore } from './pg-store.ts';
import { createAutomationService } from './service.ts';
import { accountLinksAvailable, targetsOf, telegramAwaitsConsent, telegramPortfolioAccess } from './subscriptions.ts';

const ACCOUNT = 'acct_' + '1'.repeat(32);
const silent = createLogger({ service: 'test', sink: () => undefined });
let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase({ migrated: false });
  const certificate = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
  const forward: Migration[] = await Promise.all(certificate.migrations.map(async m => ({ ...m, sql: await readFile(forwardMigrationSqlUrl(m), 'utf8') })));
  await migrate(t.db, [...(await loadMigrations()).slice(0, 28), ...forward]);
  await t.db.query(`INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING`);
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await t.db.query(`TRUNCATE automation_notifications, automation_evaluations, automation_occurrences, automation_rules, automation_link_codes, automation_notification_targets,
    automation_account_link_codes, automation_account_notification_targets, work_items, mcp_handoffs, channel_outbox, channel_events, channel_audit, channel_conversations,
    flofi_account_identities, flofi_accounts CASCADE`);
  await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1)`, [ACCOUNT]);
});
/** Links a wallet to the account, as the existing verified wallet-linking flow records it. */
const holdWallet = (address: string) => t.db.query(`INSERT INTO flofi_account_wallets (tenant_id, ecosystem, address, account_id, origin, provider, provider_name, export, label)
  VALUES ('default', 'EVM', $1, $2, 'EXTERNAL', 'io.metamask', 'MetaMask', 'NONE', 'MetaMask')`, [address, ACCOUNT]);

function deployment() {
  const f = telegramEnv({ FLOFI_AUTOMATIONS: 'enabled', FLOFI_AUTOMATION_SECRET: 'automation-secret-'.padEnd(48, 'x'),
    FLOFI_TELEGRAM_ALLOWED_USERS: [TELEGRAM_USER, TELEGRAM_OTHER_USER].map(user => telegramUserDigest(String(user))).join(',') }), api = botApi();
  const config = readAutomationConfig(f.env) as AutomationConfig;
  if (!config.enabled) throw new Error('AUTOMATION_CONFIG');
  const host = { db: t.db, tenantId: 'default' };
  const sink = { info: () => undefined, warn: () => undefined };
  let clock = new Date();
  const now = () => new Date(clock.getTime()), prices = scriptedPrices();
  const rt = () => automationRuntime(f.env, config, host, automationLogger(sink), now, { runtime: enabledRuntime, price: prices.source, channelSeams: { telegramFetch: api.fetch },
    channelLog: sink });
  const service = createAutomationService({ config, db: t.db, store: createPgAutomationStore(t.db, 'default'), handoffs: createPgHandoffStore(t.db, 'default'),
    allow: fixedWindow(t.db, 'default').allow, runtime: enabledRuntime, price: prices.source, log: automationLogger(sink), now, newId: newAutomationId, telegramAvailable: true });
  const say = (text: string, user = TELEGRAM_USER, language = 'en') => handleTelegramWebhook(telegramRequest(textUpdate(text, { user,
    from: { id: user, is_bot: false, first_name: 'Test', language_code: language } }), f.webhookSecret), { env: f.env, host, runtime: enabledRuntime,
    fetch: api.fetch, interpreter: null, logger: sink, sleep: async () => undefined });
  const dispatch = () => dispatchAutomations(rt(), createPostgresWorkQueue({ db: t.db, ownerId: 'w', tenantId: 'default' }), silent, 'w');
  return { api, service, say, dispatch, keys: config.keys, set(at: string) { clock = new Date(at); } };
}

describe('P06 account-level Telegram notifications (schema 44)', () => {
  it('requires explicit account consent, rejects stale grants and revokes on STOP', async () => {
    const d = deployment();
    await holdWallet(OWNER_A.address);
    await d.say((await d.service.telegramLinkCode(OWNER_A, ACCOUNT)).command);
    const chat = (await t.db.query<{ conversation_id: string }>('SELECT conversation_id FROM automation_account_notification_targets')).rows[0]!.conversation_id;
    const access = () => telegramPortfolioAccess(t.db, 'default', d.keys, chat, new Date());
    const view = async () => (await d.service.overview(OWNER_A, ACCOUNT)).telegram.account!.portfolio!;
    const grant = (revision: string, enabled: boolean) => d.service.telegramPortfolio(OWNER_A, ACCOUNT, revision, enabled);
    expect(await access()).toBeNull();
    // BUILD-FLOFI-PRODUCT-FIX-010 (P13): connected and not allowed is a state of its own, for this chat alone.
    const awaits = (conversation = chat, at = new Date()) => telegramAwaitsConsent(t.db, 'default', conversation, at);
    expect([await awaits(), await awaits('another-chat'), await awaits(chat, new Date('2099-01-01T00:00:00Z'))]).toEqual([true, false, false]);
    const original = await view();
    expect(original.enabled).toBe(false);
    await expect(d.service.telegramPortfolio(OWNER_A, null, original.revision, true)).rejects.toThrow('ACCOUNT_SESSION_REQUIRED');
    await grant(original.revision, true);
    expect((await access())?.wallets).toEqual([OWNER_A]); expect(await awaits()).toBe(false);
    await grant((await view()).revision, false); expect(await awaits()).toBe(true);
    await expect(grant(original.revision, true)).rejects.toThrow('AUTOMATION_INPUT_INVALID');
    expect(await access()).toBeNull();
    await grant((await view()).revision, true);
    // BUILD-BITCOIN-WALLET-005 (P07): the Bitcoin wallet the account linked is one of its wallets; the grant names a new answer when it changes and none when it is unlinked.
    const before = (await access())!; expect(before).not.toHaveProperty('bitcoin');
    await t.db.query(`INSERT INTO flofi_bitcoin_wallet_links (tenant_id, account_id, address, linked_at) VALUES ('default', $1, 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', now())`, [ACCOUNT]);
    const linked = (await access())!; expect(linked).toMatchObject({ wallets: [OWNER_A], bitcoin: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4' }); expect(linked.tag).not.toBe(before.tag);
    await grant((await view()).revision, false); expect(await access()).toBeNull(); await grant((await view()).revision, true);
    await t.db.query('DELETE FROM flofi_bitcoin_wallet_links'); expect(await access()).not.toHaveProperty('bitcoin');
    await d.say('STOP');
    expect(await access()).toBeNull(); expect(await awaits()).toBe(false);
    expect((await t.db.query('SELECT 1 FROM telegram_portfolio_grants')).rows).toEqual([]);
  });

  it('links once for the account; every held wallet is covered, a newly held one without reconnecting, and a removed one no longer notifies', async () => {
    expect(await accountLinksAvailable(t.db)).toBe(true);
    const d = deployment();
    await holdWallet(OWNER_A.address);
    const { code } = await d.service.telegramLinkCode(OWNER_A, ACCOUNT);
    expect((await t.db.query('SELECT account_id FROM automation_account_link_codes')).rows).toEqual([{ account_id: ACCOUNT }]);
    expect((await t.db.query('SELECT 1 FROM automation_link_codes')).rowCount).toBe(0);
    await d.say(`/start auto_${code}`);
    expect(d.api.texts().at(-1)).toMatch(/^This chat now receives FloFi automation notifications for every wallet of your FloFi account \(for 90 days/);
    expect((await d.service.overview(OWNER_A, ACCOUNT)).telegram).toMatchObject({ available: true, linked: { scope: 'ACCOUNT' }, account: { linked: true, holdsWallet: true } });

    // A wallet the account does not hold is not covered, and the page says why instead of offering another connection.
    expect((await d.service.overview(OWNER_B, ACCOUNT)).telegram).toMatchObject({ linked: null, account: { linked: true, holdsWallet: false } });
    // Linked to the account later: covered at once, nothing to reconnect.
    await holdWallet(OWNER_B.address);
    expect((await d.service.overview(OWNER_B, ACCOUNT)).telegram).toMatchObject({ linked: { scope: 'ACCOUNT' }, account: { linked: true, holdsWallet: true } });

    // Its automation's due occurrence reaches the chat once, naming its wallet and network, with the existing link to review in FloFi.
    d.set('2026-10-08T10:00:00Z');
    await d.service.create(OWNER_B, weeklyDca());
    d.set('2026-10-12T08:00:30Z');
    await d.dispatch();
    const occurrence = (await d.service.overview(OWNER_B, ACCOUNT)).pending[0]!;
    const sent = d.api.delivered().filter(call => visibleText(call)!.startsWith('FloFi automation'));
    expect(sent).toHaveLength(1);
    expect(visibleText(sent[0]!)).toContain('\nWallet: EVM 0xb2b2…b2b2 · Network: Base Sepolia\n');
    expect(d.api.linkOf(sent[0]!)).toBe(`http://127.0.0.1:3100/app/automations?occurrence=${occurrence.occurrenceId}`);
    await d.dispatch();
    expect(d.api.delivered().filter(call => visibleText(call)!.startsWith('FloFi automation'))).toHaveLength(1);

    // Removed from the account: that wallet stops notifying through the account's chat; the other one stays covered.
    await t.db.query(`DELETE FROM flofi_account_wallets WHERE address = $1`, [OWNER_B.address]);
    expect(await targetsOf(t.db, 'default', OWNER_B, new Date())).toEqual([]);
    expect(await targetsOf(t.db, 'default', OWNER_A, new Date())).toMatchObject([{ channel: 'TELEGRAM', scope: 'ACCOUNT' }]);

    // One account-level action ends it for every wallet.
    expect(await d.service.telegramUnlink(OWNER_A, ACCOUNT)).toEqual({ unlinked: true, linked: false });
    expect((await d.service.overview(OWNER_A, ACCOUNT)).telegram).toMatchObject({ linked: null, account: { linked: false, holdsWallet: true } });
  });

  it('covers a wallet the account signs in with but never saved, notifies a price-only alert once, and never a wallet two accounts claim', async () => {
    const OTHER = 'acct_' + '2'.repeat(32), d = deployment();
    await t.db.query(`INSERT INTO flofi_account_identities (tenant_id, kind, subject, account_id) VALUES ('default', 'EIP155', $1, $2)`, [OWNER_B.address, ACCOUNT]);
    const { code } = await d.service.telegramLinkCode(OWNER_B, ACCOUNT);
    await d.say(`/start auto_${code}`);
    expect((await d.service.overview(OWNER_B, ACCOUNT)).telegram).toMatchObject({ linked: { scope: 'ACCOUNT' }, account: { linked: true, holdsWallet: true } });
    expect(await targetsOf(t.db, 'default', OWNER_B, new Date())).toMatchObject([{ channel: 'TELEGRAM', scope: 'ACCOUNT' }]);

    // The production shape: a scheduled occurrence for a signed-in-only wallet reaches the chat exactly once.
    d.set('2026-10-08T10:00:00Z');
    await d.service.create(OWNER_B, weeklyDca());
    d.set('2026-10-12T08:00:30Z');
    await d.dispatch(); await d.dispatch();
    expect(d.api.delivered().filter(call => visibleText(call)!.startsWith('FloFi automation'))).toHaveLength(1);

    // Another account also claiming the address (either table) makes it neither account's: fail closed.
    await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1)`, [OTHER]);
    await t.db.query(`INSERT INTO flofi_account_wallets (tenant_id, ecosystem, address, account_id, origin, provider, provider_name, export, label)
      VALUES ('default', 'EVM', $1, $2, 'EXTERNAL', 'io.metamask', 'MetaMask', 'NONE', 'MetaMask')`, [OWNER_B.address, OTHER]);
    expect(await targetsOf(t.db, 'default', OWNER_B, new Date())).toEqual([]);
    expect((await d.service.overview(OWNER_B, ACCOUNT)).telegram).toMatchObject({ account: { linked: true, holdsWallet: false } });
  });

  it('STOP in the chat ends the account link; without an account session the code is the wallet\'s own, as before', async () => {
    const d = deployment();
    await holdWallet(OWNER_A.address);
    await d.say('/start');
    await d.say((await d.service.telegramLinkCode(OWNER_A, ACCOUNT)).command);
    expect(await targetsOf(t.db, 'default', OWNER_A, new Date())).toHaveLength(1);
    await d.say('stop');
    expect(await targetsOf(t.db, 'default', OWNER_A, new Date())).toEqual([]);

    const guest = await d.service.telegramLinkCode(OWNER_B);
    expect((await t.db.query('SELECT owner_account FROM automation_link_codes')).rows).toEqual([{ owner_account: OWNER_B.address }]);
    await d.say(`/start auto_${guest.code}`);
    expect(d.api.texts().at(-1)).toMatch(/^This chat now receives FloFi automation notifications/);
    expect(await targetsOf(t.db, 'default', OWNER_B, new Date())).toHaveLength(1);
    expect(guest.command).toMatch(/^automations [A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect((await d.service.overview(OWNER_B)).telegram.account).toBeNull();
  });
});

describe('BUILD-FLOFI-PRODUCT-FIX-003 (P01): Disconnect ends the link the page shows, and reconnecting after a channel-secret rotation delivers', () => {
  // Each test issues codes for the same synthetic account: start every test with a fresh code budget.
  beforeEach(async () => { await t.db.query('TRUNCATE mcp_rate_limits'); });
  const linkedRows = async () => (await t.db.query('SELECT account_id FROM automation_account_notification_targets ORDER BY account_id')).rows.map(r => r.account_id);
  const notifications = (d: ReturnType<typeof deployment>) => d.api.delivered().filter(call => visibleText(call)!.startsWith('FloFi automation'));

  it('without the account session (lapsed), Disconnect still ends the held account\'s link, reports it, and a new code links a fresh chat that receives the scheduled notification', async () => {
    const before = deployment();
    await holdWallet(OWNER_A.address);
    await before.say(`/start auto_${(await before.service.telegramLinkCode(OWNER_A, ACCOUNT)).code}`);
    expect(await linkedRows()).toEqual([ACCOUNT]);

    // FLOFI_CHANNEL_SECRET rotated (a new deployment secret): the old chat's sealed address cannot be opened here any more.
    const d = deployment();
    d.set('2026-10-08T10:00:00Z');
    await d.service.create(OWNER_A, weeklyDca());
    // The production shape: the page shows the account link to this verified wallet although the account session is gone.
    expect((await d.service.overview(OWNER_A)).telegram).toMatchObject({ linked: { scope: 'ACCOUNT' }, account: null });
    // Before the fix this returned { unlinked: false } and the page said "Telegram unlinked." with the persisted link intact.
    expect(await d.service.telegramUnlink(OWNER_A, null)).toEqual({ unlinked: true, linked: false });
    expect(await linkedRows()).toEqual([]);
    expect((await d.service.overview(OWNER_A)).telegram).toMatchObject({ linked: null });
    // A second Disconnect removes nothing and says so (never a false success).
    expect(await d.service.telegramUnlink(OWNER_A, null)).toEqual({ unlinked: false, linked: false });
    // The rule survives; the account signs in again, issues a code, and the chat's fresh message seals its address under the current secret.
    expect((await d.service.overview(OWNER_A)).rules).toHaveLength(1);
    d.set(new Date().toISOString()); // the chat answers in real time: the code is issued now
    await d.say(`/start auto_${(await d.service.telegramLinkCode(OWNER_A, ACCOUNT)).code}`);
    expect(await linkedRows()).toEqual([ACCOUNT]);
    expect((await d.service.overview(OWNER_A, ACCOUNT)).telegram).toMatchObject({ linked: { scope: 'ACCOUNT' }, account: { linked: true, holdsWallet: true } });
    d.set('2026-10-12T08:00:30Z');
    await d.dispatch(); await d.dispatch();
    expect(notifications(d)).toHaveLength(1);
    expect(notifications(before)).toHaveLength(0);
  });

  it('never ends another account\'s link: signed in as an account that does not hold the wallet, the holder\'s link stays and is reported as still linked', async () => {
    const OTHER = 'acct_' + '3'.repeat(32), d = deployment();
    await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1)`, [OTHER]);
    await holdWallet(OWNER_A.address);
    await d.say(`/start auto_${(await d.service.telegramLinkCode(OWNER_A, ACCOUNT)).code}`);
    expect(await d.service.telegramUnlink(OWNER_A, OTHER)).toEqual({ unlinked: false, linked: true });
    expect(await linkedRows()).toEqual([ACCOUNT]);
    // A wallet the account does not hold never ends that account's link either.
    expect(await d.service.telegramUnlink(OWNER_B, null)).toEqual({ unlinked: false, linked: false });
    expect(await linkedRows()).toEqual([ACCOUNT]);
    // An address two accounts claim is neither's: without a session nothing account-level is ended through it.
    await t.db.query(`INSERT INTO flofi_account_identities (tenant_id, kind, subject, account_id) VALUES ('default', 'EIP155', $1, $2)`, [OWNER_A.address, OTHER]);
    expect(await d.service.telegramUnlink(OWNER_A, null)).toEqual({ unlinked: false, linked: false });
    expect(await linkedRows()).toEqual([ACCOUNT]);
    // Signed in as the holder: exactly its own link ends.
    await t.db.query(`DELETE FROM flofi_account_identities WHERE account_id = $1`, [OTHER]);
    expect(await d.service.telegramUnlink(OWNER_A, ACCOUNT)).toEqual({ unlinked: true, linked: false });
    expect(await linkedRows()).toEqual([]);
  });
});

describe('BUILD-FLOFI-PRODUCT-FIX-004 (P01): reconnecting a chat that sent STOP, with any form of the code the person sends', () => {
  beforeEach(async () => { await t.db.query('TRUNCATE mcp_rate_limits'); });
  const linkedRows = async () => (await t.db.query('SELECT account_id FROM automation_account_notification_targets ORDER BY account_id')).rows.map(r => r.account_id);
  const status = async () => (await t.db.query(`SELECT status FROM channel_conversations`)).rows.map(r => r.status);
  const notifications = (d: ReturnType<typeof deployment>) => d.api.delivered().filter(call => visibleText(call)!.startsWith('FloFi automation'));

  it.each([
    ['the typed command', (code: string) => `automations ${code}`],
    ['the code alone', (code: string) => code],
    ['the Start payload', (code: string) => `/start auto_${code}`],
  ])('after STOP, %s links again, reactivates the chat and the scheduled notification arrives; the code works once', async (_, form) => {
    const d = deployment();
    await holdWallet(OWNER_A.address);
    await d.say('/start');
    await d.say('stop');
    expect(await status()).toEqual(['OPTED_OUT']);
    // Anything else from the opted-out chat is still ignored (nothing sent back, nothing linked).
    const before = d.api.texts().length;
    await d.say('hello');
    expect(d.api.texts()).toHaveLength(before);
    const { code, scope } = await d.service.telegramLinkCode(OWNER_A, ACCOUNT);
    expect(scope).toBe('ACCOUNT');
    await d.say(form(code));
    expect(await linkedRows()).toEqual([ACCOUNT]);
    expect(await status()).toEqual(['ACTIVE']);
    expect(d.api.texts().at(-1)).toMatch(/^This chat now receives FloFi automation notifications for every wallet of your FloFi account/);
    // One-time: the same code again links nothing new and is refused.
    await d.say(form(code));
    expect(d.api.texts().at(-1)).not.toMatch(/^This chat now receives/);
    d.set('2026-10-08T10:00:00Z');
    await d.service.create(OWNER_A, weeklyDca());
    d.set('2026-10-12T08:00:30Z');
    await d.dispatch(); await d.dispatch();
    expect(notifications(d)).toHaveLength(1);
  });

  it('an expired code is refused; without an account session the code says it links this wallet only, and the overview says the wallet has an account', async () => {
    const d = deployment();
    await holdWallet(OWNER_A.address);
    d.set('2026-10-08T10:00:00Z');
    const { code } = await d.service.telegramLinkCode(OWNER_A, ACCOUNT);
    await d.say(`automations ${code}`);
    expect(await linkedRows()).toEqual([]);
    d.set(new Date().toISOString());
    const wallet = await d.service.telegramLinkCode(OWNER_A, null);
    expect(wallet.scope).toBe('WALLET');
    expect((await d.service.overview(OWNER_A)).telegram).toMatchObject({ account: null, heldByAccount: true });
    expect((await d.service.overview(OWNER_B)).telegram).toMatchObject({ heldByAccount: false });
    expect((await d.service.overview(OWNER_A, ACCOUNT)).telegram).not.toHaveProperty('heldByAccount');
  });
});

describe('BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P11): a connection attempt always gets an answer, and never blocks the next one', () => {
  beforeEach(async () => { await t.db.query('TRUNCATE mcp_rate_limits'); await holdWallet(OWNER_A.address); });
  const linkedRows = async () => (await t.db.query('SELECT account_id FROM automation_account_notification_targets ORDER BY account_id')).rows.map(r => r.account_id);
  const chats = async () => (await t.db.query(`SELECT status, state_ciphertext IS NULL AS stateless, address_ciphertext IS NULL AS addressless, lease_token IS NULL AS free
    FROM channel_conversations`)).rows;
  const pending = async () => (await t.db.query(`SELECT 1 FROM channel_events WHERE status = 'PENDING'`)).rowCount;
  const REFUSED = /^That code is not valid/, CONNECTED = /^This chat now receives FloFi automation notifications for every wallet of your FloFi account/;
  const STOPPED = { status: 'OPTED_OUT', stateless: true, addressless: true, free: true };

  it('after STOP, a refused code is answered and leaves the chat stopped; the next valid code links at once', async () => {
    const d = deployment();
    await d.say('/start'); await d.say('stop');
    // Used up, unknown and too many: each is answered, none restarts the chat, stores anything about it or keeps its lease.
    for (const text of ['/start auto_AAAA-BBBB-CCCC', 'automations AAAA-BBBB-CCCC', 'AAAA-BBBB-CCCC']) {
      const before = d.api.texts().length;
      await d.say(text);
      expect(d.api.texts()).toHaveLength(before + 1);
      expect(d.api.texts().at(-1)).toMatch(REFUSED);
      expect(await chats()).toEqual([STOPPED]);
      expect(await pending()).toBe(0);
    }
    expect(await linkedRows()).toEqual([]);
    await d.say(`/start auto_${(await d.service.telegramLinkCode(OWNER_A, ACCOUNT)).code}`);
    expect(d.api.texts().at(-1)).toMatch(CONNECTED);
    expect(await linkedRows()).toEqual([ACCOUNT]);
    expect(await chats()).toEqual([{ status: 'ACTIVE', stateless: false, addressless: false, free: true }]);
  });

  it('after STOP, the attempt limit and a message that looks like a secret are answered too, and anything else stays unanswered', async () => {
    const d = deployment();
    await d.say('/start'); await d.say('stop');
    for (let i = 0; i < 5; i++) await d.say('AAAA-BBBB-CCCC');
    await d.say('AAAA-BBBB-CCCC');
    expect(d.api.texts().at(-1)).not.toMatch(REFUSED);
    await d.say('my seed phrase is abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
    expect(d.api.texts().at(-1)).toMatch(/seed phrase|private key/i);
    const before = d.api.texts().length;
    await d.say('hello');
    expect(d.api.texts()).toHaveLength(before);
    expect(await chats()).toEqual([STOPPED]);
    expect(await pending()).toBe(0);
  });

  it('Start pressed again with the code that connected this chat says it is connected; another chat, or a link ended since, learns nothing', async () => {
    const d = deployment(), { code } = await d.service.telegramLinkCode(OWNER_A, ACCOUNT);
    await d.say(`/start auto_${code}`);
    expect(d.api.texts().at(-1)).toMatch(CONNECTED);
    const link = async () => (await t.db.query('SELECT conversation_id, linked_at, expires_at FROM automation_account_notification_targets')).rows;
    const first = await link();
    await d.say(`/start auto_${code}`);
    expect(d.api.texts().at(-1)).toBe('This chat is already connected to FloFi notifications.');
    // Nothing was linked, moved or extended.
    expect(await link()).toEqual(first);
    await d.say(`/start auto_${code}`, TELEGRAM_OTHER_USER);
    expect(d.api.texts().at(-1)).toMatch(REFUSED);
    expect(await link()).toEqual(first);
    // Disconnected in FloFi: the old code is an old code again, and a new one connects.
    await d.service.telegramUnlink(OWNER_A, ACCOUNT);
    await d.say(`/start auto_${code}`);
    expect(d.api.texts().at(-1)).toMatch(REFUSED);
    await d.say(`/start auto_${(await d.service.telegramLinkCode(OWNER_A, ACCOUNT)).code}`);
    expect(d.api.texts().at(-1)).toMatch(CONNECTED);
  });

  it('a chat still marked stopped although its code linked it (the turn ended between the two) is resumed by the same code', async () => {
    const d = deployment();
    await d.say('/start'); await d.say('stop');
    const { code } = await d.service.telegramLinkCode(OWNER_A, ACCOUNT);
    await d.say(`/start auto_${code}`);
    await t.db.query("UPDATE channel_conversations SET status = 'OPTED_OUT', state_ciphertext = NULL, address_ciphertext = NULL");
    await d.say(`/start auto_${code}`);
    expect(d.api.texts().at(-1)).toBe('This chat is already connected to FloFi notifications.');
    expect(await linkedRows()).toEqual([ACCOUNT]);
    expect(await chats()).toEqual([{ status: 'ACTIVE', stateless: false, addressless: false, free: true }]);
  });

  it('the same holds for the code of a wallet without an account', async () => {
    const d = deployment();
    const wallet = await d.service.telegramLinkCode(OWNER_B, null);
    await d.say(wallet.code); await d.say(wallet.code);
    expect(d.api.texts().at(-1)).toBe('This chat is already connected to FloFi notifications.');
    await d.say(wallet.code, TELEGRAM_OTHER_USER);
    expect(d.api.texts().at(-1)).toMatch(REFUSED);
  });

  it('a Start link whose code did not arrive whole says how to connect; harmless whitespace is not a reason to refuse; plain /start is unchanged', async () => {
    const d = deployment();
    await d.say('/start');
    const welcome = d.api.texts().at(-1)!;
    expect(welcome).toMatch(/^Hi! I set up swaps, transfers and alerts/);
    for (const broken of ['/start auto_', '/start auto_AAAA-BBBB', '/start auto_AAAA-BBBB-CCCC extra']) { await d.say(broken); expect(d.api.texts().at(-1)).toMatch(REFUSED); }
    await d.say('/start');
    expect(d.api.texts().at(-1)).toBe(welcome);
    await d.say('stop'); await d.say('/start auto_');
    expect(d.api.texts().at(-1)).toMatch(REFUSED);
    expect(await chats()).toEqual([STOPPED]);
    await d.say(`/start   auto_ ${(await d.service.telegramLinkCode(OWNER_A, ACCOUNT)).code}  `);
    expect(d.api.texts().at(-1)).toMatch(CONNECTED);
  });

  it('connecting never changes the language of the chat: the first exchange speaks the app\'s, a later one keeps the conversation\'s', async () => {
    const d = deployment();
    await d.say(`/start auto_${(await d.service.telegramLinkCode(OWNER_A, ACCOUNT)).code}`, TELEGRAM_USER, 'pt-br');
    expect(d.api.texts().at(-1)).toMatch(/^Esta conversa agora recebe as notificações/);
    await d.say(`/start auto_${(await d.service.telegramLinkCode(OWNER_A, ACCOUNT)).code}`, TELEGRAM_USER, 'pt-br');
    expect(d.api.texts().at(-1)).toMatch(/^Esta conversa agora recebe as notificações/);
    await d.say('/help', TELEGRAM_USER, 'pt-br');
    expect(d.api.texts().at(-1)).not.toMatch(/\bYou\b/);
  });
});

describe('Account-bound mainnet watch and Relay proposals', () => {
  const solana = { namespace: 'solana' as const, address: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM' };
  const bitcoin = 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq';
  const harness = () => automationHarness(t.db, { bitcoin: true, mainnetNetworks: ['solana', 'base'] });
  const sweep = (h: ReturnType<typeof harness>) => dispatchAutomations(h.rt(), createPostgresWorkQueue({ db: t.db, ownerId: 'w', tenantId: 'default' }), silent, 'w');
  beforeEach(async () => {
    await holdWallet(OWNER_A.address);
    await t.db.query(`INSERT INTO flofi_account_wallets (tenant_id, ecosystem, address, account_id, origin, provider, provider_name, export, label)
      VALUES ('default', 'SOLANA', $1, $2, 'EXTERNAL', 'phantom', 'Phantom', 'NONE', 'Phantom')`, [solana.address, ACCOUNT]);
  });
  it.each(['BUY', 'SELL'] as const)('prepares SOL %s for the watch owner only with the verified Solana wallet of this account', async side => {
    const h = harness();
    await h.service().create(OWNER_A, { version: 1, kind: 'DAILY_WATCH', name: 'Market', schedule: { frequency: 'DAILY', weekday: null, time: '09:00',
      timezone: 'Europe/Lisbon' }, watch: { assets: ['ETH', 'SOL'] }, expiresAt: null });
    h.set('2026-10-09T08:00:30Z'); h.prices.set('ETH', '3010', h.now()); h.prices.set('SOL', '150', h.now());
    await sweep(h);
    const overview = await h.service().overview(OWNER_A, ACCOUNT), id = overview.pending[0]!.occurrenceId;
    expect(overview.capabilities.routes.find(r => r.network === 'solana' && r.asset === 'SOL')).toMatchObject({ executable: false, reason: 'AUTOMATION_WALLET_NAMESPACE_MISMATCH' });
    expect((await h.service().overview(solana, ACCOUNT)).capabilities.routes.find(r => r.network === 'solana' && r.asset === 'SOL')).toMatchObject({ executable: true });
    const request = { asset: 'SOL' as const, side, wallet: solana.address, network: 'solana', amount: '1', slippageBps: 50 };
    await expect(h.service().prepareWatchAction(OWNER_A, id, request)).rejects.toThrow('AUTOMATION_WALLET_NAMESPACE_MISMATCH');
    await expect(h.service().prepareWatchAction(OWNER_A, id, { ...request, wallet: 'unlinked' }, ACCOUNT)).rejects.toThrow('AUTOMATION_WALLET_NAMESPACE_MISMATCH');
    expect((await h.service().prepareWatchAction(OWNER_A, id, request, ACCOUNT)).command).toBeTruthy();
    expect((await t.db.query('SELECT 1 FROM mcp_handoffs')).rowCount).toBe(0);
  });
  it.each(['BUY', 'SELL'] as const)('keeps a native Bitcoin %s applied but unsettled and prevents reopening', async side => {
    const h = harness(), owner = side === 'BUY' ? OWNER_A : solana;
    const action = { kind: 'ROUTE', asset: 'BTC', side, amount: side === 'BUY' ? '20' : '0.001', network: side === 'BUY' ? 'base' : 'solana',
      quote: side === 'BUY' ? 'USDC' : 'USDT', recipient: side === 'BUY' ? bitcoin : solana.address, slippageBps: 50, ...side === 'SELL' ? { bitcoinSource: bitcoin } : {} };
    if (side === 'SELL') {
      await expect(h.service().create(owner, weeklyDca({ action }), undefined, ACCOUNT)).rejects.toThrow('BITCOIN_WALLET_PROOF_REQUIRED');
      await t.db.query("INSERT INTO flofi_bitcoin_wallet_links VALUES ('default',$1,$2,now())", [ACCOUNT, bitcoin]);
    }
    const route = (await h.service().overview(owner, ACCOUNT)).capabilities.routes.find(r => r.asset === 'BTC' && r.side === side && r.network === action.network && r.quote === action.quote);
    expect(route).toMatchObject({ executable: true });
    const rule = await h.service().create(owner, weeklyDca({ action }), undefined, ACCOUNT);
    h.set('2026-10-12T08:00:30Z'); await sweep(h); await sweep(h);
    const pending = (await h.service().overview(owner, ACCOUNT)).pending;
    expect(pending).toHaveLength(1);
    const id = pending[0]!.occurrenceId;
    if (side === 'SELL') await expect(h.service().open(owner, id)).rejects.toThrow('BITCOIN_WALLET_PROOF_REQUIRED');
    const opened = await h.service().open(owner, id, ACCOUNT), secret = new URL(opened.approvalUrl).hash.slice(1);
    const proposal = await claimApproval(h.surface(), secret, [owner], false, h.now());
    expect(proposal.view.walletNamespace).toBe(owner.namespace);
    expect(proposal.view.walletNamespaces).toEqual([owner.namespace]);
    await applyApproval(h.surface(), secret, [owner], proposal.workflow, h.now());
    await sweep(h);
    expect((await h.service().overview(owner, ACCOUNT)).pending).toHaveLength(0);
    expect((await h.service().history(owner, rule.ruleId)).occurrences[0]).toMatchObject({ state: 'APPROVAL_CREATED', approval: { status: 'APPLIED' } });
    expect((await resumeApproval(h.surface(), proposal.view.approvalId, [owner])).workflowHash).toBe(proposal.workflowHash);
    await expect(h.service().open(owner, id, ACCOUNT)).rejects.toThrow('AUTOMATION_APPROVAL_APPLIED');
  });
});
