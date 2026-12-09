// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: production's own entry points, as production runs them — `node backend/main.ts api` and `node backend/main.ts
 * worker`, plain Node with no bundler — on a disposable loopback PostgreSQL, driven by the web deployment's BFF in REMOTE mode
 * (`API_BASE_URL`; the web process needs no database and no automation variable for automations — PR #71's platform-state
 * DATABASE_URL is not used by them). The fixture price source (MOCKED, a file in this run's own TMPDIR, removed afterwards) stands in for
 * Chainlink; nothing reaches a price provider, a chat or a chain.
 *
 *   BFF → API process: create a price trigger → the worker process's own startup sweep evaluates it (armed above the threshold) →
 *   the price falls and the 15-minute cadence is compressed → a second worker sweep proposes ONCE → the owner sees it through the API
 *   and opens it on the API's shared approval model (no authority). No cron and no dispatch call anywhere.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../packages/cloud-runtime/test/pg-harness.ts';
import { ethDip, OWNER_A } from '../src/automations/automation.test-harness.ts';
import type { OverviewView, RuleView } from '../src/automations/views.ts';
import { automationAvailability, automationOperation, remoteApproval } from '../src/server/automation-operation.ts';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const TOKEN = 'production-api-token-'.padEnd(48, 'x');
// The run's configured temporary directory (CI points TMPDIR at the runner's own storage), never a hardcoded /tmp; both processes get it.
const dir = mkdtempSync(join(tmpdir(), 'flofi-automation-production-')), PRICES = join(dir, 'prices.json');
let t: TestDatabase, base = '';
const children = new Set<ChildProcess>();
const logs: Record<'api' | 'worker', string[]> = { api: [], worker: [] };

const freePort = () => new Promise<number>(resolve => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); }); });
// BUILD-FLOFI-MAINNET-PRODUCT-001: the entry points certify the engine on a test-network fixture, so these local processes opt into engineering.
const common = () => ({ PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), NODE_ENV: 'test' as const, DATABASE_URL: t.url, TENANT_ID: 'default', FLOFI_AUTOMATIONS: 'enabled',
  FLOFI_NETWORK_SCOPE: 'ENGINEERING_TESTNETS',
  FLOFI_PUBLIC_ORIGIN: 'http://127.0.0.1:3999', FLOFI_AUTOMATION_PRICE_SOURCE: 'fixture', FLOFI_AUTOMATION_PRICE_FIXTURE: PRICES });
function start(role: 'api' | 'worker', env: Record<string, string>): ChildProcess {
  const child = spawn(process.execPath, ['backend/main.ts', role], { cwd, env: { ...common(), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout!.on('data', (chunk: Buffer) => logs[role].push(...chunk.toString('utf8').split('\n').filter(Boolean)));
  children.add(child);
  return child;
}
const stop = (child: ChildProcess) => new Promise<void>(resolve => { if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; } child.once('exit', () => resolve()); child.kill('SIGTERM'); });
async function until<T>(probe: () => Promise<T | null | undefined | false>, ms = 45_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe().catch(() => null);
    if (value) return value;
    if (Date.now() > deadline) throw new Error('TIMEOUT');
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}
const web = { env: { API_BASE_URL: '', API_AUTH_TOKEN: TOKEN }, principals: async () => [OWNER_A] };
const prices = (eth: string) => writeFileSync(PRICES, JSON.stringify({ ETH: { priceUsd: eth } }));

beforeAll(async () => {
  t = await createTestDatabase();
  const port = await freePort();
  base = `http://127.0.0.1:${port}`; web.env.API_BASE_URL = base;
  start('api', { PORT: String(port), HOST: '127.0.0.1', API_AUTH_TOKEN: TOKEN, FLOFI_AUTOMATION_SECRET: 'production-automation-secret-'.padEnd(64, 's'),
    GRYLOO_PUBLIC_TESTNET: 'record' });
  await until(async () => (await fetch(`${base}/readyz`)).ok);
}, 90_000);
// Every API and worker process stops (even after a failed step) before its temporary directory is removed.
afterAll(async () => { try { await Promise.all([...children].map(stop)); await t?.drop(); } finally { rmSync(dir, { recursive: true, force: true }); } });

describe('BUILD-AUTOMATION-001 production entry points (main.ts api + main.ts worker, plain Node)', () => {
  it('BFF → Railway API → PostgreSQL, and the Railway worker’s own sweep proposes once — no cron, no dispatch', async () => {
    expect(await automationAvailability(web)).toEqual({ enabled: true, code: null });
    const rule = await automationOperation<RuleView>('create', [ethDip()], OWNER_A, web);
    if (!rule.ok) throw new Error(rule.code);
    const lastOutcome = () => t.db.query<{ last_outcome: string | null }>('SELECT last_outcome FROM automation_rules WHERE rule_id = $1', [rule.value.ruleId])
      .then(r => r.rows[0]!.last_outcome);
    const occurrences = () => t.db.query<{ trigger_key: string; state: string }>('SELECT trigger_key, state FROM automation_occurrences WHERE rule_id = $1', [rule.value.ruleId])
      .then(r => r.rows);

    // Worker #1 starts; its startup sweep discovers the due rule and evaluates it above the threshold: armed, nothing proposed.
    prices('3100');
    let worker = start('worker', { EVIDENCE_DIRECTORY: join(dir, 'evidence') });
    await until(async () => await lastOutcome() === 'ARMED');
    await stop(worker);
    expect(await occurrences()).toEqual([]);

    // The price falls; the 15-minute cadence is compressed. Worker #2's startup sweep sees the crossing: one proposal.
    prices('2900');
    await t.db.query('UPDATE automation_rules SET next_evaluation_at = now() WHERE rule_id = $1', [rule.value.ruleId]);
    worker = start('worker', { EVIDENCE_DIRECTORY: join(dir, 'evidence') });
    await until(async () => (await occurrences()).length > 0);
    await stop(worker);
    expect(await lastOutcome()).toBe('TRIGGERED');
    expect(await occurrences()).toEqual([{ trigger_key: 'price:1', state: 'PENDING_OWNER' }]);

    // The owner sees it through the API and opens it on the API's shared approval model: a link that authorizes nothing.
    const overview = await automationOperation<OverviewView>('overview', [], OWNER_A, web);
    if (!overview.ok) throw new Error(overview.code);
    expect(overview.value.pending).toHaveLength(1);
    const opened = await automationOperation<{ approvalUrl: string }>('open', [overview.value.pending[0]!.occurrenceId], OWNER_A, web);
    if (!opened.ok) throw new Error(opened.code);
    const view = await remoteApproval<{ authorized: boolean; authority: string }>('view', [decodeURIComponent(new URL(opened.value.approvalUrl).hash.slice(1))], web);
    expect(view).toMatchObject({ authorized: false, authority: 'NONE' });

    // Both processes loaded automations through the scoped rule; neither logged a load failure.
    const events = (role: 'api' | 'worker') => logs[role].map(line => { try { return (JSON.parse(line) as { event?: string }).event; } catch { return null; } });
    expect(events('api')).toContain('automation.api_enabled');
    expect(events('worker')).toContain('automation.worker_enabled');
    expect([...events('api'), ...events('worker')].filter(e => e === 'automation.api_disabled' || e === 'automation.worker_disabled')).toEqual([]);
  }, 120_000);

  // V2-QA-017: the entry points as Railway Staging runs them (Railway metadata, the explicit declaration, the `staging` branch's isolated
  // tenant and Vercel origin), and as Railway production would see that same origin: valid automations, or a start that says why not.
  it('V2-QA-017: Railway Staging API and worker start with valid automations; an invalid API configuration is reported as unavailable', async () => {
    const lines: Record<string, string[]> = {};
    const launch = (name: string, role: 'api' | 'worker', env: Record<string, string>) => {
      const child = spawn(process.execPath, ['backend/main.ts', role], { cwd, env: { PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), NODE_ENV: 'test',
        DATABASE_URL: t.url, FLOFI_AUTOMATIONS: 'enabled', FLOFI_AUTOMATION_PRICE_SOURCE: 'off', RAILWAY_PROJECT_ID: 'staging-project',
        RAILWAY_ENVIRONMENT_ID: 'staging-environment', FLOFI_PUBLIC_ORIGIN: 'https://flofi-git-staging-team.vercel.app', ...env },
        stdio: ['ignore', 'pipe', 'pipe'] });
      lines[name] = [];
      child.stdout!.on('data', (chunk: Buffer) => lines[name]!.push(...chunk.toString('utf8').split('\n').filter(Boolean)));
      children.add(child);
      return child;
    };
    const events = (name: string) => lines[name]!.flatMap(line => { try { return [JSON.parse(line) as { event?: string; error_code?: string; reason?: string; tenant_id?: string; stage?: string }]; } catch { return []; } });
    const event = (name: string, wanted: readonly string[]) => until(async () => events(name).find(e => wanted.includes(e.event ?? '')));
    const staging = { FLOFI_DEPLOYMENT_ENVIRONMENT: 'staging', TENANT_ID: 'pv-staging-e919a753' };
    const secret = { API_AUTH_TOKEN: TOKEN, FLOFI_AUTOMATION_SECRET: 'staging-automation-secret-'.padEnd(64, 's'), HOST: '127.0.0.1' };
    const port = String(await freePort()), invalidPort = String(await freePort());
    const api = launch('api', 'api', { ...staging, ...secret, PORT: port });
    const worker = launch('worker', 'worker', { ...staging, EVIDENCE_DIRECTORY: join(dir, 'staging-evidence') });
    // The same Railway API without the declaration: its routes register, its start says the configuration is not valid, and why.
    const production = launch('production', 'api', { ...secret, TENANT_ID: 'default', PORT: invalidPort });
    // A misspelled declaration, or a declared Staging without its own tenant, never starts: nothing (reconciliation, relays, the queue) can run
    // under the wrong tenant. Exit 1 with the closed code at stage `config`, before the database is opened.
    const misdeclaredApi = launch('misdeclared-api', 'api', { FLOFI_DEPLOYMENT_ENVIRONMENT: 'Staging', TENANT_ID: 'pv-staging-e919a753', ...secret,
      PORT: String(await freePort()) });
    const untenantedWorker = launch('untenanted-worker', 'worker', { FLOFI_DEPLOYMENT_ENVIRONMENT: 'staging', EVIDENCE_DIRECTORY: join(dir, 'untenanted-evidence') });
    const unauthenticatedApi = launch('unauthenticated-api', 'api', { ...staging, HOST: '127.0.0.1', PORT: String(await freePort()) });
    const exited = (child: ChildProcess) => new Promise<number | null>(resolve => { if (child.exitCode !== null) resolve(child.exitCode); else child.once('exit', code => resolve(code)); });
    try {
      expect(await event('api', ['automation.api_enabled', 'automation.api_unavailable', 'automation.api_disabled'])).toMatchObject({ event: 'automation.api_enabled' });
      expect(await event('worker', ['automation.worker_enabled', 'automation.worker_disabled'])).toMatchObject({ event: 'automation.worker_enabled' });
      expect(events('worker').find(e => e.event === 'worker.starting')).toMatchObject({ tenant_id: 'pv-staging-e919a753' });
      expect(await event('production', ['automation.api_enabled', 'automation.api_unavailable', 'automation.api_disabled']))
        .toMatchObject({ event: 'automation.api_unavailable', error_code: 'AUTOMATION_CONFIGURATION_INVALID', reason: 'FLOFI_PUBLIC_ORIGIN' });
      // Availability answers the actual configuration on both APIs (Staging: enabled; the refused one: its closed code).
      const availability = (p: string) => automationAvailability({ ...web, env: { API_BASE_URL: `http://127.0.0.1:${p}`, API_AUTH_TOKEN: TOKEN } });
      await until(async () => (await fetch(`http://127.0.0.1:${port}/readyz`)).ok);
      await until(async () => (await fetch(`http://127.0.0.1:${invalidPort}/readyz`)).ok);
      expect(await availability(port)).toEqual({ enabled: true, code: null });
      expect(await availability(invalidPort)).toEqual({ enabled: false, code: 'AUTOMATION_CONFIGURATION_INVALID' });
      expect(await event('unauthenticated-api', ['backend.failed', 'api.starting']))
        .toMatchObject({ event: 'backend.failed', stage: 'config', error_code: 'API_AUTH_TOKEN_REQUIRED' });
      expect(await Promise.all([exited(misdeclaredApi), exited(untenantedWorker), exited(unauthenticatedApi)])).toEqual([1, 1, 1]);
      expect(events('misdeclared-api').find(e => e.event === 'backend.failed')).toMatchObject({ stage: 'config', error_code: 'DEPLOYMENT_ENVIRONMENT_INVALID' });
      expect(events('untenanted-worker').find(e => e.event === 'backend.failed')).toMatchObject({ stage: 'config', error_code: 'STAGING_TENANT_REQUIRED' });
      expect([...events('misdeclared-api'), ...events('untenanted-worker'), ...events('unauthenticated-api')].filter(e => /starting$/.test(e.event ?? ''))).toEqual([]);
      // The valid Staging worker keeps running beside them.
      expect(worker.exitCode).toBeNull();
    } finally { await Promise.all([api, worker, production, misdeclaredApi, untenantedWorker, unauthenticatedApi].map(stop)); }
  }, 120_000);
});
