// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-POSITION-GUARDIAN-001 (P12): the reads one chat's grant allows. Every one is made as a wallet of that grant, forwarded to the API as the web server does, and a wallet outside of it is refused here.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EVM_A, EVM_B, guardianRule, guardianView, SOL_A } from '../test-utils/guardian-fixture';
import { channelGuardians } from './guardians.ts';

const REMOTE = { API_BASE_URL: 'https://api.flofi.example/', API_AUTH_TOKEN: 'api-token' };
afterEach(() => { vi.unstubAllGlobals(); });
/** The API: each wallet has one Guardian of its own. */
function api() {
  const asked: { url: string; owner: string; headers: Record<string, string> }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: URL, init: RequestInit) => {
    const headers = init.headers as Record<string, string>, owner = headers['x-flofi-workflow-owner']!, wallet = [EVM_A, EVM_B, SOL_A].find(item => `${item.namespace}:${item.address}` === owner)!, { owner: _owner, ...rule } = guardianRule(wallet, 'b', guardianView(), { name: owner }); void _owner;
    asked.push({ url: url.pathname, owner, headers });
    return Response.json({ ok: true, value: url.pathname.endsWith('history') ? { rule, entries: [], occurrences: [] } : { rules: [rule], pending: [], recent: [], capabilities: { guardianMetrics: [] }, telegram: { available: true, linked: null } } });
  }));
  return asked;
}

describe('the Guardians a chat may read', () => {
  it('are the ones of its granted wallets, each read as itself, and never of an account a browser is signed in to', async () => {
    const asked = api(), read = await channelGuardians(REMOTE, [EVM_A, SOL_A]).view();
    expect(read.ok && read.value.rules.map(rule => rule.name)).toEqual([`eip155:${EVM_A.address}`, `solana:${SOL_A.address}`]);
    expect(asked.map(({ url, owner }) => [url, owner])).toEqual([['/v1/automations/overview', `eip155:${EVM_A.address}`], ['/v1/automations/overview', `solana:${SOL_A.address}`]]);
    for (const { headers } of asked) expect(Object.keys(headers).filter(name => /account|cookie/i.test(name))).toEqual([]);
  });
  it('have their history read the same way, and one of another wallet is not asked for at all', async () => {
    const asked = api(), port = channelGuardians(REMOTE, [EVM_A]), own = guardianRule(EVM_A, 'b', guardianView()), other = guardianRule(EVM_B, 'c', guardianView());
    expect((await port.histories([own, other])).map(result => result.ok ? 'READ' : result.code)).toEqual(['READ', 'WALLET_SESSION_REQUIRED']);
    expect(asked.map(({ url, owner }) => [url, owner])).toEqual([['/v1/automations/history', `eip155:${EVM_A.address}`]]);
  });
  it('fail with a code when nothing answers', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED 10.0.0.1'); }));
    const read = await channelGuardians(REMOTE, [EVM_A]).view();
    expect(read).toMatchObject({ ok: true, value: { rules: [], unread: [{ address: EVM_A.address, code: 'AUTOMATION_UNAVAILABLE' }] } });
  });
  it('are only read: the port has no other method', () => { expect(Object.keys(channelGuardians(REMOTE, [EVM_A])).sort()).toEqual(['histories', 'view']); });
});
