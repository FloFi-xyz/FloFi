// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what the chat reads and changes of automations and Guardians is for the account its page was loaded for, or nothing is read or changed. The digest is the real one
 * (`server/conversation-scope.ts`); the session and the operations are doubles. A caller that names no account is answered exactly as before, without its session being read once more.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowOwner } from '../domain/saved-workflow';

const f = vi.hoisted(() => ({ session: 'acct_page' as string | null, sessionRead: vi.fn(), automation: vi.fn(), strategies: vi.fn(), createGuardian: vi.fn(), editGuardian: vi.fn(), changeGuardian: vi.fn(), guardianHistory: vi.fn(), previewGuardian: vi.fn(), prepareGuardian: vi.fn(), guardiansOf: vi.fn() }));
vi.mock('../accounts/account-host', () => ({ accountHost: async () => ({}), currentAccountSession: async (...given: unknown[]) => { f.sessionRead(...given); return f.session && { accountId: f.session }; } }));
vi.mock('../server/platform-state-host', () => ({ platformStateHost: async () => ({ db: {}, tenantId: 'default' }) }));
vi.mock('../server/session-principal', () => ({ currentWalletPrincipals: async () => [] }));
vi.mock('../server/automation-operation', () => ({ automationOperation: f.automation, automationAvailability: vi.fn() }));
vi.mock('../server/guardian-operation', () => ({ createGuardian: f.createGuardian, editGuardian: f.editGuardian, changeGuardian: f.changeGuardian, guardianHistory: f.guardianHistory, previewGuardian: f.previewGuardian, prepareGuardian: f.prepareGuardian, guardiansOf: f.guardiansOf }));
vi.mock('../server/strategy-performance', () => ({ readStrategies: f.strategies }));
const automations = await import('./automation-action'), guardians = await import('./guardian-action'), { GET } = await import('./api/guardians/route'), { conversationScopeKey, conversationScopeOf } = await import('../server/conversation-scope');

const owner: WorkflowOwner = { namespace: 'eip155', address: '0x' + 'a'.repeat(40) }, day = { frequency: 'DAILY', weekday: null, time: '07:00' } as const, rule = { ...owner, ruleId: 'aut_a' }, draft = {} as never;
const of = (account: string, tenant = 'default') => conversationScopeOf(conversationScopeKey(process.env), tenant, account);
const list = (...scope: readonly [string?]) => GET(new Request('https://flofi.test/api/guardians', { headers: scope[0] === undefined ? {} : { 'x-flofi-conversation-scope': scope[0] } })).then(response => response.json());
/** Every read and change of the chat, with the operation behind it. */
const calls: Readonly<Record<string, (...scope: readonly [string?]) => Promise<unknown>>> = {
  automationOverview: (...scope) => automations.automationOverview(owner, ...scope), createAutomation: (...scope) => automations.createAutomation(owner, {}, 'proposal', ...scope), editAutomation: (...scope) => automations.editAutomation(owner, 'aut_a', 1, {}, true, ...scope),
  changeAutomationState: (...scope) => automations.changeAutomationState(owner, 'aut_a', 1, 'PAUSE', ...scope), replaceAutomationSchedule: (...scope) => automations.replaceAutomationSchedule(owner, 'aut_a', 1, day, ...scope), automationHistory: (...scope) => automations.automationHistory(owner, 'aut_a', ...scope),
  openAutomationOccurrence: (...scope) => automations.openAutomationOccurrence(owner, 'occ_a', ...scope), dismissAutomationOccurrence: (...scope) => automations.dismissAutomationOccurrence(owner, 'occ_a', ...scope),
  createGuardian: (...scope) => guardians.createGuardian(draft, [owner], 'proposal', ...scope), editGuardian: (...scope) => guardians.editGuardian([], draft, ...scope), changeGuardian: (...scope) => guardians.changeGuardian([], 'PAUSE', ...scope), guardianHistory: (...scope) => guardians.guardianHistory(rule, ...scope),
  prepareGuardian: (...scope) => guardians.prepareGuardian(owner, {} as never, ...scope), 'GET /api/guardians': list, strategiesPerformance: (...scope) => automations.strategiesPerformance(...scope) };
const operations = [f.automation, f.strategies, f.createGuardian, f.editGuardian, f.changeGuardian, f.guardianHistory, f.prepareGuardian, f.guardiansOf], ran = () => operations.reduce((sum, operation) => sum + operation.mock.calls.length, 0);
beforeEach(() => { f.session = 'acct_page'; f.sessionRead.mockReset(); vi.stubEnv('FLOFI_SESSION_SECRET', 's'.repeat(40)); for (const operation of operations) operation.mockReset().mockResolvedValue({ ok: true, value: 'done' }); });
afterEach(() => { vi.unstubAllEnvs(); });

describe.each(Object.keys(calls))('%s', name => {
  const call = calls[name]!;
  it('is answered for the account of the page', async () => { expect(await call(of('acct_page'))).toEqual({ ok: true, value: 'done' }); expect(ran()).toBe(1); });
  it('does nothing with another account signed in, nor for another deployment\'s page', async () => {
    for (const scope of [of('acct_other'), of('acct_page', 'other'), 'x', '']) expect(await call(scope), scope).toEqual({ ok: false, code: 'ACCOUNT_SESSION_CHANGED' });
    expect(ran()).toBe(0);
  });
  it('with nobody signed in any more, the wallet proves itself as it always did', async () => { f.session = null; expect(await call(of('acct_page'))).toEqual({ ok: true, value: 'done' }); });
  it('does nothing when it cannot tell whose session this is', async () => { f.sessionRead.mockImplementation(() => { throw new Error('connect ECONNREFUSED 10.0.0.5:5432'); }); expect(await call(of('acct_page'))).toEqual({ ok: false, code: 'AUTOMATION_UNAVAILABLE' }); expect(ran()).toBe(0); });
  it('without an account named, it is what it always was', async () => { f.session = 'acct_other'; expect(await call()).toEqual({ ok: true, value: 'done' }); expect(f.sessionRead).not.toHaveBeenCalled(); });
});
it('what a caller names is only compared: the operation is given its own arguments and never the account', async () => {
  const scope = of('acct_page'); for (const call of Object.values(calls)) await call(scope);
  expect(JSON.stringify(operations.map(operation => operation.mock.calls))).not.toContain(scope);
});
