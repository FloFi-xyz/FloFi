// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIFIED-COPILOT-001: the page's in-memory Saved Recipients. Only the account-session server actions fill it; a session that ended,
 * an invalidation (Disconnect, sign-in, account deletion, another account read) or an unavailable deployment leaves no recipient behind, and a
 * read started before an invalidation never lands in the next session. Nothing is written to Web Storage.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SavedRecipientView } from '../domain/saved-recipients';

const actions = vi.hoisted(() => ({ list: vi.fn(), save: vi.fn(), rename: vi.fn(), remove: vi.fn() }));
vi.mock('../app/recipient-action', () => ({ listSavedRecipients: actions.list, saveRecipient: actions.save, renameSavedRecipient: actions.rename,
  removeSavedRecipient: actions.remove }));
const store = await import('./saved-recipients-store');

const at = '2026-11-15T12:00:00.000Z', EVM = '0x52908400098527886e0f7030069857d2e4169ee7', SOL = 'GsWtMd3S5133XPhnfeR1CvPLcLxBSknhVhmaW7fHevBq';
const view = (id: string, label: string, address: string, ecosystem: 'EVM' | 'SOLANA' | 'BITCOIN'): SavedRecipientView =>
  ({ id: `rcp_${id.padEnd(26, 'a')}`, label, address, ecosystem, createdAt: at, updatedAt: at, status: 'EXTERNAL' });
const maria = view('a', 'Maria', EVM, 'EVM'), solana = view('b', 'Minha Solana', SOL, 'SOLANA');
const BTC_P2WPKH = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', BTC_P2PKH = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa';
const storage = vi.fn();
beforeEach(() => {
  store.invalidateSavedRecipients();
  for (const action of Object.values(actions)) action.mockReset();
  vi.stubGlobal('localStorage', { getItem: storage, setItem: storage, removeItem: storage });
  vi.stubGlobal('sessionStorage', { getItem: storage, setItem: storage, removeItem: storage });
});
afterEach(() => { expect(storage).not.toHaveBeenCalled(); vi.unstubAllGlobals(); });

describe('saved recipients store', () => {
  it('reads the account\'s list once for concurrent callers, and again only when stale or invalidated', async () => {
    actions.list.mockResolvedValue({ ok: true, value: [maria, solana] });
    expect(store.savedRecipientsSnapshot()).toEqual({ status: 'IDLE', recipients: [], code: null });
    const [a, b] = await Promise.all([store.loadSavedRecipients(), store.loadSavedRecipients({ ifStale: true })]);
    expect(a).toBe(b);
    expect(a).toEqual({ status: 'READY', recipients: [maria, solana], code: null });
    await store.loadSavedRecipients({ ifStale: true });
    expect(actions.list).toHaveBeenCalledTimes(1);
    store.invalidateSavedRecipients();
    expect(store.savedRecipientsSnapshot()).toEqual({ status: 'IDLE', recipients: [], code: null });
    await store.loadSavedRecipients({ ifStale: true });
    expect(actions.list).toHaveBeenCalledTimes(2);
  });

  it('an ended session or an unavailable deployment leaves no recipient; an error keeps only this session\'s list', async () => {
    actions.list.mockResolvedValueOnce({ ok: true, value: [maria] }).mockResolvedValueOnce({ ok: false, code: 'RECIPIENTS_REQUEST_FAILED' })
      .mockResolvedValueOnce({ ok: false, code: 'ACCOUNT_SESSION_REQUIRED' }).mockResolvedValueOnce({ ok: false, code: 'RECIPIENTS_UNAVAILABLE' })
      .mockRejectedValueOnce(new Error('network down: <html>'));
    await store.loadSavedRecipients();
    expect(await store.loadSavedRecipients()).toEqual({ status: 'ERROR', recipients: [maria], code: 'RECIPIENTS_REQUEST_FAILED' });
    expect(await store.loadSavedRecipients()).toEqual({ status: 'SIGNED_OUT', recipients: [], code: 'ACCOUNT_SESSION_REQUIRED' });
    expect(await store.loadSavedRecipients()).toEqual({ status: 'UNAVAILABLE', recipients: [], code: 'RECIPIENTS_UNAVAILABLE' });
    // A thrown action never surfaces its text: a closed code only.
    expect(await store.loadSavedRecipients()).toEqual({ status: 'ERROR', recipients: [], code: 'RECIPIENTS_REQUEST_FAILED' });
  });

  it('an account without contacts is told apart from one whose contacts nobody read: while its list is read again, and when that fails', async () => {
    actions.list.mockResolvedValueOnce({ ok: false, code: 'RECIPIENTS_REQUEST_FAILED' }); expect(await store.loadSavedRecipients()).not.toHaveProperty('none');
    actions.list.mockResolvedValueOnce({ ok: true, value: [] }); expect(await store.loadSavedRecipients()).toEqual({ status: 'READY', recipients: [], code: null });
    for (const answer of [{ ok: false, code: 'RECIPIENTS_REQUEST_FAILED' }, { ok: false, code: 'ACCOUNTS_UNAVAILABLE' }]) { actions.list.mockResolvedValueOnce(answer); const again = store.loadSavedRecipients(); expect(store.savedRecipientsSnapshot()).toMatchObject({ status: 'LOADING', none: true }); expect(await again).toEqual({ status: 'ERROR', recipients: [], code: answer.code, none: true }); }
    // What was known of it ends with the session, and with a list that has someone in it.
    actions.list.mockResolvedValueOnce({ ok: true, value: [maria] }); await store.loadSavedRecipients(); actions.list.mockResolvedValueOnce({ ok: false, code: 'RECIPIENTS_REQUEST_FAILED' }); expect(await store.loadSavedRecipients()).toEqual({ status: 'ERROR', recipients: [maria], code: 'RECIPIENTS_REQUEST_FAILED' });
    actions.list.mockResolvedValueOnce({ ok: true, value: [] }); await store.loadSavedRecipients(); store.invalidateSavedRecipients(); expect(store.savedRecipientsSnapshot()).not.toHaveProperty('none');
  });

  it('a read started before an invalidation (sign-out, another account) never lands afterwards', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    actions.list.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const pending = store.loadSavedRecipients();
    expect(store.savedRecipientsSnapshot().status).toBe('LOADING');
    store.invalidateSavedRecipients();
    resolve({ ok: true, value: [maria] });
    await pending;
    expect(store.savedRecipientsSnapshot()).toEqual({ status: 'IDLE', recipients: [], code: null });
  });

  it('saves, renames and removes through the server; an address already saved returns that record and changes nothing', async () => {
    actions.list.mockResolvedValue({ ok: true, value: [maria] });
    await store.loadSavedRecipients();
    actions.save.mockResolvedValueOnce({ ok: true, value: solana }).mockResolvedValueOnce({ ok: false, code: 'RECIPIENT_EXISTS', existing: maria })
      .mockResolvedValueOnce({ ok: false, code: 'RECIPIENT_LABEL_TAKEN' }).mockResolvedValueOnce({ ok: false, code: 'ACCOUNT_SESSION_REQUIRED' });
    expect(await store.saveRecipientReference({ label: 'Minha Solana', address: SOL })).toEqual({ ok: true, value: solana });
    expect(await store.saveRecipientReference({ label: 'Other', address: EVM })).toEqual({ ok: false, code: 'RECIPIENT_EXISTS', existing: maria });
    expect(store.savedRecipientsSnapshot().recipients).toEqual([maria, solana]);
    expect(await store.saveRecipientReference({ label: 'maria', address: '0x' + '1'.repeat(40) })).toEqual({ ok: false, code: 'RECIPIENT_LABEL_TAKEN' });
    expect(store.savedRecipientsSnapshot().recipients).toEqual([maria, solana]);
    const renamed = { ...solana, label: 'Família' };
    actions.rename.mockResolvedValueOnce({ ok: true, value: renamed });
    expect(await store.renameRecipientReference(solana.id, 'Família')).toEqual({ ok: true, value: renamed });
    expect(store.savedRecipientsSnapshot().recipients).toEqual([maria, renamed]);
    actions.remove.mockResolvedValueOnce({ ok: true, value: null }).mockResolvedValueOnce({ ok: false, code: 'RECIPIENT_NOT_FOUND' });
    expect(await store.removeRecipientReference(maria.id)).toEqual({ ok: true, value: null });
    expect(await store.removeRecipientReference(renamed.id)).toEqual({ ok: false, code: 'RECIPIENT_NOT_FOUND' });
    expect(store.savedRecipientsSnapshot()).toEqual({ status: 'READY', recipients: [], code: null });
    // The session ended while saving: everything goes.
    actions.list.mockResolvedValue({ ok: true, value: [maria] });
    await store.loadSavedRecipients();
    expect(await store.saveRecipientReference({ label: 'X', address: SOL })).toEqual({ ok: false, code: 'ACCOUNT_SESSION_REQUIRED' });
    expect(store.savedRecipientsSnapshot()).toEqual({ status: 'SIGNED_OUT', recipients: [], code: 'ACCOUNT_SESSION_REQUIRED' });
  });

  it('matches a bound destination to a saved recipient only by exact canonical address', () => {
    expect(store.savedRecipientForAddress('0x52908400098527886E0F7030069857D2E4169EE7', [maria, solana])).toBe(maria);
    expect(store.savedRecipientForAddress(EVM, [maria, solana])).toBe(maria);
    expect(store.savedRecipientForAddress('0x52908400098527886E0F7030069857D2E4169Ee7', [maria])).toBeNull(); // not the EIP-55 spelling
    expect(store.savedRecipientForAddress(SOL, [maria, solana])).toBe(solana);
    expect(store.savedRecipientForAddress(SOL.toLowerCase(), [solana])).toBeNull();
    expect(store.savedRecipientForAddress('Maria', [maria])).toBeNull();
    expect(store.savedRecipientForAddress(null, [maria])).toBeNull();
  });
  it('a write that finishes after an invalidation never publishes a list built from the old one (review: flofi-data-privacy)', async () => {
    actions.list.mockResolvedValue({ ok: true, value: [maria] });
    await store.loadSavedRecipients();
    let finish: (value: unknown) => void = () => undefined;
    actions.save.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const pending = store.saveRecipientReference({ label: 'Minha Solana', address: SOL });
    store.invalidateSavedRecipients();
    finish({ ok: true, value: solana });
    await pending;
    // The old list (with Maria) was not republished with the new row: the next read fetches the current session's list.
    expect(store.savedRecipientsSnapshot()).toEqual({ status: 'IDLE', recipients: [], code: null });
  });
  it('MASTER-003 P13: a list read beside a save, which may predate it, is read once more, so the new recipient is never missing', async () => {
    const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
    // Both orders of the two answers: the list first, then the save; and the save first.
    for (const listFirst of [true, false]) {
      store.invalidateSavedRecipients(); actions.list.mockReset();
      let saved!: (value: unknown) => void, listed!: (value: unknown) => void;
      actions.save.mockReturnValueOnce(new Promise(done => { saved = done; })); actions.list.mockReturnValueOnce(new Promise(done => { listed = done; })).mockResolvedValue({ ok: true, value: [maria, solana] });
      const saving = store.saveRecipientReference({ label: 'Minha Solana', address: SOL }), reading = store.loadSavedRecipients();
      const list = async () => { listed({ ok: true, value: [maria] }); await reading; }, save = async () => { saved({ ok: true, value: solana }); await saving; };
      if (listFirst) { await list(); await save(); } else { await save(); await list(); }
      await settle();
      expect(store.savedRecipientsSnapshot()).toEqual({ status: 'READY', recipients: [maria, solana], code: null }); expect(actions.list).toHaveBeenCalledTimes(2);
    }
  });

  it('renaming a recipient removed elsewhere drops the row, as a remove does', async () => {
    actions.list.mockResolvedValue({ ok: true, value: [maria, solana] });
    await store.loadSavedRecipients();
    actions.rename.mockResolvedValue({ ok: false, code: 'RECIPIENT_NOT_FOUND' });
    expect(await store.renameRecipientReference(maria.id, 'Mãe')).toEqual({ ok: false, code: 'RECIPIENT_NOT_FOUND' });
    expect(store.savedRecipientsSnapshot().recipients).toEqual([solana]);
  });
  it('a signed-out or unavailable state is not re-read on every chat turn (only an invalidation reads again)', async () => {
    actions.list.mockResolvedValue({ ok: false, code: 'RECIPIENTS_UNAVAILABLE' });
    await store.loadSavedRecipients();
    await store.loadSavedRecipients({ ifStale: true });
    await store.loadSavedRecipients({ ifStale: true });
    expect(actions.list).toHaveBeenCalledTimes(1);
  });
  it('BTC-NATIVE-001: a Bitcoin save refused on a deployment without 0040 keeps the list and its READY status (never "recipients unavailable")', async () => {
    actions.list.mockResolvedValue({ ok: true, value: [maria, solana] });
    await store.loadSavedRecipients();
    actions.save.mockResolvedValueOnce({ ok: false, code: 'RECIPIENT_ECOSYSTEM_UNAVAILABLE' });
    expect(await store.saveRecipientReference({ label: 'Cofre frio', address: BTC_P2WPKH })).toEqual({ ok: false, code: 'RECIPIENT_ECOSYSTEM_UNAVAILABLE' });
    expect(store.savedRecipientsSnapshot()).toEqual({ status: 'READY', recipients: [maria, solana], code: null });
    // A later read is not suppressed either (the list is not marked unavailable).
    await store.loadSavedRecipients({ ifStale: true });
    expect(store.savedRecipientsSnapshot().status).toBe('READY');
  });
  it('BTC-NATIVE-001: a bound Bitcoin destination matches its saved recipient (Bech32 in any case, Base58Check exactly)', () => {
    const cold = view('c', 'Cofre frio', BTC_P2WPKH, 'BITCOIN'), legacy = view('d', 'Ana BTC', BTC_P2PKH, 'BITCOIN');
    expect(store.savedRecipientForAddress(BTC_P2WPKH, [maria, cold])).toBe(cold);
    expect(store.savedRecipientForAddress(BTC_P2WPKH.toUpperCase(), [maria, cold])).toBe(cold);
    expect(store.savedRecipientForAddress(BTC_P2PKH, [legacy, solana])).toBe(legacy);
    expect(store.savedRecipientForAddress(BTC_P2PKH.toLowerCase(), [legacy])).toBeNull();
    expect(store.savedRecipientForAddress(BTC_P2WPKH, [maria, solana])).toBeNull();
  });

  // P01 (BUILD-FLOFI-COINGECKO-NOTIFICATIONS-PORTFOLIO-001): a revisit of Credentials re-reads while the list already read stays shown.
  it('revalidates a READY list without swapping it for LOADING, and reads normally when nothing is READY', async () => {
    actions.list.mockResolvedValueOnce({ ok: true, value: [maria] });
    await store.loadSavedRecipients();
    let release!: (value: unknown) => void;
    actions.list.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    const pending = store.revalidateSavedRecipients();
    expect(store.savedRecipientsSnapshot()).toEqual({ status: 'READY', recipients: [maria], code: null });
    release({ ok: true, value: [maria, solana] });
    expect(await pending).toEqual({ status: 'READY', recipients: [maria, solana], code: null });
    // An ended session still empties it at once, as every read does.
    actions.list.mockResolvedValueOnce({ ok: false, code: 'ACCOUNT_SESSION_REQUIRED' });
    expect(await store.revalidateSavedRecipients()).toEqual({ status: 'SIGNED_OUT', recipients: [], code: 'ACCOUNT_SESSION_REQUIRED' });
    // Nothing READY (an invalidation, another session): the ordinary read, LOADING first.
    store.invalidateSavedRecipients();
    actions.list.mockResolvedValueOnce({ ok: true, value: [solana] });
    const read = store.revalidateSavedRecipients();
    expect(store.savedRecipientsSnapshot().status).toBe('LOADING');
    expect(await read).toEqual({ status: 'READY', recipients: [solana], code: null });
  });
});

// BUILD-FLOFI-AI-ORCHESTRATION-001: the chat names the account its page was loaded for; the pages name none, and read whichever is signed in.
describe('a list asked for by the account it must be of', () => {
  /** The server: whose session it is, and what each account holds. */
  let session: string | null, held: Record<string, SavedRecipientView[]>;
  const CHANGED = { ok: false, code: 'ACCOUNT_SESSION_CHANGED' }, compared = <T>(scope: string | undefined, work: (mine: string) => T) => session === null ? { ok: false, code: 'ACCOUNT_SESSION_REQUIRED' } : scope !== undefined && scope !== session ? CHANGED : { ok: true, value: work(session) };
  beforeEach(() => {
    session = 'mine'; held = { mine: [maria], other: [solana] };
    actions.list.mockImplementation(async (scope?: string) => compared(scope, mine => [...held[mine]!])); actions.save.mockImplementation(async ({ label, address }: { label: string; address: string }, scope?: string) => compared(scope, mine => { const item = view('n', label, address, 'SOLANA'); held[mine] = [...held[mine]!, item]; return item; }));
    actions.rename.mockImplementation(async (id: string, label: string, scope?: string) => compared(scope, mine => { held[mine] = held[mine]!.map(item => item.id === id ? { ...item, label } : item); return held[mine]!.find(item => item.id === id)!; }));
    actions.remove.mockImplementation(async (id: string, scope?: string) => compared(scope, mine => { held[mine] = held[mine]!.filter(item => item.id !== id); return null; }));
  });
  it('is compared by the server, says whose it is, and is reused only by who asks for the same one', async () => {
    expect(await store.loadSavedRecipients({ scope: 'mine' })).toEqual({ status: 'READY', recipients: [maria], code: null, scope: 'mine' }); expect(actions.list).toHaveBeenCalledExactlyOnceWith('mine');
    await store.loadSavedRecipients({ ifStale: true, scope: 'mine' }); await store.loadSavedRecipients({ ifStale: true }); expect(actions.list).toHaveBeenCalledOnce();
    // One read for whoever is signed in proves nothing, however fresh it is.
    store.invalidateSavedRecipients(); await store.loadSavedRecipients(); expect(store.savedRecipientsSnapshot()).not.toHaveProperty('scope'); await store.loadSavedRecipients({ ifStale: true, scope: 'mine' }); expect(actions.list.mock.calls).toEqual([['mine'], [], ['mine']]);
  });
  it('is never another account\'s: not one the page read, not one being read, and nothing of it stays', async () => {
    session = 'other'; expect((await store.loadSavedRecipients()).recipients).toEqual([solana]);
    expect(await store.loadSavedRecipients({ ifStale: true, scope: 'mine' })).toEqual({ status: 'ERROR', recipients: [], code: 'ACCOUNT_SESSION_CHANGED' }); expect(store.savedRecipientsSnapshot().recipients).toEqual([]);
    // Asked for while a page's read is on its way: that answer is the page's, and this caller gets its own.
    const [page, chat] = await Promise.all([store.loadSavedRecipients(), store.loadSavedRecipients({ ifStale: true, scope: 'mine' })]); expect(page.recipients).toEqual([solana]); expect(chat).toMatchObject({ status: 'ERROR', recipients: [], code: 'ACCOUNT_SESSION_CHANGED' });
    // One that failed over a list the page holds hands none of it over.
    await store.loadSavedRecipients(); actions.list.mockRejectedValueOnce(Error('network')); expect(await store.loadSavedRecipients({ scope: 'mine' })).toMatchObject({ status: 'ERROR', recipients: [], code: 'RECIPIENTS_REQUEST_FAILED' }); expect(store.savedRecipientsSnapshot().recipients).toEqual([solana]);
    // Superseded by the page's own read of the other account while it was on its way.
    let late!: (value: unknown) => void; actions.list.mockReturnValueOnce(new Promise(done => { late = done; })); const pending = store.loadSavedRecipients({ scope: 'mine' }); store.invalidateSavedRecipients(); await store.loadSavedRecipients(); late({ ok: true, value: [maria] }); expect(await pending).toMatchObject({ status: 'ERROR', recipients: [] });
  });
  it('is written only in that account, and a refusal leaves neither account\'s names here', async () => {
    const said = { label: 'Bia', address: SOL }; await store.loadSavedRecipients({ scope: 'mine' }); expect(await store.saveRecipientReference(said, 'mine')).toMatchObject({ ok: true }); expect(store.savedRecipientsSnapshot()).toMatchObject({ recipients: [{ label: 'Maria' }, { label: 'Bia' }], scope: 'mine' });
    session = 'other'; const before = { ...held };
    for (const write of [() => store.saveRecipientReference(said, 'mine'), () => store.renameRecipientReference(solana.id, 'Bia', 'mine'), () => store.removeRecipientReference(solana.id, 'mine'), () => store.changeRecipientAddress({ id: solana.id, label: 'Minha Solana', address: EVM }, 'mine')]) {
      await store.loadSavedRecipients(); expect(await write()).toEqual({ ok: false, code: 'ACCOUNT_SESSION_CHANGED' }); expect(store.savedRecipientsSnapshot()).toEqual({ status: 'ERROR', recipients: [], code: 'ACCOUNT_SESSION_CHANGED' });
    }
    expect(held).toEqual(before); session = null; expect(await store.saveRecipientReference(said, 'mine')).toEqual({ ok: false, code: 'ACCOUNT_SESSION_REQUIRED' }); expect(store.savedRecipientsSnapshot().status).toBe('SIGNED_OUT');
    // Signed in to it again, from another tab: the page of the account finds it without being loaded again.
    session = 'mine'; expect((await store.loadSavedRecipients({ ifStale: true, scope: 'mine' })).status).toBe('READY');
  });
  it('is not called this account\'s any more after a page wrote without saying for whom', async () => {
    await store.loadSavedRecipients({ scope: 'mine' }); await store.renameRecipientReference(maria.id, 'Mãe'); expect(actions.rename).toHaveBeenLastCalledWith(maria.id, 'Mãe', undefined); expect(store.savedRecipientsSnapshot()).toEqual({ status: 'READY', recipients: [{ ...maria, label: 'Mãe' }], code: null });
    await store.loadSavedRecipients({ ifStale: true, scope: 'mine' }); expect(actions.list).toHaveBeenCalledTimes(2);
  });
  it('is one account\'s through every step of a change of address: another one signed in halfway is never touched', async () => {
    held.other = [{ ...maria }]; await store.loadSavedRecipients({ scope: 'mine' }); const save = actions.save.getMockImplementation()!; actions.save.mockImplementationOnce(async (...args: unknown[]) => { const saved = await save(...args); session = 'other'; return saved; });
    expect(await store.changeRecipientAddress({ id: maria.id, label: 'Maria', address: SOL }, 'mine')).toMatchObject({ ok: false, code: 'ACCOUNT_SESSION_CHANGED', existing: { label: 'Maria (2)' } }); expect(held.other).toEqual([maria]); expect(held.mine!.map(item => item.label)).toEqual(['Maria', 'Maria (2)']);
    // Back in this account, asking again finishes it and saves nothing twice.
    session = 'mine'; expect(await store.changeRecipientAddress({ id: maria.id, label: 'Maria', address: SOL }, 'mine')).toMatchObject({ ok: true, value: { label: 'Maria', address: SOL } }); expect(held.mine!.map(item => [item.label, item.address])).toEqual([['Maria', SOL]]); expect(actions.save).toHaveBeenCalledOnce();
  });
});

// BUILD-FLOFI-AI-ORCHESTRATION-001: a contact's address changed from the chat. The account's store has no such write: it is three, and any of them can fail.
describe('the address of a saved name', () => {
  const next = 'GsWtMd3S5133XPhnfeR1CvPLcLxBSknhVhmaW7fHevBq', fresh = view('z', 'Maria (2)', next, 'SOLANA'), change = () => store.changeRecipientAddress({ id: maria.id, label: 'Maria', address: next });
  /** The account as the server holds it, so that each answer is what is really there. */
  let held: SavedRecipientView[];
  beforeEach(() => {
    held = [maria]; actions.list.mockImplementation(async () => ({ ok: true, value: [...held] })); actions.save.mockImplementation(async ({ label, address }: { label: string; address: string }) => { held.push({ ...fresh, label, address }); return { ok: true, value: held.at(-1)! }; });
    actions.remove.mockImplementation(async (id: string) => { held = held.filter(item => item.id !== id); return { ok: true, value: null }; }); actions.rename.mockImplementation(async (id: string, label: string) => { held = held.map(item => item.id === id ? { ...item, label } : item); return { ok: true, value: held.find(item => item.id === id)! }; });
  });
  it('moves to the new one and keeps its name', async () => {
    expect(await change()).toEqual({ ok: true, value: { ...fresh, label: 'Maria' } }); expect(held).toEqual([{ ...fresh, label: 'Maria' }]); expect(store.savedRecipientsSnapshot().recipients).toEqual(held);
    // Asked again after an answer that never came, nothing is written twice.
    actions.save.mockClear(); expect(await change()).toMatchObject({ ok: true }); expect(actions.save).not.toHaveBeenCalled();
  });
  it('never leaves the person without it: what fails is taken back or said', async () => {
    actions.save.mockResolvedValueOnce({ ok: false, code: 'RECIPIENT_LIMIT' }); expect(await change()).toEqual({ ok: false, code: 'RECIPIENT_LIMIT' }); expect(held).toEqual([maria]);
    actions.remove.mockResolvedValueOnce({ ok: false, code: 'RECIPIENTS_RATE_LIMITED' }); expect(await change()).toEqual({ ok: false, code: 'RECIPIENTS_RATE_LIMITED' }); expect(held).toEqual([maria]);
    // The old one went and only its answer was lost: the new one stays and takes the name.
    actions.remove.mockImplementationOnce(async (id: string) => { held = held.filter(item => item.id !== id); throw Error('network'); }); expect(await change()).toMatchObject({ ok: true }); expect(held).toEqual([{ ...fresh, label: 'Maria' }]);
  });
  it('renamed after the change was shown keeps the name it has now, also when somebody else took the one before', async () => {
    held = [{ ...maria, label: 'Mãe' }]; expect(await change()).toMatchObject({ ok: true, value: { label: 'Mãe', address: next } }); expect(held).toEqual([{ ...fresh, label: 'Mãe' }]);
    const taken = view('t', 'Maria', '0x' + '7'.repeat(40), 'EVM'); held = [{ ...maria, label: 'Mãe' }, taken]; expect(await change()).toMatchObject({ ok: true, value: { label: 'Mãe' } }); expect(held.map(item => item.label).sort()).toEqual(['Maria', 'Mãe']);
  });
  it('whose name could not be given back is finished by asking again', async () => {
    actions.rename.mockResolvedValueOnce({ ok: false, code: 'RECIPIENTS_REQUEST_FAILED' }); expect(await change()).toEqual({ ok: false, code: 'RECIPIENTS_REQUEST_FAILED', existing: fresh }); expect(held).toEqual([fresh]); expect(await change()).toMatchObject({ ok: true }); expect(held).toEqual([{ ...fresh, label: 'Maria' }]);
  });
  it('is not one another name already has, and a list that cannot be read changes nothing', async () => {
    held = [maria, solana]; expect(await change()).toEqual({ ok: false, code: 'RECIPIENT_EXISTS', existing: solana }); actions.list.mockResolvedValueOnce({ ok: false, code: 'RECIPIENTS_REQUEST_FAILED' }); expect(await change()).toEqual({ ok: false, code: 'RECIPIENTS_REQUEST_FAILED' });
    held = []; expect(await change()).toEqual({ ok: false, code: 'RECIPIENT_NOT_FOUND' }); expect(actions.save).not.toHaveBeenCalled();
  });
});
