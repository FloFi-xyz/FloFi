// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 on FloFi's production topology (the web server, the Railway API and the Railway worker) over a disposable loopback PostgreSQL at schema 48: the real API HTTP
 * server and worker with their own wiring (`runtime.ts`, `operations.ts`), and the real web boundary. Only what would read a chain is doubled: the wallet's snapshot, the yield markets and the
 * module that builds a workflow. Nothing here can sign or submit.
 */
import { readFile } from 'node:fs/promises';
import { CERTIFIED_FORWARD_MIGRATIONS, createHttpServer, createLogger, createPostgresWorkQueue, createWorker, forwardMigrationSqlUrl, loadMigrations, migrate, type Migration } from '@defi-workflow-engine/cloud-runtime';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { createBackend } from '../../backend/app.ts';
import { guardianAutomation } from '../domain/guardian-view.ts';
import type { WorkflowOwner } from '../domain/saved-workflow';
import type { EngineRuntime } from '../platform/index.ts';
import { automationOperation } from '../server/automation-operation';
import { automationApiRoutes } from './api.ts';
import { OWNER_A, OWNER_B } from './automation.test-harness.ts';
import type { CommitmentReader } from './commitments.ts';
import { guardianPreset } from './guardian.ts';
import { aave, markOf } from './guardian-evaluator.test-harness.ts';
import type { OverviewView, RuleHistoryView, RuleView } from './views.ts';
import { automationWorkerParts, type AutomationWorkerParts } from './worker.ts';

const doubles = vi.hoisted(() => ({ portfolio: vi.fn(), prepare: vi.fn() }));
vi.mock('../server/portfolio-service.ts', () => ({ readPortfolioSnapshot: doubles.portfolio }));
vi.mock('../server/yield-service.ts', () => ({ yieldService: () => ({ byId: vi.fn(), markets: vi.fn(), history: vi.fn() }) }));
vi.mock('../server/guardian-prepare.ts', () => ({ prepareGuardianWorkflow: doubles.prepare, runHistory: () => ({}) }));

const ACCOUNT = `acct_${'1'.repeat(32)}`, TOKEN = 'guardian-api-token-'.padEnd(48, 'x'), API_ENV = { FLOFI_AUTOMATIONS: 'enabled', FLOFI_AUTOMATION_SECRET: 'guardian-automation-secret-'.padEnd(64, 's'), FLOFI_PUBLIC_ORIGIN: 'http://127.0.0.1:3999', GRYLOO_PUBLIC_TESTNET: 'record' };
let t: TestDatabase, server: ReturnType<typeof createHttpServer>, base = '', clock = new Date('2026-10-08T10:00:00Z');
const now = () => new Date(clock.getTime()), logs: string[] = [],
  logger = createLogger({ service: 'test', now, sink: line => { logs.push(typeof line === 'string' ? line : JSON.stringify(line)); } });
/** What the lines say, without what the logger makes up itself: its random ids and measured times can hold any digits, also the ones a line must not ("120" in a
 *  trace id). Only a value of exactly that shape is left out. The timestamps are the test's own clock, for the same reason ("…:11.215Z" holds "1.21"). */
const written = () => logs.join('\n').replace(/"(?:request_id|trace_id|span_id|parent_span_id)":"[0-9a-f-]{16,36}"|"(?:duration|db|db_slowest|rpc|rpc_wait|provider)_ms":\d+/g, '');
beforeAll(async () => {
  t = await createTestDatabase({ migrated: false });
  const certificate = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!, forward: Migration[] = await Promise.all(certificate.migrations.map(async m => ({ ...m, sql: await readFile(forwardMigrationSqlUrl(m), 'utf8') })));
  await migrate(t.db, [...(await loadMigrations()).slice(0, 28), ...forward]);
  await t.db.query(`INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING`);
  const backend = createBackend({ db: t.db, env: API_ENV, logger, tenantId: 'default', holderId: 'api-test', evidenceStore: null });
  server = createHttpServer({ routes: automationApiRoutes(API_ENV, { db: t.db, tenantId: 'default', backend, logger, now }), logger, authToken: TOKEN });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => { server?.close(); await t?.drop(); });
beforeEach(async () => {
  await t.db.query(`TRUNCATE automation_notifications, automation_evaluations, automation_occurrences, automation_rules, work_items, mcp_rate_limits, api_idempotency, flofi_accounts CASCADE`);
  await t.db.query(`INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1)`, [ACCOUNT]);
  await t.db.query(`INSERT INTO flofi_account_wallets (tenant_id, ecosystem, address, account_id, origin, provider, provider_name, export, label) VALUES ('default', 'EVM', $1, $2, 'EXTERNAL', 'io.metamask', 'MetaMask', 'NONE', 'MetaMask')`, [OWNER_A.address, ACCOUNT]);
  // Later than the last test: what one process read for an instant is kept a little while for that instant.
  clock = new Date(clock.getTime() + 3_600_000); logs.length = 0; doubles.prepare.mockReset(); owed('1.21');
});

/** The wallet holds one Aave loan on Base with this health factor, and nothing else. */
function owed(healthFactor: string) {
  const { network, protocol, positionId } = aave(), at = { wallet: 0, network, protocol, positionId };
  doubles.portfolio.mockReset().mockImplementation(async ({ wallets, parts }: { wallets: unknown; parts?: 'POSITIONS' }) => ({ ok: true, snapshot: { observedAt: now().toISOString(), wallets, mocked: false, ...parts ? { parts } : {},
    rows: [['SUPPLY', 'WETH', '3000.00'], ['DEBT', 'USDC', '-1500.00']].map(([kind, symbol, valueUsd]) => ({ ...at, kind, asset: { key: `${network}:0x${symbol === 'WETH' ? '42'.repeat(20) : '83'.repeat(20)}`, symbol, name: symbol, decimals: 6 }, valueUsd, amount: '1', apyPercent: '3.1', trusted: true })),
    risk: [{ ...at, healthFactor, ltvBps: 5_000, liquidationLtvBps: 8_000 }], coverage: { networks: [], protocols: [{ wallet: 0, network, protocol, status: 'COMPLETE', observedAt: now().toISOString() }] } } }));
}
const as = (owner: WorkflowOwner, account: string | null = ACCOUNT) => ({ principals: async () => [owner], env: { API_BASE_URL: base, API_AUTH_TOKEN: TOKEN }, transport: fetch, account: async () => account });
const op = <T>(owner: WorkflowOwner, method: Parameters<typeof automationOperation>[0], args: readonly unknown[]) => automationOperation<T>(method, args, owner, as(owner));
const value = <T>(result: { ok: true; value: T } | { ok: false; code: string }): T => { if (!result.ok) throw new Error(result.code); return result.value; };
/** One pass of the Railway worker, as `backend/main.ts worker` builds it: the sweep, then what it queued. */
async function work(minutes = 1) {
  clock = new Date(clock.getTime() + minutes * 60_000);
  const parts = automationWorkerParts({ FLOFI_AUTOMATIONS: 'enabled', FLOFI_PUBLIC_ORIGIN: 'http://127.0.0.1:3999' }, t.db, 'default', logger, { now }) as AutomationWorkerParts, queue = createPostgresWorkQueue({ db: t.db, ownerId: 'railway', tenantId: 'default' });
  const worker = createWorker({ queue: { ...queue, claim: (limit: number) => queue.claim(limit, Object.keys(parts.handlers)) }, handlers: parts.handlers, logger, workerId: 'railway', sweep: parts.sweep });
  await parts.sweep(); while (await worker.drainOnce() > 0) { /* until nothing is due */ }
}
const input = () => guardianAutomation({ name: 'My loan', timezone: 'America/Sao_Paulo', type: 'LENDING', mode: 'PREPARE', scope: { kind: 'WALLET', networks: [], protocols: [], assets: [] }, ...guardianPreset('LENDING', { aave: true }), recipe: { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '1.8' } } }, `grd_${'a'.repeat(26)}`);

describe('a Guardian in production', () => {
  it('is saved by the API under the session\'s account, checked by the worker through its own readings, and stopped by it once the wallet leaves', async () => {
    const created = value(await op<RuleView>(OWNER_A, 'create', [input()]));
    expect(created.guardian).toMatchObject({ attention: 'PREPARE', report: { targets: [{ network: 'base', truth: 'TRUE', alerted: false, readings: [{ metric: 'HEALTH_FACTOR', value: '1.21', source: 'FLOFI_PORTFOLIO' }] }] } });
    expect((await t.db.query(`SELECT definition->'guardian'->>'account' AS account FROM automation_rules`)).rows).toEqual([{ account: ACCOUNT }]);
    await work();
    const { rules: [rule], pending: [alert], capabilities } = value(await op<OverviewView>(OWNER_A, 'overview', []));
    expect([rule!.lastOutcome, alert!.guardian]).toEqual(['TRIGGERED', { prepare: 'REPAY', targets: [expect.objectContaining({ network: 'base', alerted: true })] }]);
    // What the API offers is what this deployment can read: positions and their markets here, no price source.
    expect(capabilities.guardianMetrics).toEqual(expect.arrayContaining(['HEALTH_FACTOR', 'IN_RANGE', 'BETTER_APY']));
    // Each of them asked for this wallet's positions and nothing else of it.
    expect(new Set((doubles.portfolio.mock.calls as [{ wallets: { address: string }[]; parts?: string }][]).map(([asked]) => `${asked.parts} ${asked.wallets.map(wallet => wallet.address).join()}`))).toEqual(new Set([`POSITIONS ${OWNER_A.address}`]));

    await t.db.query('DELETE FROM flofi_account_wallets');
    doubles.portfolio.mockClear();
    await work(20);
    expect(doubles.portfolio).not.toHaveBeenCalled();
    const after = value(await op<OverviewView>(OWNER_A, 'overview', []));
    expect([after.rules[0]!.state, after.rules[0]!.guardian!.attention, after.pending]).toEqual(['PAUSED', 'REVOKED', []]);
    expect(await op(OWNER_A, 'setState', [rule!.ruleId, rule!.version, 'RESUME'])).toEqual({ ok: false, code: 'GUARDIAN_WALLET_REVOKED' });
    expect(logs.filter(line => line.includes('automation.evaluated') || line.includes('automation.guardian_revoked')).length).toBeGreaterThan(1);
    expect(written()).not.toMatch(/0x[0-9a-f]{6}|acct_|grd_|1\.21|Aave|HEALTH|My loan/);
  });

  it('is prepared on the API with the API\'s own engine and records, and a refusal says what can be picked to nobody but its owner', async () => {
    const { ruleId } = value(await op<RuleView>(OWNER_A, 'create', [input()]));
    await work();
    const [alert] = value(await op<OverviewView>(OWNER_A, 'overview', [])).pending, request = { from: 'OCCURRENCE', occurrenceId: alert!.occurrenceId, target: markOf(aave()) }, prepared = { recipe: 'REPAY', network: 'base', steps: [{ EN: 'Repay 120.5 USDC', PT: 'Pagar 120,5 USDC' }] };
    doubles.prepare.mockResolvedValue({ ok: true, value: prepared });
    expect(await op(OWNER_A, 'guardianPrepare', [request])).toEqual({ ok: true, value: prepared });
    const [asked, seams] = doubles.prepare.mock.lastCall as [Record<string, unknown>, { engine: EngineRuntime; commitments: CommitmentReader }], { network, protocol, positionId } = aave();
    expect(asked).toMatchObject({ owner: OWNER_A, recipe: { kind: 'REPAY' }, target: { network, protocol, positionId, asset: null }, env: API_ENV });
    // The runs of this owner come from the API's own database, and so does what their open work still needs.
    expect(await seams.engine.runs!('base-liquidity', OWNER_A.address)).toEqual({ ok: true, value: [] });
    expect(await seams.commitments({ namespace: 'eip155', address: OWNER_A.address } as never, now())).toMatchObject({ ok: true });
    expect(value(await op<RuleHistoryView>(OWNER_A, 'history', [ruleId])).entries[0]).toMatchObject({ outcome: 'GUARDIAN_PREPARED', detail: { recipe: 'REPAY' } });

    // Two debts: the owner picks one, and what each one takes is for that owner's screen.
    const choices = [{ asset: 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', market: null, label: { EN: 'USDC', PT: 'USDC' }, detail: { EN: '120.5 USDC', PT: '120,5 USDC' } }];
    doubles.prepare.mockResolvedValue({ ok: false, code: 'GUARDIAN_PREPARE_CHOOSE_ASSET', choices }); logs.length = 0;
    const post = (owner: WorkflowOwner) => fetch(`${base}/v1/automations/guardianPrepare`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}`, 'x-flofi-workflow-owner': `${owner.namespace}:${owner.address}` }, body: JSON.stringify({ args: [request] }) }).then(response => response.json() as Promise<unknown>);
    expect(await post(OWNER_A)).toEqual({ ok: false, code: 'GUARDIAN_PREPARE_CHOOSE_ASSET', detail: { choices } });
    expect(await post(OWNER_B)).toEqual({ ok: false, code: 'AUTOMATION_OCCURRENCE_NOT_FOUND' });
    expect(logs).toHaveLength(2); expect(written()).not.toMatch(/120|USDC|0x833589/);
    doubles.prepare.mockResolvedValue({ ok: true, value: prepared });
    expect(await op(OWNER_A, 'guardianPrepare', [{ ...request, choice: { asset: choices[0]!.asset, market: null } }])).toMatchObject({ ok: true });
    expect(doubles.prepare.mock.lastCall![0]).toMatchObject({ target: { asset: choices[0]!.asset } });
  });
});
