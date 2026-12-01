// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-SECURITY-HARDENING-001 (P0): the web Copilot's paid interpretation is authorized by a verified FloFi account session, not by the
 * Flight rollout gate. With `FLOFI_BETA_ACCESS` unset or `open` (public rollout), a direct Server Action call without an account — or with only a
 * connected wallet — is refused before the runtime settings, the platform database, the admission gate or any provider transport is touched.
 * A signed-in account reaches the distributed admission keyed to that account, and an admission refusal reaches no provider either.
 * Every collaborator is a fake; nothing is sent anywhere.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  account: null as { accountId: string; sessionId: string } | null,
  wallets: [] as { namespace: string; address: string }[],
  resolve: vi.fn(), host: vi.fn(), transport: vi.fn(), factory: vi.fn(), gate: vi.fn(), subjects: [] as string[], turns: vi.fn(),
}));
vi.mock('next/server', () => ({ after: (work: () => unknown) => { void work(); } }));
vi.mock('../server/verified-account', () => ({ verifiedAccount: async () => fake.account }));
vi.mock('../server/session-principal', () => ({ currentWalletPrincipals: async () => fake.wallets }));
vi.mock('../server/request-language', () => ({ actionLanguage: async () => 'EN' }));
vi.mock('../server/learning-web', () => ({ webLearningService: async () => 'LEARNING_OFF', pickPrincipal: () => null }));
vi.mock('../server/history-principals', () => ({ memoryPrincipals: async () => [] }));
vi.mock('../server/platform-state-host', () => ({ platformStateHost: async (...args: unknown[]) => { fake.host(...args); return { db: {}, tenantId: 'default' }; } }));
vi.mock('../server/copilot-runtime', () => ({
  runtimeSettingsEnabled: () => false, logCopilotSettingsFailure: () => undefined, publicCopilotCode: () => 'COPILOT_UNAVAILABLE',
  resolveCopilotLive: async (...args: unknown[]) => { fake.resolve(...args);
    return { ok: true, provider: 'OPENAI', apiKey: 'test-key-not-real', settings: { model: 'test-model', temperature: 0, maxOutputTokens: 512, reasoningEffort: null, timeoutMs: 5_000 } }; },
}));
vi.mock('../server/copilot-providers', async importOriginal => ({ ...await importOriginal<typeof import('../server/copilot-providers')>(),
  createProviderTransport: (...args: unknown[]) => { fake.factory(...args); return fake.transport; } }));
vi.mock('../server/copilot-admission', () => ({ copilotAdmissionGate: (_env: unknown, _host: unknown, subject: string) => { fake.subjects.push(subject); return fake.gate; } }));
vi.mock('../server/copilot-metrics-store', () => ({ copilotMetricsEnabled: () => true, recordCopilotMetrics: async (work: () => Promise<void>) => work(),
  persistCopilotBilling: async () => undefined, persistCopilotInterpretation: async () => undefined, persistCopilotTurn: async (...args: unknown[]) => { fake.turns(...args); } }));
vi.stubEnv('FLOFI_COPILOT', 'live');
vi.stubEnv('OPENAI_API_KEY', 'test-key-not-real');
vi.stubEnv('OPENAI_COPILOT_MODEL', 'test-model');
vi.stubEnv('FLOFI_BETA_ACCESS', undefined);
const { copilotInterpret, copilotTurnReport } = await import('./copilot-action');

const V2 = { version: '2', messages: [{ role: 'user', text: 'Swap 1 USDC to WETH on Base' }] };
const V1 = { messages: [{ role: 'user', text: 'Swap 1 USDC to WETH on Base' }] };
const WALLET = { namespace: 'eip155', address: '0x' + '1'.repeat(40) };
const ACCOUNT = { accountId: 'acct_' + 'a'.repeat(32), sessionId: 'b'.repeat(32) };
beforeEach(() => {
  fake.account = null; fake.wallets = []; fake.subjects = [];
  for (const spy of [fake.resolve, fake.host, fake.transport, fake.factory, fake.gate, fake.turns]) spy.mockReset();
});

describe('BUILD-FLOFI-SECURITY-HARDENING-001 paid web Copilot authorization', () => {
  it('public rollout: no account (with or without a connected wallet) is refused before settings, database, admission or provider, for V1 and V2', async () => {
    for (const wallets of [[], [WALLET]]) {
      fake.wallets = wallets;
      for (const input of [V2, V1, { version: '2', messages: [] }, 'garbage'])
        expect(await copilotInterpret(input)).toEqual({ ok: false, code: 'COPILOT_SIGN_IN_REQUIRED' });
    }
    expect(fake.resolve).not.toHaveBeenCalled();
    expect(fake.host).not.toHaveBeenCalled();
    expect(fake.subjects).toEqual([]);
    expect(fake.gate).not.toHaveBeenCalled();
    expect(fake.factory).not.toHaveBeenCalled();
    expect(fake.transport).not.toHaveBeenCalled();
  });

  it('a signed-in account is admitted per account; an admission refusal never reaches the provider', async () => {
    fake.account = ACCOUNT;
    fake.gate.mockResolvedValue({ ok: false, code: 'COPILOT_DAILY_LIMIT', retryAfterSeconds: 30_000 });
    expect(await copilotInterpret(V2)).toEqual({ ok: false, code: 'COPILOT_DAILY_LIMIT' });
    fake.gate.mockResolvedValue({ ok: false, code: 'COPILOT_RATE_LIMITED', retryAfterSeconds: 12 });
    expect(await copilotInterpret(V2)).toEqual({ ok: false, code: 'COPILOT_RATE_LIMITED', retryAfterSeconds: 12 });
    expect(await copilotInterpret(V1)).toEqual({ ok: false, code: 'COPILOT_RATE_LIMITED' });
    expect(fake.subjects).toEqual([`account:${ACCOUNT.accountId}`, `account:${ACCOUNT.accountId}`, `account:${ACCOUNT.accountId}`]);
    expect(fake.gate).toHaveBeenCalledTimes(3);
    expect(fake.transport).not.toHaveBeenCalled();
  });

  it('an admitted request calls the provider and releases its admission with the calls and tokens it used', async () => {
    fake.account = ACCOUNT;
    const release = vi.fn(async () => undefined);
    fake.gate.mockResolvedValue({ ok: true, release });
    fake.transport.mockResolvedValue({ status: 200, body: JSON.stringify({ status: 'completed', model: 'test-model', usage: { input_tokens: 700, output_tokens: 50 },
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '{}' }] }] }) });
    await copilotInterpret(V2);
    expect(fake.transport).toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith({ providerCalls: fake.transport.mock.calls.length, tokens: 750 * fake.transport.mock.calls.length });
  });

  it('drops an anonymous live turn report instead of writing it; a signed-in report is still recorded', async () => {
    const report = { event: 'flofi.copilot.turn', version: 1, surface: 'WEB', outcome: 'PROPOSAL', code: null, interpreted: 'GOAL', mismatch: false,
      clarifications: 0, repeatedQuestions: 0, corrections: 0, turnsInRequest: 1, proposalSteps: 1 };
    await copilotTurnReport(report);
    expect(fake.turns).not.toHaveBeenCalled();
    fake.account = ACCOUNT;
    await copilotTurnReport(report);
    expect(fake.turns).toHaveBeenCalledTimes(1);
  });
});
