// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AI-ORCHESTRATION-001: the chat's card for saved automations, from a request in closed fields. It reads every wallet the page holds, never shows a Guardian as an automation, writes only on a
// button, and tells the conversation what happened in a line that names nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { validateAutomationInput, type AutomationInput } from '../automations/definition';
import type { OccurrenceView, RuleView } from '../automations/views';
import type { AutomationReport } from '../domain/automation-changes';
import { ANY_RULE, readAutomationCall, type ChangeCall, type ManageCall, type RuleTarget } from '../domain/automation-rules';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { deferred, HookHarness } from '../test-utils/hook-harness';
import { fixtureSnapshot, FIXTURE_EVM, FIXTURE_SOLANA } from '../test-utils/portfolio-snapshot-fixture';
import { CopilotAutomationCalls, type CopilotAutomationCallsProps } from './copilot-automation-calls';

const f = vi.hoisted(() => ({ overview: vi.fn(), history: vi.fn(), state: vi.fn(), edit: vi.fn(), replace: vi.fn(), open: vi.fn(), dismiss: vi.fn(), markets: vi.fn() }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks, useId: () => 'card' }));
vi.mock('../app/automation-action', () => ({ automationOverview: f.overview, automationHistory: f.history, changeAutomationState: f.state, editAutomation: f.edit, replaceAutomationSchedule: f.replace, openAutomationOccurrence: f.open, dismissAutomationOccurrence: f.dismiss }));
vi.mock('../app/automation-reads', () => ({ conditionMarkets: f.markets }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ language: 'EN', t: (value: string, ...args: unknown[]) => value.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)])) }) }));
vi.mock('./wallet-proof', () => ({ WalletProof: () => 'VERIFY_WALLET' }));

const evm: WorkflowOwner = { namespace: 'eip155', address: FIXTURE_EVM }, solana: WorkflowOwner = { namespace: 'solana', address: FIXTURE_SOLANA }, LIMITS = { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null };
const route = { kind: 'ROUTE' as const, asset: 'ETH' as const, side: 'BUY' as const, network: 'base' as const, amount: '10', slippageBps: 100 };
const DCA: AutomationInput = { version: 1, kind: 'SCHEDULED_DCA', name: 'Weekly ETH', schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'Europe/Lisbon' }, action: route, limits: { ...LIMITS, maxAmountPerExecution: '10' }, expiresAt: null };
const ALERT: AutomationInput = { version: 1, kind: 'PRICE_TRIGGER', name: 'Dips', timezone: 'Europe/Lisbon', expression: { version: 1, checkEveryMinutes: 15, root: { op: 'AND', id: 'g4', nodes: [{ op: 'IS', id: 'c8', metric: 'PRICE', comparison: 'LT', value: '3000', subject: { asset: 'ETH' } }, { op: 'IS', id: 'c2', metric: 'PRICE', comparison: 'LT', value: '90000', subject: { asset: 'BTC' } }] } }, action: null, limits: LIMITS, expiresAt: null };
function rule(letter: string, input: AutomationInput, more: Partial<RuleView> = {}): RuleView {
  const valid = validateAutomationInput(input, Date.now()); if (!valid.ok) throw new Error(valid.code); const { definition: d, action } = valid.value;
  return { telegramEnabled: true, ...action?.kind === 'ROUTE' ? { editRoute: action } : {}, ruleId: `aut_${letter}`, name: input.name, kind: input.kind, state: 'ACTIVE', executionMode: 'CONFIRM_EACH_TIME', authorizationId: null, version: 4, timezone: valid.value.timezone, schedule: d.schedule && { frequency: d.schedule.frequency, weekday: d.schedule.weekday, time: d.schedule.time }, condition: null,
    ...d.expression ? { expression: d.expression } : {}, watch: d.watch, limits: d.limits, action: action?.kind === 'ROUTE' ? { network: action.network, networkLabel: 'Base', inputAsset: 'USDC', outputAsset: 'ETH', amount: action.amount, slippageBps: 100, side: 'BUY', fundsClass: 'REAL_FUNDS' } : null, source: null, nextEvaluationAt: null, lastEvaluationAt: null, lastOutcome: null, lastObservation: null,
    armed: null, attention: null, expiresAt: null, createdAt: '2026-12-01T00:00:00.000Z', pending: 0, ...more };
}
const weekly = rule('a', DCA), dips = rule('b', ALERT), guardian = rule('g', ALERT, { name: 'My loans', guardian: null });
const waiting = (id: string, more: Partial<OccurrenceView> = {}): OccurrenceView => ({ occurrenceId: id, ruleId: 'aut_a', ruleName: 'Weekly ETH', kind: 'SCHEDULE', state: 'PENDING_OWNER', dueAt: '2026-12-21T09:00:00.000Z', expiresAt: '2026-12-22T09:00:00.000Z', action: weekly.action, observations: [], outcome: null, decidedAt: null, approval: null, notifications: [], ...more });
const overview = (rules: readonly RuleView[], pending: readonly OccurrenceView[] = []) => ({ ok: true, value: { rules, pending } });

type Element = ReactElement<{ children?: ReactNode; disabled?: boolean; href?: string; onClick?: () => void; onChange?: () => void }>;
function nodes(value: ReactNode): Element[] { return Array.isArray(value) ? value.flatMap(nodes) : isValidElement(value) ? [value as Element, ...nodes((value as Element).props.children)] : []; }
function textOf(value: ReactNode): string { return Array.isArray(value) ? value.map(textOf).join('') : isValidElement(value) ? textOf((value as Element).props.children) : value == null || value === false || value === true ? '' : String(value); }
const buttons = (tree: ReactNode) => nodes(tree).filter(node => node.type === 'button'), button = (tree: ReactNode, label: string) => buttons(tree).find(node => textOf(node) === label);
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
let host: HookHarness, reports: AutomationReport[];
beforeEach(() => { host = new HookHarness(); reports = []; vi.resetAllMocks(); f.overview.mockImplementation(async (owner: WorkflowOwner) => overview(owner.namespace === 'eip155' ? [weekly, dips, guardian] : [])); f.history.mockResolvedValue({ ok: false, code: 'X' }); });
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); });
const manage = (op: ManageCall['op'], target: Partial<RuleTarget> = {}): ManageCall => ({ op, target: { ...ANY_RULE, ...target } });
const change = (changes: readonly Record<string, unknown>[], target: Record<string, unknown> = {}): ChangeCall => { const read = readAutomationCall({ op: 'CHANGE', target, changes }); if (!read.ok) throw new Error(read.detail); return read.call as ChangeCall; };
/** The card as it is after everything it started has answered. */
async function show(call: CopilotAutomationCallsProps['call'], more: Partial<CopilotAutomationCallsProps> = {}) {
  const render = () => host.render(() => CopilotAutomationCalls({ call, principals: [{ owner: evm }], onReport: report => reports.push(report), dismiss: vi.fn(), ...more })); render(); for (let i = 0; i < 4; i++) { await flush(); render(); }
  return { tree: render, press: async (label: string) => { const found = button(render(), label); if (!found) throw new Error(`${label}: ${buttons(render()).map(textOf).join(' | ')}`); found.props.onClick!(); for (let i = 0; i < 4; i++) { await flush(); render(); } }, pick: async (at: number) => { nodes(render()).filter(node => node.type === 'input')[at]!.props.onChange!(); for (let i = 0; i < 4; i++) { await flush(); render(); } } };
}

describe('whose it is, and what its buttons look like', () => {
  const variant = (tree: ReactNode, label: string) => (button(tree, label)!.props as unknown as Record<string, unknown>)['data-variant'];
  it('deleting one or all of them is in the tone of every other deletion; pausing is not', async () => {
    const one = await show(manage('ARCHIVE', { name: 'Dips' })); expect(variant(one.tree(), 'Archive (delete)')).toBe('destructive'); host.unmount(); host = new HookHarness();
    const all = await show(manage('ARCHIVE', { all: true })); const [first] = buttons(all.tree()); expect(textOf(first)).toMatch(/2/); expect((first!.props as unknown as Record<string, unknown>)['data-variant']).toBe('destructive'); host.unmount(); host = new HookHarness();
    const pause = await show(manage('PAUSE', { name: 'Dips' })); expect(variant(pause.tree(), 'Pause')).toBe('primary');
  });
  it('every read and change names the account of the page, when the chat gives it', async () => {
    f.state.mockResolvedValue({ ok: true, value: { ...dips, state: 'PAUSED' } }); f.edit.mockResolvedValue({ ok: true, value: dips }); f.dismiss.mockResolvedValue({ ok: true, value: {} }); const scope = 'page';
    const paused = await show(manage('PAUSE', { name: 'Dips' }), { scope }); await paused.press('Pause'); expect(f.overview).toHaveBeenLastCalledWith(evm, scope); expect(f.state).toHaveBeenCalledExactlyOnceWith(evm, 'aut_b', 4, 'PAUSE', scope); host.unmount(); host = new HookHarness();
    await show(manage('STATUS', { name: 'Dips' }), { scope }); expect(f.history).toHaveBeenLastCalledWith(evm, 'aut_b', scope); host.unmount(); host = new HookHarness();
    const renamed = await show(change([{ type: 'RENAME', name: 'Lower dips' }], { name: 'Dips' }), { scope }); await renamed.press('Save changes'); expect(f.edit.mock.calls.at(-1)!.at(-1)).toBe(scope); host.unmount(); host = new HookHarness();
    f.overview.mockResolvedValue(overview([weekly], [waiting('occ_1')])); const pending = await show(manage('PENDING'), { scope }); await pending.press('Dismiss'); expect(f.dismiss).toHaveBeenCalledExactlyOnceWith(evm, 'occ_1', scope);
  });
  it('with another account signed in it says so once, for the page and not for each wallet, and shows nothing of the other one', async () => {
    f.overview.mockResolvedValue({ ok: false, code: 'ACCOUNT_SESSION_CHANGED' }); const { tree } = await show(manage('LIST'), { principals: [{ owner: evm }, { owner: solana }], scope: 'page' });
    expect(textOf(tree()).match(/signed in to another account/g)).toHaveLength(1); expect(textOf(tree())).not.toMatch(/could not read the automations of|no saved automations/);
    host.unmount(); host = new HookHarness(); f.overview.mockResolvedValue(overview([dips])); f.state.mockResolvedValue({ ok: false, code: 'ACCOUNT_SESSION_CHANGED' }); const pause = await show(manage('PAUSE', { name: 'Dips' }), { scope: 'page' }); await pause.press('Pause');
    expect(textOf(pause.tree())).toContain('This browser is now signed in to another account. Reload the page.'); expect(textOf(pause.tree())).not.toContain('ACCOUNT_SESSION_CHANGED');
  });
});
describe('what it reads', () => {
  it('lists the automations of every wallet, numbered, Guardians apart, and the numbers are what "the 2nd" means', async () => {
    const sol = rule('s', { ...DCA, name: 'Weekly SOL', action: { ...route, asset: 'SOL', network: 'solana' } } as AutomationInput, { state: 'PAUSED' }); f.overview.mockImplementation(async (owner: WorkflowOwner) => overview(owner.namespace === 'eip155' ? [weekly, dips, guardian] : [sol]));
    const { tree } = await show(manage('LIST'), { principals: [{ owner: evm }, { owner: solana }, { owner: evm }] }), text = textOf(tree()); expect(f.overview).toHaveBeenCalledTimes(2); expect(text).toContain('Weekly ETH'); expect(text).toContain('Weekly SOL'); expect(text).toContain('0x1111…1111'); expect(text).not.toContain('My loans'); expect(buttons(tree()).map(textOf)).toEqual(['Close']);
    expect(reports).toEqual([{ text: null, recall: 'Flofi showed the user their saved automations.', memory: { places: [{ owner: `eip155:${FIXTURE_EVM}`, ruleId: 'aut_a' }, { owner: `eip155:${FIXTURE_EVM}`, ruleId: 'aut_b' }, { owner: `solana:${FIXTURE_SOLANA}`, ruleId: 'aut_s' }], last: null } }]); expect(f.state).not.toHaveBeenCalled();
  });
  it('a wallet that did not answer is said, never shown as having none; one that has to be verified offers it', async () => {
    f.overview.mockImplementation(async (owner: WorkflowOwner) => { if (owner.namespace === 'solana') throw new Error('network'); return { ok: false, code: 'WALLET_SESSION_REQUIRED' }; });
    const { tree } = await show(manage('LIST'), { principals: [{ owner: evm, proof: { proven: null } as never }, { owner: solana }] }); expect(nodes(tree()).some(node => typeof node.type === 'function' && node.key === `eip155:${FIXTURE_EVM}`)).toBe(true); expect(textOf(tree())).toContain('FloFi could not read the automations of 7xKXtg…gAsU now.'); expect(textOf(tree())).not.toContain('no saved automations');
  });
  it('explains the one that is asked about, by what the person called it, and keeps no name of it in the transcript', async () => {
    f.history.mockResolvedValue({ ok: true, value: { rule: weekly, entries: [{ at: '2026-12-21T09:00:00.000Z', outcome: 'LIMIT_BLOCKED', occurrenceId: null, observation: null, detail: { code: 'LIMIT_PERIOD_AMOUNT' } }], occurrences: [] } });
    const { tree } = await show(manage('WHY_NOT_RUN', { asset: 'eth', kind: 'RECURRING_TRADE' })); expect(f.history).toHaveBeenCalledWith(evm, 'aut_a'); expect(textOf(tree())).toContain('No proposal of this automation is recorded.'); expect(reports).toEqual([{ text: null, recall: 'Flofi told the user why one of their saved automations did or did not run.', memory: { places: [], last: { owner: `eip155:${FIXTURE_EVM}`, ruleId: 'aut_a' } } }]);
    host.unmount(); host = new HookHarness(); const past = await show(manage('HISTORY', { kind: 'RECURRING_TRADE' })); expect(textOf(past.tree())).toContain('Blocked by a limit — no proposal');
  });
  it('what waits is there with its two buttons: it opens the review, or is dismissed; a Guardian alert is a link to its own page', async () => {
    const assign = vi.fn(); vi.stubGlobal('window', { location: { assign } }); f.overview.mockResolvedValue(overview([weekly, guardian], [waiting('occ_1'), waiting('occ_2', { action: null, kind: 'WATCH', observations: [{ asset: 'ETH', priceUsd: '2950.5', observedAt: 'x', source: 'CHAINLINK', evidence: 'PUBLIC_READ_ONLY' }] }), waiting('occ_3', { ruleId: 'aut_g', guardian: { targets: [], prepare: null } })]));
    f.dismiss.mockResolvedValue({ ok: true, value: {} }); f.open.mockResolvedValue({ ok: true, value: { approvalUrl: '/approve/x', expiresAt: 'y' } }); const { tree, press } = await show(manage('PENDING')); expect(textOf(tree())).toContain('Prepare 10 USDC → ETH on Base'); expect(textOf(tree())).toContain('ETH $2,950.50'); expect(nodes(tree()).find(node => node.props.href === '/app/agents')).toBeDefined();
    await press('Dismiss'); expect(f.dismiss).toHaveBeenCalledExactlyOnceWith(evm, 'occ_1'); expect(button(tree(), 'Review in FloFi')).toBeUndefined(); expect(reports.at(-1)).toEqual({ text: null, recall: 'Flofi dismissed a waiting proposal after the user pressed the button.' });
    host.unmount(); host = new HookHarness(); const again = await show(manage('PENDING')); await again.press('Review in FloFi'); expect(f.open).toHaveBeenCalledWith(evm, 'occ_1'); expect(assign).toHaveBeenCalledWith('/approve/x'); expect(JSON.stringify(reports)).not.toContain('/approve');
  });
  it('without a wallet it says so and reads nothing', async () => { const { tree } = await show(manage('LIST'), { principals: [] }); expect(textOf(tree())).toContain('Connect a wallet'); expect(f.overview).not.toHaveBeenCalled(); });
});

const UNCONFIRMED = 'The answer did not arrive, so it is not certain that this was done. Try again: it will not be done twice.';
describe('after a write that failed, the automations are read again', () => {
  const later = (input: AutomationInput, more: Partial<RuleView> = {}) => rule('b', input, { version: 5, ...more }), raise = change([{ type: 'VALUE', about: { asset: 'ETH' }, op: 'INCREASE', value: '100', unit: 'USD' }], { kind: 'CONDITION' });
  const at = (value: string) => { const moved = structuredClone(ALERT) as unknown as { expression: { root: { nodes: { value: string }[] } } }; moved.expression.root.nodes[0]!.value = value; return moved as unknown as AutomationInput; };
  const answers = (code: string | null, now: readonly RuleView[] | null) => async () => { f.overview.mockImplementation(async () => { if (!now) throw new Error('network'); return overview(now); }); if (code) return { ok: false, code }; throw new Error('network'); };
  it('one whose answer was lost and that was done is said to be done, and a change by some more is never made twice', async () => {
    f.state.mockImplementationOnce(answers(null, [weekly, later(ALERT, { state: 'PAUSED' })])); const paused = await show(manage('PAUSE', { name: 'Dips' })); await paused.press('Pause'); expect(reports.at(-1)).toMatchObject({ text: 'Paused: Dips.', recall: 'Flofi paused a saved automation after the user pressed the button.' }); expect(button(paused.tree(), 'Pause')).toBeUndefined();
    host.unmount(); host = new HookHarness(); f.state.mockImplementationOnce(answers(null, [weekly])); f.overview.mockResolvedValue(overview([weekly, dips])); const gone = await show(manage('ARCHIVE', { name: 'Dips' })); await gone.press('Archive (delete)'); expect(reports.at(-1)).toMatchObject({ text: 'Archived: Dips.' });
    host.unmount(); host = new HookHarness(); f.overview.mockResolvedValue(overview([weekly, dips])); f.edit.mockImplementationOnce(answers(null, [weekly, later(at('3100'))])); const raised = await show(raise); await raised.press('Save changes');
    expect(f.edit).toHaveBeenCalledOnce(); expect(reports.at(-1)!.text).toMatch(/^Saved: .*\$3,100/); expect(textOf(raised.tree())).not.toContain('$3,200'); expect(button(raised.tree(), 'Save changes')).toBeUndefined();
  });
  it('one that changed meanwhile is shown as it is now, and the next press is of that version', async () => {
    f.edit.mockImplementationOnce(answers('AUTOMATION_VERSION_CONFLICT', [weekly, later(at('2500'))])).mockResolvedValue({ ok: true, value: dips }); const { tree, press } = await show(raise); await press('Save changes');
    expect(textOf(tree())).toContain('changed in another session'); expect(textOf(tree())).toContain('$2,600'); expect(textOf(tree())).not.toContain('$3,100'); await press('Save changes'); expect(f.edit.mock.calls[1]!.slice(0, 3)).toEqual([evm, 'aut_b', 5]); expect(JSON.stringify(f.edit.mock.calls[1]![3])).toContain('"2600"');
  });
  it('when they cannot be read either, the card stays as it was: pressed again it is of the version that was shown', async () => {
    f.state.mockImplementationOnce(answers(null, null)).mockResolvedValue({ ok: true, value: dips }); const { tree, press } = await show(manage('PAUSE', { name: 'Dips' })); await press('Pause'); expect(textOf(tree())).toContain(UNCONFIRMED); expect(textOf(tree())).toContain('Dips'); await press('Pause'); expect(f.state.mock.calls.map(call => call.slice(1, 3))).toEqual([['aut_b', 4], ['aut_b', 4]]);
    // Refused then for its version, and still not read: it may be the first press that changed it, so nobody is told that nothing changed.
    host.unmount(); host = new HookHarness(); reports = []; f.overview.mockResolvedValue(overview([weekly, dips])); f.state.mockReset().mockImplementationOnce(answers(null, null)).mockResolvedValueOnce({ ok: false, code: 'AUTOMATION_VERSION_CONFLICT' }); const twice = await show(manage('PAUSE', { name: 'Dips' })); await twice.press('Pause'); await twice.press('Pause'); expect(reports.map(report => report.recall)).toEqual(Array(2).fill('Flofi got no answer, so it does not know whether that was saved.'));
  });
  it('a wallet whose session ended is verified on the card', async () => {
    f.state.mockImplementationOnce(async () => { f.overview.mockResolvedValue({ ok: false, code: 'WALLET_SESSION_REQUIRED' }); return { ok: false, code: 'WALLET_SESSION_REQUIRED' }; }); const { tree, press } = await show(manage('PAUSE', { name: 'Dips' }), { principals: [{ owner: evm, proof: { proven: null } as never }] }); await press('Pause');
    expect(nodes(tree()).some(node => typeof node.type === 'function' && node.key === `eip155:${FIXTURE_EVM}`)).toBe(true); expect(reports.at(-1)).toMatchObject({ text: null });
  });
  it('one that waited and was dismissed says so; with no answer it stays until it is known', async () => {
    f.overview.mockResolvedValue(overview([weekly], [waiting('occ_1'), waiting('occ_2', { ruleName: 'Other' })])); f.dismiss.mockResolvedValueOnce({ ok: true, value: {} }).mockRejectedValueOnce(new Error('network')).mockImplementationOnce(async () => { f.overview.mockResolvedValue(overview([weekly])); throw new Error('network'); });
    const { tree, press } = await show(manage('PENDING')); await press('Dismiss'); expect(textOf(tree())).toContain('Dismissed: Weekly ETH.'); await press('Dismiss'); expect(textOf(tree())).toContain(UNCONFIRMED); expect(textOf(tree())).toContain('Other'); await press('Dismiss'); expect(textOf(tree())).toContain('Dismissed: Other.'); expect(button(tree(), 'Dismiss')).toBeUndefined();
  });
});

describe('what it changes, on the button alone', () => {
  it('"raise the ETH alert by 100" shows 3,100, saves exactly that and nothing else, and says so', async () => {
    f.edit.mockResolvedValue({ ok: true, value: dips }); const { tree, press } = await show(change([{ type: 'VALUE', about: { asset: 'ETH' }, op: 'INCREASE', value: '100', unit: 'USD' }], { kind: 'CONDITION' }));
    expect(textOf(tree())).toContain('If the ETH price is below $3,000 and the BTC price is below $90,000.If the ETH price is below $3,100 and the BTC price is below $90,000.'); expect(f.edit).not.toHaveBeenCalled();
    await press('Save changes'); const saved = structuredClone(ALERT) as unknown as { expression: { root: { nodes: { value: string }[] } } }; saved.expression.root.nodes[0]!.value = '3100'; expect(f.edit).toHaveBeenCalledExactlyOnceWith(evm, 'aut_b', 4, saved, true);
    expect(reports.at(-1)).toMatchObject({ recall: 'Flofi saved the change to a saved automation after the user pressed the button.', memory: { last: { ruleId: 'aut_b' } } }); expect(reports.at(-1)!.text).toMatch(/^Saved: Condition trigger “Dips”/); expect(button(tree(), 'Save changes')).toBeUndefined();
  });
  it('a value that fits two parts is chosen with a button, on the card, and never sent to a model', async () => {
    f.edit.mockResolvedValue({ ok: true, value: dips }); const { press } = await show(change([{ type: 'VALUE', op: 'SET', value: '100' }], { name: 'dips' })); await press('the BTC price is below $90,000'); await press('Save changes'); expect(f.edit.mock.calls[0]![3]).toMatchObject({ expression: { root: { nodes: [{ value: '3000' }, { value: '100' }] } } });
    expect(JSON.stringify(reports.map(report => report.recall))).not.toMatch(/BTC|90|Dips/);
  });
  it('two automations that fit are picked from, and "it" is the one the conversation is about', async () => {
    f.edit.mockResolvedValue({ ok: true, value: weekly }); const both = await show(change([{ type: 'RENAME', name: 'Mine' }])); expect(textOf(both.tree())).toContain('Which one?'); expect(button(both.tree(), 'Save changes')).toBeUndefined(); await both.pick(0); await both.press('Save changes'); expect(f.edit.mock.calls[0]!.slice(0, 3)).toEqual([evm, 'aut_a', 4]); expect(f.edit.mock.calls[0]![3]).toMatchObject({ name: 'Mine' });
    host.unmount(); host = new HookHarness(); const last = await show(change([{ type: 'RENAME', name: 'Mine' }]), { memory: { places: [], last: { owner: `eip155:${FIXTURE_EVM}`, ruleId: 'aut_b' } } }); expect(textOf(last.tree())).not.toContain('Which one?'); await last.press('Save changes'); expect(f.edit.mock.calls[1]![1]).toBe('aut_b');
  });
  it('pauses one, or all of them one by one, and says which did not', async () => {
    f.state.mockImplementation(async (_owner: unknown, id: string) => id === 'aut_a' ? { ok: true, value: weekly } : { ok: false, code: 'AUTOMATION_VERSION_CONFLICT' }); const { press } = await show(manage('PAUSE', { all: true })); await press('Pause 2 automations'); expect(f.state.mock.calls.map(call => call[1])).toEqual(['aut_a', 'aut_b']);
    expect(reports.at(-1)).toMatchObject({ text: 'Paused: Weekly ETH. 1 of 2 done. This automation changed in another session. Refresh and try again.', recall: 'Flofi paused a saved automation after the user pressed the button.', memory: { last: { ruleId: 'aut_a' } } });
  });
  it('a refusal says the service\'s own reason and keeps the card; a lost answer claims nothing', async () => {
    f.state.mockResolvedValueOnce({ ok: false, code: 'AUTOMATION_VERSION_CONFLICT' }).mockRejectedValueOnce(new Error('network')); const { tree, press } = await show(manage('ARCHIVE', { name: 'Weekly ETH' })); await press('Archive (delete)'); expect(textOf(tree())).toContain('changed in another session'); expect(reports.at(-1)).toMatchObject({ text: null, recall: 'Flofi could not save that. Nothing changed, and the user was told why.' });
    await press('Archive (delete)'); expect(reports.at(-1)).toMatchObject({ text: null, recall: 'Flofi got no answer, so it does not know whether that was saved.' }); expect(textOf(tree())).toContain(UNCONFIRMED); expect(textOf(tree())).not.toContain('unavailable on this deployment');
  });
  it('a press made twice writes once', async () => { const answer = deferred<unknown>(); f.state.mockReturnValue(answer.promise); const { tree } = await show(manage('PAUSE', { name: 'Dips' })), press = button(tree(), 'Pause')!.props.onClick!; press(); press(); await flush(); expect(f.state).toHaveBeenCalledOnce(); expect(button(tree(), 'Pause')!.props.disabled).toBe(true); answer.resolve({ ok: true, value: dips }); await flush(); });
  it('none that fits shows the others and never picks one', async () => { const { tree, press } = await show(manage('PAUSE', { asset: 'SOL' })); expect(textOf(tree())).toContain('None of your automations fits that. These are the others:'); expect(button(tree(), 'Pause')).toBeUndefined(); expect(reports).toEqual([{ text: null, recall: 'Flofi told the user that none of their saved automations fits that request.' }]); await expect(press('Pause')).rejects.toThrow(); expect(f.state).not.toHaveBeenCalled(); });
  it('a deployment that cannot edit in place takes a new day as a replacement, and nothing else', async () => {
    const { telegramEnabled: _telegram, editRoute: _route, ...old } = weekly; void _telegram; void _route; f.overview.mockResolvedValue(overview([old as RuleView])); f.replace.mockResolvedValue({ ok: true, value: { created: { ...weekly, ruleId: 'aut_n' }, archived: weekly } });
    const { tree, press } = await show(change([{ type: 'SCHEDULE', weekday: 'FRI' }])); expect(textOf(tree())).toContain('Every Friday at 09:00 (Europe/Lisbon)'); await press('Save changes'); expect(f.replace).toHaveBeenCalledWith(evm, 'aut_a', 4, { frequency: 'WEEKLY', weekday: 5, time: '09:00' }); expect(reports.at(-1)).toMatchObject({ memory: { last: { ruleId: 'aut_n' } } });
    host.unmount(); host = new HookHarness(); const other = await show(change([{ type: 'AMOUNT', value: '20' }])); expect(textOf(other.tree())).toContain('cannot be changed here'); expect(f.edit).not.toHaveBeenCalled();
  });
  it('a slow answer about one automation is never saved into the one picked after it', async () => {
    const slow = deferred<unknown>(), quick = { ok: true, report: { snapshot: fixtureSnapshot() } }, portfolio = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValue(quick), other = rule('c', { ...ALERT, name: 'Other', expression: { version: 1, checkEveryMinutes: 15, root: { op: 'OR', id: 'g1', nodes: [{ op: 'IS', id: 'c1', metric: 'PRICE', comparison: 'GT', value: '200', subject: { asset: 'SOL' } }, { op: 'IS', id: 'c2', metric: 'PRICE', comparison: 'LT', value: '50', subject: { asset: 'SOL' } }] } } } as AutomationInput); f.overview.mockResolvedValue(overview([dips, other])); f.edit.mockResolvedValue({ ok: true, value: other });
    const { tree, press, pick } = await show(change([{ type: 'ADD', join: 'ALL', condition: { root: 'a', nodes: [{ id: 'a', type: 'COMPARE', metric: 'HEALTH_FACTOR', side: 'LT', value: '1.5', about: { type: 'MY_POSITION' } }] } }], { kind: 'CONDITION' }), { portfolio: portfolio as never });
    await pick(0); await pick(1); slow.resolve(quick); for (let i = 0; i < 4; i++) { await flush(); tree(); } await press('Save changes'); expect(f.edit.mock.calls[0]![1]).toBe('aut_c'); expect(JSON.stringify(f.edit.mock.calls[0]![3])).toContain('SOL'); expect(JSON.stringify(f.edit.mock.calls[0]![3])).not.toContain('BTC');
  });
  it('a new part about the wallet reads that wallet here, once', async () => {
    const portfolio = vi.fn(async () => ({ ok: true, report: { snapshot: fixtureSnapshot() } }) as never), add = change([{ type: 'ADD', join: 'ANY', condition: { root: 'a', nodes: [{ id: 'a', type: 'COMPARE', metric: 'HEALTH_FACTOR', side: 'LT', value: '1.5', about: { type: 'MY_POSITION' } }] } }], { kind: 'CONDITION' });
    const { tree } = await show(add, { portfolio }); expect(textOf(tree())).toContain('the health factor of your Aave V3 position on Base is below 1.5'); expect(portfolio).toHaveBeenCalledOnce(); expect(reports).toEqual([]);
  });
  it('an automation this conversation created and is said again is edited, never created twice', async () => {
    f.edit.mockResolvedValue({ ok: true, value: weekly }); const next = { ...DCA, action: { ...route, amount: '25' }, limits: { ...LIMITS, maxAmountPerExecution: '25' } } as AutomationInput; const { press } = await show({ op: 'REPLACE', rule: { owner: `eip155:${FIXTURE_EVM}`, ruleId: 'aut_a' }, input: next }); await press('Save changes'); expect(f.edit).toHaveBeenCalledExactlyOnceWith(evm, 'aut_a', 4, next, true);
    host.unmount(); host = new HookHarness(); const kind = await show({ op: 'REPLACE', rule: { owner: `eip155:${FIXTURE_EVM}`, ruleId: 'aut_a' }, input: ALERT }); expect(textOf(kind.tree())).toContain('cannot be changed here'); expect(button(kind.tree(), 'Save changes')).toBeUndefined();
  });
  it('a sale of BTC names the UniSat wallet the server knows now, as the form does', async () => {
    const sale = { ...DCA, name: 'Weekly BTC', action: { ...route, asset: 'BTC', side: 'SELL', amount: '0.01', quote: 'USDC', recipient: FIXTURE_EVM }, limits: { ...LIMITS, maxAmountPerExecution: '0.01' } } as unknown as AutomationInput, saved = rule('s', sale), linked = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'; f.edit.mockResolvedValue({ ok: true, value: saved });
    f.overview.mockResolvedValue({ ok: true, value: { rules: [saved], pending: [], capabilities: { routes: [{ asset: 'BTC', side: 'BUY', network: 'base' }, { asset: 'BTC', side: 'SELL', network: 'base', bitcoinSource: linked }] } } }); const { press } = await show(change([{ type: 'AMOUNT', op: 'SET', value: '0.02', unit: 'ASSET', spend: 'BTC' }])); await press('Save changes'); expect(f.edit.mock.calls[0]![3]).toMatchObject({ action: { amount: '0.02', bitcoinSource: linked } }); expect(JSON.stringify(reports.map(report => report.recall))).not.toContain('bc1');
  });
  it('of several that failed, one with no answer is never told as "nothing changed"', async () => { f.state.mockResolvedValueOnce({ ok: false, code: 'AUTOMATION_VERSION_CONFLICT' }).mockRejectedValueOnce(new Error('network')); const { press } = await show(manage('PAUSE', { all: true })); await press('Pause 2 automations'); expect(reports.at(-1)).toMatchObject({ recall: 'Flofi got no answer, so it does not know whether that was saved.' }); });
  it('how all of them are doing is asked one by one, and the day it has is no replacement', async () => {
    const all = await show(manage('STATUS', { all: true })); expect(textOf(all.tree())).toContain('Which one?'); await all.pick(1); expect(reports).toMatchObject([{ recall: 'Flofi showed the user how one of their saved automations is doing.', memory: { last: { ruleId: 'aut_b' } } }]);
    host.unmount(); host = new HookHarness(); const { telegramEnabled: _telegram, editRoute: _route, ...old } = weekly; void _telegram; void _route; f.overview.mockResolvedValue(overview([old as RuleView])); const { tree } = await show(change([{ type: 'SCHEDULE', weekday: 'MON' }])); expect(textOf(tree())).toContain('It is already like that.'); expect(button(tree(), 'Save changes')).toBeUndefined();
  });
  it('a number of an automation said again is marked on its card too', async () => { const next = { ...DCA, action: { ...route, amount: '25' }, limits: { ...LIMITS, maxAmountPerExecution: '25' } } as AutomationInput, { tree } = await show({ op: 'REPLACE', rule: { owner: `eip155:${FIXTURE_EVM}`, ruleId: 'aut_a' }, input: next, notes: ['Check these numbers: 25 USDC.'] }); expect(textOf(tree())).toContain('Check these numbers: 25 USDC.'); });
});
