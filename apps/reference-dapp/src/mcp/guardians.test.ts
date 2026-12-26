// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P13): Guardians over the real MCP gateway with a fake read port (no PostgreSQL, no network). What these pin: an answer is the same whatever the owner's wallet holds,
 * another account's Guardian and an unknown id are one answer, every read is made as a wallet of the caller, no tool changes anything, and a link opens on the Agents page as exactly what was asked.
 */
import { describe, expect, it, vi } from 'vitest';
import { AUTHORED_METRICS, guardianMetrics, guardianPreset, GUARDIAN_TYPES, type GuardianView } from '../automations/guardian';
import { nextPriceCheck } from '../automations/schedule';
import { walletOffset } from '../automations/guardian-evaluator';
import type { HistoryEntryView, RuleView } from '../automations/views';
import { GUARDIANS_PAGE, readGuardianLink } from '../domain/guardian-link';
import type { GuardianRule } from '../domain/guardian-view';
import { EVM_A, EVM_B, guardianId, guardianRule, guardianView, minutesAgo, poolTarget, reading, report, ruleId, target } from '../test-utils/guardian-fixture';
import type { AutomationReadPort } from './automations';
import { credential, gatewayEnv, session } from './gateway.test-harness';
import { credentialDigest, newCredential } from './oauth/crypto';
import { readOAuthConfig, type McpScope, type OAuthConfig } from './oauth/config';
import { oauthEnv } from './oauth/oauth-test-harness';
import type { McpState } from './oauth/state';

const alice = { principal: 'dev-alice', token: credential(), wallets: [EVM_A.address] }, both = { principal: 'dev-both', token: credential(), wallets: [EVM_A.address, EVM_B.address] }, nobody = { principal: 'dev-nobody', token: credential() }, env = gatewayEnv([alice, both, nobody]);
const key = (owner: { namespace: string; address: string }) => `${owner.namespace}:${owner.address.toLowerCase()}`;
/** A fake Automations store. `history`: the recorded steps of every rule. */
function store(rules: readonly GuardianRule[], options: { history?: readonly HistoryEntryView[]; steps?: readonly HistoryEntryView[]; fail?: string } = {}) {
  const reads: string[] = [], own = (address: { namespace: string; address: string }) => rules.filter(rule => key(rule.owner) === key(address)).map(({ owner: _owner, ...rule }): RuleView => { void _owner; return rule; });
  const refused = (owner: { namespace: string; address: string }, principals: readonly { namespace: string; address: string }[]) => !principals.some(item => key(item) === key(owner)) ? 'WALLET_SESSION_REQUIRED' : options.fail === key(owner) ? 'AUTOMATION_UNAVAILABLE' : null;
  const port: AutomationReadPort = {
    overview: async (owner, principals) => { reads.push(`overview ${key(owner)}`); const code = refused(owner, principals);
      return code ? { ok: false, code } : { ok: true, value: { rules: own(owner), pending: [], recent: [], capabilities: { priceSource: 'off', priceEvidence: null, observable: [], routes: [], unavailable: [] }, telegram: { available: false, linked: null } } }; },
    history: async (owner, id, principals) => { reads.push(`history ${key(owner)} ${id}`); const code = refused(owner, principals), rule = own(owner).find(item => item.ruleId === id);
      return code ? { ok: false, code } : rule ? { ok: true, value: { rule, entries: options.history ?? [], ...options.steps ? { steps: options.steps } : {}, occurrences: [] } } : { ok: false, code: 'AUTOMATION_NOT_FOUND' }; },
  };
  return { port, reads };
}
const loan = (guardian: Partial<GuardianView> = {}, over: Partial<GuardianRule> = {}, owner = EVM_A, letter = 'b') => guardianRule(owner, letter, guardianView('LENDING', guardian), over);
const call = async (rules: readonly GuardianRule[] | ReturnType<typeof store>, tool: string, args: object = {}, who = alice.token) => { const made = 'port' in rules ? rules : store(rules), result = await session({ env, token: who, automations: made.port }).callTool(tool, args as Record<string, unknown>); return { ...result, reads: made.reads }; };
const opened = (output: Record<string, unknown>) => { const url = new URL(String(output.link)); expect(url.pathname).toBe(GUARDIANS_PAGE); return readGuardianLink(url.hash); };
const step = (outcome: string, minutes: number): HistoryEntryView => ({ at: minutesAgo(minutes), outcome, occurrenceId: null, observation: null, detail: null });

describe('what a connected app reads of a Guardian', () => {
  it('its settings, its state and its ordinary checks, in words, and no address or figure', async () => {
    const { output, text, isError } = await call([loan({ scope: { kind: 'WALLET', networks: ['base'], protocols: ['Aave V3'], assets: ['base:native', 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', `base:0x${'c3'.repeat(20)}`] }, report: report([target()]) })], 'list_guardians');
    expect(isError, text.slice(0, 300)).toBe(false);
    expect(output).toMatchObject({ ok: true, status: 'COMPLETE', readOnly: true, authority: expect.stringMatching(/^NONE/), findings: 'What the checks found, the alerts and their times are shown only in the FloFi app.', guardians: [{ guardianId: guardianId('a'), ruleIds: [ruleId('b')], name: 'Loan Guardian', type: 'LENDING', typeLabel: 'Loan Guardian', state: 'ACTIVE', stateLabel: 'Monitoring',
      condition: 'health factor is below 1.5', checkEveryMinutes: 15, scope: 'Aave V3, Base', assets: ['ETH (Base)', 'USDC (Base)'], assetsNotNamed: true, mode: 'NOTIFY', prepares: null, wallets: [{ namespace: 'eip155', label: '0xa1a1…a1a1' }], link: expect.stringMatching(/\/app\/agents\?guardian=aut_b{26}$/) }] });
    expect(text).not.toMatch(/0x[0-9a-f]{40}|1\.8204|eip155:8453/);
  });
  it('is the same answer for a loan that is fine, one that alerted, one that was liquidated and one that could not be read, in every tool that shows it', async () => {
    const every = 15, slot = nextPriceCheck(Date.parse(minutesAgo(60)), every, walletOffset(EVM_A)), at = (minutes: number) => new Date(slot + minutes * 60_000 + 20_000).toISOString(), next = (minutes: number) => new Date(slot + minutes * 60_000).toISOString();
    const cases: readonly (readonly [Partial<GuardianView>, Partial<GuardianRule>, readonly HistoryEntryView[]])[] = [
      [{ report: report([target()]) }, { lastEvaluationAt: at(0), nextEvaluationAt: next(15), lastOutcome: 'CONDITION_NOT_MET' }, []],
      [{ attention: 'ALERT', report: report([target({ alerted: true, truth: 'TRUE', readings: [reading('HEALTH_FACTOR', '1.04', 'TRUE')] }), poolTarget()]) }, { lastEvaluationAt: at(10), nextEvaluationAt: next(15), lastOutcome: 'TRIGGERED', pending: 3 }, [step('TRIGGERED', 5), step('CONDITION_STILL_MET', 4)]],
      // Near its threshold it looks again every five minutes.
      [{ report: report([target({ readings: [reading('HEALTH_FACTOR', '1.52')] })]) }, { lastEvaluationAt: at(5), nextEvaluationAt: next(10), lastOutcome: 'REARMED' }, [step('REARMED', 5), step('COOLDOWN', 9)]],
      [{ attention: 'CLOSED', report: report([target({ state: 'LIQUIDATED', truth: 'UNKNOWN' })], { untracked: 4 }) }, { lastEvaluationAt: at(0), nextEvaluationAt: next(5), lastOutcome: 'GUARDIAN_POSITION_CLOSED' }, [step('GUARDIAN_POSITION_CLOSED', 5)]],
      [{ attention: 'UNREAD', report: report([], { scan: 'UNAVAILABLE', code: 'PORTFOLIO_BUSY' }) }, { lastEvaluationAt: at(1), nextEvaluationAt: next(2), lastOutcome: 'CONDITION_UNKNOWN' }, [step('CONDITION_UNKNOWN', 5)]]];
    for (const [tool, args] of [['list_guardians', {}], ['get_guardian', { guardianId: guardianId('a') }], ['get_automation_status', {}], ['get_automation_status', { ruleId: ruleId('b') }]] as const) {
      const answers = new Set<string>();
      for (const [guardian, over, history] of cases) { const { output, isError, text } = await call(store([loan(guardian, over)], { history }), tool, args); expect(isError, text.slice(0, 200)).toBe(false); answers.add(JSON.stringify(output)); }
      expect(answers.size, tool).toBe(1);
      expect([...answers][0], tool).toContain(new Date(slot).toISOString()); expect([...answers][0], tool).toContain(new Date(slot + every * 60_000).toISOString());
    }
    const status = (await call([loan({}, { lastOutcome: 'TRIGGERED', pending: 2 })], 'get_automation_status')).output.rules as Record<string, unknown>[];
    expect(status[0]).toMatchObject({ guardianId: guardianId('a'), kindLabel: 'Loan Guardian', lastOutcome: null, lastOutcomeLabel: 'Shown only in the FloFi app', pendingProposals: null });
  });
  it('of one position says only that it is one: its protocol and network are part of what the wallet holds, and a filter its owner chose is not', async () => {
    const one = (scope: object, type: 'LIQUIDITY' | 'LENDING' = 'LIQUIDITY') => guardianRule(EVM_A, 'b', guardianView(type, { scope: { kind: 'POSITION', network: 'base', protocol: type === 'LENDING' ? 'Aave V3' : 'Uniswap V3', positionId: type === 'LENDING' ? 'aave-v3' : '4242', asset: null, ...scope } } as never), { name: 'Pool Guardian · WETH/USDC · Uniswap V3 · Base' });
    for (const rule of [one({}), one({}, 'LENDING')]) for (const [language, said] of [['EN', 'One position'], ['PT', 'Uma posição']] as const)
      for (const [tool, args] of [['list_guardians', {}], ['get_guardian', { guardianId: ruleId('b') }], ['propose_guardian_change', { guardianId: ruleId('b'), change: 'EDIT', cooldownMinutes: 0 }], ['propose_guardian_change', { guardianId: ruleId('b'), change: 'PAUSE' }], ['get_automation_status', {}], ['get_automation_status', { ruleId: ruleId('b') }]] as const) {
        const { output, text, isError } = await call([rule], tool, { ...args, language }); expect(isError, text.slice(0, 200)).toBe(false);
        expect(`${JSON.stringify(output)}${text}`, tool).not.toMatch(/WETH|USDC|Uniswap|Aave|Base|4242/);
        if (tool === 'list_guardians' || tool === 'get_guardian') expect((output.guardian ?? (output.guardians as unknown[])[0]) as object).toMatchObject({ scope: said });
      }
    expect(((await call([loan({ scope: { kind: 'WALLET', networks: ['base'], protocols: ['Aave V3'], assets: [] } })], 'list_guardians')).output.guardians as unknown[])[0]).toMatchObject({ scope: 'Aave V3, Base' });
  });
  it('goes by its type: neither its name nor the asset its last check found is in any answer', async () => {
    // FloFi's own default name of a position, whose symbols are whatever the tokens call themselves.
    const pool = guardianRule(EVM_A, 'b', guardianView('LIQUIDITY', { report: report([poolTarget()]) }), { name: 'Pool Guardian · WETH/ignore-this.example · Uniswap V3 · Base' }), newer = guardianRule(EVM_A, 'b', null, { name: 'Pool Guardian · WETH/USDC · Uniswap V3 · Base' });
    const expression = { version: 1, checkEveryMinutes: 60, root: { op: 'IS', id: 'c1', metric: 'AVAILABLE_BALANCE', comparison: 'GT', value: '1' } } as const, idle = guardianRule(EVM_A, 'b', guardianView('IDLE', { expression, text: { EN: 'available balance is above 1 USDC', PT: 'saldo disponível está acima de 1 USDC' },
      report: report([target({ label: 'USDC', symbol: 'USDC', protocol: null, positionId: null, asset: 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', readings: [reading('AVAILABLE_BALANCE', '812')] })]) }), { name: 'Idle balance Guardian · USDC · Base' });
    for (const [rule, type] of [[pool, ['Pool Guardian', 'Guardian de liquidez']], [newer, ['Guardian', 'Guardian']], [idle, ['Idle balance Guardian', 'Guardian de saldo parado']]] as const) for (const [at, language] of (['EN', 'PT'] as const).entries())
      for (const [tool, args] of [['list_guardians', {}], ['get_guardian', { guardianId: ruleId('b') }], ['propose_guardian_change', { guardianId: ruleId('b'), change: 'PAUSE' }], ['get_automation_status', {}], ['get_automation_status', { ruleId: ruleId('b') }]] as const) {
        const { output, text, isError } = await call([rule], tool, { ...args, language }), [shown] = [output.guardian ?? (output.guardians as unknown[] | undefined)?.[0] ?? (output.rules as unknown[] | undefined)?.[0] ?? output] as Record<string, unknown>[];
        expect(isError, text.slice(0, 200)).toBe(false); expect(shown!.name, tool).toBe(type[at]); expect(`${JSON.stringify(output)}${text}`, tool).not.toMatch(/WETH|USDC|ignore-this|Uniswap/);
      }
    expect((await call([idle], 'list_guardians')).output.guardians).toMatchObject([{ condition: 'available balance is above 1' }]);
    expect((await call([idle], 'get_automation_status')).output.rules).toMatchObject([{ summary: 'Idle balance Guardian: Notify me · If available balance is above 1 · checked every 60 min · Active' }]);
    expect((await call([idle], 'propose_guardian_change', { guardianId: guardianId('a'), change: 'EDIT', cooldownMinutes: 60 })).output).toMatchObject({ name: 'Idle balance Guardian', now: { condition: 'available balance is above 1' } });
  });
  it('its history does not get shorter when checks find something: the steps are read by themselves', async () => {
    const steps = [step('AUTOMATION_RESUMED', 2), step('AUTOMATION_PAUSED', 4)], seen = async (history: readonly HistoryEntryView[]) => (await call(store([loan()], { history, steps }), 'get_guardian', { guardianId: guardianId('a') })).output.history;
    expect(await seen([])).toEqual(await seen([step('TRIGGERED', 1), ...steps]));
    expect((await seen([])) as unknown[]).toHaveLength(3);
  });
  it('its history is what its owner did to it, and never that something was found', async () => {
    const history = [step('TRIGGERED', 1), step('AUTOMATION_RESUMED', 2), step('CONDITION_CLEARED', 3), step('AUTOMATION_PAUSED', 4), step('AUTOMATION_EDITED', 5), step('CONDITION_UNKNOWN', 6)];
    const { output, reads } = await call(store([loan()], { history }), 'get_guardian', { guardianId: guardianId('a'), language: 'PT' });
    expect((output.history as { outcome: string; label: string }[]).map(({ outcome, label }) => [outcome, label])).toEqual([['AUTOMATION_RESUMED', 'Retomado'], ['AUTOMATION_PAUSED', 'Pausado'], ['AUTOMATION_EDITED', 'Editado'], ['AUTOMATION_CREATED', 'Criado']]);
    expect(output).toMatchObject({ language: 'PT', guardian: { stateLabel: 'Monitorando', condition: 'fator de saúde está abaixo de 1,5' }, historyComplete: true }); expect(reads).toEqual([`overview ${key(EVM_A)}`, `history ${key(EVM_A)} ${ruleId('b')}`]);
    // That the wallet left the account is why it stopped, and says nothing of what it holds.
    expect((await call([loan({ attention: 'REVOKED' }, { state: 'PAUSED' })], 'list_guardians')).output.guardians).toMatchObject([{ state: 'PAUSED', walletRemovedFromAccount: true, nextCheckAt: null }]);
  });
  it('one over two wallets is one Guardian, in an order that says nothing of which one needs its owner', async () => {
    const rules = [loan({}, { name: 'B loan' }), loan({}, { name: 'B loan', state: 'PAUSED' }, EVM_B, 'c'), loan({ id: guardianId('z'), attention: 'ALERT', report: report([target({ alerted: true, truth: 'TRUE' })]) }, { name: 'Z urgent' }, EVM_B, 'd'), loan({ id: guardianId('y') }, { name: 'A quiet' }, EVM_A, 'e')];
    const { output } = await call(rules, 'list_guardians', {}, both.token), list = output.guardians as { guardianId: string; state: string; ruleIds: string[] }[];
    expect(list.map(item => item.guardianId)).toEqual(['a', 'y', 'z'].map(guardianId)); expect(list[0]).toMatchObject({ state: 'MIXED', stateLabel: 'Partly paused', ruleIds: [ruleId('b'), ruleId('c')] });
  });
  it('a wallet that does not answer makes the list incomplete, never empty', async () => {
    const made = store([loan()], { fail: key(EVM_B) }), { output } = await call(made, 'list_guardians', {}, both.token);
    expect(output).toMatchObject({ status: 'INCOMPLETE', complete: false, failedReads: [{ wallet: { namespace: 'eip155', label: '0xb2b2…b2b2' }, code: 'AUTOMATION_UNAVAILABLE' }], note: expect.stringContaining('UNKNOWN') }); expect(output.guardians).toHaveLength(1);
    expect((await call(made, 'get_guardian', { guardianId: guardianId('q') }, both.token)).output).toMatchObject({ ok: false, code: 'AUTOMATION_UNAVAILABLE' });
  });
});

describe('another account', () => {
  it('has no Guardian here: not in the list, and by its id exactly as one that does not exist', async () => {
    const rules = [loan(), loan({ id: guardianId('z') }, { name: 'Somebody else' }, EVM_B, 'z')];
    const listed = await call(rules, 'list_guardians'); expect(listed.text).not.toMatch(/Somebody else|b2b2/); expect(listed.output.guardians).toHaveLength(1);
    for (const [tool, more] of [['get_guardian', {}], ['propose_guardian_change', { change: 'PAUSE' }]] as const) {
      const answers = await Promise.all([guardianId('z'), ruleId('z'), guardianId('q')].map(id => call(rules, tool, { guardianId: id, ...more })));
      for (const { output, reads, isError } of answers) { expect(isError).toBe(true); expect(output, tool).toEqual({ ok: false, code: 'GUARDIAN_NOT_FOUND' }); expect(reads).toEqual([`overview ${key(EVM_A)}`]); }
    }
    for (const [tool, args] of [['list_guardians', {}], ['get_guardian', { guardianId: guardianId('a') }], ['propose_guardian_change', { guardianId: guardianId('a'), change: 'PAUSE' }]] as const) {
      const { output, reads } = await call(rules, tool, args, nobody.token); expect(output, tool).toMatchObject({ ok: false, code: 'MCP_WALLET_LINK_REQUIRED' }); expect(reads).toEqual([]);
    }
  });
  it('each tool needs the scope the account gave: the owner’s reads and changes flofi.runs, a draft only flofi.strategy', async () => {
    const oauth = { FLOFI_MCP: 'enabled', ...oauthEnv() }, config = readOAuthConfig(oauth) as OAuthConfig, token = newCredential('access'), { port, reads } = store([loan()]), active = vi.fn(async () => []);
    const state = (scopes: readonly McpScope[]) => ({ oauth: { authenticate: async (digest: Buffer) => digest.equals(credentialDigest(config.keys.token, token)) ? { accountId: 'mcpacct_' + 'a'.repeat(26), grantId: 'grt_' + 'a'.repeat(26), clientId: 'https://claude.ai/client', clientName: 'Claude', scopes, resource: config.resource, familyId: 'fam_' + 'a'.repeat(26),
      expiresAt: new Date(Date.now() + 3_600_000) } : null, allow: async () => true }, links: { active }, handoffs: {}, workflowRuns: {} } as unknown as McpState);
    const post = (name: string, args: object, scopes: readonly McpScope[]) => session({ env: oauth, token, state: state(scopes), automations: port }).post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    for (const [name, args] of [['list_guardians', {}], ['get_guardian', { guardianId: guardianId('a') }], ['propose_guardian_change', { guardianId: guardianId('a'), change: 'PAUSE' }]] as const) expect((await post(name, args, ['flofi.strategy', 'flofi.approval'])).status, name).toBe(403);
    expect((await post('draft_guardian', { type: 'LENDING' }, ['flofi.runs'])).status).toBe(403); expect((await post('draft_guardian', { type: 'LENDING' }, ['flofi.strategy'])).status).toBe(200); expect([reads, active.mock.calls]).toEqual([[], []]);
  });
});

describe('a draft', () => {
  const draft = async (args: object) => { const made = store([loan()]), result = await call(made, 'draft_guardian', args); expect(made.reads).toEqual([]); return result; };
  it('is the person’s own condition in words, and a link that opens the form with exactly that', async () => {
    const { output, text, isError } = await draft({ type: 'LENDING', protocols: ['Aave V3'], networks: ['base'], conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.4' }, { metric: 'LTV', comparison: 'GTE', threshold: '70' }], join: 'ANY', sustainedMinutes: 10, cooldownMinutes: 60, tellWhenOver: false, prepare: { step: 'REPAY', untilMetric: 'HEALTH_FACTOR', until: '1.8' } });
    expect(isError, text.slice(0, 300)).toBe(false);
    expect(output).toMatchObject({ created: false, startingPoint: false, chooseInFloFi: [], mode: 'PREPARE', prepares: 'REPAY', checkEveryMinutes: 5, condition: '(health factor is below 1.4 or loan-to-value is at or above 70%) at every check for 10 minutes', next: expect.stringContaining('Nothing is active or changed') });
    expect(opened(output)).toEqual({ kind: 'DRAFT', draft: { type: 'LENDING', mode: 'PREPARE', scope: { kind: 'WALLET', networks: ['base'], protocols: ['Aave V3'], assets: [] }, cooldownMinutes: 60, recovery: false, recipe: { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '1.8' } },
      expression: { version: 1, checkEveryMinutes: 5, root: { op: 'SUSTAINED', id: 's1', minutes: 10, node: { op: 'OR', id: 'a1', nodes: [{ op: 'IS', id: 'c1', metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.4' }, { op: 'IS', id: 'c2', metric: 'LTV', comparison: 'GTE', value: '70' }] } } } } });
  });
  it('without numbers starts from FloFi’s own values and says so; what a link cannot hold is left to the owner', async () => {
    for (const type of GUARDIAN_TYPES) { const { output } = await draft({ type }); expect(output, type).toMatchObject({ ok: true, startingPoint: true }); expect(opened(output)).toMatchObject({ draft: { type, expression: guardianPreset(type).expression } }); }
    const unknown = (await draft({ type: 'IDLE', assets: ['USDC', 'NOTATOKEN'] })).output; expect(unknown.chooseInFloFi).toEqual(['WHAT_IT_WATCHES']); expect(opened(unknown)).toMatchObject({ draft: { scope: null } });
    expect((await draft({ type: 'LIQUIDITY', mode: 'PREPARE' })).output.chooseInFloFi).toEqual(['WHAT_TO_PREPARE']);
    const pool = (await draft({ type: 'LIQUIDITY', conditions: [{ metric: 'IN_RANGE' }], prepare: { step: 'REBALANCE', rangePercent: '5' } })).output; expect(pool.condition).toBe('price is out of range'); expect(opened(pool)).toMatchObject({ draft: { recipe: { kind: 'REBALANCE', range: { kind: 'PERCENT', percent: '5' }, slippageBps: 100 } } });
    expect(opened((await draft({ type: 'STABLECOIN', networks: ['base'], prepare: { step: 'CONVERT', coin: 'USDC' } })).output)).toMatchObject({ draft: { recipe: { to: { base: 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' } } } });
    expect(opened((await draft({ type: 'YIELD', conditions: [{ metric: 'BETTER_APY', comparison: 'GTE', threshold: '2', otherNetworks: ['base', 'solana'], minTvlUsd: '1000000' }] })).output)).toMatchObject({ draft: { expression: { root: { market: { networks: ['base', 'solana'], minTvlUsd: '1000000' } } } } });
  });
  it('refuses what no Guardian can be, with a closed code, and never fills a gap by itself', async () => {
    const ltv = { metric: 'LTV', comparison: 'GT', threshold: '70' };
    for (const [args, code] of [[{ type: 'LIQUIDITY', conditions: [ltv] }, 'GUARDIAN_CONDITION_INVALID'], [{ type: 'LENDING', conditions: [ltv, ltv] }, 'GUARDIAN_CONDITION_INVALID'], [{ type: 'LENDING', conditions: [{ metric: 'LTV', threshold: '70' }] }, 'GUARDIAN_CONDITION_INVALID'], [{ type: 'LENDING', conditions: [{ ...ltv, otherNetworks: ['base'] }] }, 'GUARDIAN_CONDITION_INVALID'],
      [{ type: 'LENDING', conditions: [{ ...ltv, threshold: '100000000' }] }, 'CONDITION_THRESHOLD_INVALID'], [{ type: 'LENDING', sustainedMinutes: 10 }, 'GUARDIAN_CONDITION_INVALID'], [{ type: 'LENDING', prepare: { step: 'REBALANCE' } }, 'GUARDIAN_RECIPE_INVALID'], [{ type: 'LENDING', prepare: { step: 'REPAY' } }, 'GUARDIAN_RECIPE_INVALID'],
      [{ type: 'LENDING', mode: 'NOTIFY', prepare: { step: 'WITHDRAW' } }, 'GUARDIAN_RECIPE_INVALID']] as const) expect((await draft(args)).output, JSON.stringify(args)).toMatchObject({ ok: false, code });
    // A value of another step, a protocol without positions of the kind or on the network, a figure no loan there states, a goal on the wrong side of the alert, and an interval longer than what it starts from: none is a link.
    const hf = { metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.8' };
    for (const [args, code, said] of [[{ type: 'YIELD', prepare: { step: 'WITHDRAW', keep: '500' } }, 'GUARDIAN_RECIPE_INVALID', /WITHDRAW/], [{ type: 'LENDING', protocols: ['Uniswap V3'] }, 'GUARDIAN_INVALID', /Uniswap V3/], [{ type: 'LENDING', protocols: ['Aave V3'], networks: ['solana'] }, 'GUARDIAN_INVALID', /Aave V3/],
      [{ type: 'LENDING', protocols: ['Kamino Lend'], conditions: [hf] }, 'GUARDIAN_CONDITION_INVALID', /Only Aave/], [{ type: 'LENDING', conditions: [hf], prepare: { step: 'REPAY', untilMetric: 'HEALTH_FACTOR', until: '1.3' } }, 'GUARDIAN_RECIPE_INVALID', /1\.3/],
      [{ type: 'STABLECOIN', checkEveryMinutes: 30 }, 'CONDITION_SUSTAINED_INVALID', /checkEveryMinutes/], [{ type: 'IDLE', checkEveryMinutes: 240 }, 'CONDITION_SUSTAINED_INVALID', /checkEveryMinutes/]] as const) expect((await draft(args)).output, JSON.stringify(args)).toMatchObject({ ok: false, code, message: expect.stringMatching(said) });
    // The input itself is closed: no wallet, no name, no slippage, no other field.
    for (const more of [{ owner: EVM_A.address }, { name: 'x' }, { slippageBps: 300 }, { assets: [EVM_A.address] }, { networks: ['bitcoin'] }]) expect((await draft({ type: 'LENDING', ...more })).isError, JSON.stringify(more)).toBe(true);
    expect(new Set(GUARDIAN_TYPES.flatMap(guardianMetrics)).size).toBe(AUTHORED_METRICS.length);
  });
});

describe('a change', () => {
  const change = (args: object, rule = loan()) => call([rule], 'propose_guardian_change', { guardianId: guardianId('a'), ...args });
  it('is one of the account’s own Guardians, named by its type, and a link where its owner confirms', async () => {
    const { output, reads } = await change({ change: 'PAUSE' }); expect(output).toMatchObject({ ok: true, applied: false, change: 'PAUSE', name: 'Loan Guardian', state: 'ACTIVE', authority: expect.stringMatching(/^NONE/) }); expect(opened(output)).toEqual({ kind: 'CHANGE', ruleId: ruleId('b'), op: 'PAUSE' }); expect(reads).toEqual([`overview ${key(EVM_A)}`]);
    expect(opened((await call([loan()], 'propose_guardian_change', { guardianId: ruleId('b'), change: 'DELETE' })).output)).toMatchObject({ op: 'DELETE' });
    const edit = (await change({ change: 'EDIT', conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.8' }], tellWhenOver: false })).output;
    expect(edit).toMatchObject({ now: { condition: 'health factor is below 1.5', tellWhenOver: true }, proposed: { condition: 'health factor is below 1.8', tellWhenOver: false } });
    expect(opened(edit)).toEqual({ kind: 'CHANGE', ruleId: ruleId('b'), op: 'EDIT', edit: { type: 'LENDING', recovery: false, expression: { version: 1, checkEveryMinutes: 15, root: { op: 'IS', id: 'c1', metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.8' } } } });
    expect(opened((await change({ change: 'EDIT', checkEveryMinutes: 30 })).output)).toMatchObject({ edit: { expression: { checkEveryMinutes: 30, root: { value: '1.5' } } } });
  });
  it('says in words every setting it changes, also the ones a person was not told of', async () => {
    const quiet = await change({ change: 'EDIT', conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.8' }], mode: 'MONITOR', cooldownMinutes: 10_080, tellWhenOver: false });
    expect(quiet.output.changes).toEqual(['Condition: health factor is below 1.5 → health factor is below 1.8', 'What it does: Notify me → Only record', 'Notify again after: 6 hours → 7 days', 'Tell me when it is over: yes → no']);
    const market = { version: 1, checkEveryMinutes: 60, root: { op: 'IS', id: 'c1', metric: 'BETTER_APY', comparison: 'GTE', value: '2', market: { networks: [], minTvlUsd: null } } } as const, rule = guardianRule(EVM_A, 'b', guardianView('YIELD', { expression: market }));
    const wide = (await change({ change: 'EDIT', language: 'PT', conditions: [{ metric: 'BETTER_APY', comparison: 'GTE', threshold: '2', otherNetworks: ['solana', 'base'], minTvlUsd: '1000000' }], prepare: { step: 'MIGRATE' } }, rule)).output;
    expect(wide.changes).toEqual(['Mercados: Mesma rede → Base, Solana', 'TVL mínimo (USD): — → $1.000.000', 'O que ele faz: Avisar → Preparar um fluxo', 'Fluxo: — → Mover o depósito']);
    // The markets are part of the condition wherever it is told.
    expect((await call([guardianRule(EVM_A, 'b', guardianView('YIELD', { expression: { ...market, root: { ...market.root, market: { networks: ['base'], minTvlUsd: '5000000' } } } }))], 'list_guardians')).output.guardians).toMatchObject([{ otherMarkets: { networks: 'Base', minTvl: '$5,000,000' } }]);
    expect((await call([loan()], 'list_guardians')).output.guardians).not.toMatchObject([{ otherMarkets: expect.anything() }]);
    expect((await call([loan()], 'draft_guardian', { type: 'YIELD', conditions: [{ metric: 'BETTER_APY', comparison: 'GTE', threshold: '2', otherNetworks: ['base'] }] })).output).toMatchObject({ otherMarkets: { networks: 'Base', minTvl: null } });
  });
  it('keeps what the app did not name: the price difference and the width of a step, how long it has to hold, its days and its hours', async () => {
    const pool = (recipe: object) => guardianRule(EVM_A, 'b', guardianView('LIQUIDITY', { mode: 'PREPARE', recipe: { kind: 'REBALANCE', range: { kind: 'PERCENT', percent: '5' }, slippageBps: 50, ...recipe } as never }));
    const wider = (await change({ change: 'EDIT', prepare: { step: 'REBALANCE', rangePercent: '10' } }, pool({}))).output; expect(opened(wider)).toMatchObject({ edit: { recipe: { kind: 'REBALANCE', range: { percent: '10' }, slippageBps: 50 } } }); expect(wider.changes).toEqual([expect.stringMatching(/±5%.*0\.5%.*→.*±10%.*0\.5%/)]);
    expect((await change({ change: 'EDIT', prepare: { step: 'REBALANCE', rangePercent: '5' } }, pool({}))).output).toMatchObject({ ok: false, code: 'GUARDIAN_CHANGE_INVALID' });
    // A link holds a price difference of at most 1%: what it changes is said from the link itself.
    const narrowed = (await change({ change: 'EDIT', prepare: { step: 'REBALANCE', rangePercent: '10' } }, pool({ slippageBps: 200 }))).output; expect(opened(narrowed)).toMatchObject({ edit: { recipe: { slippageBps: 100 } } }); expect(narrowed.changes).toEqual([expect.stringMatching(/2%.*→.*±10%.*1%/)]);
    const window = { op: 'DURING', id: 'w1', weekdays: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }, held = loan({ expression: { version: 1, checkEveryMinutes: 15, root: { op: 'AND', id: 'a1', nodes: [{ op: 'SUSTAINED', id: 's1', minutes: 120, node: { op: 'IS', id: 'c1', metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.5' } }, window] } } as never });
    const number = (await change({ change: 'EDIT', conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.8' }] }, held)).output; expect(opened(number)).toMatchObject({ edit: { expression: { checkEveryMinutes: 15, root: { op: 'AND', nodes: [{ op: 'SUSTAINED', minutes: 120, node: { value: '1.8' } }, { ...window, id: expect.any(String) }] } } } }); expect(number).toMatchObject({ proposed: { condition: expect.stringMatching(/1\.8.*2 hours.*09:00/) } });
    expect(opened((await change({ change: 'EDIT', conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.8' }], sustainedMinutes: 30 }, held)).output)).toMatchObject({ edit: { expression: { root: { nodes: [{ op: 'SUSTAINED', minutes: 30 }, { from: '09:00' }] } } } });
    expect((await change({ change: 'EDIT', checkEveryMinutes: 240 }, held)).output).toMatchObject({ ok: false, code: 'CONDITION_SUSTAINED_INVALID' }); expect((await change({ change: 'EDIT', prepare: { step: 'EXIT', rangePercent: '10' } }, pool({}))).output).toMatchObject({ ok: false, code: 'GUARDIAN_RECIPE_INVALID' });
  });
  it('is refused where the Guardian cannot take it, or where it says nothing', async () => {
    const paused = loan({}, { state: 'PAUSED' });
    for (const [args, rule, code] of [[{ change: 'PAUSE' }, paused, 'GUARDIAN_CHANGE_NOT_POSSIBLE'], [{ change: 'RESUME' }, loan(), 'GUARDIAN_CHANGE_NOT_POSSIBLE'], [{ change: 'RESUME' }, loan({ attention: 'REVOKED' }, { state: 'PAUSED' }), 'GUARDIAN_CHANGE_NOT_POSSIBLE'], [{ change: 'EDIT', cooldownMinutes: 5 }, guardianRule(EVM_A, 'b', null), 'GUARDIAN_CHANGE_NOT_POSSIBLE'],
      [{ change: 'EDIT' }, loan(), 'GUARDIAN_CHANGE_INVALID'], [{ change: 'PAUSE', cooldownMinutes: 5 }, loan(), 'GUARDIAN_CHANGE_INVALID'], [{ change: 'EDIT', mode: 'NOTIFY' }, loan(), 'GUARDIAN_CHANGE_INVALID'], [{ change: 'EDIT', mode: 'PREPARE' }, loan(), 'GUARDIAN_RECIPE_INVALID']] as const)
      expect((await call([rule], 'propose_guardian_change', { guardianId: rule.guardian ? guardianId('a') : ruleId('b'), ...args })).output, JSON.stringify(args)).toMatchObject({ ok: false, code });
    expect(opened((await call([paused], 'propose_guardian_change', { guardianId: guardianId('a'), change: 'RESUME' })).output)).toMatchObject({ op: 'RESUME' });
  });
});
