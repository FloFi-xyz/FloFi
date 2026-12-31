// SPDX-License-Identifier: AGPL-3.0-only
/**
 * MCP consent binds a verified FloFi account session to an MCP account (table `flight_beta_mcp_accounts`, kept with its historical rows).
 * BUILD-POST-LAUNCH-CLEANUP-001: the binding is account identity linking only. The closed-beta grant it used to recheck is retired; the live,
 * unrevoked FloFi session is still rechecked on every request, and an MCP account is never rebound to another FloFi account.
 */
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import type { BetaRequestIdentity } from '../flight/beta-context.ts';
export type McpAccountHost = { readonly db: Database; readonly tenantId: string };
const MCP_ACCOUNT = /^mcpacct_[a-z2-7]{26}$/, ACCOUNT = /^acct_[0-9a-f]{32}$/, SESSION = /^[0-9a-f]{32}$/;

async function liveSession(host: McpAccountHost, identity: BetaRequestIdentity, now: number): Promise<boolean> {
  if (!ACCOUNT.test(identity.accountId) || !SESSION.test(identity.sessionId) || !Number.isSafeInteger(now)) return false;
  return (await host.db.query(`SELECT 1 FROM flofi_account_sessions WHERE tenant_id = $1 AND account_id = $2 AND session_id = $3
    AND revoked_at IS NULL AND expires_at > $4::timestamptz`, [host.tenantId, identity.accountId, identity.sessionId, new Date(now).toISOString()])).rowCount === 1;
}

/** Called only after the actual OAuth APPROVE decision, with the product's server-verified account session. Null: bound. */
export async function bindMcpAccount(host: McpAccountHost, mcpAccountId: string, identity: BetaRequestIdentity, now: number): Promise<string | null> {
  if (!MCP_ACCOUNT.test(mcpAccountId) || !await liveSession(host, identity, now)) return 'ACCOUNT_SESSION_REQUIRED';
  const updated = await host.db.query(`INSERT INTO flight_beta_mcp_accounts (tenant_id, mcp_account_id, flofi_account_id, session_id)
    VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id,mcp_account_id) DO UPDATE SET session_id = EXCLUDED.session_id
    WHERE flight_beta_mcp_accounts.flofi_account_id = EXCLUDED.flofi_account_id RETURNING mcp_account_id`,
  [host.tenantId, mcpAccountId, identity.accountId, identity.sessionId]);
  return updated.rowCount === 1 ? null : 'ACCOUNT_MISMATCH';
}

/** The already authenticated MCP account's bound FloFi account, while the session it was bound with is live; otherwise null. */
export async function mcpAccountIdentity(host: McpAccountHost, mcpAccountId: string, now: number): Promise<BetaRequestIdentity | null> {
  if (!MCP_ACCOUNT.test(mcpAccountId) || !Number.isSafeInteger(now)) return null;
  const row = (await host.db.query<{ flofi_account_id: string; session_id: string }>(`SELECT b.flofi_account_id, b.session_id
    FROM flight_beta_mcp_accounts b JOIN flofi_account_sessions s ON s.tenant_id = b.tenant_id AND s.account_id = b.flofi_account_id
      AND s.session_id = b.session_id AND s.revoked_at IS NULL AND s.expires_at > $3::timestamptz
    WHERE b.tenant_id = $1 AND b.mcp_account_id = $2`, [host.tenantId, mcpAccountId, new Date(now).toISOString()])).rows[0];
  return row ? { accountId: row.flofi_account_id, sessionId: row.session_id } : null;
}

/** The server-verified FloFi account session of this browser, or null (none, or no request context such as a direct test call). */
export async function signedInAccount(env: Readonly<Record<string, string | undefined>>): Promise<BetaRequestIdentity | null> {
  try {
    const { accountHost, currentAccountSession } = await import('../accounts/account-host.ts');
    const session = await currentAccountSession(await accountHost(env), env);
    return session ? { accountId: session.accountId, sessionId: session.sessionId } : null;
  } catch { return null; }
}

/**
 * The MCP accounts the person in this browser may manage: the one of its consent cookie, unless that is bound to a FloFi account that is not the one signed in here (the cookie outlives a change
 * of person), and every other one bound to the FloFi account that is, which a browser without that cookie would otherwise never reach.
 */
export async function manageableMcpAccounts(host: McpAccountHost, cookieAccount: string | null, signedIn: string | null): Promise<readonly string[]> {
  const bound = cookieAccount ? await boundFloFiAccount(host, cookieAccount) : null, own = cookieAccount && (bound === null || bound === signedIn) ? [cookieAccount] : [];
  const others = signedIn && ACCOUNT.test(signedIn) ? (await host.db.query<{ mcp_account_id: string }>(`SELECT b.mcp_account_id FROM flight_beta_mcp_accounts b JOIN mcp_accounts a ON a.tenant_id = b.tenant_id
    AND a.account_id = b.mcp_account_id AND a.status = 'ACTIVE' WHERE b.tenant_id = $1 AND b.flofi_account_id = $2 ORDER BY a.created_at DESC LIMIT 20`, [host.tenantId, signedIn])).rows.map(row => row.mcp_account_id) : [];
  return [...new Set([...own, ...others])];
}

/** The FloFi account an MCP account is bound to, or null when it was never bound. */
export async function boundFloFiAccount(host: McpAccountHost, mcpAccountId: string): Promise<string | null> {
  return (await host.db.query<{ flofi_account_id: string }>(`SELECT flofi_account_id FROM flight_beta_mcp_accounts WHERE tenant_id = $1 AND mcp_account_id = $2`,
    [host.tenantId, mcpAccountId])).rows[0]?.flofi_account_id ?? null;
}
