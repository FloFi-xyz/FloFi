// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-DEVELOPER-001: MCP's part of the shared approval model (`src/platform`):
 *
 *   link scheme   the BUILD-MCP-002 `flofi_hs_` links, digested with the MCP OAuth handoff key, so existing links keep working and they
 *                 resolve MCP-account handoffs only
 *   rules         a 15-minute window, at most 5 open requests per account, 20 requests per hour, and a newer request for the same
 *                 workflow supersedes the older one
 *   /approve      the MCP handoff policy (FLOFI_MCP_HANDOFF_*), no extra claim rule (any proven wallet of the workflow's namespace), and
 *                 the browser's MCP account cookie, so the creating account's own browser shares run status by default
 *
 * MCP contributes to /approve only while its OAuth server is enabled; the page itself no longer depends on MCP.
 */
import { betaAccessMode, PROVEN_WALLETS } from '../flight/beta-access.ts';
import { currentBetaIdentity } from '../flight/beta-context.ts';
import { approvalLinkScheme, HANDOFF_RATE, HANDOFF_SECONDS, MAX_PENDING_HANDOFFS, type ApprovalContributor, type ApprovalLinkScheme, type CookieReader, type WalletRef,
  type HandoffRules } from '../platform/index.ts';
import { readHandoffPolicy } from './execution.ts';
import { readOAuthConfig, type OAuthConfig } from './oauth/config.ts';
import { TOKEN_PREFIX, unsealValue } from './oauth/crypto.ts';
import { createPgOAuthStore } from './oauth/pg-store.ts';
import { ACCOUNT_COOKIE } from './oauth/server.ts';
import type { McpOAuthStore } from './oauth/store.ts';

type Env = Readonly<Record<string, string | undefined>>;
export const MCP_HANDOFF_RULES: HandoffRules = Object.freeze({ handoffSeconds: HANDOFF_SECONDS, maxPending: MAX_PENDING_HANDOFFS, rate: HANDOFF_RATE,
  supersedeSameWorkflow: true });
export const mcpApprovalLinkScheme = (config: OAuthConfig): ApprovalLinkScheme => approvalLinkScheme(TOKEN_PREFIX.handoff, config.keys.handoff, ['MCP_ACCOUNT']);

/** The pseudonymous MCP account of this browser (the OAuth consent cookie), if it is still active here. */
async function browserAccount(config: OAuthConfig, oauth: McpOAuthStore, cookie: CookieReader): Promise<string | null> {
  const value = unsealValue<{ a: string; d: string; e: number }>('ma1', cookie(ACCOUNT_COOKIE), config.keys.account, Math.floor(Date.now() / 1000));
  if (!value || value.d !== new URL(config.origin).host || !/^mcpacct_[a-z2-7]{26}$/.test(value.a)) return null;
  return await oauth.accountActive(value.a) ? value.a : null;
}

// Re-establish claim-time ownership only for receipt consent. A current wallet association alone cannot identify a past claimant.
const MCP_RECEIPT_OWNER = `h.tenant_id = $1 AND h.handoff_id = $3 AND h.requester_kind = 'MCP_ACCOUNT'
  AND h.requester_ref = $4 AND h.status = 'APPLIED' AND EXISTS (
    SELECT 1 FROM flight_beta_mcp_accounts b
    JOIN mcp_accounts a ON a.tenant_id = b.tenant_id AND a.account_id = b.mcp_account_id AND a.status = 'ACTIVE'
    JOIN flofi_account_sessions s ON s.tenant_id = b.tenant_id AND s.account_id = b.flofi_account_id
    JOIN flight_beta_wallets w ON w.tenant_id = b.tenant_id AND w.account_id = b.flofi_account_id
    JOIN proven_wallets p ON p.namespace = w.namespace AND p.address = w.address
    WHERE b.tenant_id = h.tenant_id AND b.flofi_account_id = $2 AND b.mcp_account_id = h.requester_ref
      AND s.session_id = $5 AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
      AND w.namespace = h.claimed_namespace AND w.address = h.claimed_address AND w.linked_at <= h.claimed_at
  )`;

/** MCP's contribution to /approve, or null while MCP OAuth is not enabled on this deployment. */
export function mcpApprovalContributor(env: Env): ApprovalContributor | null {
  const config = readOAuthConfig(env);
  if (!config.enabled) return null;
  const gated = betaAccessMode(env) !== 'open';
  return (host, cookie) => {
    const oauth = createPgOAuthStore(host.db, host.tenantId);
    return { scheme: mcpApprovalLinkScheme(config), profiles: { MCP_ACCOUNT: { policy: readHandoffPolicy(env),
      ...(gated ? { receiptRecovery: {
        ownedWallets: async (wallets: readonly WalletRef[]) => {
          const identity = currentBetaIdentity();
          if (!identity || !wallets.length) return [];
          const { rows } = await host.db.query<WalletRef>(`${PROVEN_WALLETS} SELECT namespace, address FROM proven_wallets
            WHERE EXISTS (SELECT 1 FROM flofi_account_sessions WHERE tenant_id = $1 AND account_id = $2 AND session_id = $3
              AND revoked_at IS NULL AND expires_at > clock_timestamp())`, [host.tenantId, identity.accountId, identity.sessionId]);
          return wallets.filter(wallet => rows.some(owned => owned.namespace === wallet.namespace && owned.address === wallet.address));
        },
        canShare: async (approvalId: string, requester: string) => {
          const identity = currentBetaIdentity();
          return !!identity && (await host.db.query(`${PROVEN_WALLETS} SELECT 1 FROM mcp_handoffs h WHERE ${MCP_RECEIPT_OWNER}`,
            [host.tenantId, identity.accountId, approvalId, requester, identity.sessionId])).rowCount === 1;
        },
        setSharing: async (approvalId: string, requester: string, share: boolean) => {
          const identity = currentBetaIdentity();
          return !!identity && (await host.db.query(`${PROVEN_WALLETS} UPDATE mcp_handoffs h SET share_status = $6 WHERE ${MCP_RECEIPT_OWNER}`,
            [host.tenantId, identity.accountId, approvalId, requester, identity.sessionId, share])).rowCount === 1;
        },
      } } : {}),
      viewerRequester: async () => {
        const account = await browserAccount(config, oauth, cookie);
        if (!account) return null;
        if (gated) {
          // A retained OAuth cookie can outlive a change of signed-in FloFi account in this browser.
          const identity = currentBetaIdentity();
          if (!identity) return null;
          const binding = await host.db.query(`SELECT 1 FROM flight_beta_mcp_accounts
            WHERE tenant_id = $1 AND mcp_account_id = $2 AND flofi_account_id = $3`, [host.tenantId, account, identity.accountId]);
          if (binding.rowCount !== 1) return null;
        }
        return { kind: 'MCP_ACCOUNT', ref: account };
      } } } };
  };
}
