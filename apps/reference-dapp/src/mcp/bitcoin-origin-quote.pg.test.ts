// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P03): the subject of an MCP Bitcoin-origin quote, end to end through the real OAuth consent and gateway on a disposable
 * loopback PostgreSQL at schema 41 (durable UniSat links), in Flight beta mode. The gateway reads the UniSat address linked by the FloFi account this OAuth
 * account is bound to (verified per request) and nothing else: another account's link is never used, an account without a link gets the honest refusal,
 * and the preview is the runtime's read-only one (a stub here that records its arguments): no run, handoff or log row is written. No network.
 */
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CERTIFIED_FORWARD_MIGRATIONS, forwardMigrationSqlUrl, loadMigrations, migrate } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
const auth = vi.hoisted(() => ({ identity: null as { accountId: string; sessionId: string } | null }));
vi.mock('../server/flight-access.ts', () => ({ requireFlightAccess: async () => {
  if (!auth.identity) throw new Error('BETA_SIGN_IN_REQUIRED'); return auth.identity;
} }));
import { createBetaAccessStore } from '../flight/beta-access';
import { currentBetaIdentity } from '../flight/beta-context';
import { FLIGHT_DEFAULT_CALENDAR } from '../flight/campaign';
import { session } from './gateway.test-harness';
import { oauthClient, oauthEnv, signIn } from './oauth/oauth-test-harness';
import { createPgOAuthStore } from './oauth/pg-store';
import { stateOf } from './oauth/state';
import type { McpRuntime } from './runtime';

let t: TestDatabase;
const NOW = FLIGHT_DEFAULT_CALENDAR.boardingOpensAt + 3600_000, now = () => new Date(NOW);
const iso = (n: number) => new Date(n).toISOString(), hex = (n: number) => randomBytes(n).toString('hex');
const env = () => ({ FLOFI_MCP: 'enabled', ...oauthEnv({ FLOFI_BETA_ACCESS: 'beta' }) });
const host = () => ({ db: t.db, tenantId: 'default' });
const A_BTC = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', B_BTC = 'bc1q8h8s4zd9y0lkrx334aqnj4ykqs220ss735a3gh', RECIPIENT = '0x' + '5a'.repeat(20);
const STRATEGY = { action: 'bridge', sourceNetwork: 'Bitcoin', destinationNetwork: 'base', asset: 'BTC', outputAsset: 'USDC', amount: '0.001', recipient: RECIPIENT };
beforeAll(async () => {
  // Schema 41 (the opt-in durable Bitcoin wallet links), as an activated deployment runs it.
  t = await createTestDatabase({ migrated: false });
  const certificate = CERTIFIED_FORWARD_MIGRATIONS.find(item => item.base.version === 28)!;
  const chain = [...await loadMigrations(), ...await Promise.all(certificate.migrations.map(async identity =>
    ({ ...identity, sql: await readFile(forwardMigrationSqlUrl(identity), 'utf8') })))];
  await migrate(t.db, chain.slice(0, 41));
});
afterAll(async () => { await t?.drop(); });
beforeEach(() => { auth.identity = null; });
/** A Flight-authorized FloFi account with a live session and an EVM wallet; optionally its durable UniSat link. */
async function person(bitcoin: string | null) {
  const accountId = 'acct_' + hex(16), sessionId = hex(16), wallet = '0x' + hex(20), entryId = 'fle_' + hex(16);
  await t.db.query(`INSERT INTO flofi_accounts (tenant_id,account_id) VALUES ('default',$1)`, [accountId]);
  await t.db.query(`INSERT INTO flofi_account_sessions (tenant_id,session_id,account_id,method,authenticated_at,expires_at)
    VALUES ('default',$1,$2,'EIP155',$3,$4)`, [sessionId, accountId, iso(NOW - 60_000), iso(NOW + 86400_000)]);
  await t.db.query(`INSERT INTO flofi_account_wallets (tenant_id,account_id,ecosystem,address,origin,provider,provider_name,export,label)
    VALUES ('default',$1,'EVM',$2,'EXTERNAL','fixture','Fixture','NONE','Fixture')`, [accountId, wallet]);
  await t.db.query(`INSERT INTO flight_list_entries (tenant_id,entry_id,email,language,flight,notice,joined_at)
    VALUES ('default',$1,$2,'EN','FIRST','2026-11-09',$3)`, [entryId, hex(8) + '@example.test', iso(NOW - 86400_000)]);
  await t.db.query(`INSERT INTO flight_access_claims (tenant_id,entry_id,account_id) VALUES ('default',$1,$2)`, [entryId, accountId]);
  expect(await createBetaAccessStore(host()).grant(accountId, NOW)).toEqual({ ok: true, accountId });
  if (bitcoin) await t.db.query(`INSERT INTO flofi_bitcoin_wallet_links (tenant_id,account_id,address,linked_at) VALUES ('default',$1,$2,$3)`, [accountId, bitcoin, iso(NOW - 30_000)]);
  return { accountId, sessionId };
}
type Seen = { flow: string; args: readonly unknown[]; identity: unknown };
function runtime(seen: Seen[]): McpRuntime {
  const never = async (): Promise<never> => { throw new Error('EXECUTION_PATH'); };
  return { kind: 'embedded', mode: async () => 'harness', info: async flow => ({ executionEnabled: true, ...flow === 'bitcoin-transfer' ? { bitcoinOriginBridge: true } : {} }),
    preview: async (flow, args) => { seen.push({ flow, args, identity: currentBetaIdentity() }); return { ok: false, code: 'FIXTURE_PREVIEW_REFUSED' }; },
    run: never, journal: never, evidence: never, record: never };
}
async function consumer(identity: { accountId: string; sessionId: string }, seen: Seen[], scope?: string) {
  auth.identity = identity;
  const tokens = await signIn(oauthClient({ env: env(), store: createPgOAuthStore(t.db, 'default'), now, betaHost: host() }), scope ? { scope } : {});
  const client = session({ env: env(), token: tokens.access_token, state: stateOf(host()), betaHost: host(), now, runtime: runtime(seen) });
  return async () => {
    const composed = await client.callTool('compose_strategy', { strategy: STRATEGY, expectedStepCount: 1 });
    expect(composed.output.ok, composed.text).toBe(true);
    return client.callTool('simulate_strategy', { strategy: composed.output.strategy, workflowHash: composed.output.workflowHash, expectedStepCount: 1 });
  };
}
const count = async (sql: string) => Number((await t.db.query<{ n: string }>(sql)).rows[0]!.n);

describe('BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION MCP Bitcoin-origin quote subject (schema 41, Flight beta)', () => {
  it('quotes for the bound account\'s own linked UniSat address only; another account\'s link is never used; nothing is written', async () => {
    const alice = await person(A_BTC), bob = await person(B_BTC), seen: Seen[] = [];
    const before = { logs: await count('SELECT count(*) AS n FROM execution_logs'), handoffs: await count('SELECT count(*) AS n FROM mcp_handoffs') };
    const result = await (await consumer(alice, seen))();
    // The runtime's answer (a refusal from this stub) is the tool's: the quote reached the preview with Alice's account and Alice's linked address.
    expect(result.output).toMatchObject({ ok: false, code: 'FIXTURE_PREVIEW_REFUSED' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ flow: 'bitcoin-transfer', args: [alice.accountId, { owner: A_BTC, destinationChain: 'eip155:8453', amount: { kind: 'SATS', sats: '100000' },
      recipient: RECIPIENT }], identity: { accountId: alice.accountId, sessionId: alice.sessionId } });
    expect(JSON.stringify(seen)).not.toContain(B_BTC);
    expect(JSON.stringify(seen)).not.toContain(bob.accountId);
    // Bob's own connection quotes for Bob's link.
    const bobSeen: Seen[] = [];
    await (await consumer(bob, bobSeen))();
    expect(bobSeen[0]).toMatchObject({ args: [bob.accountId, { owner: B_BTC }] });
    expect({ logs: await count('SELECT count(*) AS n FROM execution_logs'), handoffs: await count('SELECT count(*) AS n FROM mcp_handoffs') }).toEqual(before);
  });

  it('an account without a linked UniSat wallet (or that unlinked it) keeps the honest refusal and nothing is quoted', async () => {
    const carol = await person(null), seen: Seen[] = [];
    const refused = await (await consumer(carol, seen))();
    expect(refused.output).toMatchObject({ ok: false, code: 'SIMULATION_REQUIRES_OWNER_BROWSER', simulatedIn: 'OWNER_BITCOIN_WALLET_IN_FLOFI', previewable: false });
    expect(JSON.stringify(refused.output)).toMatch(/Connect UniSat/);
    const dave = await person('bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq');
    const call = await consumer(dave, seen);
    await t.db.query('DELETE FROM flofi_bitcoin_wallet_links WHERE account_id=$1', [dave.accountId]);
    expect((await call()).output).toMatchObject({ ok: false, code: 'SIMULATION_REQUIRES_OWNER_BROWSER' });
    expect(seen).toEqual([]);
  });
});
