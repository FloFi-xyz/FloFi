// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CONVERSATION-HISTORY-001 (final review, 2026-12-06): the conversation-history server actions' own boundary. Every operation
 * needs the account session (BUILD-POST-LAUNCH-CLEANUP-001: the closed-beta gate on new content is retired). Every write and deletion names the account the page was loaded for, and a request whose
 * session is another account changes nothing (ACCOUNT_SESSION_CHANGED). The list is counted in the read bucket; erasure has its own bucket; the
 * embedded approval route never reaches an account. The session, store and rate limit are fakes; nothing is stored.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  path: '/app', session: 'read' as 'read' | 'none' | 'fails', allow: vi.fn(async (key: string) => key.length > 0), calls: [] as string[],
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-flofi-pathname': fake.path }) }));
vi.mock('../accounts/account-host', () => ({ accountHost: async () => ({}), currentAccountSession: async (_host: unknown, _env: unknown, unread: string) => {
  if (fake.session === 'fails') { if (unread === 'throw') throw new Error('connection terminated'); return null; }
  return fake.session === 'none' ? null : { accountId: 'acct_fixture' }; } }));
vi.mock('../server/platform-state-host', () => ({ platformStateHost: async () => ({ db: {}, tenantId: 'default' }) }));
vi.mock('../server/conversation-scope', () => ({ conversationScopeKey: () => Buffer.alloc(32), conversationScopeOf: (_key: unknown, tenant: string, account: string) => `scope-${tenant}-${account}` }));
vi.mock('../platform/fixed-window', () => ({ fixedWindow: () => ({ allow: fake.allow }) }));
vi.mock('../accounts/conversation-store', () => {
  const call = (name: string, value: unknown) => async () => { fake.calls.push(name); return value; };
  return {
    conversationSealKey: () => Buffer.alloc(32),
    createConversationStore: () => ({
      available: async () => true, erasable: async () => true,
      settings: call('settings', { enabled: true, noticeVersion: 1, changedAt: null }), count: call('count', 0),
      setEnabled: call('setEnabled', { enabled: true, noticeVersion: 1, changedAt: null }), list: call('list', { items: [], next: null }), search: call('search', []), ofWorkflow: call('ofWorkflow', null),
      get: call('get', { id: 'x', messages: [], next: null, state: null }), create: call('create', { conversation: {}, created: true }),
      append: call('append', { appended: 1, messageCount: 1 }), saveState: call('saveState', { stateVersion: 1 }), stateVersion: call('stateVersion', 1),
      rename: call('rename', {}), pin: call('pin', {}), remove: call('remove', undefined), removeAll: call('removeAll', { removed: 0 }),
      exportPage: call('exportPage', { settings: {}, items: [], next: null }),
    }),
  };
});
const actions = await import('./conversation-action');
const { EMBEDDED_APPROVAL_PATH } = await import('../server/embedded-approval');
const MINE = 'scope-default-acct_fixture', OTHER = 'scope-default-acct_other', ID = `cnv_${'a'.repeat(26)}`;
const message = { ref: `${'b'.repeat(26)}:1`, message: { id: 1, role: 'you' as const, text: 'swap 1 USDC' } };

beforeEach(() => { fake.path = '/app'; fake.session = 'read'; fake.calls = []; fake.allow.mockClear(); });

describe('conversation history actions: the session, the page\'s account and the buckets', () => {
  it('lets the signed-in account add, read, turn off and delete what is kept, with no beta gate', async () => {
    for (const result of [await actions.setConversationHistory(true, MINE), await actions.createConversationRecord(ID, 'swap 1 USDC', MINE),
      await actions.appendConversationMessages(ID, [message], MINE), await actions.renameConversationRecord(ID, 'Kept', MINE),
      await actions.pinConversationRecord(ID, true, MINE)]) expect(result.ok).toBe(true);
    expect(fake.calls).toEqual(['setEnabled', 'create', 'append', 'rename', 'pin']);
    fake.calls = [];
    for (const result of [await actions.listConversations(), await actions.searchConversations('swap'), await actions.conversationOfWorkflow('workflow-1'), await actions.readConversationRecord(ID),
      await actions.exportConversations(), await actions.setConversationHistory(false, MINE), await actions.deleteConversationRecord(ID, MINE),
      await actions.deleteAllConversations(MINE)]) expect(result.ok).toBe(true);
    expect(fake.calls).toEqual(['list', 'search', 'ofWorkflow', 'get', 'exportPage', 'setEnabled', 'remove', 'removeAll']);
  });

  it('refuses a write or deletion from a page loaded for another account, before anything is counted or changed', async () => {
    const changed = { ok: false, code: 'ACCOUNT_SESSION_CHANGED' };
    for (const result of [await actions.createConversationRecord(ID, 'swap 1 USDC', OTHER), await actions.appendConversationMessages(ID, [message], OTHER),
      await actions.saveConversationState(ID, {}, 0, OTHER), await actions.renameConversationRecord(ID, 'Kept', OTHER), await actions.pinConversationRecord(ID, true, OTHER),
      await actions.deleteConversationRecord(ID, OTHER), await actions.deleteAllConversations(OTHER), await actions.setConversationHistory(true, OTHER),
      await actions.setConversationHistory(false, OTHER),
      // A page loaded signed out (no account) never writes into the account that signed in since.
      await actions.createConversationRecord(ID, 'swap 1 USDC', null)]) expect(result).toEqual(changed);
    expect(fake.calls).toEqual([]);
    expect(fake.allow).not.toHaveBeenCalled();
    expect(await actions.createConversationRecord(ID, 'swap 1 USDC', MINE)).toMatchObject({ ok: true });
    expect(await actions.deleteConversationRecord(ID, MINE)).toMatchObject({ ok: true });
    expect(fake.calls).toEqual(['create', 'remove']);
  });

  it('P10: the list, a search and the download of another account than the page names are not answered, and the opening read says so', async () => {
    for (const refused of [await actions.listConversations(null, OTHER), await actions.searchConversations('swap', OTHER), await actions.conversationOfWorkflow('workflow-1', OTHER), await actions.exportConversations(null, OTHER)])
      expect(refused).toEqual({ ok: false, code: 'ACCOUNT_SESSION_CHANGED' });
    expect(await actions.conversationHistoryOpening(OTHER)).toMatchObject({ status: { accountChanged: true, available: false, kept: null }, first: null });
    expect(fake.calls).toEqual([]);
    expect(await actions.conversationHistoryOpening(MINE)).toMatchObject({ status: { available: true, signedIn: true }, first: { ok: true } });
  });
  it('P10: a session that could not be read is not "nobody is signed in"', async () => {
    fake.session = 'fails'; expect((await actions.conversationHistoryOpening(MINE)).status).toMatchObject({ unread: true }); expect(await actions.conversationHistoryStatus()).toMatchObject({ unread: true });
    fake.session = 'none'; const gone = (await actions.conversationHistoryOpening(MINE)).status; expect(gone).toMatchObject({ signedIn: false }); expect(gone.unread).toBeUndefined();
    expect(fake.calls).toEqual([]);
  });
  it('counts the list as a read; writes and erasure keep their own buckets; the embedded approval route reaches no account', async () => {
    await actions.listConversations();
    await actions.appendConversationMessages(ID, [message], MINE);
    await actions.deleteAllConversations(MINE);
    expect(fake.allow.mock.calls.map(([key]) => key)).toEqual(['conversations-read:acct_fixture', 'conversations:acct_fixture', 'conversations-erase:acct_fixture']);
    fake.path = EMBEDDED_APPROVAL_PATH;
    expect(await actions.listConversations()).toEqual({ ok: false, code: 'ACCOUNT_SESSION_REQUIRED' });
    expect(await actions.deleteAllConversations(MINE)).toEqual({ ok: false, code: 'ACCOUNT_SESSION_REQUIRED' });
  });
});
