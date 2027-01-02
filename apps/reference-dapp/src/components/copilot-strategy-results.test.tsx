// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001 (P02): the chat's card for "how did my ETH strategy do?" and "compare my two strategies", from the call a model makes. What the conversation keeps of it holds no
// name and no figure.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { pointedAt, type AutomationReport, type RuleMemory } from '../domain/automation-changes';
import type { ManageCall } from '../domain/automation-rules';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import { automationToolCall } from '../server/copilot-automation-tools';
import { HookHarness } from '../test-utils/hook-harness';
import { STRATEGY_FACTS as facts, strategyFixture } from '../test-utils/strategy-fixture';

const f = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks, useId: () => 'card' }));
vi.mock('../app/automation-action', () => ({ strategiesPerformance: f.read }));
const { CopilotStrategyResults } = await import('./copilot-strategy-results');

const [eth, sol, idle] = [strategyFixture(facts.eth), strategyFixture(facts.sol), strategyFixture(facts.idle)];
let host: HookHarness, reports: AutomationReport[];
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); host = new HookHarness(); reports = []; f.read.mockReset().mockResolvedValue({ ok: true, value: { strategies: [sol, eth, idle], wallets: 1, unread: 0 } }); });
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); });
/** The card of what a model asks for, after its read answered. */
async function ask(target: object, { memory, scope }: { readonly memory?: RuleMemory | undefined; readonly scope?: string } = {}) {
  const read = automationToolCall('manage_automations', JSON.stringify({ op: 'PERFORMANCE', target })); if (!read?.ok) throw new Error('call');
  // The conversation pins what "it" or a number meant when it was asked (`automationAsk`).
  const call = read.call as ManageCall, meant = memory && pointedAt(call.target, memory);
  const render = () => host.render(() => renderToStaticMarkup(<CopilotStrategyResults call={meant ? { ...call, meant } : call} memory={memory} scope={scope} onReport={report => reports.push(report)} dismiss={vi.fn()}/>));
  render(); for (let i = 0; i < 3; i++) { for (let n = 0; n < 20; n++) await Promise.resolve(); render(); }
  const html = render(); return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), names: [...html.matchAll(/<strong>(Weekly ETH|SOL dips|Monthly BTC)<\/strong>/g)].map(match => match[1]) };
}
const ref = (ruleId: string) => ({ owner: `eip155:0x${'1'.repeat(40)}`, ruleId });

describe('what was asked', () => {
  it('"how did my ETH strategy do?": that one, open, and it is what "it" means from then on', async () => {
    const { html, names, text } = await ask({ asset: 'ETH' }); expect(names).toEqual(['Weekly ETH']); expect(html).toContain('<details open="">'); expect(text).toContain('Net result');
    expect(reports).toEqual([{ text: null, recall: 'Flofi put a card on screen with how their strategies did, or why that could not be read. Its figures are not in this transcript.', memory: { places: [], last: ref('aut_a') } }]);
  });
  it('"compare my strategies": every one, the best first, the one that did nothing last, and the order is what "the 2nd" means', async () => {
    const { names, text } = await ask({ all: true }); expect(names).toEqual(['Weekly ETH', 'SOL dips', 'Monthly BTC']); expect(text).toContain('For the time invested:'); expect(text).toContain('Nothing carried out yet.');
    expect(reports[0]!.memory).toEqual({ places: [ref('aut_a'), ref('aut_s'), ref('aut_i')], last: null }); expect(JSON.stringify(reports)).not.toMatch(/Weekly|SOL dips|\$|%/);
  });
  it('by what they call it, its kind, its place, or as the one of before', async () => {
    const memory = { places: [ref('aut_i'), ref('aut_s')], last: ref('aut_i') };
    for (const [target, names] of [[{ name: 'sol DIPS' }, ['SOL dips']], [{ kind: 'CONDITION' }, ['SOL dips']], [{ place: '2' }, ['SOL dips']], [{}, ['Monthly BTC']]] as const) { expect((await ask(target, { memory })).names, JSON.stringify(target)).toEqual(names); host.unmount(); host = new HookHarness(); }
  });
  it('one they do not have is said, with the ones they do', async () => {
    const { names, text } = await ask({ asset: 'AVAX' }); expect(text).toContain('None of these fits that:'); expect(names).toHaveLength(3); expect(reports[0]!.recall).toBe('Flofi told the user that none of their saved automations fits that request.');
  });
  it('a number without a list, one that is not what they also said, and "it" when that is an alert name none: what there is comes with that said, never as the answer', async () => {
    const list = { places: [ref('aut_i'), ref('aut_s')], last: null };
    for (const [target, memory] of [[{ place: '2' }, undefined], [{ place: '9' }, list], [{ place: '2', asset: 'ETH' }, list], [{}, { places: [], last: ref('aut_alert') }]] as const) { const { names, text } = await ask(target, { memory }); expect(text, JSON.stringify(target)).toContain('None of these fits that:'); expect(names).toHaveLength(3); host.unmount(); host = new HookHarness(); }
    expect((await ask({})).text).not.toContain('None of these fits that:');
  });
  it('with a wallet unread, or strategies left out, nobody says that none fits; what was listed meanwhile stays the list', async () => {
    f.read.mockResolvedValue({ ok: true, value: { strategies: [sol], wallets: 2, unread: 1 } }); const { text } = await ask({ asset: 'ETH' }); expect(text).toContain('Some wallets could not be read now.'); expect(text).toContain('Retry'); expect(reports[0]!.recall).toContain('put a card on screen'); host.unmount(); host = new HookHarness(); reports = [];
    f.read.mockResolvedValue({ ok: true, value: { strategies: [], wallets: 1, unread: 1 } }); expect((await ask({})).text).not.toContain('No strategy yet.'); expect(reports[0]!.recall).toContain('put a card on screen'); host.unmount(); host = new HookHarness(); reports = [];
    f.read.mockResolvedValue({ ok: true, value: { strategies: [eth, sol], wallets: 1, unread: 0 } }); const list = { places: [ref('aut_s'), ref('aut_a')], last: null }; await ask({ asset: 'ETH' }, { memory: list }); expect(reports[0]!.memory).toEqual({ places: list.places, last: ref('aut_a') });
  });
  it('a wallet that is connected or verified while it is open is read, without another question', async () => {
    f.read.mockResolvedValue({ ok: true, value: { strategies: [], wallets: 0, unread: 0 } }); expect((await ask({})).text).toContain('Connect a wallet to see its strategies.'); const before = f.read.mock.calls.length;
    window.dispatchEvent(new Event(WALLET_PROOF_CHANGED)); await ask({}); expect(f.read.mock.calls.length).toBeGreaterThan(before);
  });
  it('no strategy, no wallet and a read that failed each say so; nothing is told of what was not shown', async () => {
    f.read.mockResolvedValue({ ok: true, value: { strategies: [], wallets: 1, unread: 0 } }); expect((await ask({})).text).toContain('No strategy yet.'); host.unmount(); host = new HookHarness(); reports = [];
    f.read.mockResolvedValue({ ok: false, code: 'ACCOUNT_SESSION_CHANGED' }); const other = await ask({}, { scope: 'page' }); expect(f.read).toHaveBeenLastCalledWith('page'); expect(other.text).toContain('signed in to another account'); expect(other.text).not.toContain('Retry'); expect(reports).toEqual([]);
  });
});
