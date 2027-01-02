// SPDX-License-Identifier: AGPL-3.0-only
/** MASTER-003 P13: a page's opening reads over GET answer exactly what each read-only action answers, to a same-origin fetch only, and nothing else is reachable. */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageRead } from '../../../page-reads';

const f = vi.hoisted(() => ({ calls: [] as string[], fail: false }));
const read = (name: string) => async (...args: unknown[]) => { f.calls.push(`${name}(${args.length})`); if (f.fail) throw new Error('db down'); return { from: name }; };
vi.mock('../../../account-action', () => ({ accountState: read('accountState') }));
vi.mock('../../../automation-action', () => ({ strategiesPerformance: read('strategiesPerformance') }));
vi.mock('../../../capability-action', () => ({ deploymentCapabilities: read('deploymentCapabilities') }));
vi.mock('../../../connections-action', () => ({ assistantConnections: read('assistantConnections'), connectionsView: read('connectionsView') }));
vi.mock('../../../conversation-action', () => ({ conversationHistoryOpening: read('conversationHistoryOpening') }));
vi.mock('../../../copilot-action', () => ({ copilotStatus: read('copilotStatus') }));
vi.mock('../../../editor-workflow-execution-action', () => ({ editorWorkflowExecutionAvailability: read('editorWorkflowExecutionAvailability') }));
vi.mock('../../../flofi-wallet-action', () => ({ floFiWalletInfo: read('floFiWalletInfo') }));
vi.mock('../../../learning-action', () => ({ learningStatus: read('learningStatus') }));
vi.mock('../../../recipient-action', () => ({ listSavedRecipients: read('listSavedRecipients') }));
vi.mock('../../../wallet-session-action', () => ({ solanaSessionStatus: read('solanaSessionStatus'), walletSessionStatus: read('walletSessionStatus') }));
const { GET } = await import('./route');
const get = (query: string, site: string | null = 'same-origin') => GET(new Request(`https://flofi.test/api/app/reads${query}`, { headers: site ? { 'sec-fetch-site': site } : {} }));
/** The whole list: a read added here must be one that writes nothing, sets no cookie and needs no argument, token or page path. */
const READS = { account: 'accountState', assistants: 'assistantConnections', capabilities: 'deploymentCapabilities', connections: 'connectionsView', conversations: 'conversationHistoryOpening',
  copilot: 'copilotStatus', 'editor-execution': 'editorWorkflowExecutionAvailability', 'flofi-wallet': 'floFiWalletInfo', learning: 'learningStatus', recipients: 'listSavedRecipients',
  'solana-session': 'solanaSessionStatus', strategies: 'strategiesPerformance', 'wallet-session': 'walletSessionStatus' };

type Read<M, K extends keyof M> = M[K] extends (...args: never[]) => Promise<infer T> ? T : never;
/**
 * What JSON brings back as it was sent: a Date, a bigint or a Map in one of these answers would reach the page as something else (an action carries them).
 * `unknown` says nothing here: three capability probes are typed so, and each answers `{ executionEnabled }`.
 */
type Json<T> = unknown extends T ? T : T extends string | number | boolean | null | undefined ? T : T extends bigint | symbol | Date | ReadonlyMap<unknown, unknown> | ReadonlySet<unknown> | ((...args: never[]) => unknown) ? never
  : { [K in keyof T]: Json<T[K]> };
type Unchanged<T> = [T] extends [Json<T>] ? true : false;
/** Checked by the compiler, for every read of the route. */
const UNCHANGED: { [K in PageRead]: true } = {
  account: true satisfies Unchanged<Read<typeof import('../../../account-action'), 'accountState'>>, assistants: true satisfies Unchanged<Read<typeof import('../../../connections-action'), 'assistantConnections'>>,
  capabilities: true satisfies Unchanged<Read<typeof import('../../../capability-action'), 'deploymentCapabilities'>>, connections: true satisfies Unchanged<Read<typeof import('../../../connections-action'), 'connectionsView'>>,
  conversations: true satisfies Unchanged<Read<typeof import('../../../conversation-action'), 'conversationHistoryOpening'>>, copilot: true satisfies Unchanged<Read<typeof import('../../../copilot-action'), 'copilotStatus'>>,
  'editor-execution': true satisfies Unchanged<Read<typeof import('../../../editor-workflow-execution-action'), 'editorWorkflowExecutionAvailability'>>, 'flofi-wallet': true satisfies Unchanged<Read<typeof import('../../../flofi-wallet-action'), 'floFiWalletInfo'>>,
  learning: true satisfies Unchanged<Read<typeof import('../../../learning-action'), 'learningStatus'>>, recipients: true satisfies Unchanged<Read<typeof import('../../../recipient-action'), 'listSavedRecipients'>>,
  'solana-session': true satisfies Unchanged<Read<typeof import('../../../wallet-session-action'), 'solanaSessionStatus'>>, strategies: true satisfies Unchanged<Read<typeof import('../../../automation-action'), 'strategiesPerformance'>>, 'wallet-session': true satisfies Unchanged<Read<typeof import('../../../wallet-session-action'), 'walletSessionStatus'>>,
};

describe('GET /api/app/reads', () => {
  beforeEach(() => { f.calls = []; f.fail = false; });
  it('answers each closed name with its own action, called without an argument, never cached', async () => {
    for (const [name, action] of Object.entries(READS)) {
      f.calls = [];
      const response = await get(`?read=${name}`);
      expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store'); expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await response.json()).toEqual({ ok: true, value: { from: action } }); expect(f.calls).toEqual([`${action}(0)`]);
    }
    expect(Object.keys(UNCHANGED).sort()).toEqual(Object.keys(READS).sort());
    const source = readFileSync(new URL('./route.ts', import.meta.url), 'utf8');
    expect([...source.matchAll(/(?:'([a-z-]+)'|\b([a-z]+)): \(\) => \w+\(\)/g)].map(match => match[1] ?? match[2]).sort()).toEqual(Object.keys(READS).sort());
  });
  it('refuses another site, an unknown name, an inherited property and any other query, before anything is read', async () => {
    expect((await get('?read=account', 'cross-site')).status).toBe(403); expect((await get('?read=account', 'same-site')).status).toBe(403); expect((await get('?read=account', 'none')).status).toBe(403);
    for (const query of ['', '?read=', '?read=toString', '?read=__proto__', '?read=syncPrivyWallets', '?read=chat-initiation', '?read=account&read=copilot', '?read=account&owner=0x1', '?owner=0x1'])
      expect((await get(query)).status, query).toBe(400);
    expect(f.calls).toEqual([]);
  });
  it('the saved recipients, the conversations and the strategies are read for the account the page names, which the action compares, and no other read takes one', async () => {
    const named = (name: string) => GET(new Request(`https://flofi.test/api/app/reads?read=${name}`, { headers: { 'sec-fetch-site': 'same-origin', 'x-flofi-conversation-scope': 'digest' } }));
    expect(await (await named('recipients')).json()).toEqual({ ok: true, scoped: true, value: { from: 'listSavedRecipients' } }); expect(f.calls).toEqual(['listSavedRecipients(1)']);
    f.calls = []; expect(await (await named('conversations')).json()).toMatchObject({ ok: true, scoped: true }); expect(f.calls).toEqual(['conversationHistoryOpening(1)']);
    f.calls = []; expect(await (await named('strategies')).json()).toEqual({ ok: true, scoped: true, value: { from: 'strategiesPerformance' } }); expect(f.calls).toEqual(['strategiesPerformance(1)']);
    f.calls = []; expect(await (await named('account')).json()).toEqual({ ok: true, value: { from: 'accountState' } }); expect(f.calls).toEqual(['accountState(0)']);
  });
  it('a read that fails is an error with a closed code, never an empty answer', async () => {
    f.fail = true;
    const response = await get('?read=wallet-session');
    expect(response.status).toBe(500); expect(await response.json()).toEqual({ ok: false, code: 'PAGE_READ_UNAVAILABLE' });
  });
});
