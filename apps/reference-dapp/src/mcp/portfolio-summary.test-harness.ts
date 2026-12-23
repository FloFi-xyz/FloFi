// SPDX-License-Identifier: AGPL-3.0-only
/** One OAuth account over the real gateway for the portfolio and yield tools: its links are the array the test holds (removing one is unlinking it on FloFi). No network. */
import { randomBytes } from 'node:crypto';
import type { YieldReadPort } from '../domain/yield-market';
import type { PortfolioReadPort } from './account';
import type { McpWalletOwner } from './config';
import { session, type Session } from './gateway.test-harness';
import { credentialDigest, newCredential } from './oauth/crypto';
import { readOAuthConfig, type McpScope, type OAuthConfig } from './oauth/config';
import { oauthEnv } from './oauth/oauth-test-harness';
import type { McpState } from './oauth/state';

export function acceptPortfolio(options: { readonly wallets: readonly McpWalletOwner[]; readonly portfolio?: PortfolioReadPort; readonly yields?: YieldReadPort; readonly budgetMs?: number; readonly scopes?: readonly McpScope[];
  readonly allow?: (bucket: string) => boolean; /** When each link was made (default: under the current consent text). */ readonly linkedAt?: Date }): Session {
  const env = { FLOFI_MCP: 'enabled', ...oauthEnv(), FLOFI_MCP_PORTFOLIO_LINKS_FROM: '2026-11-24T05:00:00Z' }, config = readOAuthConfig(env) as OAuthConfig, token = newCredential('access'), id = randomBytes(13).toString('hex');
  const state = { oauth: { authenticate: async (digest: Buffer) => credentialDigest(config.keys.token, token).equals(digest) ? { accountId: 'mcpacct_' + id, grantId: 'grt_' + id, clientId: 'https://claude.ai/client', clientName: 'Claude',
    scopes: options.scopes ?? ['flofi.strategy', 'flofi.runs'], resource: config.resource, familyId: 'fam_' + id, expiresAt: new Date(Date.now() + 3_600_000) } : null, allow: async (bucket: string) => options.allow?.(bucket) ?? true },
  links: { active: async () => options.wallets.map((wallet, i) => ({ linkId: `lnk_${i}`, ...wallet, createdAt: options.linkedAt ?? new Date(), expiresAt: new Date(Date.now() + 86_400_000) })) }, handoffs: {}, workflowRuns: {} } as unknown as McpState;
  return session({ env, token, state, ...options.portfolio ? { portfolio: options.portfolio } : {}, ...options.yields ? { yields: options.yields } : {}, ...options.budgetMs === undefined ? {} : { budgetMs: options.budgetMs, marginMs: 0 } });
}
