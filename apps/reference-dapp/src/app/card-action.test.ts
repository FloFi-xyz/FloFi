// SPDX-License-Identifier: AGPL-3.0-only
// The Add card server action is the only FloFi server boundary card entry crosses: it takes the provider's one-time token and
// the email, and nothing else. Fake provider endpoint and published test-card digits only: no network, no card, no charge.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// BUILD-FLOFI-SECURITY-HARDENING-001: saving a card passes the distributed public limit first (a fake limiter here; PostgreSQL proof in
// public-request-limit.pg.test.ts).
const limit = vi.hoisted(() => ({ allowed: true, scopes: [] as string[] }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-vercel-forwarded-for': '203.0.113.5' }) }));
vi.mock('../server/public-request-limit', () => ({ CARD_SAVE_LIMIT: { scope: 'card', perMinute: 60 },
  publicRequestAllowed: async (_request: unknown, scope: { scope: string }) => { limit.scopes.push(scope.scope); return limit.allowed; } }));
import { addProviderCard, cardProviderStatus } from './card-action';

const PAN = '4235647728025682', TOKEN = 'ff8080814c11e237014c1ff593b57b4d', EMAIL = 'test_payer_12345@testuser.com';
let calls: { url: string; body: unknown; authorization: string | null }[];
beforeEach(() => {
  calls = []; limit.allowed = true; limit.scopes = [];
  for (const [name, value] of Object.entries({ MERCADO_PAGO_ENVIRONMENT: 'test', MERCADO_PAGO_PUBLIC_KEY: 'TEST-public-0123456789',
    MERCADO_PAGO_ACCESS_TOKEN: 'TEST-access-0123456789', GRYLOO_CARD_HARNESS: undefined, VERCEL: undefined, VERCEL_ENV: undefined })) vi.stubEnv(name, value);
  vi.stubGlobal('fetch', (async (input: string | URL, init?: RequestInit) => {
    calls.push({ url: String(input), body: typeof init?.body === 'string' ? JSON.parse(init.body) : null, authorization: new Headers(init?.headers).get('authorization') });
    return new Response(JSON.stringify({ message: 'unavailable' }), { status: 503 });
  }) as typeof fetch);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('Add card server action', () => {
  it('refuses any card data before contacting the provider', async () => {
    for (const extra of [{ cardNumber: PAN }, { securityCode: '123' }, { expirationDate: '11/30' }, { cardholderName: 'APRO' }, { pan: PAN }])
      expect(await addProviderCard({ token: TOKEN, email: EMAIL, ...extra } as unknown as { token: string; email: string })).toEqual({ ok: false, code: 'CARD_INPUT_INVALID' });
    // A card number presented as the "token" is refused too.
    expect(await addProviderCard({ token: PAN, email: EMAIL })).toEqual({ ok: false, code: 'CARD_TOKEN_INVALID' });
    expect(limit.scopes).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('BUILD-FLOFI-SECURITY-HARDENING-001: over the distributed card limit nothing reaches the provider', async () => {
    limit.allowed = false;
    expect(await addProviderCard({ token: TOKEN, email: EMAIL })).toEqual({ ok: false, code: 'CARD_RATE_LIMITED' });
    expect(limit.scopes).toEqual(['card']);
    expect(calls).toEqual([]);
  });

  it('saves without a FloFi account and sends the provider only the email and token, with the server-side credential', async () => {
    await addProviderCard({ token: TOKEN, email: EMAIL });
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(new URL(call.url).origin).toBe('https://api.mercadopago.com');
      expect(call.authorization).toBe('Bearer TEST-access-0123456789');
      expect(call.body === null || ['email', 'token'].includes(Object.keys(call.body as object).join(','))).toBe(true);
      expect(JSON.stringify(call.body)).not.toContain(PAN);
    }
  });

  it('fails clearly without a configured provider', async () => {
    vi.stubEnv('MERCADO_PAGO_ENVIRONMENT', undefined); vi.stubEnv('MERCADO_PAGO_PUBLIC_KEY', undefined); vi.stubEnv('MERCADO_PAGO_ACCESS_TOKEN', undefined);
    expect(await addProviderCard({ token: TOKEN, email: EMAIL })).toEqual({ ok: false, code: 'CARD_TOKENIZATION_PROVIDER_REQUIRED' });
    expect(calls).toEqual([]);
  });
});

describe('where card entry runs (BUILD-FLOFI-PRIVY-UX-001)', () => {
  it('offers card entry only on a configured card origin, and never hands the product the provider’s client configuration', async () => {
    vi.stubEnv('FLOFI_PUBLIC_ORIGIN', 'https://app.flofi.example');
    vi.stubEnv('FLOFI_CARD_ORIGIN', '');
    expect(await cardProviderStatus()).toMatchObject({ available: false, code: 'CARD_ORIGIN_REQUIRED' });
    vi.stubEnv('FLOFI_CARD_ORIGIN', 'https://cards.flofi.example');
    const status = await cardProviderStatus();
    expect(status).toEqual({ available: true, provider: { id: 'mercado_pago', name: 'Mercado Pago' }, entry: 'https://cards.flofi.example/card-entry' });
    expect(JSON.stringify(status)).not.toContain('TEST-public-0123456789');
    vi.stubEnv('FLOFI_CARD_ORIGIN', 'https://app.flofi.example');
    expect(await cardProviderStatus()).toMatchObject({ available: false, code: 'CARD_ORIGIN_REQUIRED' });
    expect(calls).toEqual([]);
  });
});
