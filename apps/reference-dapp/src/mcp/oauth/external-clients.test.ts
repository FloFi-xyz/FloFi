// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { clientScopes, externalClients } from './external-clients';
import { readOAuthConfig } from './config';
import { oauthEnv } from './oauth-test-harness';

const KUKA = { id: 'kuka-bot', name: 'Kuka bot', redirectUris: ['http://127.0.0.1/callback'], scopes: ['flofi.runs', 'flofi.strategy'] };
const read = (...list: unknown[]) => externalClients(JSON.stringify(list));
describe('the external clients of a deployment', () => {
  it('are the ones on its list, and none without one', () => {
    for (const nothing of [undefined, '', '  ', '[]']) expect(externalClients(nothing)).toEqual([]);
    expect(read(KUKA)).toEqual([{ clientId: 'flofi_ext_kuka-bot', clientName: 'Kuka bot', redirectUris: ['http://127.0.0.1/callback'], scopes: ['flofi.strategy', 'flofi.runs'] }]);
    const { scopes: _scopes, ...plain } = KUKA; void _scopes; expect(read(plain)![0]!.scopes).toEqual(['flofi.strategy', 'flofi.approval', 'flofi.runs']);
  });
  it.each([['no list', '{}'], ['no JSON', 'kuka'], ['a field nobody reads', [{ ...KUKA, secret: 'x' }]], ['a scope that is none', [{ ...KUKA, scopes: ['flofi.sign'] }]], ['no scope', [{ ...KUKA, scopes: [] }]], ['a page that is not encrypted', [{ ...KUKA, redirectUris: ['http://kuka.example/callback'] }]],
    ['no address', [{ ...KUKA, redirectUris: [] }]], ['an address with a fragment', [{ ...KUKA, redirectUris: ['https://kuka.example/cb#x'] }]], ['an address with a password', [{ ...KUKA, redirectUris: ['https://a:b@kuka.example/cb'] }]], ['another scheme', [{ ...KUKA, redirectUris: ['javascript:alert(1)'] }]],
    ['somebody else’s name', [{ ...KUKA, name: 'Claude' }]], ['FloFi’s own', [{ ...KUKA, name: 'FloFi Support' }]], ['markup', [{ ...KUKA, name: '<b>Kuka</b>' }]], ['an id with an address in it', [{ ...KUKA, id: 'https://claude.ai/x' }]], ['the same one twice', [KUKA, KUKA]],
    ['one right and one wrong', [KUKA, { ...KUKA, id: 'x' }]]] as const)('%s: the whole of it is refused, and OAuth with it', (_, value) => {
    const raw = typeof value === 'string' ? value : JSON.stringify(value); expect(externalClients(raw)).toBeNull(); expect(readOAuthConfig(oauthEnv({ FLOFI_MCP_EXTERNAL_CLIENTS: raw }))).toMatchObject({ enabled: false, reason: 'FLOFI_MCP_EXTERNAL_CLIENTS' });
  });
  it('are given what the list says, the others what they were always given, and one that left the list nothing', () => {
    const clients = read(KUKA)!; expect(clientScopes(clients, 'flofi_ext_kuka-bot')).toEqual(['flofi.strategy', 'flofi.runs']); expect(clientScopes([], 'flofi_ext_kuka-bot')).toEqual([]); expect(clientScopes(clients, 'https://claude.ai/oauth/x')).toHaveLength(3);
  });
});
