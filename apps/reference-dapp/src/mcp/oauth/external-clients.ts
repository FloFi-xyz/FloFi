// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: the external clients (a person's own bot, a partner's program) this deployment knows. It is a closed list its operator writes after checking who is
 * behind each one, and no registration by the client itself:
 *
 *   FLOFI_MCP_EXTERNAL_CLIENTS=[{"id":"kuka-bot","name":"Kuka bot","redirectUris":["http://127.0.0.1/callback"],"scopes":["flofi.strategy","flofi.approval","flofi.runs"]}]
 *
 *   identity        the client id is `flofi_ext_<id>`; the name is what the consent page shows. A public client: no secret is issued, kept or accepted, and PKCE binds the code to who asked for it
 *   redirect        exactly the addresses listed: HTTPS, or a loopback address on any port for a program on the person's own computer (RFC 8252)
 *   scopes          the most it can ever be given. The person still consents to them, for their own account alone
 *   taken off it    its tokens stop at the next request, whoever consented, and it cannot connect again
 *
 * Nothing here is authority over funds: a connection composes, simulates, proposes and reads what its person linked. Every signature is made in FloFi.
 */
import { MCP_SCOPES, type McpScope } from './config.ts';
import { redirectUriAcceptable } from './cimd.ts';

export const EXTERNAL_CLIENT_PREFIX = 'flofi_ext_';
export type ExternalClient = { readonly clientId: string; readonly clientName: string; readonly redirectUris: readonly string[]; readonly scopes: readonly McpScope[] };
const ID = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/, NAME = /^[\p{L}\p{N}][\p{L}\p{N} .,'()&+_-]{1,62}$/u, FIELDS = ['id', 'name', 'redirectUris', 'scopes'], MOST = 8;
/** Names a person would take for somebody else. */
const RESERVED = /flofi|claude|anthropic|chatgpt|openai/i;

/** The list, or null when any part of it is not exactly right: one that is half read could let in what its operator did not mean. */
export function externalClients(raw: string | undefined): readonly ExternalClient[] | null {
  if (raw === undefined || !raw.trim()) return [];
  let list: unknown;
  try { list = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(list) || list.length > MOST) return null;
  const clients: ExternalClient[] = [];
  for (const item of list as unknown[]) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(key => !FIELDS.includes(key))) return null;
    const { id, name, redirectUris, scopes = [...MCP_SCOPES] } = item as Readonly<Record<string, unknown>>;
    if (typeof id !== 'string' || !ID.test(id) || typeof name !== 'string' || !NAME.test(name) || name !== name.trim() || RESERVED.test(name) || RESERVED.test(id)) return null;
    if (!Array.isArray(redirectUris) || !redirectUris.length || redirectUris.length > 4 || !redirectUris.every(redirectUriAcceptable)) return null;
    if (!Array.isArray(scopes) || !scopes.length || new Set(scopes).size !== scopes.length || !scopes.every((scope): scope is McpScope => (MCP_SCOPES as readonly unknown[]).includes(scope))) return null;
    clients.push(Object.freeze({ clientId: EXTERNAL_CLIENT_PREFIX + id, clientName: name, redirectUris: Object.freeze([...redirectUris as string[]]), scopes: Object.freeze(MCP_SCOPES.filter(scope => scopes.includes(scope))) }));
  }
  return new Set(clients.map(client => client.clientId)).size === clients.length ? Object.freeze(clients) : null;
}
/** What a client may be given: everything for the clients that are described by their own document, the listed scopes for an external one, and nothing for one that is not on the list any more. */
export function clientScopes(clients: readonly ExternalClient[], clientId: string): readonly McpScope[] {
  return clientId.startsWith(EXTERNAL_CLIENT_PREFIX) ? clients.find(client => client.clientId === clientId)?.scopes ?? [] : MCP_SCOPES;
}
