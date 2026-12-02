// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-SECURITY-HARDENING-001 (P2): unauthenticated readiness is the minimal health contract — service, ok, checkedAt and the commit release
 * runbooks compare — and the full report and the outbound network probe need the operator's readiness token. An unauthorized probe is refused
 * before any outbound request. Local runtime, no network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publicReadiness, readinessDetailAuthorized } from '../../../../server/readiness';

const TOKEN = 'r'.repeat(40), COMMIT = 'a'.repeat(40);
let fetchSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.resetModules();
  for (const [name, value] of Object.entries({ FLOFI_READINESS_TOKEN: TOKEN, VERCEL_GIT_COMMIT_SHA: COMMIT, VERCEL_GIT_COMMIT_REF: 'claude/secret-branch-name',
    VERCEL_REGION: 'gru1', FLOFI_RUNTIME: undefined, DATABASE_URL: undefined, API_BASE_URL: undefined, VERCEL: undefined })) vi.stubEnv(name, value);
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => { throw new Error('no network in this test'); });
});
afterEach(() => { vi.unstubAllEnvs(); fetchSpy.mockRestore(); });
const get = async (query = '', authorization?: string) => (await import('./route')).GET(new Request(`http://127.0.0.1/api/flofi/readiness${query}`,
  { headers: authorization ? { authorization } : {} }));

describe('BUILD-FLOFI-SECURITY-HARDENING-001 public readiness', () => {
  it('answers anonymous callers with the minimal contract only', async () => {
    const response = await get();
    expect(response.status).toBe(200);
    const body = await response.json() as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['checkedAt', 'deployment', 'ok', 'service']);
    expect(body).toMatchObject({ service: 'flofi-web', ok: true, deployment: { commit: COMMIT } });
    expect(JSON.stringify(body)).not.toMatch(/secret-branch-name|gru1|runtime|flows|copilot|simulation|tenant/);
  });

  it('refuses detail and the network probe without the token, before any outbound request', async () => {
    for (const [query, authorization] of [['?probe=networks', undefined], ['?detail=1', undefined], ['?probe=networks', `Bearer ${'x'.repeat(40)}`],
      ['?detail=1', `Basic ${TOKEN}`], ['?detail=1', TOKEN]] as const) {
      const response = await get(query, authorization);
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toContain('Bearer');
      expect(await response.json()).toEqual({ service: 'flofi-web', ok: false, code: 'READINESS_DETAIL_UNAUTHORIZED' });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('gives the full report to the operator token', async () => {
    const body = await (await get('?detail=1', `Bearer ${TOKEN}`)).json() as Record<string, unknown>;
    expect(body).toMatchObject({ service: 'flofi-web', runtime: { kind: 'local' }, deployment: { commit: COMMIT, branch: 'claude/secret-branch-name', region: 'gru1' } });
    expect(Object.keys(body)).toEqual(expect.arrayContaining(['flows', 'copilot', 'session', 'workflows']));
  });

  it('accepts only a configured token of at least 32 characters, exactly', () => {
    expect(readinessDetailAuthorized(`Bearer ${TOKEN}`, { FLOFI_READINESS_TOKEN: TOKEN })).toBe(true);
    expect(readinessDetailAuthorized(`Bearer ${TOKEN}x`, { FLOFI_READINESS_TOKEN: TOKEN })).toBe(false);
    expect(readinessDetailAuthorized(null, { FLOFI_READINESS_TOKEN: TOKEN })).toBe(false);
    expect(readinessDetailAuthorized('Bearer short-token', { FLOFI_READINESS_TOKEN: 'short-token' })).toBe(false);
    expect(readinessDetailAuthorized('Bearer ', {})).toBe(false);
  });

  it('publicReadiness never echoes the branch, region or runtime details', async () => {
    const value = await publicReadiness({ env: { VERCEL_GIT_COMMIT_SHA: 'not-a-sha', VERCEL_GIT_COMMIT_REF: 'b', VERCEL_REGION: 'r' } });
    expect(value).toEqual({ service: 'flofi-web', ok: true, checkedAt: expect.any(String), deployment: { commit: null } });
  });
});
