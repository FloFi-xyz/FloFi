// SPDX-License-Identifier: AGPL-3.0-only
/** FLOFI-PRODUCT-FIX-013 (P03): while the agent answers the web chat nothing is learned from it, so no consent is asked or recorded for it. */
import { afterEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({ observe: vi.fn(), settings: vi.fn(async () => ({ ok: true })), status: vi.fn(async () => ({ consented: false, entries: [], pending: [], automatic: { mode: 'CONSENT', setting: null, permitted: false } })) }));
vi.mock('../server/learning-web', async original => ({ ...await original<object>(), webLearningService: async () => ({ session: async () => ({ learning: { memory: 'AVAILABLE' } }), status: f.status, settings: f.settings, observe: f.observe }) }));
vi.mock('../server/history-principals', () => ({ memoryPrincipals: async () => [{ namespace: 'eip155', address: '0x' + 'a'.repeat(40) }] }));
const { learningAgree, learningNotice, learningObserve, learningStatus } = await import('./learning-action');
const deployment = (extra: Record<string, string>) => { for (const [name, value] of Object.entries({ FLOFI_LEARNING: 'enabled', FLOFI_LEARNING_SECRET: 'ab'.repeat(32), FLOFI_LEARNING_AUTOMATIC: 'consent', ...extra })) vi.stubEnv(name, value); };
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe('learning and the agent', () => {
  it('with the agent the notice asks no consent, and agreeing to it turns nothing on', async () => {
    deployment({ FLOFI_COPILOT: 'live', FLOFI_COPILOT_AGENT: '' });
    expect(await learningNotice()).toEqual({ tier: 'ENABLED', automatic: 'OFF' });
    expect(await learningAgree()).toEqual({ applied: false }); expect(f.settings).not.toHaveBeenCalled();
    expect(await learningStatus()).toMatchObject({ enabled: true, infers: false });
    await learningObserve([{ kind: 'STATED', term: 'arb', target: 'network:ARBITRUM', via: 'CHAT' }], { conversation: 'a'.repeat(32), request: 0 }); expect(f.observe).not.toHaveBeenCalled();
    vi.stubEnv('FLOFI_LEARNING_AUTOMATIC', 'legitimate_interest'); expect(await learningNotice()).toEqual({ tier: 'ENABLED', automatic: 'LEGITIMATE_INTEREST' });
  });
  it.each([{ FLOFI_COPILOT: 'live', FLOFI_COPILOT_AGENT: 'off' }, { FLOFI_COPILOT: 'replay', FLOFI_COPILOT_AGENT: '' }])('without it both work as before (%o)', async env => {
    deployment(env);
    expect(await learningNotice()).toEqual({ tier: 'ENABLED', automatic: 'CONSENT' });
    expect(await learningAgree()).toEqual({ applied: true }); expect(f.settings).toHaveBeenCalledWith(expect.anything(), { automatic: true });
    expect(await learningStatus()).toMatchObject({ infers: true });
  });
});
