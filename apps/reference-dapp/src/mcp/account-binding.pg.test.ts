// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-POST-LAUNCH-CLEANUP-001: the MCP account ↔ FloFi account binding on the public product (identity linking only, never access), through the
 * real OAuth consent on a disposable loopback PostgreSQL. The FloFi session of the consenting browser is a stand-in for the verified account cookie.
 * - consent with no FloFi session approves and binds nothing;
 * - a signed-in consent binds a NEW MCP account to that FloFi account; an existing unbound MCP account is never bound to whoever signs in next;
 * - a bound MCP account is never rebound to another FloFi account, and is never approved while signed out (no borrowed identity);
 * - the identity is read only while the bound session is live (revocation and expiry end it), and a session of another account never binds.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
const signed = vi.hoisted(() => ({ identity: null as { accountId: string; sessionId: string } | null }));
vi.mock('../accounts/account-host.ts', () => ({ accountHost: async () => ({}), currentAccountSession: async () => signed.identity }));
import { bindMcpAccount, boundFloFiAccount, manageableMcpAccounts, mcpAccountIdentity } from './account-binding';
import { oauthClient, oauthEnv, signIn } from './oauth/oauth-test-harness';
import { createPgOAuthStore } from './oauth/pg-store';

let t: TestDatabase;
const NOW = Date.parse('2026-12-18T12:00:00Z'), now = () => new Date(NOW);
const iso = (n: number) => new Date(n).toISOString(), hex = (n: number) => randomBytes(n).toString('hex');
const host = () => ({ db: t.db, tenantId: 'default' });
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
beforeEach(() => { signed.identity = null; });

async function person() {
  const accountId = 'acct_' + hex(16), sessionId = hex(16);
  await t.db.query(`INSERT INTO flofi_accounts (tenant_id,account_id) VALUES ('default',$1)`, [accountId]);
  await t.db.query(`INSERT INTO flofi_account_sessions (tenant_id,session_id,account_id,method,authenticated_at,expires_at)
    VALUES ('default',$1,$2,'EIP155',$3,$4)`, [sessionId, accountId, iso(NOW - 60_000), iso(NOW + 3_600_000)]);
  return { accountId, sessionId };
}
const accounts = async () => new Set((await t.db.query<{ account_id: string }>(`SELECT account_id FROM mcp_accounts WHERE tenant_id = 'default'`)).rows.map(r => r.account_id));
/** The MCP accounts a step created. */
async function created(step: () => Promise<unknown>): Promise<string[]> {
  const before = await accounts(); await step();
  return [...await accounts()].filter(account => !before.has(account));
}
const browser = () => oauthClient({ env: { FLOFI_MCP: 'enabled', ...oauthEnv() }, store: createPgOAuthStore(t.db, 'default'), now, betaHost: host() });
async function consent(client: ReturnType<typeof browser>) {
  try { await signIn(client); return 'APPROVED'; } catch (error) { return (error as Error).message; }
}

describe('MCP account binding on the public product', () => {
  it('a consent with no FloFi session approves and binds nothing', async () => {
    const [account] = await created(() => consent(browser()));
    expect(account).toMatch(/^mcpacct_/);
    expect(await boundFloFiAccount(host(), account!)).toBeNull();
    expect(await mcpAccountIdentity(host(), account!, NOW)).toBeNull();
  });

  it('binds a new MCP account to the signed-in FloFi account and reads its identity only while that session is live', async () => {
    const alice = await person();
    signed.identity = alice;
    const [account] = await created(() => consent(browser()));
    expect(await boundFloFiAccount(host(), account!)).toBe(alice.accountId);
    expect(await mcpAccountIdentity(host(), account!, NOW)).toEqual(alice);
    expect(await mcpAccountIdentity(host(), account!, NOW + 3_600_001)).toBeNull();
    await t.db.query(`UPDATE flofi_account_sessions SET revoked_at = $2 WHERE tenant_id = 'default' AND session_id = $1`, [alice.sessionId, iso(NOW)]);
    expect(await mcpAccountIdentity(host(), account!, NOW)).toBeNull();
  });

  it('is managed at /connections by its person alone: in any browser where they are signed in, and by nobody who signs in after them', async () => {
    const [alice, bob] = [await person(), await person()]; signed.identity = alice; const [first] = await created(() => consent(browser())), [second] = await created(() => consent(browser()));
    signed.identity = null; const [loose] = await created(() => consent(browser())), of = (cookie: string | null, who: { accountId: string } | null) => manageableMcpAccounts(host(), cookie, who?.accountId ?? null);
    // Her other browser, without the cookie, reaches both; the cookie's own is where a new link goes.
    expect(new Set(await of(null, alice))).toEqual(new Set([first, second])); expect((await of(first!, alice))[0]).toBe(first); expect(await of(first!, alice)).toHaveLength(2);
    // The cookie outlives her: signed out, or with Bob signed in, it opens nothing of hers.
    expect(await of(first!, null)).toEqual([]); expect(await of(first!, bob)).toEqual([]); expect(await of(null, null)).toEqual([]);
    // One made while signed out is of its browser.
    expect(await of(loose!, null)).toEqual([loose]);
    await t.db.query(`UPDATE mcp_accounts SET status = 'DISABLED' WHERE tenant_id = 'default' AND account_id = $1`, [second]); expect(await of(null, alice)).toEqual([first]);
  });

  it('never binds an existing unbound MCP account to whoever signs in next: a signed-in consent gets a fresh account', async () => {
    const client = browser();
    const [shared] = await created(() => consent(client));
    const bob = await person();
    signed.identity = bob;
    const [fresh] = await created(async () => expect(await consent(client)).toBe('APPROVED'));
    expect(fresh).toMatch(/^mcpacct_/);
    expect(fresh).not.toBe(shared);
    expect(await boundFloFiAccount(host(), shared!)).toBeNull();
    expect(await boundFloFiAccount(host(), fresh!)).toBe(bob.accountId);
    // The same browser and account consenting again reuse the bound account (no new one).
    expect(await created(async () => expect(await consent(client)).toBe('APPROVED'))).toEqual([]);
  });

  it('refuses a bound MCP account while signed out or signed in as another FloFi account, before anything is approved', async () => {
    const alice = await person(), mallory = await person(), client = browser();
    signed.identity = alice;
    const [account] = await created(() => consent(client));
    const grants = async () => Number((await t.db.query<{ n: string }>(`SELECT count(*) AS n FROM mcp_oauth_grants WHERE tenant_id = 'default' AND account_id = $1`, [account])).rows[0]!.n);
    const before = await grants();
    for (const identity of [null, mallory]) {
      signed.identity = identity;
      expect(await consent(client)).toBe('CONSENT_403');
    }
    expect(await grants()).toBe(before);
    expect(await boundFloFiAccount(host(), account!)).toBe(alice.accountId);
  });

  it('binds only the session of the same account, and never rebinds to another FloFi account', async () => {
    const alice = await person(), bob = await person(), [account] = await created(() => consent(browser()));
    expect(await bindMcpAccount(host(), account!, { accountId: alice.accountId, sessionId: bob.sessionId }, NOW)).toBe('ACCOUNT_SESSION_REQUIRED');
    expect(await bindMcpAccount(host(), account!, alice, NOW)).toBeNull();
    expect(await bindMcpAccount(host(), account!, bob, NOW)).toBe('ACCOUNT_MISMATCH');
    expect(await boundFloFiAccount(host(), account!)).toBe(alice.accountId);
  });
});
