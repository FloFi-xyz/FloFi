// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UFA-004: a plan that several balances pay for is started once, and followed from the chat instead of offered again. BUILD-FLOFI-UFA-006: with the terms its press agrees to. */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HookHarness } from '../test-utils/hook-harness';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
const f = vi.hoisted(() => ({ status: vi.fn(), again: vi.fn(), started: null as null | ((id: string) => void), before: undefined as string | null | undefined, review: undefined as { terms: string } | null | undefined, readiness: null as null | { ready: boolean; reason: string | null } }));
vi.mock('../app/approve-action', () => ({ workflowRunStatusHandoff: f.status }));
vi.mock('../app/editor-run-action', () => ({ editorWorkflowMayRunAgain: f.again }));
vi.mock('../state/settlement-sync', () => ({ useVisiblePoll: () => undefined }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ t: (text: string, ...values: unknown[]) => text.replace(/\{(\d)\}/g, (_all, at: string) => String(values[Number(at)])) }) }));
vi.mock('./editor-run-action', () => ({ EditorRunAction: () => null }));
import { applyCommand, contextFor, FIXTURE, TEST_WALLET } from '../domain/copilot-test-fixtures';
import { parseLocalCommand } from '../domain/commands';
import { initialEditor } from '../domain/editor';
import { FundingRunAction } from './funding-run-action';

const APPROVAL = `apr_${'a'.repeat(26)}`, run = (state: string, ...steps: string[]) => ({ ok: true, value: { view: { workflowRun: { run: { state, stepCount: steps.length, steps: steps.map(item => ({ state: item })) } } } } });
const swap = applyCommand(initialEditor().workflow, parseLocalCommand(FIXTURE.baseSwap, initialEditor().workflow, contextFor(initialEditor().workflow), TEST_WALLET));
let store: Map<string, string>;
beforeEach(() => { store = new Map(); f.status.mockReset(); f.again.mockReset(); vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) }); });
afterEach(() => { vi.unstubAllGlobals(); });
/** The control as it stands once what it asked has answered. OFFERED: the button that starts a run. */
type Node = { readonly type: unknown; readonly props: { readonly children?: unknown; readonly before?: string | null; readonly review?: { terms: string } | null; readonly readiness?: typeof f.readiness; readonly onStarted?: (id: string) => void } };
const nodes = (value: unknown): readonly Node[] => Array.isArray(value) ? value.flatMap(nodes) : value && typeof value === 'object' && 'props' in value ? [value as Node, ...nodes((value as Node).props.children)] : [];
async function shown(workflowId = 'plan-1', evm: string | null = TEST_WALLET) {
  const host = new HookHarness(), draw = () => host.render(() => FundingRunAction({ workflow: { ...swap, workflowId }, wallets: { evm, solana: null }, readiness: { offered: true, ready: true, reason: null }, steps: 2 }));
  draw(); await new Promise(resolve => setTimeout(resolve, 0)); const drawn = draw();
  const run = nodes(drawn).find(node => node.props.onStarted); f.started = run?.props.onStarted ?? null; f.before = run?.props.before; f.review = run?.props.review; f.readiness = run?.props.readiness ?? null;
  return run ? 'OFFERED' : renderToStaticMarkup(drawn as never);
}
describe('the one action of a funding plan', () => {
  it('starts the run once, and is followed from then on, by its public id alone', async () => {
    expect(await shown()).toBe('OFFERED'); expect(f.status).not.toHaveBeenCalled(); f.started!(APPROVAL); expect([...store.values()].join()).toBe(JSON.stringify({ 'plan-1': APPROVAL }));
    f.status.mockResolvedValue(run('RUNNING', 'RECONCILED', 'READY')); const html = await shown(); expect(html).toContain('Running · 1 of 2'); expect(html).toContain(`href="/approve#${APPROVAL}"`); expect(f.status).toHaveBeenCalledWith(APPROVAL);
    expect(await shown('plan-2')).toBe('OFFERED');
  });
  it('is not offered again while it is open, half done, paid or not known; only when the server finds that nothing of it was done', async () => {
    const after = async (answer: unknown, again: boolean | null = null) => { store.set('flofi.funding-runs.v1', JSON.stringify({ 'plan-1': APPROVAL })); f.status.mockResolvedValue(answer); f.again.mockReset(); f.again.mockResolvedValue(again); return shown(); };
    for (const answer of [run('PENDING', 'PENDING', 'PENDING'), run('ATTENTION', 'UNCERTAIN', 'PENDING'), run('HALTED', 'RECONCILED', 'BLOCKED'), run('COMPLETED', 'RECONCILED', 'RECONCILED')]) { expect(await after(answer, true), JSON.stringify(answer)).toContain('Open workflow progress'); expect(f.again).not.toHaveBeenCalled(); }
    // A wallet whose sign-in ended reads as one with no run: that alone never brings the button back, and the run is still there to open.
    const signedOut = { ok: false, code: 'WORKFLOW_RUN_NOT_FOUND' };
    for (const answer of [signedOut, { ok: false, code: 'EVM_WALLET_PROOF_REQUIRED' }, run('CANCELLED', 'SKIPPED', 'SKIPPED')]) for (const again of [false, null]) expect(await after(answer, again), JSON.stringify(answer)).toContain('Open workflow progress');
    expect(store.get('flofi.funding-runs.v1')).toContain(APPROVAL);
    // Offered anew, it says which start it replaces, and the server decides once more.
    for (const answer of [signedOut, run('FAILED', 'FAILED', 'PENDING'), run('EXPIRED', 'PENDING', 'PENDING')]) { expect(await after(answer, true), JSON.stringify(answer)).toBe('OFFERED'); expect(f.before).toBe(APPROVAL); }
  });
  it('goes with the terms of the plan, is the button it always was, and waits without the wallets they name', async () => {
    expect(await shown()).toBe('OFFERED'); expect(f.review!.terms).toContain('flofi.authorization-terms.v1'); expect(f.readiness).toMatchObject({ ready: true });
    expect(await shown('plan-1', null)).toBe('OFFERED'); expect(f.review).toBeNull(); expect(f.readiness).toMatchObject({ ready: false, reason: 'Connect the wallets this plan uses.' });
  });
  it('does not run under a limit whose fees nobody knows any more', async () => {
    const plan = JSON.stringify(swap.nodes.filter(node => !node.actionType.startsWith('mock-')).map(({ actionType, chainId, inputs, userConstraints }) => [actionType, chainId, inputs, userConstraints]), (_key, value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => a < b ? -1 : 1)) : value), limits = (kept: string) => store.set('flofi.plan-limits.v1', JSON.stringify({ 'plan-1': { units: '100', most: '99', plan: kept } }));
    limits(plan); await shown(); expect(f.readiness).toMatchObject({ ready: false, reason: 'The fees of this plan are out of date. Ask for it again.' });
    // Another plan since has the amounts its person gave it.
    limits('[]'); await shown(); expect(f.readiness).toMatchObject({ ready: true });
  });
});
