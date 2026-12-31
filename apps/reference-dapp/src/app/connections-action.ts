// SPDX-License-Identifier: AGPL-3.0-only
'use server';
/**
 * BUILD-MCP-002: server actions of `/connections`, where the owner of a pseudonymous FloFi account (the browser that holds the
 * OAuth consent cookie) manages what MCP clients may see: wallet links (create with a fresh wallet proof and an explicit click;
 * revoke) and approval requests (withdraw one that is still open). Nothing here signs or authorizes a transaction.
 */
import { cookies } from 'next/headers';
import { LINK_DAYS } from '../mcp/handoff/links';
import { readOAuthConfig, type OAuthConfig } from '../mcp/oauth/config';
import { unsealValue } from '../mcp/oauth/crypto';
import { ACCOUNT_COOKIE } from '../mcp/oauth/server';
import { mcpStateHost } from '../mcp/oauth/runtime';
import { stateOf, type McpState } from '../mcp/oauth/state';
import { manageableMcpAccounts, signedInAccount } from '../mcp/account-binding';
import { currentWalletPrincipals, type WalletPrincipal } from '../server/session-principal';
import { assistantProvidersOf, type AssistantProvider } from '../domain/assistant-connections';

type Result<T> = { ok: true; value: T } | { ok: false; code: string };
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const failure = (cause: unknown): { ok: false; code: string } => ({ ok: false, code: cause instanceof Error && CODE.test(cause.message) ? cause.message : 'CONNECTIONS_FAILED' });
function fail(code: string): never { throw new Error(code); }
export type ConnectionsView = {
  readonly account: string | null; readonly proven: readonly WalletPrincipal[]; readonly linkDays: number;
  /** The apps connected to this account right now. */ readonly apps: readonly { grantId: string; client: string; scopes: readonly string[]; createdAt: string; renewedAt: string }[];
  readonly links: readonly { linkId: string; namespace: string; address: string; createdAt: string; expiresAt: string }[];
  readonly approvals: readonly { approvalId: string; client: string; status: string; fundsClass: string; networkEnvironment: string; createdAt: string; statusShared: boolean }[];
};

/** `accounts`: every one this person may manage from here, the one new links go to first (`manageableMcpAccounts`). */
async function context(): Promise<{ config: OAuthConfig; state: McpState; account: string | null; accounts: readonly string[] }> {
  const config = readOAuthConfig(process.env);
  if (!config.enabled) fail('MCP_OAUTH_NOT_ENABLED');
  const host = await mcpStateHost(process.env), state = stateOf(host);
  const value = unsealValue<{ a: string; d: string; e: number }>('ma1', (await cookies()).get(ACCOUNT_COOKIE)?.value, config.keys.account, Math.floor(Date.now() / 1000));
  const candidate = value && value.d === new URL(config.origin).host && /^mcpacct_[a-z2-7]{26}$/.test(value.a) ? value.a : null;
  const accounts = await manageableMcpAccounts(host, candidate && await state.oauth.accountActive(candidate) ? candidate : null, (await signedInAccount(process.env))?.accountId ?? null);
  return { config, state, account: accounts[0] ?? null, accounts };
}
async function viewOf(state: McpState, accounts: readonly string[]): Promise<ConnectionsView> {
  const now = new Date(), proven = await currentWalletPrincipals(), account = accounts[0] ?? null, of = async <T>(read: (account: string) => Promise<readonly T[]>) => (await Promise.all(accounts.map(read))).flat();
  if (!account) return { account: null, proven, apps: [], links: [], approvals: [], linkDays: LINK_DAYS };
  const [apps, links, approvals] = await Promise.all([of(one => state.oauth.connections(one, now)), of(one => state.links.active(one, now)), of(one => state.handoffs.listForAccount(one, now, 20))]);
  return { account, proven, linkDays: LINK_DAYS, apps: apps.map(app => ({ grantId: app.grantId, client: app.clientName, scopes: app.scopes, createdAt: app.createdAt.toISOString(), renewedAt: app.renewedAt.toISOString() })), links: links.map(l => ({ linkId: l.linkId, namespace: l.namespace, address: l.address, createdAt: l.createdAt.toISOString(),
    expiresAt: l.expiresAt.toISOString() })), approvals: approvals.map(h => ({ approvalId: h.handoffId, client: h.clientName, status: h.status, fundsClass: h.fundsClass,
    networkEnvironment: h.networkEnvironment, createdAt: h.createdAt.toISOString(), statusShared: h.shareStatus })) };
}

/** Ends it in the one of these accounts that has it. */
async function inOne(accounts: readonly string[], end: (account: string) => Promise<unknown>): Promise<boolean> { for (const one of accounts) if (await end(one)) return true; return false; }

export async function connectionsView(): Promise<Result<ConnectionsView>> {
  try { const { state, accounts } = await context(); return { ok: true, value: await viewOf(state, accounts) }; } catch (cause) { return failure(cause); }
}
/** Links the wallet proven in THIS browser (server-verified session) to the account of THIS browser. The click is the consent. */
export async function linkProvenWallet(namespace: 'eip155' | 'solana'): Promise<Result<ConnectionsView>> {
  try {
    const { state, account, accounts } = await context();
    if (!account) fail('MCP_ACCOUNT_REQUIRED');
    const wallet = (await currentWalletPrincipals()).find(w => w.namespace === namespace) ?? fail('WALLET_PROOF_REQUIRED');
    const linked = await state.links.link(account, wallet, new Date());
    if (!linked.ok) fail(linked.code);
    return { ok: true, value: await viewOf(state, accounts) };
  } catch (cause) { return failure(cause); }
}
export async function revokeWalletLink(linkId: string): Promise<Result<ConnectionsView>> {
  try {
    const { state, account, accounts } = await context();
    if (!account) fail('MCP_ACCOUNT_REQUIRED');
    if (typeof linkId !== 'string' || !/^wlk_[a-z2-7]{26}$/.test(linkId) || !await inOne(accounts, one => state.links.revoke(one, linkId, new Date()))) fail('WALLET_LINK_NOT_FOUND');
    return { ok: true, value: await viewOf(state, accounts) };
  } catch (cause) { return failure(cause); }
}
/** Ends an app's connection to an account this person manages: its tokens stop at its next request. What it already asked for stays until it is withdrawn or expires. */
export async function disconnectApp(grantId: string): Promise<Result<ConnectionsView>> {
  try {
    const { state, account, accounts } = await context();
    if (!account) fail('MCP_ACCOUNT_REQUIRED');
    if (typeof grantId !== 'string' || !/^grt_[a-z2-7]{26}$/.test(grantId) || !await inOne(accounts, one => state.oauth.disconnect(one, grantId, new Date()))) fail('CONNECTION_NOT_FOUND');
    return { ok: true, value: await viewOf(state, accounts) };
  } catch (cause) { return failure(cause); }
}
export async function withdrawApproval(approvalId: string): Promise<Result<ConnectionsView>> {
  try {
    const { state, account, accounts } = await context();
    if (!account) fail('MCP_ACCOUNT_REQUIRED');
    if (typeof approvalId !== 'string' || !/^apr_[a-z2-7]{26}$/.test(approvalId) || !await inOne(accounts, one => state.handoffs.revoke(approvalId, one, new Date()))) fail('APPROVAL_NOT_FOUND');
    return { ok: true, value: await viewOf(state, accounts) };
  } catch (cause) { return failure(cause); }
}
/**
 * Post-#254 hotfix (Agents page): the MCP endpoint this deployment serves and which assistants THIS browser's FloFi connection account is
 * connected to right now (a live OAuth grant; see `connectedClients`). Read-only: it creates no account, link, grant or token.
 */
export type AssistantConnections = { readonly endpoint: string; readonly connected: readonly AssistantProvider[] };
export async function assistantConnections(): Promise<Result<AssistantConnections>> {
  try {
    const { config, state, accounts } = await context();
    const clients = (await Promise.all(accounts.map(one => state.oauth.connectedClients(one, new Date())))).flat();
    return { ok: true, value: { endpoint: config.resource, connected: assistantProvidersOf(clients) } };
  } catch (cause) { return failure(cause); }
}
