// SPDX-License-Identifier: AGPL-3.0-only
// Web Copilot's production entry point with a fake provider and rate counter.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ transport: vi.fn(), allowed: vi.fn(), turns: vi.fn(), billing: vi.fn(), after: vi.fn() }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/server', () => ({ after: fake.after }));
vi.mock('../server/request-language', () => ({ actionLanguage: async () => 'EN' }));
vi.mock('../server/learning-web', () => ({ webLearningService: async () => 'LEARNING_OFF', pickPrincipal: () => null }));
vi.mock('../server/history-principals', () => ({ memoryPrincipals: async () => [] }));
vi.mock('../server/platform-state-host', () => ({ platformStateHost: async () => ({ db: {}, tenantId: 'default' }) }));
vi.mock('../server/copilot-runtime', () => ({
  runtimeSettingsEnabled: () => false, logCopilotSettingsFailure: () => undefined, publicCopilotCode: () => 'COPILOT_UNAVAILABLE',
  resolveCopilotLive: async () => ({ ok: true, provider: 'OPENAI', apiKey: 'test-key', source: 'ENV',
    settings: { model: 'test-model', temperature: 0, maxOutputTokens: 512, reasoningEffort: null, timeoutMs: 5_000 } }),
}));
vi.mock('../server/copilot-providers', async importOriginal => ({ ...await importOriginal<typeof import('../server/copilot-providers')>(),
  createProviderTransport: () => fake.transport }));
vi.mock('../server/public-request-limit', () => ({ publicRequestAllowed: fake.allowed, WEB_COPILOT_LIMIT: { scope: 'copilot', perMinute: 120 } }));
vi.mock('../server/copilot-metrics-store', () => ({ copilotMetricsEnabled: () => true, recordCopilotMetrics: async (work: () => Promise<void>) => work(),
  persistCopilotBilling: fake.billing, persistCopilotInterpretation: async () => undefined, persistCopilotTurn: fake.turns }));
vi.stubEnv('FLOFI_COPILOT', 'live');
vi.stubEnv('OPENAI_API_KEY', 'test-key');
vi.stubEnv('OPENAI_COPILOT_MODEL', 'test-model');
vi.stubEnv('FLOFI_BETA_ACCESS', undefined);
const { copilotInterpret, copilotTurnReport } = await import('./copilot-action');

const V1 = { messages: [{ role: 'user', text: 'Put 1 USDC into Aave on Base Sepolia' }] };
const V2 = { version: '2', messages: [{ role: 'user', text: 'Can FloFi trade stocks?' }] };
const intentV1 = { version: '1', kind: 'ACTION', action: { type: 'SUPPLY', protocol: 'AAVE_V3', network: 'BASE_SEPOLIA', asset: 'USDC', amount: '1', beneficiary: null } };
const intentV2 = { version: '2', language: 'EN', kind: 'UNSUPPORTED', reason: 'Unsupported in this fixture.' };
const answer = (intent: unknown) => ({ status: 200, body: JSON.stringify({ status: 'completed', model: 'test-model',
  usage: { input_tokens: 700, output_tokens: 50 }, output: [{ type: 'message', role: 'assistant',
    content: [{ type: 'output_text', text: JSON.stringify({ intent }) }] }] }) });

beforeEach(() => {
  vi.clearAllMocks();
  fake.transport.mockReset();
  fake.allowed.mockResolvedValue(true);
});

describe('public live Web Copilot', () => {
  it('handles the first V1 and V2 turns without an account or wallet proof', async () => {
    fake.transport.mockResolvedValueOnce(answer(intentV1)).mockResolvedValueOnce(answer(intentV2));
    expect(await copilotInterpret(V1)).toMatchObject({ ok: true, intent: { kind: 'ACTION' } });
    expect(await copilotInterpret(V2)).toMatchObject({ ok: true, intent: { kind: 'UNSUPPORTED' } });
    expect(fake.transport).toHaveBeenCalledTimes(2);
    expect(fake.allowed).toHaveBeenCalledTimes(2);
  });

  it('refuses a confirmed burst with the existing busy response and skips the provider', async () => {
    fake.allowed.mockResolvedValue(false);
    for (const input of [V1, V2]) expect(await copilotInterpret(input)).toEqual({ ok: false, code: 'COPILOT_BUSY' });
    expect(fake.allowed).toHaveBeenCalledTimes(2);
    expect(fake.transport).not.toHaveBeenCalled();
  });

  it('rejects invalid input before touching the shared counter', async () => {
    for (const input of [{ messages: [] }, { version: '2', messages: [] }])
      expect(await copilotInterpret(input)).toEqual({ ok: false, code: 'COPILOT_INPUT_INVALID' });
    expect(fake.allowed).not.toHaveBeenCalled();
    expect(fake.transport).not.toHaveBeenCalled();
  });

  it('schedules provider billing after the response', async () => {
    fake.transport.mockResolvedValue(answer(intentV2));
    expect(await copilotInterpret(V2)).toMatchObject({ ok: true });
    expect(fake.billing).not.toHaveBeenCalled();
    expect(fake.after).toHaveBeenCalledTimes(1);
    await fake.after.mock.calls[0]![0]();
    expect(fake.billing).toHaveBeenCalledTimes(1);
  });

  it('accepts bounded anonymous client turn telemetry', async () => {
    await copilotTurnReport({ event: 'flofi.copilot.turn', version: 1, surface: 'WEB', outcome: 'PROPOSAL', code: null, interpreted: 'GOAL', mismatch: false,
      clarifications: 0, repeatedQuestions: 0, corrections: 0, turnsInRequest: 1, proposalSteps: 1 });
    expect(fake.turns).toHaveBeenCalledTimes(1);
  });
});
