// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-PERFORMANCE-CORE-001: what a chat turn waits for around the model. Every collaborator is a double: no model, network or database. */
import { afterEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({ order: [] as string[], after: [] as (() => unknown)[], inRequest: true, live: { ok: true } as { ok: boolean }, releaseSettings: () => undefined as void, session: vi.fn(), record: vi.fn(), glossary: vi.fn<(...asked: unknown[]) => unknown>(() => ({ glossary: 'glossary', entries: [] })) }));
vi.mock('next/server', () => ({ after: (work: () => unknown) => { if (!f.inRequest) throw new Error('outside a request'); f.after.push(work); } }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('./copilot-runtime', () => ({ runtimeSettingsEnabled: () => false, logCopilotSettingsFailure: () => undefined, publicCopilotCode: () => 'COPILOT_NOT_CONFIGURED',
  resolveCopilotLive: async () => { f.order.push('settings asked'); await new Promise<void>(resolve => { f.releaseSettings = resolve; }); f.order.push('settings read');
    return f.live.ok ? { ok: true, provider: 'OPENAI', apiKey: 'k', settings: { model: 'm', timeoutMs: 1_000 } } : { ok: false, code: 'COPILOT_CONFIG_UNAVAILABLE' }; } }));
vi.mock('./learning-web', () => ({ pickPrincipal: () => null, webLearningService: async () => ({ session: f.session, record: f.record }) }));
vi.mock('./history-principals', () => ({ memoryPrincipals: async () => [], historyPrincipals: async () => [] }));
vi.mock('../learning/web-actions', () => ({ parseInterpretOptions: () => ({ identity: null, aliases: [], adapted: null }), requestGlossary: f.glossary }));
vi.mock('./copilot-agent', () => ({ agentBudget: () => ({ deadlineMs: 1_000 }), agentLeanStart: () => false, copilotAgentEnabled: () => true,
  runCopilotAgent: async (_input: unknown, deps: { glossary: string | null }) => { f.order.push(`model with ${deps.glossary}`); return { ok: true, text: 'Hi', intent: null, lifecycle: null }; } }));
const { learningFor, webAgentTurn } = await import('./copilot-web');

const input = { version: '3', messages: [], replyLanguage: 'EN' };
afterEach(() => { vi.unstubAllEnvs(); f.order.length = 0; f.after.length = 0; f.inRequest = true; f.live = { ok: true }; f.record.mockReset(); });
const turn = () => { vi.stubEnv('FLOFI_COPILOT', 'live'); vi.stubEnv('OPENAI_API_KEY', 'k'); vi.stubEnv('OPENAI_COPILOT_MODEL', 'm'); vi.stubEnv('FLOFI_COPILOT_TOOLS', 'off');
  f.session.mockImplementation(async () => { f.order.push('glossary asked'); return { learning: { globalVersion: 1 }, subject: null }; }); return webAgentTurn(input); };

describe('a chat turn', () => {
  it('reads the settings and the glossary together, and the model still gets both', async () => {
    const answer = turn(); await vi.waitFor(() => expect(f.order).toContain('glossary asked')); expect(f.order).not.toContain('settings read');
    f.releaseSettings(); expect(await answer).toMatchObject({ ok: true, text: 'Hi' }); expect(f.order.at(-1)).toBe('model with glossary');
  });
  it('answers before its feedback is kept, and keeps it itself where nothing runs after the answer', async () => {
    let answer = turn(); await vi.waitFor(() => expect(f.order).toContain('settings asked')); f.releaseSettings(); await answer;
    expect(f.record).not.toHaveBeenCalled(); expect(f.after).toHaveLength(1); await f.after[0]!(); expect(f.record).toHaveBeenCalledWith('WEB', [expect.objectContaining({ kind: 'INTERPRETED', outcome: 'OK' })], null);
    f.inRequest = false; f.record.mockReset(); f.order.length = 0; answer = turn(); await vi.waitFor(() => expect(f.order).toContain('settings asked')); f.releaseSettings(); await answer; expect(f.record).toHaveBeenCalledTimes(1);
  });
  it('asks for the glossary of an agent, and an interpreter\'s request for its own', async () => {
    f.session.mockResolvedValue({ learning: { globalVersion: 1 }, subject: null });
    await learningFor({ ...input, messages: [{ role: 'user', text: 'x' }] }, undefined); expect(f.glossary.mock.lastCall?.slice(1)).toEqual([[{ role: 'user', text: 'x' }], [], null, true]);
    await learningFor({ version: '2', messages: [] }, undefined); expect(f.glossary.mock.lastCall?.at(-1)).toBe(false);
  });
  it('asks no model when the settings refuse, whatever the glossary said', async () => {
    f.live = { ok: false }; const answer = turn(); f.session.mockRejectedValue(new Error('DOWN')); await vi.waitFor(() => expect(f.order).toContain('settings asked')); f.releaseSettings();
    expect(await answer).toEqual({ ok: false, code: 'COPILOT_NOT_CONFIGURED' }); expect(f.order.some(step => step.startsWith('model'))).toBe(false); expect(f.record).not.toHaveBeenCalled();
  });
});
