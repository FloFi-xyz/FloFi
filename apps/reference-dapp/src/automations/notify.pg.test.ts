// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: what reaches a linked chat, on a disposable loopback PostgreSQL at schema 48 with the real Channel Core store and the Bot API double (nothing leaves the
 * process).
 *
 *   settlement      the message of each execution event was queued under a key the outbox refuses, so none was ever sent and the occurrence never ended
 *   two chats       an owner whose wallet is linked to one chat and whose account is linked to another got the message in the first one only
 *   Guardians       the figures of an alert reach a chat only under its account's live consent, asked again as each message is sent by a process that holds no automation key; every other
 *                   linked chat gets the alert without them, no other account's chat gets anything, and the end of an alert is told once
 */
import { createHash } from 'node:crypto';
import { CERTIFIED_FORWARD_MIGRATIONS, createLogger, createPostgresWorkQueue, forwardMigrationSqlUrl, loadMigrations, migrate, type Database, type Migration } from '@defi-workflow-engine/cloud-runtime';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { composeStrategy } from '../engine/strategy-engine';
import { applyApproval, claimApproval } from '../platform/index.ts';
import { handleChannelDispatch } from '../channels/dispatch-http.ts';
import { telegramUserDigest } from '../channels/telegram/config.ts';
import { botApi, botError, telegramEnv, telegramRequest, TELEGRAM_OTHER_USER, TELEGRAM_USER, textUpdate, visibleText, type BotScript } from '../channels/telegram/fixtures.test-harness.ts';
import { handleTelegramWebhook } from '../channels/telegram/handler.ts';
import { automationHarness, enabledRuntime, ORIGIN, OWNER_A, OWNER_B, weeklyDca } from './automation.test-harness.ts';
import { dispatchAutomations } from './dispatch.ts';
import { OCCURRENCE_TTL } from './evaluator.ts';
import { formatWhen } from './explain.ts';
import { guardianPreset, type Guardian, type GuardianObserver, type GuardianTargetView } from './guardian.ts';
import { encodeGuardianReport } from './guardian-evaluator.ts';
import { aave, guardianOf, observed, scriptedGuardians, target } from './guardian-evaluator.test-harness.ts';
import { NO_LIMITS } from './limits.ts';
import { CLEARED_TTL_MS, notifyOccurrence } from './notify.ts';
import { channelNotifier, newAutomationId } from './runtime.ts';
import type { EvaluationCommit, NewRule, Owner } from './store.ts';
import { setTelegramConsent, telegramConsent, telegramGrantMarks } from './subscriptions.ts';

const ACCOUNT = 'acct_' + '1'.repeat(32), OTHER_ACCOUNT = 'acct_' + '2'.repeat(32), TOKEN = 'dispatch-token-of-this-test', SOLANA_OWNER: Owner = { namespace: 'solana', address: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM' };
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
  await t.db.query(`TRUNCATE automation_notifications, automation_evaluations, automation_occurrences, automation_rules, automation_notification_targets, automation_account_notification_targets,
    work_items, mcp_handoffs, mcp_rate_limits, channel_outbox, channel_events, channel_audit, channel_conversations, flofi_account_identities, flofi_accounts CASCADE`);
});

function deployment(script?: BotScript, guardians?: GuardianObserver) {
  const f = telegramEnv({ FLOFI_PUBLIC_ORIGIN: ORIGIN, FLOFI_TELEGRAM_ALLOWED_USERS: [TELEGRAM_USER, TELEGRAM_OTHER_USER].map(user => telegramUserDigest(String(user))).join(',') }), api = botApi(script);
  const host = { db: t.db, tenantId: 'default' }, logs: string[] = [], write = (event: string, fields?: object) => { logs.push(JSON.stringify({ event, ...fields })); }, sink = { info: write, warn: write };
  const h = automationHarness(t.db, { mainnetNetworks: ['solana'], logLines: logs });
  // The worker: its environment has no FLOFI_AUTOMATION_SECRET at all.
  const dispatch = (db: Database = t.db) => dispatchAutomations({ ...h.rt(db), ...guardians ? { guardians } : {}, notifier: channelNotifier(f.env, { ...host, db }, h.now, { channelSeams: { telegramFetch: api.fetch }, channelLog: sink }) },
    createPostgresWorkQueue({ db: t.db, ownerId: 'w', tenantId: 'default' }), silent, 'w');
  /** The notification items as if their wait were over: one minute later, or whatever `minutes` says. */
  const retry = async (minutes = 1.1) => { h.advance(minutes * 60_000); await t.db.query(`UPDATE work_items SET available_at = now() WHERE kind = 'automation.notify' AND state = 'READY'`); await dispatch(); };
  /** The web deployment's own scheduled delivery of what is due. It does hold the automation configuration. */
  const web = async () => { const response = await handleChannelDispatch(new Request(`${ORIGIN}/api/channels/dispatch`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` } }), { host, runtime: enabledRuntime, seams: { telegramFetch: api.fetch }, interpreter: null, visuals: null,
    logger: sink, now: h.now, env: { ...f.env, FLOFI_AUTOMATIONS: 'enabled', FLOFI_AUTOMATION_SECRET: 'automation-secret-'.padEnd(48, 'x'), FLOFI_CHANNEL_DISPATCH_TOKEN_SHA256: createHash('sha256').update(TOKEN).digest('hex') } }); expect(response.status).toBe(200); };
  /** A person's own chat with the bot, through the real webhook. */
  const chat = async (user: number) => {
    const known = (await t.db.query<{ id: string }>('SELECT conversation_id AS id FROM channel_conversations')).rows.map(r => r.id);
    await handleTelegramWebhook(telegramRequest(textUpdate('/start', { user }), f.webhookSecret), { env: f.env, host, runtime: enabledRuntime, fetch: api.fetch, interpreter: null, logger: sink, sleep: async () => undefined });
    return (await t.db.query<{ id: string }>('SELECT conversation_id AS id FROM channel_conversations WHERE NOT conversation_id = ANY($1::text[])', [known])).rows[0]!.id;
  };
  const linkWallet = (owner: Owner, conversation: string) => t.db.query(`INSERT INTO automation_notification_targets (tenant_id, owner_namespace, owner_account, channel, conversation_id, linked_at, expires_at)
    VALUES ('default', $1, $2, 'TELEGRAM', $3, '2026-10-01', '2027-10-01')`, [owner.namespace, owner.address, conversation]);
  const hold = (owner: Owner, account = ACCOUNT) => t.db.query(`INSERT INTO flofi_account_identities (tenant_id, kind, subject, account_id) VALUES ('default', $1, $2, $3)`, [owner.namespace === 'eip155' ? 'EIP155' : 'SOLANA', owner.address, account]);
  const linkAccount = async (owner: Owner, conversation: string, account = ACCOUNT) => {
    await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1)`, [account]);
    await hold(owner, account);
    await t.db.query(`INSERT INTO automation_account_notification_targets (tenant_id, account_id, channel, conversation_id, linked_at, expires_at)
      VALUES ('default', $1, 'TELEGRAM', $2, '2026-10-01', '2027-10-01')`, [account, conversation]);
  };
  /** The account's own choice on the Automations page: whether its chat may read the portfolio. */
  const consent = async (enabled: boolean, account = ACCOUNT) => { const { keys } = h.config, now = h.now(); await setTelegramConsent(t.db, 'default', keys, account, now, (await telegramConsent(t.db, 'default', keys, account, now))!.revision, enabled); };
  /** What each chat received, beginning with `text`. */
  const got = (user: number, text: string) => api.delivered().filter(call => call.params.chat_id === String(user) && visibleText(call)!.startsWith(text)).length;
  /** Every Guardian message a chat received, as the person sees it. */
  const read = (user: number) => api.delivered().filter(call => call.params.chat_id === String(user) && visibleText(call)!.includes('Guardian')).map(call => visibleText(call)!.split('\n'));
  const notifier = channelNotifier(f.env, host, h.now, { channelSeams: { telegramFetch: api.fetch }, channelLog: sink });
  return { h, notifier, api, logs, dispatch, retry, web, chat, linkWallet, linkAccount, hold, consent, got, read };
}
type Deployment = ReturnType<typeof deployment>;
const states = () => t.db.query<{ state: string; outcome: string | null }>('SELECT state, outcome FROM automation_occurrences').then(r => r.rows);

describe('execution events of an opened proposal', () => {
  /** One recorded run of the owner, as the flow writes it: its projection, and its latest snapshot as the last segment of its log. */
  async function run(id: string, status: string, seq: number, record: Record<string, unknown> = {}) {
    const name = `${id}.jsonl`, hash = 'b'.repeat(64), bytes = Buffer.from(`${JSON.stringify({ id, ...record })}\n`);
    await t.db.query(`INSERT INTO workflows (tenant_id, workflow_id) VALUES ('default', 'wf-1') ON CONFLICT DO NOTHING`);
    await t.db.query(`INSERT INTO execution_logs (tenant_id, namespace, name, kind, version, segment_count, byte_length, content_sha256) VALUES ('default', 'jupiter-swap', $1, 'RUN', 1, 1, 2, $2) ON CONFLICT DO NOTHING`, [name, hash]);
    await t.db.query(`INSERT INTO execution_log_segments (tenant_id, namespace, name, seq, bytes, segment_sha256, content_sha256) VALUES ('default', 'jupiter-swap', $1, $2, $3, $4, $4)`, [name, seq, bytes, hash]);
    await t.db.query(`INSERT INTO execution_runs (tenant_id, run_id, namespace, log_name, workflow_id, flow, status, provenance, owner_account, needs_observation, has_evidence, log_version)
      VALUES ('default', $1, 'jupiter-swap', $2, 'wf-1', 'jupiter-swap', $3, 'PUBLIC_MAINNET', $4, false, $5, 1)
      ON CONFLICT (tenant_id, run_id) DO UPDATE SET status = EXCLUDED.status, has_evidence = EXCLUDED.has_evidence`, [id, name, status, SOLANA_OWNER.address, status === 'RECONCILED']);
  }
  /** A weekly SOL purchase, due, opened, claimed and loaded by its owner: only its run settles it. */
  async function opened(d: ReturnType<typeof deployment>, runId: string) {
    const { h } = d, rule = await h.service().create(SOLANA_OWNER, weeklyDca({ name: 'Weekly SOL', action: { kind: 'ROUTE', asset: 'SOL', side: 'BUY', network: 'solana', amount: '50', slippageBps: 50 } }));
    h.set('2026-10-12T08:00:30Z');
    await d.dispatch();
    const [proposal] = (await h.service().overview(SOLANA_OWNER)).pending, { approvalUrl } = await h.service().open(SOLANA_OWNER, proposal!.occurrenceId);
    const surface = h.surface(), secret = decodeURIComponent(new URL(approvalUrl).hash.slice(1)), wallet = [{ namespace: SOLANA_OWNER.namespace, address: SOLANA_OWNER.address }];
    const exact = composeStrategy({ action: 'swap', network: 'solana', inputAsset: 'USDC', outputAsset: 'SOL', amount: '50', slippageBps: 50 });
    if (!exact.ok) throw new Error(exact.code);
    await claimApproval(surface, secret, wallet, false, h.now());
    expect((await applyApproval(surface, secret, wallet, exact.workflow, h.now())).status).toBe('APPLIED');
    await t.db.query(`UPDATE mcp_handoffs SET run_ids = ARRAY[$1::text]`, [runId]);
    return { rule, occurrenceId: proposal!.occurrenceId };
  }

  it('tells the chat about each one once, and ends the occurrence when the run is reconciled', async () => {
    const d = deployment();
    await d.linkWallet(SOLANA_OWNER, await d.chat(TELEGRAM_USER));
    const { rule, occurrenceId } = await opened(d, 'jup-1');
    expect(d.got(TELEGRAM_USER, 'FloFi automation “Weekly SOL” is due.')).toBe(1);

    await run('jup-1', 'AWAITING_SIGNATURE', 0);
    await d.dispatch(); await d.dispatch();
    expect(d.got(TELEGRAM_USER, 'Waiting for your wallet signature.')).toBe(1);
    expect(d.api.linkOf(d.api.delivered().at(-1)!)).toBe(`${ORIGIN}/app/automations?occurrence=${occurrenceId}`);
    expect(await states()).toEqual([{ state: 'APPROVAL_CREATED', outcome: null }]);

    await run('jup-1', 'RECONCILED', 1, { verdict: 'RECONCILED', evidence: { bundleHash: '0xabc', bundle: { outcome: 'RECONCILED', environment: 'MAINNET' } } });
    await d.dispatch(); await d.dispatch();
    expect(d.got(TELEGRAM_USER, 'Execution reconciled.')).toBe(1);
    expect(await states()).toEqual([{ state: 'COMPLETED', outcome: 'EXECUTION_RECONCILED' }]);
    expect((await d.h.service().history(SOLANA_OWNER, rule.ruleId)).entries.map(e => e.outcome)).toContain('EXECUTION_RECONCILED');
  });

  it('ends the occurrence when the run failed and both linked chats know, and one that is late does not hold back the other', async () => {
    // The account's chat is asked first, and Telegram does not take its message at once.
    let refusals = 1;
    const d = deployment(call => call.params.chat_id === String(TELEGRAM_OTHER_USER) && visibleText(call)!.startsWith('Execution failed.') && refusals-- > 0 ? botError(503, 'Service Unavailable') : null);
    await d.linkWallet(SOLANA_OWNER, await d.chat(TELEGRAM_USER));
    await d.linkAccount(SOLANA_OWNER, await d.chat(TELEGRAM_OTHER_USER));
    await opened(d, 'jup-2');
    await run('jup-2', 'FAILED', 0);
    await d.dispatch();
    expect([d.got(TELEGRAM_USER, 'Execution failed.'), d.got(TELEGRAM_OTHER_USER, 'Execution failed.'), await states()]).toEqual([1, 0, [{ state: 'APPROVAL_CREATED', outcome: null }]]);
    d.h.advance(61_000);
    await d.dispatch(); await d.dispatch();
    expect([d.got(TELEGRAM_USER, 'Execution failed.'), d.got(TELEGRAM_OTHER_USER, 'Execution failed.'), await states()]).toEqual([1, 1, [{ state: 'DISMISSED', outcome: 'EXECUTION_FAILED' }]]);
  });
});

it('queues a late automatic result once under a lowercase outbox key and suppresses superseded attention', async () => {
  let outage = false;
  const d = deployment(() => outage ? botError(503, 'Service Unavailable') : null), chat = await d.chat(TELEGRAM_USER);
  await d.linkWallet(OWNER_A, chat);
  await d.h.service().create(OWNER_A, weeklyDca({ name: 'Private amount 25 USDC' }));
  d.h.set('2026-10-12T08:00:30Z');
  await d.dispatch();
  const { occurrenceId } = (await d.h.service().overview(OWNER_A)).pending[0]!;
  const o = (await d.h.store.occurrenceById(occurrenceId))!;
  d.h.advance(9 * 86400_000);
  // Supply the execution state. Exercise the real linked chat, outbox and Telegram adapter.
  let state = 'UNCERTAIN';
  const db = { ...t.db, query: (sql: string, values: unknown[]) => sql.includes('FROM delegated_executions')
    ? Promise.resolve({ rows: [{ state, updated_at: d.h.now() }], rowCount: 1 }) : t.db.query(sql, values) } as Database;
  const deps = { store: { ...d.h.store, occurrenceById: async () => ({ ...o, state: 'DELEGATED' as const }) }, db,
    tenantId: 'default', origin: ORIGIN, log: d.h.log, now: d.h.now, notifier: d.notifier };
  outage = true;
  expect((await notifyOccurrence(deps, occurrenceId, 'ATTENTION')).retrying).toBe(1);
  outage = false; state = 'SETTLED';
  expect((await notifyOccurrence(deps, occurrenceId, 'ATTENTION')).attempted).toBe(0);
  expect((await notifyOccurrence(deps, occurrenceId, 'DONE')).queued).toBe(1);
  await notifyOccurrence(deps, occurrenceId, 'DONE');
  expect((await t.db.query('SELECT 1 FROM channel_outbox WHERE dedupe_key=$1', [`automation:${occurrenceId}:done`])).rowCount).toBe(1);
  expect((await t.db.query('SELECT status, body_ciphertext FROM channel_outbox WHERE dedupe_key=$1', [`automation:${occurrenceId}:attention`])).rows)
    .toEqual([{ status: 'SKIPPED', body_ciphertext: null }]);
  expect(visibleText(d.api.delivered().at(-1)!)).not.toContain('25 USDC');
});

describe('an owner with two linked chats', () => {
  it('gets one message in each, and a retry resends to neither', async () => {
    // The account's chat is asked first and Telegram does not take its message at once.
    let refusals = 1;
    const d = deployment(call => call.params.chat_id === String(TELEGRAM_OTHER_USER) && String(call.params.text).includes('Weekly ETH') && refusals-- > 0 ? botError(503, 'Service Unavailable') : null);
    const own = await d.chat(TELEGRAM_USER), shared = await d.chat(TELEGRAM_OTHER_USER);
    await d.linkWallet(OWNER_A, own);
    await d.linkAccount(OWNER_A, shared);
    await d.h.service().create(OWNER_A, weeklyDca());
    d.h.set('2026-10-12T08:00:30Z');
    await d.dispatch();
    expect([d.got(TELEGRAM_USER, 'FloFi automation'), d.got(TELEGRAM_OTHER_USER, 'FloFi automation')]).toEqual([1, 0]);
    d.h.advance(61_000);
    await t.db.query(`UPDATE work_items SET available_at = now() WHERE kind = 'automation.notify' AND state = 'READY'`);
    await d.dispatch(); await d.dispatch();
    expect([d.got(TELEGRAM_USER, 'FloFi automation'), d.got(TELEGRAM_OTHER_USER, 'FloFi automation')]).toEqual([1, 1]);
    expect((await t.db.query(`SELECT conversation_id, status FROM channel_outbox WHERE dedupe_key LIKE 'automation:%' ORDER BY conversation_id`)).rows)
      .toEqual([own, shared].sort().map(conversation_id => ({ conversation_id, status: 'SENT' })));
  });
  it('keeps to it when the second chat is linked between two attempts and is asked first from then on', async () => {
    const d = deployment(), own = await d.chat(TELEGRAM_USER), shared = await d.chat(TELEGRAM_OTHER_USER);
    await d.linkWallet(OWNER_A, own);
    await d.h.service().create(OWNER_A, weeklyDca());
    d.h.set('2026-10-12T08:00:30Z');
    await d.dispatch();
    await d.linkAccount(OWNER_A, shared);
    const { occurrenceId } = (await d.h.service().overview(OWNER_A)).pending[0]!;
    await t.db.query(`INSERT INTO work_items (tenant_id, kind, dedupe_key, run_id, payload, state, available_at) VALUES ('default', 'automation.notify', 'again', NULL, $1, 'READY', now())`, [JSON.stringify({ occurrenceId })]);
    await d.dispatch();
    expect([d.got(TELEGRAM_USER, 'FloFi automation'), d.got(TELEGRAM_OTHER_USER, 'FloFi automation')]).toEqual([1, 1]);
    expect((await t.db.query('SELECT conversation_id, dedupe_key FROM channel_outbox WHERE dedupe_key LIKE $1 ORDER BY dedupe_key', [`automation:${occurrenceId}%`])).rows)
      .toEqual([{ conversation_id: own, dedupe_key: `automation:${occurrenceId}` }, { conversation_id: shared, dedupe_key: `automation:${occurrenceId}:${shared}` }]);
  });
});

describe('a Guardian\'s alert', () => {
  const WHEN = (iso: string) => formatWhen(iso, 'America/Sao_Paulo', 'EN'), WALLET = 'Wallet: EVM 0xa1a1…a1a1', RAISED = WHEN('2026-10-08T10:00:00Z');
  const FULL = ['Loan Guardian “My Aave loan”', 'Aave V3 on Base: health factor 1.42', 'Your condition is met: health factor is below 1.5', WALLET, RAISED, 'Open FloFi to see the details.'];
  const PLAIN = ['Loan Guardian', 'Your condition is met.', WALLET, RAISED, 'Open FloFi to see the details.'];
  /** Minutes until the next check: these Guardians are not checked by the dispatch of a test. */
  const NEVER = 60 * 24 * 30;
  const definition = (over: Partial<Guardian> = {}): NewRule['definition'] => ({ schedule: null, condition: null, watch: null, limits: NO_LIMITS, guardian: guardianOf('LENDING', over) });
  const saved = (ruleId: string, owner: Owner, at: Date, over: Partial<Guardian> = {}): NewRule => ({ ruleId, owner, name: 'My Aave loan', kind: 'PRICE_TRIGGER', definition: definition(over), binding: null, timezone: 'America/Sao_Paulo', expiresAt: null, nextEvaluationAt: at, scheduleCursor: null });
  /** One Guardian of `owner` whose check raised an alert, committed by the store itself: the occurrence with its evidence, and the notification item. */
  async function raised({ h }: Deployment, owner: Owner = OWNER_A, over: Partial<Guardian> = {}) {
    const ruleId = newAutomationId('aut'), occurrenceId = newAutomationId('occ'), at = h.now(), later = (minutes: number) => new Date(at.getTime() + minutes * 60_000);
    const loan: GuardianTargetView = { ...aave('base'), state: 'OPEN', truth: 'TRUE', alerted: true, readings: [{ id: 'c1', metric: 'HEALTH_FACTOR', truth: 'TRUE', value: '1.4213', code: null, observedAt: at.toISOString(), source: 'FLOFI_PORTFOLIO' }] };
    await h.store.createRule(saved(ruleId, owner, at, over), at, 25);
    expect(await h.store.evaluate(ruleId, at, async () => ({ nextEvaluationAt: later(NEVER), lastOutcome: 'TRIGGERED', evaluations: [], occurrence: { occurrenceId, triggerKey: 'price:1', kind: 'PRICE', strategy: null, workflowHash: null, spend: null, dueAt: at, expiresAt: new Date(at.getTime() + OCCURRENCE_TTL.guardianMs),
      observation: encodeGuardianReport({ asOf: at.toISOString(), scan: 'COMPLETE', code: null, targets: [loan], untracked: 0 }) } }))).toMatchObject({ kind: 'COMMITTED' });
    return { ruleId, occurrenceId };
  }
  /** The next check finds the alert over (or its position gone), and the store ends it and queues what is to be told. */
  async function ends({ h }: Deployment, ruleId: string, how: Pick<EvaluationCommit, 'cleared' | 'ended'> = { cleared: ['price:1'] }) {
    const at = h.now(), lastObservation = encodeGuardianReport({ asOf: at.toISOString(), scan: 'COMPLETE', code: null, untracked: 0, targets: how.cleared ? [{ ...aave('base'), state: 'OPEN', truth: 'FALSE', alerted: false, readings: [] }] : [] });
    await t.db.query('UPDATE automation_rules SET next_evaluation_at = $2 WHERE rule_id = $1', [ruleId, at]);
    expect(await h.store.evaluate(ruleId, at, async () => ({ nextEvaluationAt: new Date(at.getTime() + NEVER * 60_000), lastOutcome: 'REARMED', evaluations: [], lastObservation, ...how }))).toMatchObject({ kind: 'COMMITTED' });
  }
  /** The same item once more, as a retry, another replica or a mistake would bring it. */
  const again = (occurrenceId: string, key: string) => t.db.query(`INSERT INTO work_items (tenant_id, kind, dedupe_key, run_id, payload, state, available_at) VALUES ('default', 'automation.notify', $1, NULL, $2, 'READY', now())`, [key, JSON.stringify({ occurrenceId, event: 'cleared' })]);
  const keys = () => t.db.query<{ dedupe_key: string }>(`SELECT dedupe_key FROM channel_outbox WHERE dedupe_key LIKE 'automation:%' ORDER BY dedupe_key`).then(r => r.rows.map(row => row.dedupe_key));

  it('reaches every linked chat once, with its figures only in the one whose account lets it read the portfolio', async () => {
    const d = deployment(), own = await d.chat(TELEGRAM_USER), shared = await d.chat(TELEGRAM_OTHER_USER);
    await d.linkWallet(OWNER_A, own); await d.linkAccount(OWNER_A, shared); await d.consent(true);
    const { ruleId, occurrenceId } = await raised(d);
    await d.dispatch(); await d.dispatch(); await d.web();
    expect([d.read(TELEGRAM_OTHER_USER), d.read(TELEGRAM_USER)]).toEqual([[FULL], [PLAIN]]);
    for (const call of d.api.delivered().slice(-2)) expect(d.api.linkOf(call)).toBe(`${ORIGIN}/app/agents?guardian=${ruleId}`);
    expect(await keys()).toEqual([`automation:${occurrenceId}`, `automation:${occurrenceId}:${own}`]);
    expect((await t.db.query('SELECT status, code FROM automation_notifications')).rows).toEqual([{ status: 'QUEUED', code: null }]);
    // Neither the provider nor a log learns of the other text, the mark, a figure or whose wallet it is.
    expect(JSON.stringify(d.api.calls)).not.toMatch(/granted|[0-9a-f]{64}/);
    expect(d.logs.join('\n')).not.toMatch(/1\.42|1\.5|Aave|0xa1a1|[0-9a-f]{64}/);
  });
  it('BUILD-FLOFI-STRATEGY-INTELLIGENCE-002: of a portfolio of several wallets, the figures go out only while every one of them is the account\'s', async () => {
    const PORTFOLIO = { type: 'ALLOCATION', ...guardianPreset('ALLOCATION'), schedule: { frequency: 'MONTHLY', weekday: null, time: '09:00', monthDays: [1] },
      scope: { kind: 'PORTFOLIO', target: [{ coin: 'BTC', bps: 10_000 }], only: false, wallets: [OWNER_A, OWNER_B].map(({ namespace, address }) => ({ namespace: namespace as 'eip155', address })) } } as Partial<Guardian>;
    const said = (d: Deployment) => d.read(TELEGRAM_USER).at(-1)!, plain = ['Allocation Guardian', 'Your condition is met.', 'Wallets: 2'], d = deployment();
    await d.linkAccount(OWNER_A, await d.chat(TELEGRAM_USER)); await d.consent(true);
    // The second wallet is not the account's: its share is in the figure, so none is told.
    await raised(d, OWNER_A, PORTFOLIO); await d.dispatch(); expect(said(d).slice(0, 3)).toEqual(plain);
    await d.hold(OWNER_B); await raised(d, OWNER_A, PORTFOLIO); await d.dispatch(); expect(said(d)[0]).toBe('Allocation Guardian “My Aave loan”'); expect(said(d)).toContain('Wallets: 2');
    // It left after the check that found it.
    await raised(d, OWNER_A, PORTFOLIO); await t.db.query('DELETE FROM flofi_account_identities WHERE subject = $1', [OWNER_B.address]); await d.dispatch(); expect(said(d).slice(0, 3)).toEqual(plain);
  });
  it('without the consent, where it was never installed or cannot be read, and for a wallet of no account, the alert goes out without a figure', async () => {
    const d = deployment();
    await d.linkAccount(OWNER_A, await d.chat(TELEGRAM_USER));
    await raised(d); await d.dispatch();
    expect(d.read(TELEGRAM_USER)).toEqual([PLAIN]);
    await d.consent(true);
    await t.db.query('ALTER TABLE telegram_portfolio_grants RENAME TO telegram_portfolio_grants_later');
    try { await raised(d); await d.dispatch(); } finally { await t.db.query('ALTER TABLE telegram_portfolio_grants_later RENAME TO telegram_portfolio_grants'); }
    const failing = { ...t.db, query: (text: string, values?: readonly unknown[]) => text.includes('telegram_portfolio_grants') ? Promise.reject(new Error('DATABASE_QUERY_DEADLINE')) : t.db.query(text, values) } as Database;
    await raised(d); await d.dispatch(failing);
    expect(d.read(TELEGRAM_USER)).toEqual([PLAIN, PLAIN, PLAIN]);
    await d.linkWallet(OWNER_B, await d.chat(TELEGRAM_OTHER_USER));
    await raised(d, OWNER_B); await d.dispatch();
    expect(d.read(TELEGRAM_OTHER_USER)).toEqual([PLAIN.map(line => line.replace('0xa1a1…a1a1', '0xb2b2…b2b2'))]);
    expect(d.read(TELEGRAM_USER)).toHaveLength(3);
  });
  it('a consent withdrawn while the message waits takes the figures with it, and the alert still arrives, once', async () => {
    let down = true;
    const d = deployment(call => down && visibleText(call)!.includes('Guardian') ? botError(503, 'Service Unavailable') : null);
    await d.linkAccount(OWNER_A, await d.chat(TELEGRAM_USER)); await d.consent(true);
    await raised(d); await d.dispatch();
    // It was on its way with the figures; Telegram did not take it.
    expect([visibleText(d.api.sent().at(-1)!)!.split('\n'), d.read(TELEGRAM_USER)]).toEqual([FULL, []]);
    await d.consent(false);
    down = false;
    await d.retry(); await d.retry();
    expect(d.read(TELEGRAM_USER)).toEqual([PLAIN]);
    await d.consent(true); await raised(d); await d.dispatch();
    expect(d.read(TELEGRAM_USER).at(-1)!.slice(0, 3)).toEqual(FULL.slice(0, 3));
    // Withdrawn and given again meanwhile, it is another consent than the one the message was written under.
    down = true; await raised(d); await d.dispatch();
    await d.consent(false); await d.consent(true);
    down = false; await d.retry();
    expect(d.read(TELEGRAM_USER).at(-1)!.slice(0, 2)).toEqual(PLAIN.slice(0, 2));
    expect(d.read(TELEGRAM_USER)).toHaveLength(3);
  });
  it('the web deployment finishes what the worker began, under the same consent', async () => {
    let down = true;
    const d = deployment(call => down && visibleText(call)!.includes('Guardian') ? botError(503, 'Service Unavailable') : null);
    await d.linkAccount(OWNER_A, await d.chat(TELEGRAM_USER)); await d.consent(true);
    await raised(d); await d.dispatch();
    down = false; d.h.advance(60_000);
    await d.web(); await d.retry();
    expect(d.read(TELEGRAM_USER)).toEqual([FULL]);
  });
  it('a wallet that left the account, or that two accounts claim, gives no chat its figures and queues nothing new', async () => {
    let down = true;
    const d = deployment(call => down && visibleText(call)!.includes('Guardian') ? botError(503, 'Service Unavailable') : null), chat = await d.chat(TELEGRAM_USER), marks = (owner?: Owner) => telegramGrantMarks(t.db, 'default', chat, d.h.now(), owner);
    await d.linkAccount(OWNER_A, chat); await d.hold(OWNER_B); await d.consent(true);
    expect([(await marks()).length, (await marks(OWNER_A)).length, (await marks(SOLANA_OWNER)).length]).toEqual([2, 1, 0]);
    await raised(d); await d.dispatch();
    await t.db.query('DELETE FROM flofi_account_identities WHERE subject = $1', [OWNER_A.address]);
    down = false;
    // The worker has nobody to tell any more; what was already queued for the chat goes out as any queued message does, without the figures.
    await d.retry(); expect(d.read(TELEGRAM_USER)).toEqual([]);
    await d.web(); expect(d.read(TELEGRAM_USER)).toEqual([PLAIN]);
    await raised(d); await d.dispatch(); expect(d.read(TELEGRAM_USER)).toHaveLength(1);
    await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1)`, [OTHER_ACCOUNT]);
    await t.db.query(`INSERT INTO flofi_account_wallets (tenant_id, ecosystem, address, account_id, origin, provider, provider_name, export, label) VALUES ('default', 'EVM', $1, $2, 'EXTERNAL', 'io.metamask', 'MetaMask', 'NONE', 'MetaMask')`, [OWNER_B.address, OTHER_ACCOUNT]);
    expect(await marks()).toEqual([]);
  });
  it('another account\'s chat never gets it, whatever that account allowed', async () => {
    const d = deployment(), mine = await d.chat(TELEGRAM_USER), theirs = await d.chat(TELEGRAM_OTHER_USER);
    await d.linkAccount(OWNER_A, mine); await d.linkAccount(OWNER_B, theirs, OTHER_ACCOUNT); await d.consent(true, OTHER_ACCOUNT);
    await raised(d); await d.dispatch();
    expect([d.read(TELEGRAM_USER), d.read(TELEGRAM_OTHER_USER)]).toEqual([[PLAIN], []]);
    // Linked to this wallet as well, that chat is told; what its own account allowed is about its own wallets.
    await d.linkWallet(OWNER_A, theirs);
    await raised(d); await raised(d, OWNER_B); await d.dispatch();
    expect(d.read(TELEGRAM_OTHER_USER).sort()).toEqual([PLAIN, FULL.map(line => line.replace('0xa1a1…a1a1', '0xb2b2…b2b2'))].sort());
    expect(await telegramGrantMarks(t.db, 'default', theirs, d.h.now(), OWNER_A)).toEqual([]);
  });
  it('PREPARE opens the alert itself, where its workflow is prepared', async () => {
    const d = deployment();
    await d.linkAccount(OWNER_A, await d.chat(TELEGRAM_USER)); await d.consent(true);
    const { occurrenceId } = await raised(d, OWNER_A, { mode: 'PREPARE', recipe: { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '1.8' } } });
    await d.dispatch();
    expect(d.read(TELEGRAM_USER)).toEqual([[...FULL.slice(0, -1), 'You can prepare a workflow to repay part of the debt.']]);
    expect([d.api.linkOf(d.api.delivered().at(-1)!), JSON.stringify(d.api.delivered().at(-1)!.params.reply_markup)]).toEqual([`${ORIGIN}/app/automations?occurrence=${occurrenceId}`, expect.stringContaining('"Prepare in FloFi"')]);
  });
  it('its end is told once in each chat, and the alert keeps its own record', async () => {
    const d = deployment(), own = await d.chat(TELEGRAM_USER), shared = await d.chat(TELEGRAM_OTHER_USER);
    await d.linkWallet(OWNER_A, own); await d.linkAccount(OWNER_A, shared); await d.consent(true);
    const { ruleId, occurrenceId } = await raised(d);
    await d.dispatch();
    // An alert that is still open is not over, whatever the item says.
    await again(occurrenceId, 'early'); await d.dispatch();
    expect([d.read(TELEGRAM_USER).length, d.read(TELEGRAM_OTHER_USER).length]).toEqual([1, 1]);
    d.h.advance(45 * 60_000);
    const record = () => t.db.query('SELECT status, code, updated_at FROM automation_notifications').then(r => r.rows), before = await record();
    await ends(d, ruleId); await d.dispatch();
    await again(occurrenceId, 'again'); await d.dispatch(); await d.web();
    const over = WHEN('2026-10-08T10:45:00Z');
    expect(d.read(TELEGRAM_OTHER_USER)).toEqual([FULL, ['Loan Guardian “My Aave loan”', 'The alert is over: Aave V3 on Base', 'Your condition is no longer met: health factor is below 1.5', WALLET, over]]);
    expect(d.read(TELEGRAM_USER)).toEqual([PLAIN, ['Loan Guardian', 'The alert is over. Your condition is no longer met.', WALLET, over]]);
    expect(d.api.linkOf(d.api.delivered().at(-1)!)).toBe(`${ORIGIN}/app/agents?guardian=${ruleId}`);
    expect(await keys()).toEqual([`automation:${occurrenceId}`, `automation:${occurrenceId}:${own}`, `automation:${occurrenceId}:cleared`, `automation:${occurrenceId}:cleared:${own}`]);
    expect(await record()).toEqual(before);
  });
  it('from the check that finds it to the one that finds it over, the worker says each thing once, with the figures that check read', async () => {
    const wallet = scriptedGuardians(), d = deployment(undefined, wallet.observer), finds = async (healthFactor: string, checks = 1) => {
      wallet.see(observed(target(aave('base'), { c1: healthFactor }), target(aave('ethereum'), { c1: '3' })));
      for (let i = 0; i < checks; i++) { d.h.advance(15 * 60_000); await d.dispatch(); }
    };
    await d.linkAccount(OWNER_A, await d.chat(TELEGRAM_USER)); await d.consent(true);
    await d.h.store.createRule(saved(newAutomationId('aut'), OWNER_A, d.h.now(), { account: ACCOUNT }), d.h.now(), 25);
    await finds('1.91', 2); expect(d.read(TELEGRAM_USER)).toEqual([]);
    await finds('1.4213', 4); expect(d.read(TELEGRAM_USER).map(lines => lines.slice(0, 3))).toEqual([FULL.slice(0, 3)]);
    await finds('1.7', 3); expect(d.read(TELEGRAM_USER).slice(1).map(lines => lines.slice(0, 3))).toEqual([['Loan Guardian “My Aave loan”', 'The alert is over: Aave V3 on Base', 'Your condition is no longer met: health factor is below 1.5']]);
    // Another crossing is another alert.
    await finds('1.2'); expect(d.read(TELEGRAM_USER).map(lines => lines[1])).toEqual(['Aave V3 on Base: health factor 1.42', 'The alert is over: Aave V3 on Base', 'Aave V3 on Base: health factor 1.2']);
  });
  describe('that three loans shared, of which one was liquidated and is gone', () => {
    const loan = (network: string, healthFactor: string | null) => target(aave(network), { c1: healthFactor }, healthFactor === null ? 'LIQUIDATED' : 'OPEN'), over = (lines: readonly string[][]) => lines.map(line => line[1]!).filter(line => line.startsWith('The alert is over'));
    /** Told together; one is liquidated; one recovers and the liquidated one leaves the wallet; then the last one recovers and the alert is over. */
    async function shared() {
      const wallet = scriptedGuardians(), d = deployment(undefined, wallet.observer), check = async (...found: ReturnType<typeof loan>[]) => { wallet.see(observed(...found)); d.h.advance(15 * 60_000); await d.dispatch(); };
      return { d, check, run: async () => {
        await d.h.store.createRule(saved(newAutomationId('aut'), OWNER_A, d.h.now()), d.h.now(), 25);
        await check(loan('base', '1.2'), loan('ethereum', '1.3'), loan('arbitrum-one', '1.4')); await check(loan('base', '1.2'), loan('ethereum', null), loan('arbitrum-one', '1.4'));
        await check(loan('base', '1.2'), loan('arbitrum-one', '2')); await check(loan('base', '2'), loan('arbitrum-one', '2'));
      } };
    }
    it('ends with the names of the two that recovered', async () => {
      const { d, run } = await shared();
      await d.linkAccount(OWNER_A, await d.chat(TELEGRAM_USER)); await d.consent(true);
      await run();
      expect(over(d.read(TELEGRAM_USER))).toEqual(['The alert is over: Aave V3 on Base, Aave V3 on Arbitrum One']);
    });
    it('and with what the check that ended it found, when a later one came before the message', async () => {
      const { d, check, run } = await shared();
      await run();
      // Another loan under the id of the liquidated one, before anybody could be told.
      await check(loan('base', '2'), loan('ethereum', '3'), loan('arbitrum-one', '2'));
      await d.linkAccount(OWNER_A, await d.chat(TELEGRAM_USER)); await d.consent(true);
      await again((await t.db.query<{ occurrence_id: string }>(`SELECT occurrence_id FROM automation_occurrences WHERE trigger_key = 'price:1'`)).rows[0]!.occurrence_id, 'late'); await d.dispatch();
      expect(over(d.read(TELEGRAM_USER))).toEqual(['The alert is over: Aave V3 on Base']);
    });
  });
  it('an alert that ended for another reason, too long ago, or of a Guardian edited since has no end to tell', async () => {
    const d = deployment();
    await d.linkAccount(OWNER_A, await d.chat(TELEGRAM_USER));
    const gone = await raised(d), late = await raised(d), edited = await raised(d);
    await d.dispatch();
    expect(d.read(TELEGRAM_USER)).toHaveLength(3);
    await ends(d, late.ruleId);
    d.h.advance(CLEARED_TTL_MS + 1);
    await ends(d, gone.ruleId, { ended: { keys: ['price:1'], outcome: 'GUARDIAN_POSITION_CLOSED' } }); await again(gone.occurrenceId, 'gone'); await ends(d, edited.ruleId);
    await t.db.query(`INSERT INTO automation_evaluations (tenant_id, rule_id, at, outcome, detail) VALUES ('default', $1, $2, 'AUTOMATION_EDITED', '{"changed": true}')`, [edited.ruleId, d.h.now()]);
    await d.dispatch();
    expect([d.read(TELEGRAM_USER).length, (await t.db.query(`SELECT 1 FROM work_items WHERE kind = 'automation.notify' AND state IN ('READY', 'LEASED')`)).rowCount]).toEqual([3, 0]);
  });
});
