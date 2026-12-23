// SPDX-License-Identifier: AGPL-3.0-only
/**
 * get_automation_status over the real gateway with a fake read port (no PostgreSQL, no network): read-only, owner-scoped AS each wallet the
 * principal may read (an OAuth account's proven links with their namespace, or a static credential's granted EVM wallets), not-found and
 * not-owned indistinguishable, INCOMPLETE on any failed owner read, STATUS_UNKNOWN on the request's deadline. The deployment port forwards to
 * the Railway API only as a verified owner (a stubbed transport stands in for the API).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { explainRuleStatus, ruleSummary } from '../automations/explain';
import { all, apy, balance, expression, price } from '../automations/expression.test-harness';
import type { HistoryEntryView, OccurrenceView, OverviewView, RuleHistoryView, RuleView } from '../automations/views';
import { deploymentAutomationReader, type AutomationReadPort } from './automations';
import type { McpWalletOwner } from './config';
import { createRequestBudget } from './deadline';
import { credential, gatewayEnv, session } from './gateway.test-harness';
import { credentialDigest, newCredential } from './oauth/crypto';
import { readOAuthConfig, type McpScope, type OAuthConfig } from './oauth/config';
import { oauthEnv } from './oauth/oauth-test-harness';
import type { McpState } from './oauth/state';

const A = '0x' + 'a'.repeat(40), B = '0x' + 'b'.repeat(40), S = 'So11111111111111111111111111111111111111112';
const id = (c: string) => 'aut_' + c.repeat(26);
const ACTION: NonNullable<RuleView['action']> = { network: 'base', networkLabel: 'Base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '50', slippageBps: 50, side: 'BUY',
  fundsClass: 'REAL_FUNDS' };
const rule = (patch: Partial<RuleView> = {}): RuleView => ({ ruleId: id('a'), name: 'Weekly ETH', kind: 'SCHEDULED_DCA', state: 'ACTIVE', executionMode: 'CONFIRM_EACH_TIME',
  authorizationId: null, version: 1, timezone: 'Europe/Lisbon', schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00' }, condition: null, watch: null,
  limits: { maxAmountPerExecution: '50', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: 100 }, action: ACTION, source: null,
  nextEvaluationAt: '2026-11-16T09:00:00.000Z', lastEvaluationAt: '2026-11-09T09:00:00.000Z', lastOutcome: 'TRIGGERED', lastObservation: null, armed: null, attention: null,
  expiresAt: null, createdAt: '2026-11-01T10:00:00.000Z', pending: 1, ...patch });
// A proposal whose approval exists: its link and runs are records the port returns, never part of the tool's answer.
const occurrence = (ruleId: string): OccurrenceView => ({ occurrenceId: 'occ_' + 'a'.repeat(26), ruleId, ruleName: 'Weekly ETH', kind: 'SCHEDULE', state: 'APPROVAL_CREATED',
  dueAt: '2026-11-09T09:00:00.000Z', expiresAt: '2026-11-10T09:00:00.000Z', action: ACTION, observations: [], outcome: null, decidedAt: null,
  approval: { status: 'PENDING', runs: [], runsComplete: true }, notifications: [{ channel: 'TELEGRAM', status: 'SENT', code: null }] });
const entries: HistoryEntryView[] = [{ at: '2026-11-09T09:00:00.000Z', outcome: 'TRIGGERED', occurrenceId: 'occ_' + 'a'.repeat(26), observation: null,
  detail: { approvalUrl: 'https://flofi.test/approve#apr_' + 'a'.repeat(26), linkSecret: 'flofi_hs_' + 'x'.repeat(40) } }];
const CAPABILITIES: OverviewView['capabilities'] = { priceSource: 'off', priceEvidence: null, observable: [], routes: [], unavailable: [] };

/** A fake Automations store: rules per owner (`namespace:address`); every read records the owner it was made as and the principals it was given. */
function store(byOwner: Record<string, readonly RuleView[]>, fail: Record<string, string | 'THROW' | 'HANG'> = {}) {
  const calls: { method: string; owner: string; principals: string[]; ruleId?: string }[] = [];
  const key = (o: McpWalletOwner) => `${o.namespace}:${o.address}`;
  const failed = async (o: McpWalletOwner) => {
    const f = fail[key(o)];
    if (f === 'THROW') throw new Error('boom');
    if (f === 'HANG') return new Promise<never>(() => undefined);
    return f ? { ok: false as const, code: f } : null;
  };
  const port: AutomationReadPort = {
    overview: async (owner, principals) => {
      calls.push({ method: 'overview', owner: key(owner), principals: principals.map(key) });
      if (!principals.some(p => key(p) === key(owner))) return { ok: false, code: 'WALLET_SESSION_REQUIRED' };
      const failure = await failed(owner);
      if (failure) return failure;
      return { ok: true, value: { rules: byOwner[key(owner)] ?? [], pending: [], recent: [], capabilities: CAPABILITIES, telegram: { available: false, linked: null } } };
    },
    history: async (owner, ruleId, principals) => {
      calls.push({ method: 'history', owner: key(owner), principals: principals.map(key), ruleId });
      if (!principals.some(p => key(p) === key(owner))) return { ok: false, code: 'WALLET_SESSION_REQUIRED' };
      const failure = await failed(owner);
      if (failure) return failure;
      const found = (byOwner[key(owner)] ?? []).find(r => r.ruleId === ruleId);
      return found ? { ok: true, value: { rule: found, entries, occurrences: [occurrence(found.ruleId)] } satisfies RuleHistoryView } : { ok: false, code: 'AUTOMATION_NOT_FOUND' };
    },
  };
  return { port, calls };
}
const rulesOf = (output: Record<string, unknown>) => output.rules as { ruleId: string; owner: McpWalletOwner; summary: string; explanation: string }[];

const alice = { principal: 'dev-alice', token: credential(), wallets: [A] }, carol = { principal: 'dev-carol', token: credential() };
const env = gatewayEnv([alice, carol]);
const OWNED = { [`eip155:${A}`]: [rule()], [`eip155:${B}`]: [rule({ ruleId: id('b'), name: 'Bob only' })] };

describe('get_automation_status with a static developer credential (operator-granted EVM wallets)', () => {
  it('reads every rule AS the granted wallet only, with FloFi\'s summary, state, next evaluation, last outcome and explanation', async () => {
    const { port, calls } = store(OWNED);
    const result = await session({ env, token: alice.token, automations: port }).callTool('get_automation_status', {});
    expect(result.isError, result.text.slice(0, 300)).toBe(false);
    expect(result.output).toMatchObject({ ok: true, status: 'COMPLETE', complete: true, failedReads: [], accessBasis: 'OPERATOR_GRANTED_WALLET', readOnly: true,
      authority: expect.stringMatching(/^NONE/), management: expect.stringMatching(/only by its owner in the FloFi app/) });
    expect(rulesOf(result.output)).toEqual([expect.objectContaining({ ruleId: id('a'), owner: { namespace: 'eip155', address: A }, state: 'ACTIVE', stateLabel: 'Active',
      kindLabel: 'Recurring buy', executionMode: 'CONFIRM_EACH_TIME', nextEvaluationAt: '2026-11-16T09:00:00.000Z', lastOutcome: 'TRIGGERED',
      lastOutcomeLabel: 'Triggered — proposal created', pendingProposals: 1, summary: ruleSummary(rule(), 'EN'), explanation: explainRuleStatus(rule(), null, null, 'EN').text })]);
    // Overview did not read the rule's own history: the explanation says so instead of guessing.
    expect(rulesOf(result.output)[0]!.explanation).toMatch(/did not read this automation’s evaluation history/);
    expect(calls).toEqual([{ method: 'overview', owner: `eip155:${A}`, principals: [`eip155:${A}`] }]);
    expect(result.text).not.toContain('Bob only');
  });

  it('one rule: its recorded history explains it; another owner\'s rule and an unknown id are the same AUTOMATION_NOT_FOUND', async () => {
    const { port, calls } = store(OWNED);
    const c = session({ env, token: alice.token, automations: port });
    const own = await c.callTool('get_automation_status', { ruleId: id('a'), language: 'PT' });
    expect(own.output).toMatchObject({ ok: true, status: 'COMPLETE', language: 'PT', rules: [{ ruleId: id('a'), summary: ruleSummary(rule(), 'PT'),
      explanation: explainRuleStatus(rule(), entries, [occurrence(id('a'))], 'PT').text }] });
    // Approval links, link secrets and notification internals in the records never reach the answer.
    expect(own.text).not.toMatch(/approve#|apr_|flofi_hs_|approvalUrl|linkSecret|TELEGRAM/);
    const [other, unknown] = [await c.callTool('get_automation_status', { ruleId: id('b') }), await c.callTool('get_automation_status', { ruleId: id('c') })];
    expect(other).toMatchObject({ isError: true, output: { ok: false, code: 'AUTOMATION_NOT_FOUND' } });
    expect(other.output).toEqual(unknown.output);
    expect(other.text).not.toContain('Bob only');
    // Every read was made as the granted wallet, never as the owner of the rule that was asked for.
    expect(new Set(calls.map(call => call.owner))).toEqual(new Set([`eip155:${A}`]));
  });

  it('a credential with no granted wallet reads nothing: MCP_WALLET_LINK_REQUIRED; a malformed rule id is refused by the schema', async () => {
    const { port, calls } = store(OWNED);
    expect((await session({ env, token: carol.token, automations: port }).callTool('get_automation_status', {})).output)
      .toMatchObject({ ok: false, code: 'MCP_WALLET_LINK_REQUIRED', accessBasis: 'OPERATOR_GRANTED_WALLET' });
    for (const ruleId of ['aut_short', id('A'), `${id('a')}x`, 'occ_' + 'a'.repeat(26)])
      expect((await session({ env, token: alice.token, automations: port }).callTool('get_automation_status', { ruleId })).isError, ruleId).toBe(true);
    expect(calls).toEqual([]);
  });

  it('a deployment without automations says so (every owner answered AUTOMATIONS_NOT_ENABLED)', async () => {
    const { port } = store(OWNED, { [`eip155:${A}`]: 'AUTOMATIONS_NOT_ENABLED' });
    expect((await session({ env, token: alice.token, automations: port }).callTool('get_automation_status', {})).output).toMatchObject({ ok: false, code: 'AUTOMATIONS_NOT_ENABLED' });
  });
});

describe('get_automation_status with an OAuth account (its proven, revocable wallet links)', () => {
  const oauth = { FLOFI_MCP: 'enabled', ...oauthEnv() };
  const config = readOAuthConfig(oauth) as OAuthConfig;
  const accounts = { X: 'mcpacct_' + 'x'.repeat(26), Y: 'mcpacct_' + 'y'.repeat(26), Z: 'mcpacct_' + 'z'.repeat(26) };
  const tokens = { X: newCredential('access'), Y: newCredential('access'), Z: newCredential('access') };
  const links: Record<string, { namespace: 'eip155' | 'solana'; address: string }[]> = { [accounts.X]: [{ namespace: 'eip155', address: A }, { namespace: 'solana', address: S }],
    [accounts.Y]: [{ namespace: 'eip155', address: B }], [accounts.Z]: [] };
  const state = (scopes: readonly McpScope[] = ['flofi.strategy', 'flofi.runs']) => ({
    oauth: { authenticate: async (digest: Buffer) => {
      const who = (Object.keys(tokens) as (keyof typeof tokens)[]).find(k => credentialDigest(config.keys.token, tokens[k]).equals(digest));
      return who ? { accountId: accounts[who], grantId: 'grt_' + who.toLowerCase().repeat(26), clientId: 'https://claude.ai/client', clientName: 'Claude', scopes,
        resource: config.resource, familyId: 'fam_' + 'a'.repeat(26), expiresAt: new Date(Date.now() + 3_600_000) } : null;
    }, allow: async () => true },
    links: { active: vi.fn(async (account: string) => (links[account] ?? []).map((l, i) => ({ linkId: `lnk_${i}`, ...l, createdAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000) }))) },
    handoffs: {}, workflowRuns: {},
  } as unknown as McpState);
  const SOLANA_RULE = rule({ ruleId: id('s'), name: 'SOL watch', kind: 'DAILY_WATCH', action: null, watch: { assets: ['SOL'] } });
  const byOwner = { ...OWNED, [`solana:${S}`]: [SOLANA_RULE] };

  it('reads as each linked wallet with its namespace (EVM and Solana), with exactly the linked wallets as principals', async () => {
    const { port, calls } = store(byOwner);
    const result = await session({ env: oauth, token: tokens.X, state: state(), automations: port }).callTool('get_automation_status', {});
    expect(result.output).toMatchObject({ ok: true, status: 'COMPLETE', accessBasis: 'ACCOUNT_LINKED_WALLET' });
    expect(rulesOf(result.output).map(r => [r.ruleId, r.owner])).toEqual([[id('a'), { namespace: 'eip155', address: A }], [id('s'), { namespace: 'solana', address: S }]]);
    expect(calls).toEqual([{ method: 'overview', owner: `eip155:${A}`, principals: [`eip155:${A}`, `solana:${S}`] },
      { method: 'overview', owner: `solana:${S}`, principals: [`eip155:${A}`, `solana:${S}`] }]);
    expect(result.text).not.toContain('Bob only');
  });

  it('account Y (wallet B) never sees account X\'s rules, by overview or by id; an account without links gets MCP_WALLET_LINK_REQUIRED', async () => {
    const { port, calls } = store(byOwner);
    const y = session({ env: oauth, token: tokens.Y, state: state(), automations: port });
    expect(rulesOf((await y.callTool('get_automation_status', {})).output).map(r => r.ruleId)).toEqual([id('b')]);
    for (const ruleId of [id('a'), id('s')]) expect((await y.callTool('get_automation_status', { ruleId })).output).toEqual({ ok: false, code: 'AUTOMATION_NOT_FOUND' });
    expect(new Set(calls.map(call => call.owner))).toEqual(new Set([`eip155:${B}`]));
    const none = await session({ env: oauth, token: tokens.Z, state: state(), automations: port }).callTool('get_automation_status', {});
    expect(none.output).toMatchObject({ ok: false, code: 'MCP_WALLET_LINK_REQUIRED', accessBasis: 'ACCOUNT_LINKED_WALLET', next: expect.stringMatching(/\/connections/) });
    expect(calls).toHaveLength(3);
  });

  it('a failed owner read makes the answer INCOMPLETE — the other wallet\'s rules stay, the failure is named, never an empty "no automations"', async () => {
    for (const failure of ['AUTOMATION_UNAVAILABLE', 'THROW'] as const) {
      const { port } = store(byOwner, { [`solana:${S}`]: failure });
      const result = await session({ env: oauth, token: tokens.X, state: state(), automations: port }).callTool('get_automation_status', {});
      expect(result.output, failure).toMatchObject({ ok: true, status: 'INCOMPLETE', complete: false,
        failedReads: [{ owner: { namespace: 'solana', address: S }, code: 'AUTOMATION_UNAVAILABLE' }], note: expect.stringMatching(/UNKNOWN \(not "none"\)/) });
      expect(rulesOf(result.output).map(r => r.ruleId), failure).toEqual([id('a')]);
    }
    // Every read failed: still INCOMPLETE with no rules, never a complete empty list.
    const { port } = store(byOwner, { [`eip155:${A}`]: 'CLOUD_API_UNAVAILABLE', [`solana:${S}`]: 'CLOUD_API_UNAVAILABLE' });
    const all = await session({ env: oauth, token: tokens.X, state: state(), automations: port }).callTool('get_automation_status', {});
    expect(all.output).toMatchObject({ ok: true, status: 'INCOMPLETE', complete: false, rules: [] });
    // One rule that no readable wallet has, while another wallet failed, is INCOMPLETE — not AUTOMATION_NOT_FOUND.
    const partial = store(byOwner, { [`solana:${S}`]: 'AUTOMATION_UNAVAILABLE' });
    const missing = await session({ env: oauth, token: tokens.X, state: state(), automations: partial.port }).callTool('get_automation_status', { ruleId: id('s') });
    expect(missing.output).toMatchObject({ ok: true, status: 'INCOMPLETE', rules: [] });
    // A rule that was found is complete whatever another wallet's read did.
    const found = await session({ env: oauth, token: tokens.X, state: state(), automations: partial.port }).callTool('get_automation_status', { ruleId: id('a') });
    expect(found.output).toMatchObject({ ok: true, status: 'COMPLETE', rules: [{ ruleId: id('a') }] });
  });

  it('a read still running at the request deadline is STATUS_UNKNOWN (retry the status), never an empty list', async () => {
    const { port } = store(byOwner, { [`solana:${S}`]: 'HANG' });
    const result = await session({ env: oauth, token: tokens.X, state: state(), automations: port, budgetMs: 2_000, marginMs: 1_000 }).callTool('get_automation_status', {});
    expect(result).toMatchObject({ isError: true, output: { ok: false, code: 'MCP_REQUEST_TIMEOUT', outcome: 'STATUS_UNKNOWN', next: ['get_automation_status'] } });
  });

  it('needs flofi.runs: without it the call is a 403 step-up and no wallet link or automation is read', async () => {
    const { port, calls } = store(byOwner), only = state(['flofi.strategy']);
    const response = await session({ env: oauth, token: tokens.X, state: only, automations: port })
      .post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_automation_status', arguments: {} } });
    expect(response.status).toBe(403);
    expect(response.text).toBe(JSON.stringify({ ok: false, code: 'MCP_INSUFFICIENT_SCOPE' }));
    expect(response.headers.get('www-authenticate')).toMatch(/error="insufficient_scope".*scope="flofi\.strategy flofi\.runs"/);
    expect(only.links.active).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });
});

describe('the deployment port: the Automations BFF read path, as a verified owner only', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const REMOTE = { API_BASE_URL: 'https://api.flofi.example/', API_AUTH_TOKEN: 'api-token' };
  const evm: McpWalletOwner = { namespace: 'eip155', address: A }, solana: McpWalletOwner = { namespace: 'solana', address: S };

  it.each([evm, solana])('forwards overview and history for %j to the API with the owner header, bounded by the request budget', async owner => {
    const fetch = vi.fn(async () => Response.json({ ok: true, value: { rules: [] } }));
    vi.stubGlobal('fetch', fetch);
    const budget = createRequestBudget({ totalMs: 30_000 });
    try {
      const reader = deploymentAutomationReader(REMOTE, budget);
      expect(await reader.overview(owner, [evm, solana])).toEqual({ ok: true, value: { rules: [] } });
      await reader.history(owner, id('a'), [evm, solana]);
    } finally { budget.dispose(); }
    const [[overviewUrl, overview], [historyUrl, history]] = fetch.mock.calls as unknown as [[URL, RequestInit], [URL, RequestInit]];
    expect([overviewUrl.href, historyUrl.href]).toEqual(['https://api.flofi.example/v1/automations/overview', 'https://api.flofi.example/v1/automations/history']);
    expect(overview.headers).toMatchObject({ 'x-flofi-workflow-owner': `${owner.namespace}:${owner.address}` });
    expect(overview.headers).not.toHaveProperty('idempotency-key');
    expect(JSON.parse(String(history.body))).toEqual({ args: [id('a')] });
    expect(overview.signal).toBeInstanceOf(AbortSignal);
  });

  it('never forwards an owner that is not among the principal\'s wallets (no transport call)', async () => {
    const fetch = vi.fn(async () => Response.json({ ok: true, value: { rules: [] } }));
    vi.stubGlobal('fetch', fetch);
    const reader = deploymentAutomationReader(REMOTE);
    expect(await reader.overview(evm, [solana])).toEqual({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    expect(await reader.history({ namespace: 'eip155', address: B }, id('a'), [evm])).toEqual({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('CG-008 market monitoring rules in the MCP status (read only, unchanged boundaries)', () => {
  const BONK = { network: 'solana' as const, mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5, symbol: 'BONK' };
  const token = rule({ ruleId: id('t'), name: 'BONK price alert', kind: 'PRICE_TRIGGER', schedule: null, action: null, pending: 0,
    condition: { type: 'PRICE_ABOVE', asset: 'TOKEN', token: BONK, threshold: '0.00002', reference: null, percent: null, effectiveThreshold: '0.00002', checkEveryMinutes: 15 },
    lastObservation: { asset: 'TOKEN', token: BONK, priceUsd: '0.0000123456789', observedAt: '2026-11-09T09:00:00.000Z', source: 'COINGECKO', evidence: 'PUBLIC_READ_ONLY',
      provider: 'coingecko', lastTradeAt: null } } as Partial<RuleView>);
  it('states each token\'s canonical identity, its CoinGecko reference price source and its check interval; a rule of assets keeps its shape', async () => {
    const { port } = store({ [`eip155:${A}`]: [rule(), token] });
    const result = await session({ env, token: alice.token, automations: port }).callTool('get_automation_status', {});
    expect(result.isError, result.text.slice(0, 300)).toBe(false);
    const [assets, market] = result.output.rules as Record<string, unknown>[];
    expect(assets).not.toHaveProperty('market');
    expect(market).toMatchObject({ ruleId: id('t'), kind: 'PRICE_TRIGGER', summary: ruleSummary(token, 'EN'), market: {
      tokens: [{ network: 'solana', mint: BONK.mint, decimals: 5, symbol: 'BONK', strategyAsset: `${BONK.mint}@5` }],
      priceSource: { provider: 'coingecko', api: 'onchain', url: 'https://www.coingecko.com/en/api', referencePrice: true, realTime: false, maxAgeSeconds: 300 }, checkEveryMinutes: 15,
      lastObservation: { asset: 'TOKEN', priceUsd: '0.0000123456789', source: 'COINGECKO' } } });
    expect(market!.summary).toContain('CoinGecko reference price, read at each check (not real-time)');
    expect(result.output).toMatchObject({ readOnly: true, authority: expect.stringMatching(/^NONE/), management: expect.stringMatching(/only by its owner in the FloFi app/) });
  });
  it('a recurring purchase of a token states the exact token it buys, and no price source: it reads none', async () => {
    const { port } = store({ [`eip155:${A}`]: [rule({ action: { ...ACTION, token: BONK } } as Partial<RuleView>)] });
    const [bought] = (await session({ env, token: alice.token, automations: port }).callTool('get_automation_status', {})).output.rules as Record<string, unknown>[];
    expect(bought!.market).toEqual({ tokens: [{ network: 'solana', mint: BONK.mint, decimals: 5, symbol: 'BONK', strategyAsset: `${BONK.mint}@5` }] });
  });
  it('list_automation_types says how tokens are monitored: periodic CoinGecko reference reads, never real-time and never an authorization', async () => {
    const { port } = store({});
    const types = (await session({ env, token: alice.token, automations: port }).callTool('list_automation_types', {})).output;
    expect(types).toMatchObject({ marketMonitoring: { priceSource: { provider: 'coingecko', referencePrice: true, realTime: false, maxAgeSeconds: 300 },
      frequency: expect.stringMatching(/recurring purchase at its scheduled time.*not real-time/), action: expect.stringMatching(/never authorizes/) } });
  });
});

describe('BUILD-FLOFI-DEFI-INTELLIGENCE-001: a condition expression in an answer an AI model reads', () => {
  it('states the condition and what markets said, and withholds every figure of the owner\'s wallet', async () => {
    const root = all('r', price('eth', 'ETH', 'LT', '3000'), apy('rate', 'GTE', '4'), balance('usdc', 'GT', '1000'));
    const conditional = rule({ kind: 'PRICE_TRIGGER', schedule: null, lastOutcome: 'CONDITION_NOT_MET', expression: expression(root), report: { truth: 'FALSE', asOf: '2026-11-09T09:00:00.000Z', leaves: [
      { id: 'eth', metric: 'PRICE', truth: 'TRUE', value: '2950.5', code: null, observedAt: '2026-11-09T08:59:00.000Z', source: 'CHAINLINK', private: false },
      { id: 'rate', metric: 'APY', truth: 'TRUE', value: '4.5', code: null, observedAt: '2026-11-09T08:59:00.000Z', source: 'FLOFI_ONCHAIN', private: false },
      { id: 'usdc', metric: 'BALANCE', truth: 'FALSE', value: '12.345678', code: null, observedAt: '2026-11-09T08:59:00.000Z', source: 'FLOFI_PORTFOLIO', private: true }] } });
    const result = await session({ env, token: alice.token, automations: store({ [`eip155:${A}`]: [conditional] }).port }).callTool('get_automation_status', {});
    expect(result.isError, result.text.slice(0, 300)).toBe(false);
    expect((result.output.rules as Record<string, unknown>[])[0]).toMatchObject({ kindLabel: 'Condition trigger', condition: { checkEveryMinutes: 15, truth: null, evaluatedAt: '2026-11-09T09:00:00.000Z',
      text: expect.stringContaining('If the ETH price is below $3,000 and the APY of Aave V3 USDC on Base is at or above 4%'),
      values: ['The ETH price: $2,950.50', 'The APY of Aave V3 USDC on Base: 4.5%', 'Your wallet balance of USDC (0x83…2913) on Base: read in your wallet, shown only in FloFi'],
      comparisons: [{ metric: 'PRICE', truth: 'TRUE', withheld: false }, { metric: 'APY', truth: 'TRUE', withheld: false }, { metric: 'BALANCE', truth: null, withheld: true }] } });
    expect(result.text).not.toContain('12.34');
    // A condition on the market alone says whether it is met.
    const market = rule({ kind: 'PRICE_TRIGGER', schedule: null, lastOutcome: 'CONDITION_NOT_MET', expression: expression(price('eth', 'ETH', 'LT', '3000')), report: { truth: 'FALSE', asOf: '2026-11-09T09:00:00.000Z', leaves: [] } });
    expect((await session({ env, token: alice.token, automations: store({ [`eip155:${A}`]: [market] }).port }).callTool('get_automation_status', {})).output.rules).toMatchObject([{ lastOutcome: 'CONDITION_NOT_MET', pendingProposals: 1, condition: { truth: 'FALSE' } }]);
    // A rule without one says nothing about it.
    const plain = await session({ env, token: alice.token, automations: store(OWNED).port }).callTool('get_automation_status', {});
    expect((plain.output.rules as Record<string, unknown>[])[0]).not.toHaveProperty('condition');
  });
  it('says the same about a condition on the wallet whatever the wallet holds, and whatever its checks did', async () => {
    const position = { protocol: 'Aave V3', network: 'base', positionId: null }, health = { op: 'IS', id: 'a', metric: 'HEALTH_FACTOR', subject: position, comparison: 'LT', value: '1.5' } as const;
    const answer = async (root: Parameters<typeof expression>[0], leaf: object, patch: Partial<RuleView>, ruleId?: string) => {
      const conditional = rule({ kind: 'PRICE_TRIGGER', schedule: null, expression: expression(root), ...patch, report: { truth: 'UNKNOWN', asOf: '2026-11-09T09:00:00.000Z', ...patch.report, leaves: [{ id: 'a', metric: 'HEALTH_FACTOR', truth: 'UNKNOWN', value: null, code: null, observedAt: null, source: null, private: true, ...leaf }] } } as Partial<RuleView>);
      const result = await session({ env, token: alice.token, automations: store({ [`eip155:${A}`]: [conditional] }).port }).callTool('get_automation_status', ruleId ? { ruleId } : {});
      expect(result.isError, result.text.slice(0, 300)).toBe(false);
      return JSON.stringify(result.output.rules);
    };
    // Why there is no figure is one sentence, for every reason an observer has.
    const codes = ['PORTFOLIO_EMPTY', 'PORTFOLIO_PARTIAL', 'PORTFOLIO_TOTAL_WITHHELD', 'PORTFOLIO_WALLET_UNVERIFIED', 'POSITION_NOT_FOUND', 'POSITION_AMBIGUOUS', 'POSITION_RISK_NOT_STATED', 'POSITION_FEES_NOT_READ', 'POSITIONS_UNAVAILABLE', 'HOLDING_NOT_FOUND', 'HOLDING_IS_POSITION', 'BALANCE_UNAVAILABLE', 'LOW_LIQUIDITY', 'SUSPECTED_SPAM', 'NO_PRICE'];
    const unread = new Set(await Promise.all(codes.map(code => answer(health, { code }, { lastOutcome: 'CONDITION_UNKNOWN' }))));
    expect(unread.size).toBe(1);
    expect([...unread][0]).toContain('The health factor of your Aave V3 position on Base: Your wallet could not be read');
    // A read figure: its side of the threshold is in no field, no label and no sentence, with or without the rule's history.
    const read = { truth: 'TRUE', value: '1.04', observedAt: '2026-11-09T08:59:00.000Z', source: 'FLOFI_PORTFOLIO' }, held = async (ruleId?: string) => new Set(await Promise.all([[read, 'TRIGGERED', 1, 'TRUE'], [read, 'CONDITION_STILL_MET', 0, 'TRUE'], [{ ...read, truth: 'FALSE', value: '3' }, 'CONDITION_NOT_MET', 0, 'FALSE'],
      [{ ...read, truth: 'FALSE', value: null, code: 'POSITION_NO_DEBT' }, 'REARMED', 0, 'FALSE']].map(([leaf, lastOutcome, pending, truth]) => answer(health, leaf as object, { lastOutcome, pending, report: { truth } } as Partial<RuleView>, ruleId))));
    for (const seen of [await held(), await held(id('a'))]) {
      expect(seen.size).toBe(1);
      expect(JSON.parse([...seen][0]!)[0]).toMatchObject({ state: 'ACTIVE', lastOutcome: null, lastOutcomeLabel: 'Shown only in the FloFi app', pendingProposals: null, condition: { truth: null, comparisons: [{ metric: 'HEALTH_FACTOR', truth: null, withheld: true }] },
        explanation: expect.stringContaining('shown only in the FloFi app') });
    }
  });
});
