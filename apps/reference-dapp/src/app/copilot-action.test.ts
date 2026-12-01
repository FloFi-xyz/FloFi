// SPDX-License-Identifier: AGPL-3.0-only
// Paid Web Copilot requires a verified session and settles usage before returning. All providers are fakes.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  subject: null as { kind: string; subject: string } | null,
  admission: undefined as Record<string, unknown> | undefined,
  resolve: vi.fn(), transport: vi.fn(), factory: vi.fn(), gate: vi.fn(), gates: [] as { subject: string; overrides: unknown }[], turns: vi.fn(),
}));
vi.mock('../server/copilot-subject', () => ({ copilotSubject: async () => fake.subject }));
vi.mock('../server/session-principal', () => ({ currentWalletPrincipals: async () => [] }));
vi.mock('../server/verified-account', () => ({ verifiedAccount: async () => null }));
vi.mock('../server/request-language', () => ({ actionLanguage: async () => 'EN' }));
vi.mock('../server/learning-web', () => ({ webLearningService: async () => 'LEARNING_OFF', pickPrincipal: () => null }));
vi.mock('../server/history-principals', () => ({ memoryPrincipals: async () => [] }));
vi.mock('../server/platform-state-host', () => ({ platformStateHost: async () => ({ db: {}, tenantId: 'default' }) }));
vi.mock('../server/copilot-runtime', () => ({
  runtimeSettingsEnabled: () => false, logCopilotSettingsFailure: () => undefined, publicCopilotCode: () => 'COPILOT_UNAVAILABLE',
  resolveCopilotLive: async (...args: unknown[]) => { fake.resolve(...args);
    return { ok: true, provider: 'OPENAI', apiKey: 'test-key', source: 'RUNTIME', version: 3, ...fake.admission ? { admission: fake.admission } : {},
      settings: { model: 'test-model', temperature: 0, maxOutputTokens: 512, reasoningEffort: null, timeoutMs: 5_000, acknowledgedUnverified: false } }; },
}));
vi.mock('../server/copilot-providers', async importOriginal => ({ ...await importOriginal<typeof import('../server/copilot-providers')>(),
  createProviderTransport: (...args: unknown[]) => { fake.factory(...args); return fake.transport; } }));
vi.mock('../server/copilot-admission', () => ({ copilotAdmissionGate: (_env: unknown, _host: unknown, subject: string, overrides: unknown) => {
  fake.gates.push({ subject, overrides }); return fake.gate; } }));
vi.mock('../server/copilot-metrics-store', () => ({ copilotMetricsEnabled: () => true, recordCopilotMetrics: async (work: () => Promise<void>) => work(),
  persistCopilotBilling: async () => undefined, persistCopilotInterpretation: async () => undefined, persistCopilotTurn: async (...args: unknown[]) => { fake.turns(...args); } }));
vi.stubEnv('FLOFI_COPILOT', 'live');
vi.stubEnv('OPENAI_API_KEY', 'test-key');
vi.stubEnv('OPENAI_COPILOT_MODEL', 'test-model');
vi.stubEnv('FLOFI_BETA_ACCESS', undefined);
const { copilotInterpret, copilotTurnReport } = await import('./copilot-action');

const V2 = { version: '2', messages: [{ role: 'user', text: 'Swap 1 USDC to WETH on Base' }] };
const V1 = { messages: [{ role: 'user', text: 'Swap 1 USDC to WETH on Base' }] };
const answer = { status: 200, body: JSON.stringify({ status: 'completed', model: 'test-model', usage: { input_tokens: 700, output_tokens: 50 },
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text',
    text: JSON.stringify({ intent: { version: '2', language: 'EN', kind: 'UNSUPPORTED', reason: 'Unsupported in this fixture.' } }) }] }] }) };
beforeEach(() => {
  fake.subject = null; fake.admission = undefined; fake.gates = [];
  for (const spy of [fake.resolve, fake.transport, fake.factory, fake.gate, fake.turns]) spy.mockReset();
});

describe('BUILD-FLOFI-SECURITY-HARDENING-001 web Copilot attribution and admission', () => {
  it('accepts a verified wallet session and awaits provider settlement', async () => {
    fake.subject = { kind: 'WALLET', subject: 'wallet:solana:verified' };
    const release = vi.fn(async () => undefined);
    fake.gate.mockResolvedValue({ ok: true, release });
    fake.transport.mockResolvedValue(answer);
    const result = await copilotInterpret(V2);
    expect(result).toMatchObject({ ok: true, intent: { kind: 'UNSUPPORTED' } });
    expect(fake.gates).toEqual([{ subject: 'wallet:solana:verified', overrides: undefined }]);
    expect(fake.transport).toHaveBeenCalled();
    expect(release).toHaveBeenCalledWith({ providerCalls: fake.transport.mock.calls.length, tokens: 750 * fake.transport.mock.calls.length });
  });

  it('accounts and proven wallets count against their own allowance; the operator\'s overrides reach the gate', async () => {
    fake.gate.mockResolvedValue({ ok: false, code: 'COPILOT_RATE_LIMITED', retryAfterSeconds: 12 });
    fake.admission = { subjectPerMinute: 45, globalTokensPerDay: 9_000_000 };
    for (const subject of [{ kind: 'ACCOUNT', subject: 'account:acct_' + 'a'.repeat(32) }, { kind: 'WALLET', subject: 'wallet:solana:So1anaAddress111' }]) {
      fake.subject = subject;
      expect(await copilotInterpret(V2)).toEqual({ ok: false, code: 'COPILOT_RATE_LIMITED', retryAfterSeconds: 12 });
    }
    expect(fake.gates).toEqual([{ subject: 'account:acct_' + 'a'.repeat(32), overrides: fake.admission }, { subject: 'wallet:solana:So1anaAddress111', overrides: fake.admission }]);
    expect(fake.transport).not.toHaveBeenCalled(); // a refused admission reaches no provider (V2)
    expect(await copilotInterpret(V1)).toEqual({ ok: false, code: 'COPILOT_RATE_LIMITED' });
    expect(fake.transport).not.toHaveBeenCalled(); // nor V1
  });

  it('refuses requests without verified identity before admission or provider construction', async () => {
    for (const input of [V2, V1]) expect(await copilotInterpret(input)).toEqual({ ok: false, code: 'COPILOT_SIGN_IN_REQUIRED' });
    expect(fake.gates).toEqual([]);
    expect(fake.factory).not.toHaveBeenCalled();
    expect(fake.transport).not.toHaveBeenCalled();
    fake.subject = { kind: 'WALLET', subject: 'wallet:eip155:0x' + '1'.repeat(40) };
    fake.gate.mockResolvedValue({ ok: false, code: 'COPILOT_DAILY_LIMIT' });
    expect(await copilotInterpret(V2)).toEqual({ ok: false, code: 'COPILOT_DAILY_LIMIT' });
  });

  it('records client turn reports only for a verified live session', async () => {
    const report = { event: 'flofi.copilot.turn', version: 1, surface: 'WEB', outcome: 'PROPOSAL', code: null, interpreted: 'GOAL', mismatch: false,
      clarifications: 0, repeatedQuestions: 0, corrections: 0, turnsInRequest: 1, proposalSteps: 1 };
    await copilotTurnReport(report);
    expect(fake.turns).not.toHaveBeenCalled();
    fake.subject = { kind: 'WALLET', subject: 'wallet:solana:verified' };
    await copilotTurnReport(report);
    expect(fake.turns).toHaveBeenCalledTimes(1);
  });
});
