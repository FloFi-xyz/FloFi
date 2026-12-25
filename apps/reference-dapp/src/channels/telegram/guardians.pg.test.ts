// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P12) on FloFi's production topology over a disposable loopback PostgreSQL at schema 48: the real Telegram webhook with no model configured, the real grant, the real
 * API server with its own automation wiring, and a Bot API double. Only what would read a chain is doubled. What this proves: each chat reads the Guardians of its own account and nobody else's, only
 * while its grant stands (also between an answer and its delivery), and nothing said in a chat changes a Guardian.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { CERTIFIED_FORWARD_MIGRATIONS, createHttpServer, createLogger, createPostgresWorkQueue, createWorker, forwardMigrationSqlUrl, loadMigrations, migrate, type Migration } from '@defi-workflow-engine/cloud-runtime';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../../packages/cloud-runtime/test/pg-harness.ts';
import { createBackend } from '../../../backend/app.ts';
import { automationApiRoutes } from '../../automations/api.ts';
import { OWNER_A, OWNER_B } from '../../automations/automation.test-harness.ts';
import { readAutomationConfig } from '../../automations/config.ts';
import { guardianPreset } from '../../automations/guardian.ts';
import { setTelegramConsent, telegramConsent } from '../../automations/subscriptions.ts';
import type { RuleView } from '../../automations/views.ts';
import { automationWorkerParts, type AutomationWorkerParts } from '../../automations/worker.ts';
import { readGuardianLink } from '../../domain/guardian-link.ts';
import { guardianAutomation } from '../../domain/guardian-view.ts';
import { automationOperation } from '../../server/automation-operation.ts';
import { recordingRuntime } from '../core/engine.test-harness.ts';
import { handleChannelDispatch } from '../dispatch-http.ts';
import { telegramUserDigest } from './config.ts';
import { botApi, botError, telegramEnv, telegramRequest, TELEGRAM_OTHER_USER, TELEGRAM_USER, textUpdate, visibleText, type BotScript } from './fixtures.test-harness.ts';
import { handleTelegramWebhook } from './handler.ts';

const doubles = vi.hoisted(() => ({ portfolio: vi.fn() }));
vi.mock('../../server/portfolio-service.ts', () => ({ readPortfolioSnapshot: doubles.portfolio }));
vi.mock('../../server/yield-service.ts', () => ({ yieldService: () => ({ byId: vi.fn(), markets: vi.fn(), history: vi.fn() }) }));

const ORIGIN = 'http://127.0.0.1:3100', TOKEN = 'guardian-api-token-'.padEnd(48, 'x'), DISPATCH = 'dispatch-token-'.padEnd(40, 'd'), AUTOMATIONS = { FLOFI_AUTOMATIONS: 'enabled', FLOFI_AUTOMATION_SECRET: 'guardian-automation-secret-'.padEnd(64, 's') };
const API_ENV = { ...AUTOMATIONS, FLOFI_PUBLIC_ORIGIN: ORIGIN, GRYLOO_PUBLIC_TESTNET: 'record' }, ACCOUNTS = { [TELEGRAM_USER]: { id: `acct_${'1'.repeat(32)}`, owner: OWNER_A }, [TELEGRAM_OTHER_USER]: { id: `acct_${'2'.repeat(32)}`, owner: OWNER_B } } as const;
let t: TestDatabase, server: ReturnType<typeof createHttpServer>, base = '', clock = new Date('2026-10-08T10:00:00Z');
const now = () => new Date(clock.getTime()), logger = createLogger({ service: 'test', sink: () => undefined });
beforeAll(async () => {
  t = await createTestDatabase({ migrated: false });
  const certificate = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!, forward: Migration[] = await Promise.all(certificate.migrations.map(async m => ({ ...m, sql: await readFile(forwardMigrationSqlUrl(m), 'utf8') })));
  await migrate(t.db, [...(await loadMigrations()).slice(0, 28), ...forward]);
  await t.db.query(`INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING`);
  server = createHttpServer({ routes: automationApiRoutes(API_ENV, { db: t.db, tenantId: 'default', backend: createBackend({ db: t.db, env: API_ENV, logger, tenantId: 'default', holderId: 'api-test', evidenceStore: null }), logger, now }), logger, authToken: TOKEN });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => { server?.close(); await t?.drop(); });
beforeEach(async () => {
  await t.db.query(`TRUNCATE automation_notifications, automation_evaluations, automation_occurrences, automation_rules, automation_account_notification_targets, work_items, mcp_rate_limits, api_idempotency, channel_outbox, channel_events, channel_audit, channel_conversations,
    flofi_account_identities, flofi_accounts CASCADE`);
  for (const { id, owner } of Object.values(ACCOUNTS)) {
    await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1)`, [id]);
    await t.db.query(`INSERT INTO flofi_account_identities (tenant_id, kind, subject, account_id) VALUES ('default', 'EIP155', $1, $2)`, [owner.address, id]);
  }
  clock = new Date(clock.getTime() + 3_600_000);
  // Every wallet holds one Aave loan on Base, with this health factor.
  doubles.portfolio.mockReset().mockImplementation(async ({ wallets, parts }: { wallets: unknown; parts?: 'POSITIONS' }) => { const at = { wallet: 0, network: 'base', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3' }; return { ok: true, snapshot: { observedAt: now().toISOString(), wallets, mocked: false, ...parts ? { parts } : {},
    rows: [['SUPPLIED', 'WETH', '3000.00'], ['DEBT', 'USDC', '-1500.00']].map(([kind, symbol, valueUsd]) => ({ ...at, kind, asset: { key: `base:0x${symbol === 'WETH' ? '42'.repeat(20) : '83'.repeat(20)}`, symbol, name: symbol, decimals: 6 }, valueUsd, amount: '1', apyPercent: '3.1', trusted: true })),
    risk: [{ ...at, healthFactor: '1.2137', ltvBps: 5_000, liquidationLtvBps: 8_000 }], coverage: { networks: [], protocols: [{ ...at, status: 'COMPLETE', observedAt: now().toISOString() }] } } }; });
});

const create = async (user: keyof typeof ACCOUNTS, name: string) => { const { id, owner } = ACCOUNTS[user], input = guardianAutomation({ name, timezone: 'America/Sao_Paulo', type: 'LENDING', mode: 'NOTIFY', scope: { kind: 'WALLET', networks: [], protocols: [], assets: [] }, ...guardianPreset('LENDING', { aave: true }), recipe: null }, `grd_${'a'.repeat(26)}`);
  const made = await automationOperation<RuleView>('create', [input], owner, { principals: async () => [owner], env: { API_BASE_URL: base, API_AUTH_TOKEN: TOKEN }, transport: fetch, account: async () => id }); if (!made.ok) throw new Error(made.code); return made.value; };
/** One pass of the worker, one minute later: every Guardian that is due is checked. */
async function work() {
  clock = new Date(clock.getTime() + 60_000);
  const parts = automationWorkerParts({ FLOFI_AUTOMATIONS: 'enabled', FLOFI_PUBLIC_ORIGIN: ORIGIN }, t.db, 'default', logger, { now }) as AutomationWorkerParts, queue = createPostgresWorkQueue({ db: t.db, ownerId: 'railway', tenantId: 'default' });
  const worker = createWorker({ queue: { ...queue, claim: (limit: number) => queue.claim(limit, Object.keys(parts.handlers)) }, handlers: parts.handlers, logger, workerId: 'railway', sweep: parts.sweep });
  await parts.sweep(); while (await worker.drainOnce() > 0) { /* until nothing is due */ }
}
function deployment(script?: BotScript) {
  const f = telegramEnv({ ...AUTOMATIONS, FLOFI_PUBLIC_ORIGIN: ORIGIN, API_BASE_URL: base, API_AUTH_TOKEN: TOKEN, FLOFI_CHANNEL_DISPATCH_TOKEN_SHA256: createHash('sha256').update(DISPATCH).digest('hex'), FLOFI_TELEGRAM_ALLOWED_USERS: [TELEGRAM_USER, TELEGRAM_OTHER_USER].map(user => telegramUserDigest(String(user))).join(',') });
  const api = botApi(script), logs: string[] = [], write = (event: string, fields?: unknown) => { logs.push(JSON.stringify([event, fields])); }, config = readAutomationConfig(f.env), common = { env: f.env, host: { db: t.db, tenantId: 'default' }, runtime: recordingRuntime([]), interpreter: null, now, sleep: async () => undefined, random: () => 0.5, logger: { info: write, warn: write } };
  if (!config.enabled) throw new Error(config.code);
  const chats = new Map<number, string>(), post = (text: string, user: number) => handleTelegramWebhook(telegramRequest(textUpdate(text, { user, date: Math.floor(clock.getTime() / 1000) }), f.webhookSecret), { ...common, fetch: api.fetch });
  /** The whole answer to one message, as that person's chat shows it. */
  const say = async (text: string, user: number = TELEGRAM_USER) => { const before = api.sent().length; clock = new Date(clock.getTime() + 1_000); expect((await post(text, user)).status).toBe(200); const calls = api.sent().slice(before); for (const call of calls) expect(call.params.chat_id).toBe(String(user)); return { calls, text: calls.map(call => visibleText(call)).join('\n'), link: calls.map(api.linkOf).findLast(Boolean) ?? null }; };
  /** A person's own chat, linked to their account. */
  const join = async (user: keyof typeof ACCOUNTS) => { await post('/start', user); const id = (await t.db.query<{ id: string }>('SELECT conversation_id AS id FROM channel_conversations WHERE NOT conversation_id = ANY($1::text[])', [[...chats.values()]])).rows[0]!.id; chats.set(user, id);
    await t.db.query(`INSERT INTO automation_account_notification_targets (tenant_id, account_id, channel, conversation_id, linked_at, expires_at) VALUES ('default', $1, 'TELEGRAM', $2, '2026-10-01', '2027-10-01')`, [ACCOUNTS[user].id, id]); };
  const consent = async (enabled: boolean, user: keyof typeof ACCOUNTS = TELEGRAM_USER) => setTelegramConsent(t.db, 'default', config.keys, ACCOUNTS[user].id, now(), (await telegramConsent(t.db, 'default', config.keys, ACCOUNTS[user].id, now()))!.revision, enabled);
  const sweep = async (seconds: number) => { clock = new Date(clock.getTime() + seconds * 1_000); expect((await handleChannelDispatch(new Request(`${ORIGIN}/api/channels/dispatch`, { headers: { authorization: `Bearer ${DISPATCH}` } }), { ...common, seams: { telegramFetch: api.fetch } })).status).toBe(200); };
  return { api, logs, say, join, consent, sweep };
}
const outbox = async () => (await t.db.query<{ status: string; code: string | null }>(`SELECT status, error_code AS code FROM channel_outbox ORDER BY created_at DESC, sequence DESC LIMIT 1`)).rows[0];

describe('Guardians in a Telegram chat', () => {
  it('each chat reads the ones of its own account, in its own language, and only once that account allowed it', async () => {
    const d = deployment(); await create(TELEGRAM_USER, 'Alice loan'); await d.join(TELEGRAM_USER); await d.join(TELEGRAM_OTHER_USER);
    expect((await d.say('Show my Guardians')).text).toContain('Telegram is already connected. To see your balances here, allow read-only access to your portfolio'); expect(d.api.texts().join()).not.toMatch(/Alice loan|1\.21/);
    await d.consent(true); await d.consent(true, TELEGRAM_OTHER_USER);
    expect((await d.say('Show my Guardians')).text).toBe('1. Alice loan · Monitoring\nLoan Guardian · All positions'); expect((await d.say('Which of my Guardians need attention?')).text).toBe('Your Guardians were not checked yet.');
    await work();
    expect((await d.say('Which of my Guardians need attention?')).text).toBe('1. Alice loan · Monitoring · Needs attention\nHealth factor is below 1.5.\nAave V3 · Base: Health factor 1.21');
    expect((await d.say('Mostre meus Guardians', TELEGRAM_OTHER_USER)).text).toBe('Você ainda não tem Guardians.');
    const mine = await create(TELEGRAM_OTHER_USER, 'Empréstimo do Bob');
    const theirs = await d.say('Mostre meus Guardians', TELEGRAM_OTHER_USER); expect(theirs.text).toContain('1. Empréstimo do Bob · Monitorando'); expect(theirs.text).not.toContain('Alice');
    const one = await d.say('o primeiro', TELEGRAM_OTHER_USER); expect(one.text).toContain('Condição: fator de saúde está abaixo de 1,5'); expect(one.link).toBe(`${ORIGIN}/app/agents?guardian=${mine.ruleId}`);
    expect((await d.say('e o histórico dele?', TELEGRAM_OTHER_USER)).text).toContain('(America/Sao_Paulo) · Criado');
    for (const line of d.logs) expect(line).not.toMatch(/0x[0-9a-f]{8}|acct_|1\.21|Alice|Bob/);
  });
  it('an answer that has not left yet is never sent once the grant is withdrawn, also when it is granted again', async () => {
    let failing = false; const d = deployment(call => failing && call.method === 'sendMessage' ? botError(500, 'Internal Server Error') : null); await create(TELEGRAM_USER, 'Alice loan'); await d.join(TELEGRAM_USER); await d.consent(true);
    failing = true; expect((await d.say('Show my Guardians')).calls.length).toBeGreaterThan(0); expect(await outbox()).toMatchObject({ status: 'PENDING', code: 'PROVIDER_UNAVAILABLE' });
    await d.consent(false); await d.consent(true); failing = false; const before = d.api.delivered().length; await d.sweep(10);
    expect(await outbox()).toEqual({ status: 'FAILED', code: 'PORTFOLIO_ACCESS_CHANGED' }); expect(d.api.delivered().length).toBe(before); expect(d.api.texts().join()).not.toMatch(/Alice loan|1\.21/);
    // The next question is answered under the grant there is now, and what was listed under the old one is nobody's.
    expect((await d.say('Show my Guardians')).text).toContain('Alice loan');
    await d.consent(false); await d.consent(true); expect((await d.say('the first one')).text).not.toContain('Alice loan');
  });
  it('a change said in the chat is a link and nothing else: the Guardian stays as it was', async () => {
    const d = deployment(); const { ruleId } = await create(TELEGRAM_USER, 'Alice loan'); await d.join(TELEGRAM_USER); await d.consent(true);
    const stored = async () => (await t.db.query('SELECT rule_id, version, state, definition FROM automation_rules')).rows, before = await stored();
    const links = []; for (const text of ['Pause my loan Guardian', 'Delete my loan Guardian', 'Change my liquidation alert to 1.8', 'Pause all my Guardians', 'Crie um Guardian para minhas pools']) links.push((await d.say(text)).link!);
    for (const link of links) expect(link.startsWith(`${ORIGIN}/app/agents#guardian=`), link).toBe(true);
    expect(links.map(link => readGuardianLink(new URL(link).hash))).toMatchObject([{ op: 'PAUSE', ruleId }, { op: 'DELETE', ruleId }, { op: 'EDIT', ruleId, edit: { expression: { root: { value: '1.8' } } } }, { op: 'PAUSE', ruleId }, { kind: 'DRAFT', draft: { type: 'LIQUIDITY' } }]);
    expect(await stored()).toEqual(before);
  });
});
