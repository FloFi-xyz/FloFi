// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AI-ORCHESTRATION-001: what the chat writes to a person's account and what it says of it. Doubles only, at the client functions the account's own pages call.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountWrite, PlanLeft } from '../domain/account-actions';
import type { SavedRecipientView } from '../domain/saved-recipients';
import type { WalletInventoryEntry } from '../domain/wallet-inventory';
import { deferred } from '../test-utils/hook-harness';
import { forgetAccountWrites, runAccountWrite, sessionAccount, type AccountPorts, type PlanShell } from './copilot-account-actions';

const at = '2026-12-01T12:00:00.000Z', EVM = '0x52908400098527886e0f7030069857d2e4169ee7', SOL = 'GsWtMd3S5133XPhnfeR1CvPLcLxBSknhVhmaW7fHevBq', OWN = '0x' + 'a1'.repeat(20), ID = 'b'.repeat(26);
const person = (id: string, label: string, address = EVM, ecosystem: SavedRecipientView['ecosystem'] = 'EVM'): SavedRecipientView => ({ id: `rcp_${id.padEnd(26, 'a')}`, label, address, ecosystem, createdAt: at, updatedAt: at, status: 'EXTERNAL' });
const ana = person('b', 'Ana'), owner = { namespace: 'eip155' as const, address: OWN };
const entry = (over: Partial<WalletInventoryEntry> = {}): WalletInventoryEntry => ({ key: 'k', ecosystem: 'evm', address: OWN, label: 'Main', providerName: 'MetaMask', providerKey: 'io.metamask', network: null, saved: null, designation: 'external',
  active: { ecosystem: 'evm', address: OWN, providerKey: 'io.metamask', providerName: 'MetaMask', network: null }, account: { id: `evm:${OWN}`, ecosystem: 'evm', address: OWN, origin: 'external', provider: 'io.metamask', providerName: 'MetaMask', export: 'none', label: 'Main', addedAt: at }, ...over });
let ports: AccountPorts, plans: { [K in keyof PlanShell]: PlanShell[K] }, order: string[];
const ready = (...recipients: SavedRecipientView[]) => ({ status: 'READY' as const, recipients, code: null }), unread = { status: 'ERROR' as const, recipients: [], code: 'RECIPIENTS_REQUEST_FAILED' };
beforeEach(() => {
  forgetAccountWrites(); order = [];
  plans = { owner, items: [], error: null, loading: false, opening: null, canvas: { id: 'workflow-9', name: null, steps: 2, settingUp: false, incomplete: false, saved: false, owner }, save: vi.fn(async (name: string) => ({ ok: true as const, id: 'workflow-9', name })), rename: vi.fn(async (_owner, id: string, name: string) => ({ ok: true as const, id, name })),
    name: vi.fn(), copy: vi.fn(async (_owner, _id, name: string, id: string) => ({ ok: true as const, id, name })), keep: vi.fn(async () => { order.push('keep'); return true; }), open: vi.fn(async () => { order.push('open'); return true; }), prepare: vi.fn(() => { order.push('prepare'); }), startNew: vi.fn(() => { order.push('new'); }), change: vi.fn(async () => ({ ok: true as const, disposition: 'ARCHIVED' as const })) };
  ports = { session: vi.fn(async () => 'SAME' as const), recipients: { read: vi.fn(async () => ready(ana)), save: vi.fn(async input => ({ ok: true as const, value: person('c', input.label, input.address) })), rename: vi.fn(async (_id: string, label: string) => ({ ok: true as const, value: { ...ana, label } })), remove: vi.fn(async () => ({ ok: true as const, value: null })), change: vi.fn(async input => ({ ok: true as const, value: person('d', input.label, input.address) })) },
    wallets: { find: vi.fn(() => entry()), read: vi.fn(async () => [entry()]), rename: vi.fn(async () => ({ ok: true as const })), remove: vi.fn(async () => ({ ok: true as const })), changed: vi.fn(), keepHere: vi.fn(), renameHere: vi.fn(), removeHere: vi.fn(), select: vi.fn(), activate: vi.fn(async () => ({ ok: true as const, address: OWN })),
      connect: vi.fn(async () => ({ ecosystem: 'evm' as const, address: OWN, providerKey: 'io.metamask', providerName: 'MetaMask', network: null })), disconnect: vi.fn() },
    plans: () => plans, language: vi.fn(), theme: vi.fn() };
});
const save: AccountWrite = { op: 'RECIPIENT_SAVE', label: 'Bia', address: EVM, ecosystem: 'EVM', own: null };
const run = (write: AccountWrite, id = ID) => runAccountWrite(id, write, ports, 'EN');

describe('a contact', () => {
  it('is saved exactly as it was said, and said to be saved only by the answer', async () => {
    const pending = deferred<Awaited<ReturnType<AccountPorts['recipients']['save']>>>(); vi.mocked(ports.recipients.save).mockReturnValue(pending.promise);
    let told = false; const work = run(save).then(outcome => { told = true; return outcome; });
    await new Promise(resolve => setTimeout(resolve)); expect(told).toBe(false); expect(ports.recipients.save).toHaveBeenCalledWith({ label: 'Bia', address: EVM, ecosystem: 'EVM' });
    pending.resolve({ ok: true, value: person('c', 'Bia') });
    expect(await work).toEqual({ status: 'DONE', text: `Saved “Bia”: ${EVM} (EVM).`, recall: 'Flofi saved the contact the user asked for.', card: null, last: { recipient: person('c', 'Bia').id } });
  });
  it('is never written to another account: the session is compared first, and an answer that proves nothing is a refusal', async () => {
    for (const [session, text] of [['CHANGED', 'signed in to another account'], ['SIGNED_OUT', 'Sign in again'], ['UNREAD', 'could not be checked now']] as const) {
      vi.mocked(ports.session).mockResolvedValueOnce(session); expect(await run(save)).toMatchObject({ status: 'FAILED', text: expect.stringContaining(text) });
    }
    vi.mocked(ports.session).mockRejectedValueOnce(Error('network')); expect((await run({ op: 'RECIPIENT_REMOVE', id: ana.id, label: 'Ana', address: EVM })).status).toBe('FAILED');
    vi.mocked(ports.session).mockResolvedValueOnce('CHANGED'); expect((await run({ op: 'WALLET_REMOVE', key: 'k', label: 'Main', address: OWN, device: false })).status).toBe('FAILED');
    for (const write of [ports.recipients.save, ports.recipients.remove, ports.wallets.remove]) expect(write).not.toHaveBeenCalled();
  });
  it('pressed twice is saved once, and pressed again after it was done answers the same', async () => {
    const [a, b] = await Promise.all([run(save), run(save)]); expect(a).toBe(b); expect(await run(save)).toBe(a); expect(ports.recipients.save).toHaveBeenCalledOnce();
    await run(save, 'c'.repeat(26)); expect(ports.recipients.save).toHaveBeenCalledTimes(2);
  });
  it('whose answer never came is looked for before anything is said or written again', async () => {
    vi.mocked(ports.recipients.save).mockResolvedValue({ ok: false, code: 'RECIPIENTS_REQUEST_FAILED' });
    // It was saved: only the answer was lost.
    vi.mocked(ports.recipients.read).mockResolvedValueOnce(ready(person('c', 'Bia'))); expect((await run(save, 'd'.repeat(26))).status).toBe('DONE');
    // It was not.
    expect(await run(save, 'e'.repeat(26))).toMatchObject({ status: 'FAILED', text: expect.stringContaining('Nothing changed') });
    // Nobody can say: the next press reads first and does not write what is there.
    vi.mocked(ports.recipients.read).mockResolvedValueOnce(unread); expect(await run(save)).toMatchObject({ status: 'UNKNOWN', text: expect.stringContaining('not certain'), recall: 'Flofi could not confirm whether the change was made, and said so.' });
    const calls = vi.mocked(ports.recipients.save).mock.calls.length; vi.mocked(ports.recipients.read).mockResolvedValueOnce(ready(person('c', 'Bia')));
    expect((await run(save)).status).toBe('DONE'); expect(ports.recipients.save).toHaveBeenCalledTimes(calls);
  });
  it('that exists already shows the one there is, under its own name', async () => {
    vi.mocked(ports.recipients.save).mockResolvedValue({ ok: false, code: 'RECIPIENT_EXISTS', existing: ana });
    expect(await run(save)).toMatchObject({ status: 'FAILED', text: 'That address is already saved as “Ana”.', card: { kind: 'LIST', area: 'RECIPIENTS', only: [ana.id] } });
    expect(await run({ ...save, label: 'ana' } as AccountWrite, 'c'.repeat(26))).toMatchObject({ status: 'DONE', text: expect.stringContaining('already saved') });
  });
  it('that cannot be saved says the service\'s own reason, in the language of the message', async () => {
    vi.mocked(ports.recipients.save).mockResolvedValue({ ok: false, code: 'RECIPIENT_LIMIT' });
    expect((await run(save)).text).toBe('You have reached the limit of saved recipients. Remove one to add another.'); expect((await runAccountWrite('c'.repeat(26), save, ports, 'PT')).text).toMatch(/limite/i);
  });
  it('is renamed, moved to another address or removed; one already gone is gone', async () => {
    expect((await run({ op: 'RECIPIENT_RENAME', id: ana.id, from: 'Ana', address: EVM, label: 'Ana Paula' }, 'c'.repeat(26))).text).toBe('“Ana” is now “Ana Paula”.');
    expect((await run({ op: 'RECIPIENT_CHANGE_ADDRESS', id: ana.id, label: 'Ana', from: EVM, address: SOL, ecosystem: 'SOLANA', own: null }, 'd'.repeat(26))).text).toBe(`“Ana” is now ${SOL} (Solana).`); expect(ports.recipients.change).toHaveBeenCalledWith({ id: ana.id, label: 'Ana', address: SOL });
    vi.mocked(ports.recipients.remove).mockResolvedValue({ ok: false, code: 'RECIPIENT_NOT_FOUND' }); expect((await run({ op: 'RECIPIENT_REMOVE', id: ana.id, label: 'Ana', address: EVM })).status).toBe('DONE');
  });
});

describe('a wallet', () => {
  it('connected already is only chosen; one that is not is connected by the click, and says what the extension answered', async () => {
    expect((await run({ op: 'WALLET_SELECT', key: 'k', label: 'Main', address: OWN })).text).toBe('Now using “Main”.'); expect(ports.wallets.select).toHaveBeenCalledWith('evm'); expect(ports.wallets.activate).not.toHaveBeenCalled();
    vi.mocked(ports.wallets.find).mockReturnValue(entry({ active: null })); const connect: AccountWrite = { op: 'WALLET_CONNECT', key: 'k', label: 'Main', address: OWN, ecosystem: 'EVM' };
    vi.mocked(ports.wallets.activate).mockResolvedValueOnce({ ok: false, code: 'OTHER_ADDRESS', providerName: 'MetaMask', address: EVM }); expect((await run(connect, 'c'.repeat(26))).text).toBe(`MetaMask connected ${EVM}, which is another address. Choose the right one in the wallet.`);
    vi.mocked(ports.wallets.activate).mockResolvedValueOnce({ ok: false, code: 'NOT_DETECTED', providerName: 'MetaMask' }); expect((await run(connect, 'c'.repeat(26))).text).toBe('MetaMask was not found in this browser.'); expect(ports.wallets.select).toHaveBeenCalledOnce();
    expect((await run(connect, 'c'.repeat(26))).status).toBe('DONE');
  });
  it('is asked for in the selector when none was named, and closing it says nothing', async () => {
    const ask: AccountWrite = { op: 'WALLET_CONNECT', key: null, label: null, address: null, ecosystem: 'SOLANA' }; vi.mocked(ports.wallets.connect).mockResolvedValueOnce(null);
    expect(await run(ask)).toMatchObject({ status: 'CANCELLED', text: '' }); expect(ports.wallets.connect).toHaveBeenCalledWith(['solana']); expect((await run(ask)).text).toBe('Connected: MetaMask 0xa1a1…a1a1.');
  });
  it('is renamed where it is kept: the account, this device, or here for the first time', async () => {
    const rename: AccountWrite = { op: 'WALLET_RENAME', key: 'k', from: 'Main', address: OWN, label: 'Cofre' };
    await run(rename); expect(ports.wallets.rename).toHaveBeenCalledWith(`evm:${OWN}`, 'Cofre'); expect(ports.wallets.changed).toHaveBeenCalledOnce(); expect(ports.wallets.renameHere).not.toHaveBeenCalled();
    vi.mocked(ports.wallets.find).mockReturnValue(entry({ account: null })); await run(rename, 'c'.repeat(26)); expect(ports.wallets.keepHere).toHaveBeenCalledOnce(); expect(ports.wallets.renameHere).toHaveBeenCalledWith(`evm:io.metamask:${OWN}`, 'Cofre');
    vi.mocked(ports.wallets.find).mockReturnValue(null); expect((await run(rename, 'd'.repeat(26))).text).toBe('That wallet is not there any more.');
  });
  it('is removed as the Wallets page removes it, and one FloFi keeps is not', async () => {
    const remove: AccountWrite = { op: 'WALLET_REMOVE', key: 'k', label: 'Main', address: OWN, device: false }; vi.mocked(ports.wallets.find).mockReturnValue(entry({ saved: { id: 's' } as never }));
    expect((await run(remove)).status).toBe('DONE'); expect(ports.wallets.remove).toHaveBeenCalledWith(`evm:${OWN}`); expect(ports.wallets.disconnect).toHaveBeenCalledWith('evm'); expect(ports.wallets.removeHere).toHaveBeenCalledWith('s');
    vi.mocked(ports.wallets.find).mockReturnValue(entry({ account: { ...entry().account!, origin: 'generated' } })); expect((await run(remove, 'c'.repeat(26))).text).toMatch(/stay in your account/); expect(ports.wallets.remove).toHaveBeenCalledOnce();
  });
});

// Found by an independent review: a card kept with its conversation is pressed right after a reload, before the page read the account.
describe('a wallet of an account that was not read yet', () => {
  const bare = entry({ account: null, saved: { id: 's' } as never });
  it('is renamed in the account and not only on this device', async () => {
    vi.mocked(ports.wallets.find).mockReturnValueOnce(bare); expect((await run({ op: 'WALLET_RENAME', key: 'account:evm', from: 'Main', address: OWN, label: 'Cofre' })).status).toBe('DONE'); expect(ports.wallets.read).toHaveBeenCalledOnce(); expect(ports.wallets.rename).toHaveBeenCalledWith(`evm:${OWN}`, 'Cofre');
  });
  it('is removed from the account before anything says so, and only by whoever is signed in to it', async () => {
    const remove: AccountWrite = { op: 'WALLET_REMOVE', key: 'account:evm', label: 'Main', address: OWN, device: false };
    vi.mocked(ports.wallets.find).mockReturnValueOnce(bare); expect((await run(remove)).status).toBe('DONE'); expect(ports.wallets.remove).toHaveBeenCalledWith(`evm:${OWN}`);
    // The session ended: the account lists nothing, which is no proof that the wallet left it.
    vi.mocked(ports.wallets.find).mockReturnValue(bare); vi.mocked(ports.session).mockResolvedValueOnce('SIGNED_OUT'); expect((await run(remove, 'c'.repeat(26))).status).toBe('FAILED'); expect(ports.wallets.removeHere).not.toHaveBeenCalled(); expect(ports.wallets.disconnect).toHaveBeenCalledOnce();
  });
  it('that cannot be read changes nothing', async () => {
    vi.mocked(ports.wallets.find).mockReturnValue(bare); vi.mocked(ports.wallets.read).mockResolvedValue(null);
    for (const write of [{ op: 'WALLET_RENAME', key: 'k', from: 'Main', address: OWN, label: 'Cofre' }, { op: 'WALLET_REMOVE', key: 'k', label: 'Main', address: OWN, device: false }] satisfies AccountWrite[]) expect(await run(write)).toMatchObject({ status: 'FAILED', text: expect.stringContaining('nothing was changed') });
    expect(ports.wallets.renameHere).not.toHaveBeenCalled(); expect(ports.wallets.removeHere).not.toHaveBeenCalled();
    // One that only this device keeps needs no account.
    expect((await run({ op: 'WALLET_REMOVE', key: 'k', label: 'Main', address: OWN, device: true }, 'd'.repeat(26))).status).toBe('DONE'); expect(ports.wallets.removeHere).toHaveBeenCalledWith('s');
  });
});
describe('what is said of a change', () => {
  it('is never the answer to another change asked under the same id', async () => {
    const [first, second] = await Promise.all([run(save), run({ ...save, label: 'Caio', address: SOL, ecosystem: 'SOLANA' })]); expect(first.text).toContain('Bia'); expect(second.text).toBe(`Saved “Caio”: ${SOL} (Solana).`); expect(ports.recipients.save).toHaveBeenCalledTimes(2);
    // The same change read back from a stored card, its fields in another order, is the same change.
    expect(await run(Object.fromEntries(Object.entries(save).reverse()) as AccountWrite)).toBe(first); expect(ports.recipients.save).toHaveBeenCalledTimes(2);
  });
  it('that stopped halfway is never that nothing changed', async () => {
    const change: AccountWrite = { op: 'RECIPIENT_CHANGE_ADDRESS', id: ana.id, label: 'Ana', from: EVM, address: SOL, ecosystem: 'SOLANA', own: null }, half = person('d', 'Ana (2)', SOL, 'SOLANA');
    vi.mocked(ports.recipients.change).mockResolvedValue({ ok: false, code: 'RECIPIENTS_REQUEST_FAILED', existing: half }); vi.mocked(ports.recipients.read).mockResolvedValue(ready(half));
    expect(await run(change)).toMatchObject({ status: 'FAILED', text: 'This is not finished: the new address is saved as “Ana (2)”. Try again to finish it.', card: { kind: 'LIST', only: [half.id] } }); expect((await runAccountWrite(ID, change, ports, 'PT')).text).toMatch(/^Isso não terminou/);
    vi.mocked(ports.recipients.change).mockResolvedValue({ ok: false, code: 'RECIPIENT_EXISTS', existing: ana }); expect((await run(change)).text).toBe('That address is already saved as “Ana”.');
  });
});

describe('a saved plan', () => {
  const open = (leaves: PlanLeft): AccountWrite => ({ op: 'PLAN_OPEN', owner, id: 'workflow-1', name: 'Weekly DCA', leaves });
  it('is saved, renamed and copied under the wallet it belongs to, and says which when it is not the one listed', async () => {
    expect((await run({ op: 'PLAN_SAVE', id: 'workflow-9', name: 'DCA', bound: [] })).text).toBe('Saved as “DCA”.'); expect((await run({ op: 'PLAN_SAVE', id: 'workflow-8', name: 'DCA', bound: [] }, 'c'.repeat(26))).text).toBe('The plan on the Canvas changed. Ask again.');
    plans = { ...plans, canvas: { ...plans.canvas, owner: { namespace: 'solana', address: SOL } } }; expect((await run({ op: 'PLAN_SAVE', id: 'workflow-9', name: 'DCA', bound: [] }, 'd'.repeat(26))).text).toBe('Saved as “DCA” in wallet GsWtMd…evBq.');
    // The copy's own identity comes from the act, so doing it again makes the same one.
    await run({ op: 'PLAN_DUPLICATE', owner, id: 'workflow-1', from: 'DCA', name: 'DCA (copy)' }, 'e'.repeat(26)); expect(plans.copy).toHaveBeenCalledWith(owner, 'workflow-1', 'DCA (copy)', `workflow-${'e'.repeat(26)}`);
    expect((await run({ op: 'PLAN_RENAME', owner, id: 'workflow-1', from: 'DCA', name: 'DCA 2', stored: true, bound: ['Friday'] }, 'f'.repeat(26))).text).toBe('“DCA” is now “DCA 2”. “Friday” runs this plan and will need to be linked again.');
  });
  it('that no wallet of this page holds is refused, and an answer that never came is not a success', async () => {
    vi.mocked(plans.rename).mockResolvedValueOnce({ ok: false, code: 'WALLET_CHANGED' }).mockResolvedValueOnce({ ok: false, code: 'WORKFLOW_UNAVAILABLE' }); const rename: AccountWrite = { op: 'PLAN_RENAME', owner, id: 'workflow-1', from: 'DCA', name: 'DCA 2', stored: true, bound: [] };
    expect((await run(rename)).text).toMatch(/Another wallet is connected now/); expect((await run(rename)).status).toBe('UNKNOWN'); expect((await run(rename)).status).toBe('DONE');
  });
  it('of a wallet that is not verified here leads to the page where it is', async () => {
    vi.mocked(plans.save).mockResolvedValue({ ok: false, code: 'WALLET_SESSION_REQUIRED' }); expect(await run({ op: 'PLAN_SAVE', id: 'workflow-9', name: 'DCA', bound: [] })).toMatchObject({ status: 'FAILED', text: expect.stringContaining('Verify this wallet'), card: { kind: 'PAGE', page: 'SAVED_PLANS' } });
  });
  it('takes the place of unfinished work only after that was saved', async () => {
    plans = { ...plans, opening: 'GUARDIAN_PREPARE_WORKFLOW_UNFINISHED' }; const kept = { as: 'KEPT', name: null, settingUp: false, bound: [] } as const;
    vi.mocked(plans.keep).mockResolvedValueOnce(false); expect((await run(open(kept))).text).toBe('The plan on the Canvas could not be saved, so it stays open.'); expect(plans.open).not.toHaveBeenCalled();
    expect((await run(open(kept))).text).toBe('“Weekly DCA” is on the Canvas.'); expect(order).toEqual(['keep', 'open']);
    // Nothing was open when it was asked for, and now something is: it is not lost to an old answer.
    order = []; expect((await run(open({ as: 'NOTHING' }), 'c'.repeat(26))).text).toBe('The plan on the Canvas changed. Ask again.'); expect(order).toEqual([]);
    plans = { ...plans, opening: 'POSITION_WORKFLOW_EXECUTING' }; expect((await run(open(kept), 'd'.repeat(26))).status).toBe('FAILED'); expect(order).toEqual([]);
  });
  it('is opened and simulated by the Editor\'s own Simulate, and a new one leaves this conversation', async () => {
    plans = { ...plans, canvas: { ...plans.canvas, steps: 0 } }; await run({ op: 'PLAN_PREPARE', owner, id: 'workflow-1', name: 'DCA', leaves: { as: 'NOTHING' } }); expect(order).toEqual(['open', 'prepare']);
    order = []; plans = { ...plans, canvas: { ...plans.canvas, steps: 2 } }; await run({ op: 'PLAN_PREPARE', owner, id: 'workflow-9', name: 'Open', leaves: { as: 'NOTHING' } }, 'c'.repeat(26)); expect(order).toEqual(['prepare']);
    expect(await run({ op: 'PLAN_NEW', leaves: { as: 'NOTHING' } }, 'd'.repeat(26))).toMatchObject({ status: 'DONE', left: true }); vi.mocked(plans.open).mockResolvedValueOnce(false); expect((await run(open({ as: 'NOTHING' }), 'e'.repeat(26))).text).toMatch(/could not be opened now/);
  });
  it('is archived or deleted by the history\'s own rules', async () => {
    const remove: AccountWrite = { op: 'PLAN_DELETE', owner, id: 'workflow-1', name: 'DCA' }; expect((await run({ ...remove, op: 'PLAN_ARCHIVE' })).text).toBe('“DCA” archived.');
    vi.mocked(plans.change).mockResolvedValueOnce({ ok: false, code: 'RUN_DELETE_REFUSED', reason: 'DEPENDENCY' }); expect((await run(remove, 'c'.repeat(26))).text).toMatch(/Archive it instead/);
    vi.mocked(plans.change).mockRejectedValueOnce(Error('network')).mockResolvedValueOnce({ ok: false, code: 'RUN_NOT_FOUND' }); expect((await run(remove, 'd'.repeat(26))).status).toBe('UNKNOWN'); expect((await run(remove, 'd'.repeat(26))).status).toBe('DONE');
  });
});

describe('the rest', () => {
  it('sets the language and the theme', async () => {
    expect((await run({ op: 'LANGUAGE', value: 'PT' })).text).toBe('O FloFi agora está em português.'); expect(ports.language).toHaveBeenCalledWith('PT'); await run({ op: 'THEME', value: 'dark' }, 'c'.repeat(26)); expect(ports.theme).toHaveBeenCalledWith('dark');
  });
  it('knows whose session answers from the one read that compares it, and takes nothing else for a proof', async () => {
    const answers = (code: string | null) => sessionAccount('scope', async (id, after, scope) => { expect([id, after, scope]).toEqual([expect.stringMatching(/^cnv_[a-z2-7]{26}$/), 0, 'scope']); return code ? { ok: false, code } : { ok: true }; });
    for (const code of ['CONVERSATION_NOT_FOUND', 'CONVERSATIONS_UNAVAILABLE', 'CONVERSATIONS_RATE_LIMITED', null]) expect(await answers(code), String(code)).toBe('SAME');
    expect(await answers('ACCOUNT_SESSION_CHANGED')).toBe('CHANGED'); expect(await answers('ACCOUNT_SESSION_REQUIRED')).toBe('SIGNED_OUT');
    for (const code of ['CONVERSATIONS_REQUEST_FAILED', 'ACCOUNTS_UNAVAILABLE', 'CONVERSATION_CROSS_ORIGIN_REFUSED', '']) expect(await answers(code || 'X')).toBe('UNREAD');
    expect(await sessionAccount(null, async () => { throw Error('offline'); })).toBe('UNREAD');
  });
});
