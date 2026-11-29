// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-CHANNELS-001: the account-scoped MCP tools over the real gateway (no PostgreSQL, no network, no model):
 * get_account, get_portfolio and list_executions read ONLY the wallets the OAuth account linked on FloFi (never an address from the request,
 * never another account's); a failed read is INCOMPLETE, never empty or zero; list_approvals / cancel_approval act only on this account's own
 * approval requests, cancel only before the proposal is in the owner's signing flow, and never report a request as cancelled that is not.
 */
import { describe, expect, it, vi } from 'vitest';
import type { WalletPortfolio } from '../domain/wallet-portfolio';
import type { PositionScan } from '../domain/defi-positions';
import type { HandoffRecord, HandoffStatus } from '../platform/handoff-store';
import type { McpWalletOwner } from './config';
import { positionsView, type PortfolioReadPort } from './account';
import type { LendingPositionView } from '../domain/solana-lending-positions';
import { session } from './gateway.test-harness';
import { credentialDigest, newCredential } from './oauth/crypto';
import { readOAuthConfig, type McpScope, type OAuthConfig } from './oauth/config';
import { oauthEnv } from './oauth/oauth-test-harness';
import type { McpState } from './oauth/state';
import type { McpRuntime } from './runtime';
import { listOwnerRuns } from '../server/cloud-api-client';
import { WALLET_PRINCIPAL_HEADER } from '../server/run-ownership';
import { WORKFLOW_OWNER_HEADER } from '../domain/saved-workflow';

const A = '0x' + 'a'.repeat(40), B = '0x' + 'b'.repeat(40), S = 'So11111111111111111111111111111111111111112';
// Links made at or after this instant were made under the Connections text that discloses balance and position reads.
const env = { FLOFI_MCP: 'enabled', ...oauthEnv(), FLOFI_MCP_PORTFOLIO_LINKS_FROM: '2026-11-24T05:00:00Z' };
const config = readOAuthConfig(env) as OAuthConfig;
const accounts = { X: 'mcpacct_' + 'x'.repeat(26), Y: 'mcpacct_' + 'y'.repeat(26), Z: 'mcpacct_' + 'z'.repeat(26), W: 'mcpacct_' + 'w'.repeat(26) };
const tokens = { X: newCredential('access'), Y: newCredential('access'), Z: newCredential('access'), W: newCredential('access') };
const links: Record<string, McpWalletOwner[]> = { [accounts.X]: [{ namespace: 'eip155', address: A }, { namespace: 'solana', address: S }],
  [accounts.Y]: [{ namespace: 'eip155', address: B }], [accounts.Z]: [],
  // An account with more linked wallets than one call reads.
  [accounts.W]: [1, 2, 3, 4, 5].map(i => ({ namespace: 'eip155' as const, address: '0x' + String(i).repeat(40) }))};
const apr = (c: string) => 'apr_' + c.repeat(26);

/** An in-memory handoff store with the requester scoping the PostgreSQL store enforces (another requester's id is not found). */
function handoffs(records: HandoffRecord[]) {
  const scoped = (id: string, requester: { kind: string; ref: string }) => records.find(h => h.handoffId === id && h.requesterKind === requester.kind && h.requesterRef === requester.ref) ?? null;
  return {
    records,
    forRequester: vi.fn(async (id: string, requester: { kind: string; ref: string }) => scoped(id, requester)),
    listForRequester: vi.fn(async (requester: { kind: string; ref: string }, _now: Date, limit: number) =>
      records.filter(h => h.requesterKind === requester.kind && h.requesterRef === requester.ref).slice(0, limit)),
    revokeForRequester: vi.fn(async (id: string, requester: { kind: string; ref: string }, now: Date) => {
      const index = records.findIndex(h => h.handoffId === id && h.requesterKind === requester.kind && h.requesterRef === requester.ref);
      if (index < 0) return null;
      const h = records[index]!;
      if (h.status !== 'PENDING' && h.status !== 'CLAIMED') return h;
      records[index] = { ...h, status: 'REVOKED', endedAt: now };
      return records[index]!;
    }),
  };
}
const handoff = (id: string, account: string, status: HandoffStatus, sequential = false): HandoffRecord => ({ handoffId: id, requesterKind: 'MCP_ACCOUNT', requesterRef: account, requesterContext: {},
  accountId: account, grantId: 'grt_x', clientId: 'https://claude.ai/client', clientName: 'Claude', strategy: {}, workflowHash: '0x' + '1'.repeat(64), engineVersion: 'v1',
  networkEnvironment: 'PUBLIC_MAINNET', fundsClass: 'REAL_FUNDS', plan: { kind: sequential ? 'SEQUENTIAL' : 'SINGLE', steps: [], networks: ['base'] } as unknown as HandoffRecord['plan'],
  status, claimed: status === 'PENDING' ? null : { namespace: 'eip155', address: A }, shareStatus: false, runIds: [], expiresAt: new Date(Date.now() + 600_000), claimExpiresAt: null, claimedAt: null, appliedAt: null, endedAt: null,
  createdAt: new Date('2026-11-24T10:00:00Z'), signingExpiresAt: null });

function state(store: ReturnType<typeof handoffs>, scopes: readonly McpScope[] = ['flofi.strategy', 'flofi.runs', 'flofi.approval'],
  options: { runs?: Record<string, unknown>; allow?: (bucket: string) => boolean } = {}) {
  return {
    oauth: { authenticate: async (digest: Buffer) => {
      const who = (Object.keys(tokens) as (keyof typeof tokens)[]).find(k => credentialDigest(config.keys.token, tokens[k]).equals(digest));
      return who ? { accountId: accounts[who], grantId: 'grt_' + who.toLowerCase().repeat(26), clientId: 'https://claude.ai/client', clientName: 'Claude', scopes,
        resource: config.resource, familyId: 'fam_' + 'a'.repeat(26), expiresAt: new Date(Date.now() + 3_600_000) } : null;
    }, allow: async (bucket: string) => options.allow?.(bucket) ?? true },
    links: { active: vi.fn(async (account: string) => (links[account] ?? []).map((l, i) => ({ linkId: `lnk_${i}`, ...l, createdAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000) }))) },
    handoffs: store, workflowRuns: { byHandoff: vi.fn(async (id: string) => options.runs?.[id] ?? null) },
  } as unknown as McpState;
}

const portfolioOf = (owner: McpWalletOwner): WalletPortfolio => ({ format: 'flofi.wallet-portfolio.v2', observedAt: '2026-11-24T10:00:00.000Z',
  accounts: [{ ecosystem: owner.namespace === 'eip155' ? 'evm' : 'solana', address: owner.address }],
  networks: [{ id: owner.namespace === 'eip155' ? 'base' : 'solana', name: 'Base', chain: 'eip155:8453', chainId: 8453, ecosystem: 'evm', status: 'READ', provenance: 'PUBLIC_MAINNET',
    observedAt: '2026-11-24T10:00:00.000Z', block: '1', slot: null, tokens: 'ALL', uncheckedTokens: 0, code: null },
  { id: 'arbitrum-one', name: 'Arbitrum One', chain: 'eip155:42161', chainId: 42161, ecosystem: 'evm', status: 'UNAVAILABLE', provenance: null, observedAt: null, block: null, slot: null,
    tokens: null, uncheckedTokens: 0, code: 'PORTFOLIO_RPC_UNAVAILABLE' }],
  holdings: [{ networkId: 'base', network: 'Base', chain: 'eip155:8453', symbol: 'USDC', name: 'USD Coin', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6,
    units: '1500000', displayUnits: '1500000', displayBasis: 'RAW', unavailableCode: null, native: false, provenance: 'PUBLIC_MAINNET', price: null, valueUsd: '1.50', logo: null }],
  pricedTotalUsd: '1.50', unpricedCount: 0, unlisted: 0, priceSource: 'CHAINLINK', testData: false } as unknown as WalletPortfolio);
const SCAN: PositionScan = { protocol: 'Aave V3', network: 'base', chain: 'eip155:8453', status: 'COMPLETE', observedAt: '2026-11-24T10:00:00.000Z', provenance: 'PUBLIC_MAINNET',
  positions: [{ id: 'aave-usdc', type: 'SUPPLIED', collateralEnabled: true, assets: [{ address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', symbol: 'USDC', decimals: 6, units: '2000000',
    valuation: { usd: '2.00', observedAt: '2026-11-24T10:00:00.000Z', expiresAt: '2026-11-24T10:05:00.000Z' } }] }],
  risk: { healthFactor: '3100000000000000000', liquidationThresholdBps: '7800' } };
function port(fail: Record<string, string> = {}) {
  const calls: string[] = [];
  const p: PortfolioReadPort = {
    balances: async owner => { calls.push(`balances:${owner.namespace}:${owner.address}`); if (fail[owner.address]) throw new Error(fail[owner.address]); return portfolioOf(owner); },
    positions: async owner => { calls.push(`positions:${owner.namespace}:${owner.address}`); return [SCAN]; },
  };
  return { port: p, calls };
}
const runtime = (pages: Record<string, unknown>): McpRuntime => ({ kind: 'remote', mode: async () => 'live', preview: async () => ({ ok: false, code: 'X' }),
  run: async () => ({ ok: true, value: null }), journal: async () => ({ ok: true, value: null }), evidence: async () => ({ ok: true, value: null }),
  history: async owner => owner in pages ? pages[owner] as never : { ok: false, code: 'CLOUD_API_UNAVAILABLE' } });

describe('BUILD-FLOFI-UNIVERSAL-CHANNELS-001 account tools', () => {
  it('get_account: identity is the proven wallet links only, with the Connections link; no internal account id', async () => {
    const out = (await session({ env, token: tokens.X, state: state(handoffs([])) }).callTool('get_account', {})).output;
    expect(out).toMatchObject({ ok: true, authenticated: true, kind: 'FLOFI_ACCOUNT_VIA_OAUTH', client: 'Claude', walletCount: 2,
      wallets: [{ namespace: 'eip155', address: A }, { namespace: 'solana', address: S }], linkWallet: { url: `${config.origin}/connections` }, authority: expect.stringMatching(/^NONE/) });
    expect(JSON.stringify(out)).not.toContain(accounts.X);
    const none = (await session({ env, token: tokens.Z, state: state(handoffs([])) }).callTool('get_account', {})).output;
    expect(none).toMatchObject({ ok: true, walletCount: 0, wallets: [], nextSteps: [expect.stringMatching(/No wallet is linked/)] });
  });

  it('get_portfolio reads exactly the linked wallets; an unread network is UNAVAILABLE, a failed wallet INCOMPLETE, never zero', async () => {
    const { port: p, calls } = port({ [S]: 'PORTFOLIO_SOLANA_ADDRESS_INVALID' });
    const out = (await session({ env, token: tokens.X, state: state(handoffs([])), portfolio: p }).callTool('get_portfolio', {})).output as Record<string, unknown>;
    // Positions are read one wallet after another, and not for a wallet whose balances could not be read.
    expect(calls.sort()).toEqual([`balances:eip155:${A}`, `balances:solana:${S}`, `positions:eip155:${A}`].sort());
    expect(out).toMatchObject({ ok: true, readOnly: true, complete: false, note: expect.stringMatching(/UNKNOWN \(not zero\)/) });
    const [evm, sol] = out.wallets as Record<string, unknown>[];
    // An unread network makes the wallet's snapshot incomplete and is named; the total covers only priced holdings of networks that were read.
    expect(evm).toMatchObject({ read: true, wallet: { address: A }, complete: false, incompleteNetworks: ['arbitrum-one'], pricedTotalUsd: '1.50',
      holdings: [{ symbol: 'USDC', rawUnits: '1500000', displayUnits: '1500000', valueUsd: '1.50' }],
      networks: expect.arrayContaining([expect.objectContaining({ id: 'arbitrum-one', status: 'UNAVAILABLE' })]),
      positions: [{ protocol: 'Aave V3', count: 1, risk: { healthFactor: '3.1000', healthFactorWad: '3100000000000000000' },
        positions: [{ type: 'SUPPLIED', assets: [{ symbol: 'USDC', valueUsd: '2.00' }] }] }] });
    expect(sol).toEqual({ read: false, wallet: { namespace: 'solana', address: S }, code: 'PORTFOLIO_SOLANA_ADDRESS_INVALID' });
    // Another account reads only its own wallet; an account with no link gets the link instruction, and nothing is read.
    const y = port();
    await session({ env, token: tokens.Y, state: state(handoffs([])), portfolio: y.port }).callTool('get_portfolio', { positions: false });
    expect(y.calls).toEqual([`balances:eip155:${B}`]);
    const z = port(), refused = await session({ env, token: tokens.Z, state: state(handoffs([])), portfolio: z.port }).callTool('get_portfolio', {});
    expect(refused.output).toMatchObject({ ok: false, code: 'MCP_WALLET_LINK_REQUIRED', linkWalletUrl: `${config.origin}/connections` });
    expect(refused.texts.at(-1)).toMatch(/^userMessage \(EN\): Link your wallet to FloFi first[\s\S]*userMessage \(PT\): Vincule/);
    expect(z.calls).toEqual([]);
  });

  it('wallets beyond the per-call cap are reported omitted, never a complete answer; portfolio reads have an hourly account budget', async () => {
    const { port: p, calls } = port();
    const out = (await session({ env, token: tokens.W, state: state(handoffs([])), portfolio: p }).callTool('get_portfolio', { positions: false })).output;
    expect(out).toMatchObject({ ok: true, complete: false, walletsOmitted: 1 });
    expect(calls).toHaveLength(4);
    const pages = Object.fromEntries([1, 2, 3, 4].map(i => ['0x' + String(i).repeat(40), { ok: true, value: { next: null, items: [] } }]));
    expect((await session({ env, token: tokens.W, state: state(handoffs([])), runtime: runtime(pages) }).callTool('list_executions', {})).output)
      .toMatchObject({ ok: true, complete: false, walletsOmitted: 1 });
    const limited = await session({ env, token: tokens.X, state: state(handoffs([]), undefined, { allow: bucket => !bucket.startsWith('portfolio:') }), portfolio: port().port })
      .callTool('get_portfolio', {});
    expect(limited.output).toEqual({ ok: false, code: 'PORTFOLIO_RATE_LIMITED' });
  });

  it('list_executions never presents a summary it cannot tell apart from an in-flight request as waiting for the wallet', async () => {
    const pages = { [A]: { ok: true, value: { next: null, items: [
      { runId: 'run-x', flow: 'base-swap', status: 'AUTHORIZED', ownerAccount: A, hasEvidence: false, updatedAt: '2026-11-24T09:00:00.000Z', errorCode: 'PAYMENT_WALLET_RESULT_UNKNOWN' },
      { runId: 'run-y', flow: 'base-swap', status: 'SIMULATED', ownerAccount: A, hasEvidence: false, updatedAt: '2026-11-24T08:00:00.000Z' }] } },
      [S]: { ok: true, value: { next: null, items: [] } } };
    const out = (await session({ env, token: tokens.X, state: state(handoffs([])), runtime: runtime(pages) }).callTool('list_executions', {})).output as { items: Record<string, unknown>[] };
    for (const item of out.items) expect((item.conversationState as { state: string }).state, String(item.executionId)).not.toBe('AWAITING_SIGNATURE');
  });

  it('balances and positions are read only for links made after the Connections page disclosed them (fail closed when unconfigured)', async () => {
    // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (P0): a deployment that reads no balances (unset, invalid or a future instant) says so: re-linking
    // cannot change an operator setting, so the person is never told to link again; the hourly budget is not spent; nothing is read or shown as zero.
    for (const [cutoff, deployment] of [[undefined, 'NOT_ENABLED'], ['not-a-date', 'NOT_ENABLED'], ['2999-01-01T00:00:00Z', 'NOT_YET_EFFECTIVE']] as const) {
      const { port: p, calls } = port(), configured = { ...env, FLOFI_MCP_PORTFOLIO_LINKS_FROM: cutoff as unknown as string };
      if (cutoff === undefined) delete (configured as Record<string, unknown>).FLOFI_MCP_PORTFOLIO_LINKS_FROM;
      const buckets: string[] = [];
      const client = session({ env: configured, token: tokens.X, state: state(handoffs([]), undefined, { allow: bucket => { buckets.push(bucket); return true; } }), portfolio: p });
      const out = (await client.callTool('get_portfolio', {})).output;
      expect(out, String(cutoff)).toMatchObject({ ok: false, code: 'PORTFOLIO_READS_NOT_ENABLED', deployment, relinkHelps: false });
      expect(out, String(cutoff)).not.toHaveProperty('linkWalletUrl');
      expect(calls, String(cutoff)).toEqual([]);
      expect(buckets.filter(b => b.startsWith('portfolio:')), String(cutoff)).toEqual([]);
      const account = (await client.callTool('get_account', {})).output;
      expect((account.wallets as { balancesReadable: boolean }[]).map(w => w.balancesReadable)).toEqual([false, false]);
      expect((account.wallets as { balancesUnreadableReason: string }[]).map(w => w.balancesUnreadableReason))
        .toEqual(Array(2).fill(deployment === 'NOT_ENABLED' ? 'DEPLOYMENT_PORTFOLIO_READS_NOT_ENABLED' : 'DEPLOYMENT_PORTFOLIO_READS_NOT_YET_EFFECTIVE'));
      expect(account.portfolioReads).toMatchObject({ status: deployment });
      // get_account never sends the person to get_portfolio (or to link again) for balances this deployment does not read.
      expect((account.nextSteps as string[]).some(step => step.startsWith('get_portfolio'))).toBe(false);
      expect((account.nextSteps as string[]).some(step => /Linking the wallet again does not change that/.test(step))).toBe(true);
    }
    const account = (await session({ env, token: tokens.X, state: state(handoffs([])) }).callTool('get_account', {})).output;
    expect((account.wallets as { balancesReadable: boolean }[]).map(w => w.balancesReadable)).toEqual([true, true]);
    for (const wallet of account.wallets as Record<string, unknown>[]) expect(wallet).not.toHaveProperty('balancesUnreadableReason');
    expect(account.portfolioReads).toEqual({ status: 'ENABLED', consentSince: '2026-11-24T05:00:00.000Z' });
  });

  it('a link made before an effective consent instant is renewed by re-linking; every other link is still read and none is shown as zero', async () => {
    // The cutoff is now: X's links (made a moment before, by the double) predate it.
    const now = new Date(), later = { ...env, FLOFI_MCP_PORTFOLIO_LINKS_FROM: new Date(now.getTime() + 3_000).toISOString().replace(/\.\d{3}Z$/, 'Z') };
    const { port: p, calls } = port();
    const predating = session({ env: later, token: tokens.X, state: state(handoffs([])), portfolio: p, now: () => new Date(now.getTime() + 10_000) });
    const out = (await predating.callTool('get_portfolio', {})).output;
    expect(out).toMatchObject({ ok: false, code: 'PORTFOLIO_RELINK_REQUIRED', relinkHelps: true, linkWalletUrl: `${config.origin}/connections` });
    expect(calls).toEqual([]);
    const account = (await predating.callTool('get_account', {})).output;
    expect((account.wallets as { balancesUnreadableReason: string }[]).map(w => w.balancesUnreadableReason)).toEqual(['LINK_PREDATES_PORTFOLIO_CONSENT', 'LINK_PREDATES_PORTFOLIO_CONSENT']);
    expect((account.nextSteps as string[]).some(step => /becomes readable once the person links it again/.test(step))).toBe(true);
  });

  it('a balance that cannot be interpreted carries no raw number; a partly checked network is incomplete; reads stop before the deadline', async () => {
    const odd = (owner: McpWalletOwner): WalletPortfolio => { const base = portfolioOf(owner);
      return { ...base, networks: [{ ...base.networks[0]!, tokens: 'PARTIAL', uncheckedTokens: 3 }],
        holdings: [{ ...base.holdings[0]!, displayUnits: null, unavailableCode: 'TOKEN_2022_EXTENSION_UNSUPPORTED', valueUsd: null }] } as unknown as WalletPortfolio; };
    const p: PortfolioReadPort = { balances: async owner => odd(owner) };
    const out = (await session({ env, token: tokens.Y, state: state(handoffs([])), portfolio: p }).callTool('get_portfolio', {})).output as { wallets: Record<string, unknown>[] };
    expect(out).toMatchObject({ ok: true, complete: false });
    expect(out.wallets[0]).toMatchObject({ complete: false, incompleteNetworks: ['base'],
      holdings: [{ displayUnits: null, rawUnits: null, unavailableCode: 'TOKEN_2022_EXTENSION_UNSUPPORTED' }] });
    // With too little of the request budget left, nothing more is read and the skipped wallet is UNKNOWN, never empty.
    const { port: slow, calls } = port();
    const late = await session({ env, token: tokens.X, state: state(handoffs([])), portfolio: slow, budgetMs: 10_000, marginMs: 0 }).callTool('get_portfolio', {});
    expect(late.output).toMatchObject({ ok: true, complete: false, wallets: [{ read: false, code: 'PORTFOLIO_SKIPPED_DEADLINE' }, { read: false, code: 'PORTFOLIO_SKIPPED_DEADLINE' }] });
    expect(calls).toEqual([]);
  });

  it('get_portfolio and list_executions accept no wallet or address argument', async () => {
    const client = session({ env, token: tokens.X, state: state(handoffs([])), portfolio: port().port });
    for (const [tool, args] of [['get_portfolio', { wallet: B }], ['list_executions', { wallet: B }], ['list_executions', { owner: B }]] as const) {
      const message = await client.request('tools/call', { name: tool, arguments: args });
      const result = message.result as { isError?: boolean } | undefined;
      expect(result?.isError ?? Boolean(message.error), `${tool} ${JSON.stringify(args)}`).toBe(true);
    }
  });

  it('list_executions: newest first across linked wallets with lifecycle; a failed wallet makes it INCOMPLETE; no history read is unavailable, never empty', async () => {
    const pages = { [A]: { ok: true, value: { next: 'c1', items: [
      { runId: 'run-a1', flow: 'base-swap', status: 'RECONCILED', ownerAccount: A, hasEvidence: true, updatedAt: '2026-11-24T09:00:00.000Z' },
      { runId: 'run-a2', flow: 'across-bridge', status: 'SOURCE_CONFIRMED', ownerAccount: A, hasEvidence: false, updatedAt: '2026-11-24T11:00:00.000Z' }] } } };
    const out = (await session({ env, token: tokens.X, state: state(handoffs([])), runtime: runtime(pages) }).callTool('list_executions', {})).output as Record<string, unknown>;
    expect(out).toMatchObject({ ok: true, available: true, complete: false, unreadWallets: [expect.any(String)], olderRuns: expect.any(String) });
    expect((out.items as Record<string, unknown>[]).map(i => [i.executionId, (i.conversationState as { state: string }).state])).toEqual([
      ['run-a2', 'PENDING_CONFIRMATION'], ['run-a1', 'CONFIRMED']]);
    const local: McpRuntime = { ...runtime(pages) };
    delete (local as { history?: unknown }).history;
    expect((await session({ env, token: tokens.X, state: state(handoffs([])), runtime: local }).callTool('list_executions', {})).output)
      .toEqual({ ok: false, code: 'HISTORY_NOT_AVAILABLE' });
  });
});

describe('BUILD-FLOFI-UNIVERSAL-CHANNELS-001 owner history read (cloud API contract)', () => {
  it('sends the Dashboard\'s owner headers (EVM principal / Solana workflow owner), validates the cursor and keeps only the owner\'s runs', async () => {
    const seen: Headers[] = [], urls: string[] = [];
    const transport = (async (url: URL, init: RequestInit) => {
      urls.push(String(url)); seen.push(new Headers(init.headers));
      return Response.json({ ok: true, value: { next: 'n1', items: [
        { runId: 'r1', flow: 'base-swap', status: 'RECONCILED', ownerAccount: A, hasEvidence: true, updatedAt: 't', errorCode: 'bad code' },
        { runId: 'r2', flow: 'jupiter-swap', status: 'RECONCILED', ownerAccount: S, hasEvidence: true, updatedAt: 't', needsObservation: true },
        { runId: 'r3', flow: 'base-swap', status: 'RECONCILED', ownerAccount: B, hasEvidence: true, updatedAt: 't' }] } });
    }) as unknown as typeof fetch;
    const env = { API_BASE_URL: 'https://api.flofi.test', API_AUTH_TOKEN: 'internal-test-token' };
    const evm = await listOwnerRuns(A, { env, transport });
    expect(evm).toMatchObject({ ok: true, value: { next: 'n1', items: [{ runId: 'r1', errorCode: null, needsObservation: false }] } });
    expect(seen[0]!.get(WALLET_PRINCIPAL_HEADER)).toBe(A);
    const sol = await listOwnerRuns(S, { env, transport });
    expect(sol).toMatchObject({ ok: true, value: { items: [{ runId: 'r2', needsObservation: true }] } });
    expect(seen[1]!.get(WORKFLOW_OWNER_HEADER)).toBe(`solana:${S}`);
    expect(seen[1]!.get(WALLET_PRINCIPAL_HEADER)).toBeNull();
    expect(urls[0]).toMatch(/\/v1\/runs\?limit=25$/);
    expect(await listOwnerRuns(A, { env, transport, cursor: 'bad cursor!' })).toEqual({ ok: false, code: 'CURSOR_INVALID' });
  });
});

describe('BUILD-FLOFI-UNIVERSAL-CHANNELS-001 approval requests', () => {
  it('list_approvals: only this account\'s requests, each with its conversational state; an APPLIED one defers to get_approval_status', async () => {
    const store = handoffs([handoff(apr('a'), accounts.X, 'PENDING'), handoff(apr('b'), accounts.X, 'APPLIED'), handoff(apr('c'), accounts.X, 'SUPERSEDED'),
      handoff(apr('d'), accounts.Y, 'PENDING')]);
    const out = (await session({ env, token: tokens.X, state: state(store) }).callTool('list_approvals', {})).output as { approvals: Record<string, unknown>[] };
    expect(out.approvals.map(a => [a.approvalId, a.status, (a.conversationState as { state: string }).state])).toEqual([
      [apr('a'), 'PENDING', 'AWAITING_WALLET_CONNECTION'], [apr('b'), 'APPLIED', 'STATUS_UNKNOWN'], [apr('c'), 'SUPERSEDED', 'CANCELLED']]);
    expect(JSON.stringify(out)).not.toContain(accounts.X);
  });

  it('cancel_approval withdraws a PENDING request; APPLIED is refused; ended is reported as it is; another account\'s id is not found', async () => {
    const store = handoffs([handoff(apr('a'), accounts.X, 'PENDING'), handoff(apr('b'), accounts.X, 'APPLIED'), handoff(apr('c'), accounts.X, 'EXPIRED'),
      handoff(apr('d'), accounts.Y, 'PENDING')]);
    const x = session({ env, token: tokens.X, state: state(store) });
    expect((await x.callTool('cancel_approval', { approvalId: apr('a') })).output).toMatchObject({ ok: true, cancelled: true, status: 'REVOKED',
      conversationState: { state: 'CANCELLED', reason: 'WITHDRAWN', final: true } });
    expect(store.records.find(h => h.handoffId === apr('a'))!.status).toBe('REVOKED');
    // Idempotent: cancelling again reports the ended request, never "cancelled" twice.
    expect((await x.callTool('cancel_approval', { approvalId: apr('a') })).output).toMatchObject({ ok: true, cancelled: false, alreadyEnded: true });
    const applied = await x.callTool('cancel_approval', { approvalId: apr('b') });
    expect(applied.output).toMatchObject({ ok: false, code: 'APPROVAL_NOT_CANCELLABLE', status: 'APPLIED' });
    expect(applied.texts.at(-1)).toMatch(/can no longer be cancelled/);
    expect(store.records.find(h => h.handoffId === apr('b'))!.status).toBe('APPLIED');
    expect((await x.callTool('cancel_approval', { approvalId: apr('c') })).output).toMatchObject({ ok: true, cancelled: false, conversationState: { state: 'EXPIRED' } });
    expect((await x.callTool('cancel_approval', { approvalId: apr('d') })).output).toEqual({ ok: false, code: 'APPROVAL_NOT_FOUND' });
    expect(store.records.find(h => h.handoffId === apr('d'))!.status).toBe('PENDING');
  });

  it('a request applied between the read and the cancel is reported as it is, never as cancelled', async () => {
    const store = handoffs([handoff(apr('a'), accounts.X, 'PENDING')]);
    store.revokeForRequester.mockImplementationOnce(async () => ({ ...store.records[0]!, status: 'APPLIED' as const }));
    expect((await session({ env, token: tokens.X, state: state(store) }).callTool('cancel_approval', { approvalId: apr('a') })).output)
      .toMatchObject({ ok: true, cancelled: false, status: 'APPLIED', conversationState: { state: 'STATUS_UNKNOWN' } });
  });

  it('a multi-step request whose run started at the claim is never cancellable here and never listed as awaiting, expired or cancelled', async () => {
    const store = handoffs([handoff(apr('a'), accounts.X, 'CLAIMED', true), handoff(apr('b'), accounts.X, 'EXPIRED', true), handoff(apr('c'), accounts.X, 'PENDING', true)]);
    const x = session({ env, token: tokens.X, state: state(store, undefined, { runs: { [apr('a')]: { runId: 'wfr_a' }, [apr('b')]: { runId: 'wfr_b' } } }) });
    const listed = (await x.callTool('list_approvals', {})).output as { approvals: { approvalId: string; conversationState: { state: string } }[] };
    expect(listed.approvals.map(a => [a.approvalId, a.conversationState.state])).toEqual([[apr('a'), 'STATUS_UNKNOWN'], [apr('b'), 'STATUS_UNKNOWN'],
      [apr('c'), 'AWAITING_WALLET_CONNECTION']]);
    const refused = await x.callTool('cancel_approval', { approvalId: apr('a') });
    expect(refused.output).toMatchObject({ ok: false, code: 'APPROVAL_NOT_CANCELLABLE', reason: 'WORKFLOW_RUN_STARTED' });
    expect(store.records.find(h => h.handoffId === apr('a'))!.status).toBe('CLAIMED');
    // Not claimed yet: nothing could have been signed, so it is cancellable.
    expect((await x.callTool('cancel_approval', { approvalId: apr('c') })).output).toMatchObject({ ok: true, cancelled: true });
  });

  it('a multi-step claim that lands between the read and the cancel is reported as it is, never as cancelled', async () => {
    const store = handoffs([handoff(apr('a'), accounts.X, 'PENDING', true)]);
    const runs: Record<string, unknown> = {};
    // The store's locked row shows the claim (its run is created right after it commits).
    store.revokeForRequester.mockImplementationOnce(async () => ({ ...store.records[0]!, claimed: { namespace: 'eip155' as const, address: A }, status: 'REVOKED' as const }));
    expect((await session({ env, token: tokens.X, state: state(store, undefined, { runs }) }).callTool('cancel_approval', { approvalId: apr('a') })).output)
      .toMatchObject({ ok: true, cancelled: false, conversationState: { state: 'STATUS_UNKNOWN' } });
  });

  it('the account tools need the scopes they declare (no approval scope: no approval tools)', async () => {
    const client = session({ env, token: tokens.X, state: state(handoffs([]), ['flofi.strategy', 'flofi.runs']) });
    const listed = ((await client.request('tools/list')).result as { tools: { name: string }[] }).tools.map(t => t.name);
    expect(listed).toEqual(expect.arrayContaining(['get_account', 'get_portfolio', 'list_executions', 'list_approvals', 'cancel_approval']));
    const call = await client.post({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'cancel_approval', arguments: { approvalId: apr('a') } } },
      { 'mcp-protocol-version': '2025-11-25' });
    expect(call.status).toBe(403);
  });
});

describe('BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 P0: the consent instant itself (flofi-data-privacy review)', () => {
  it('never backdates consent before the disclosure went live, and never rolls an impossible date forward', async () => {
    const { portfolioConsent, portfolioLinksFrom, PORTFOLIO_DISCLOSURE_LIVE_FROM } = await import('./config');
    const now = new Date('2026-11-26T12:00:00Z');
    expect(portfolioConsent({ FLOFI_MCP_PORTFOLIO_LINKS_FROM: '2026-01-01T00:00:00Z' }, now)).toEqual({ status: 'NOT_ENABLED', cause: 'BEFORE_DISCLOSURE' });
    // The minute form one second before the floor is still before it.
    expect(portfolioConsent({ FLOFI_MCP_PORTFOLIO_LINKS_FROM: '2026-11-24T04:39Z' }, now)).toEqual({ status: 'NOT_ENABLED', cause: 'BEFORE_DISCLOSURE' });
    expect(portfolioConsent({ FLOFI_MCP_PORTFOLIO_LINKS_FROM: PORTFOLIO_DISCLOSURE_LIVE_FROM }, now)).toEqual({ status: 'ENABLED', since: '2026-11-24T04:40:00.000Z' });
    expect(portfolioConsent({}, now)).toEqual({ status: 'NOT_ENABLED', cause: 'UNSET_OR_INVALID' });
    expect(portfolioLinksFrom({ FLOFI_MCP_PORTFOLIO_LINKS_FROM: '2026-11-31T00:00:00Z' })).toBeNull();
    expect(portfolioLinksFrom({ FLOFI_MCP_PORTFOLIO_LINKS_FROM: '2026-11-24T05:00:00+00:00' })).toBeNull();
  });

  it('a backdated cutoff reads nothing and says so; no wallet address reaches the logs', async () => {
    const { memoryLogger } = await import('./gateway.test-harness');
    const { port: p, calls } = port(), logger = memoryLogger();
    const client = session({ env: { ...env, FLOFI_MCP_PORTFOLIO_LINKS_FROM: '2026-01-01T00:00:00Z' }, token: tokens.X, state: state(handoffs([])), portfolio: p, logger });
    expect((await client.callTool('get_portfolio', {})).output).toMatchObject({ ok: false, code: 'PORTFOLIO_READS_NOT_ENABLED', deployment: 'NOT_ENABLED', relinkHelps: false });
    expect((await client.callTool('get_account', {})).output.wallets).toEqual([expect.objectContaining({ balancesReadable: false,
      balancesUnreadableReason: 'DEPLOYMENT_PORTFOLIO_READS_NOT_ENABLED' }), expect.objectContaining({ balancesReadable: false })]);
    expect(calls).toEqual([]);
    expect(logger.lines.some(l => l.event === 'mcp.portfolio_consent_before_disclosure')).toBe(true);
    const logged = JSON.stringify(logger.lines).toLowerCase();
    for (const address of [A, S]) expect(logged).not.toContain(address.toLowerCase());
  });
});

describe('BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: get_portfolio positions carry the Dashboard\'s protocol-native lending view', () => {
  const OBLIGATION = 'CtV2foUoy5uJaK5Wybz8Nf1xmC6TgDv93itdja7n9yvH', SOL_MINT = 'So11111111111111111111111111111111111111112', USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const view: LendingPositionView = { ref: { protocol: 'kamino-lend', chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', kind: 'KAMINO_OBLIGATION', positionId: OBLIGATION, owner: S },
    marketId: null, label: 'Kamino Main Market', identifiers: [{ kind: 'OBLIGATION', value: OBLIGATION }],
    supplied: [{ marketId: 'kamino-main-sol', symbol: 'SOL', mint: SOL_MINT, decimals: 9, units: '3000000000', valueUsd: '450.000000', aprBps: 512, rewardsAprBps: null,
      withdrawableUnits: null, repayAllUnits: null }],
    borrowed: [{ marketId: 'kamino-main-usdc', symbol: 'USDC', mint: USDC_MINT, decimals: 6, units: '100000000', valueUsd: '100.000000', aprBps: null, rewardsAprBps: null,
      withdrawableUnits: null, repayAllUnits: '100200000' }],
    collateralValue: { kind: 'USD', amount: '450.000000' }, debtValue: { kind: 'USD', amount: '100.000000' }, borrowCapacity: null,
    risk: { model: 'KAMINO_LTV', ltvBps: 2222, maxLtvBps: 7500, liquidationLtvBps: null }, manageable: true, readOnly: null, slot: 470_000_000,
    ratesObservedAt: '2026-11-29T11:59:50.000Z', ratesSlot: 470_000_001 };
  const scan: PositionScan = { protocol: 'Kamino Lend', network: 'Solana', chain: view.ref.chain, status: 'PARTIAL', observedAt: '2026-11-29T12:00:00.000Z', provenance: 'PUBLIC_MAINNET',
    positions: [{ id: 'a:SUPPLIED', type: 'SUPPLIED', collateralEnabled: true, assets: [{ address: SOL_MINT, symbol: 'SOL', decimals: 9, units: '3000000000', valuation: null }], lending: view },
      { id: 'a:VARIABLE_DEBT', type: 'VARIABLE_DEBT', assets: [{ address: USDC_MINT, symbol: 'USDC', decimals: 6, units: '100000000', valuation: null }], lending: view }],
    notices: [{ code: 'KAMINO_LEND_DISCOVERY_VANILLA_IDS_ONLY', position: null }] };
  it('lists each position once with its risk in the protocol\'s own terms, keeps unread values null and never states a health factor or position address', () => {
    const [out] = positionsView([scan]);
    expect(out).toMatchObject({ protocol: 'Kamino Lend', status: 'PARTIAL', count: 2, notices: [{ code: 'KAMINO_LEND_DISCOVERY_VANILLA_IDS_ONLY' }],
      positions: [{ type: 'SUPPLIED', lendingPosition: 0 }, { type: 'VARIABLE_DEBT', lendingPosition: 0 }] });
    expect(out!.lending).toEqual([{ protocol: 'kamino-lend', kind: 'KAMINO_OBLIGATION', marketId: null, market: 'Kamino Main Market',
      supplied: [{ symbol: 'SOL', tokenAddress: SOL_MINT, decimals: 9, units: '3000000000', valueUsd: '450.000000', supplyAprBps: 512, rewardsAprBps: null, withdrawableUnits: null }],
      borrowed: [{ symbol: 'USDC', tokenAddress: USDC_MINT, decimals: 6, units: '100000000', valueUsd: '100.000000', borrowAprBps: null }],
      collateralValue: { kind: 'USD', amount: '450.000000' }, debtValue: { kind: 'USD', amount: '100.000000' }, borrowCapacity: null,
      risk: { model: 'KAMINO_LTV', ltvBps: 2222, maxLtvBps: 7500, liquidationLtvBps: null }, healthFactor: 'NOT_APPLICABLE', manageable: true, readOnly: null,
      slot: 470_000_000, ratesObservedAt: '2026-11-29T11:59:50.000Z', ratesSlot: 470_000_001 }]);
    expect(out).not.toHaveProperty('risk');
    const text = JSON.stringify(out);
    expect(text).not.toContain(OBLIGATION);
    expect(text).not.toContain('100200000');
    expect(text).not.toMatch(/"healthFactor":"\d/);
  });
  it('an Aave scan is unchanged (no lending field, its own health factor)', () => {
    const [out] = positionsView([SCAN]);
    expect(out).not.toHaveProperty('lending');
    expect(out).not.toHaveProperty('notices');
    expect(out!.positions[0]).not.toHaveProperty('lendingPosition');
    expect(out).toMatchObject({ risk: { healthFactor: '3.1000' } });
  });
});
