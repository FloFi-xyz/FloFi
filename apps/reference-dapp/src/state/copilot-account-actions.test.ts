// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AI-ORCHESTRATION-001: what the chat writes to a person's account and what it says of it. Doubles only, at the client functions the account's own pages call.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_RECALL, accountConfirmView } from '../domain/account-action-text';
import type { AccountWrite, PlanLeft } from '../domain/account-actions';
import type { SavedRecipientView } from '../domain/saved-recipients';
import type { WalletInventoryEntry } from '../domain/wallet-inventory';
import { deferred } from '../test-utils/hook-harness';
import { forgetAccountWrites, runAccountWrite, type AccountPorts, type PlanShell } from './copilot-account-actions';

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
  ports = { verified: vi.fn(async () => true), recipients: { read: vi.fn(async () => ready(ana)), save: vi.fn(async input => ({ ok: true as const, value: person('c', input.label, input.address) })), rename: vi.fn(async (_id: string, label: string) => ({ ok: true as const, value: { ...ana, label } })), remove: vi.fn(async () => ({ ok: true as const, value: null })), change: vi.fn(async input => ({ ok: true as const, value: person('d', input.label, input.address) })) },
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
  it('is never written to another account: the server compares it in the write itself, and its refusal is what is said', async () => {
    const remove: AccountWrite = { op: 'RECIPIENT_REMOVE', id: ana.id, label: 'Ana', address: EVM }, rename: AccountWrite = { op: 'RECIPIENT_RENAME', id: ana.id, from: 'Ana', address: EVM, label: 'Bia' };
    for (const [code, text] of [['ACCOUNT_SESSION_CHANGED', 'signed in to another account'], ['ACCOUNT_SESSION_REQUIRED', 'Sign in again']] as const) {
      for (const write of [ports.recipients.save, ports.recipients.rename, ports.recipients.remove, ports.wallets.rename, ports.wallets.remove]) vi.mocked(write as () => Promise<unknown>).mockResolvedValueOnce({ ok: false, code });
      for (const write of [save, rename, remove, { op: 'WALLET_RENAME', key: 'k', from: 'Main', address: OWN, label: 'Cofre' }, { op: 'WALLET_REMOVE', key: 'k', label: 'Main', address: OWN, device: false }] satisfies AccountWrite[]) expect(await run(write), write.op).toMatchObject({ status: 'FAILED', text: expect.stringContaining(text) });
    }
    // One request each, no read before or after it, and nothing of this device was changed instead.
    for (const write of [ports.recipients.save, ports.recipients.rename, ports.recipients.remove, ports.wallets.rename, ports.wallets.remove]) expect(write).toHaveBeenCalledTimes(2);
    for (const other of [ports.recipients.read, ports.wallets.read, ports.wallets.changed, ports.wallets.disconnect, ports.wallets.removeHere, ports.wallets.renameHere]) expect(other).not.toHaveBeenCalled();
    // Nothing was done under those ids: once the page's own account is signed in again, the same button does it.
    expect((await run(save)).status).toBe('DONE');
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
    // Renamed on another page since the card was drawn: it is said by the name it has now.
    vi.mocked(ports.recipients.change).mockResolvedValueOnce({ ok: true, value: person('d', 'Aninha', SOL) }); expect((await run({ op: 'RECIPIENT_CHANGE_ADDRESS', id: ana.id, label: 'Ana', from: EVM, address: SOL, ecosystem: 'SOLANA', own: null }, 'e'.repeat(26))).text).toBe(`“Aninha” is now ${SOL} (Solana).`);
    vi.mocked(ports.recipients.remove).mockResolvedValue({ ok: false, code: 'RECIPIENT_NOT_FOUND' }); expect((await run({ op: 'RECIPIENT_REMOVE', id: ana.id, label: 'Ana', address: EVM })).status).toBe('DONE');
  });
  it('whose address changed since the card was drawn is not said to be removed: the name is still saved, on another record', async () => {
    vi.mocked(ports.recipients.remove).mockResolvedValue({ ok: false, code: 'RECIPIENT_NOT_FOUND' }); vi.mocked(ports.recipients.read).mockResolvedValue(ready(person('d', 'Ana', SOL)));
    expect(await run({ op: 'RECIPIENT_REMOVE', id: ana.id, label: 'Ana', address: EVM })).toMatchObject({ status: 'FAILED', recall: ACCOUNT_RECALL.FAILED, card: { kind: 'LIST', area: 'RECIPIENTS', only: [person('d', 'Ana').id] } });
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
    vi.mocked(ports.wallets.find).mockReturnValue(bare); vi.mocked(ports.wallets.read).mockResolvedValueOnce('ACCOUNT_SESSION_REQUIRED'); expect(await run(remove, 'c'.repeat(26))).toMatchObject({ status: 'FAILED', text: expect.stringContaining('Sign in again') }); expect(ports.wallets.removeHere).not.toHaveBeenCalled(); expect(ports.wallets.disconnect).toHaveBeenCalledOnce();
  });
  it('whose change was never answered is looked for before it is made again', async () => {
    const rename: AccountWrite = { op: 'WALLET_RENAME', key: 'k', from: 'Main', address: OWN, label: 'Cofre' }, named = entry({ account: { ...entry().account!, label: 'Cofre' } });
    // Made, and only the answer was lost: whether the request died on its way back or the service failed after it wrote.
    for (const [at, code] of ['ACCOUNTS_UNAVAILABLE', 'ACCOUNT_REQUEST_FAILED'].entries()) {
      vi.mocked(ports.wallets.rename).mockResolvedValueOnce({ ok: false, code }); vi.mocked(ports.wallets.read).mockResolvedValueOnce([named]); expect((await run(rename, 'cd'[at]!.repeat(26))).status).toBe('DONE');
    }
    // Nobody can say, not even whose account it was by then: it is not said to be done, nor not to be.
    vi.mocked(ports.wallets.rename).mockRejectedValueOnce(Error('network')); vi.mocked(ports.wallets.read).mockResolvedValueOnce('ACCOUNT_SESSION_CHANGED'); expect(await run(rename)).toMatchObject({ status: 'UNKNOWN', text: expect.stringContaining('not certain') });
    // Pressed again, the account is read first, and a name it already has is not written again.
    const calls = vi.mocked(ports.wallets.rename).mock.calls.length; vi.mocked(ports.wallets.read).mockResolvedValueOnce([named]); expect(await run(rename)).toMatchObject({ status: 'DONE', text: '“Main” is now “Cofre”.' }); expect(ports.wallets.rename).toHaveBeenCalledTimes(calls);
    // A removal whose answer was lost is not asked for again once the account does not hold the wallet.
    const remove: AccountWrite = { op: 'WALLET_REMOVE', key: 'k', label: 'Main', address: OWN, device: false }; vi.mocked(ports.wallets.remove).mockRejectedValueOnce(Error('network')); vi.mocked(ports.wallets.read).mockResolvedValueOnce('ACCOUNT_UNCHECKED').mockResolvedValue([entry({ account: null })]);
    expect((await run(remove, 'e'.repeat(26))).status).toBe('UNKNOWN'); vi.mocked(ports.wallets.find).mockReturnValue(null); expect((await run(remove, 'e'.repeat(26))).status).toBe('DONE'); expect(ports.wallets.remove).toHaveBeenCalledOnce();
  });
  it('that cannot be read changes nothing', async () => {
    vi.mocked(ports.wallets.find).mockReturnValue(bare); vi.mocked(ports.wallets.read).mockResolvedValue('ACCOUNT_UNCHECKED');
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
    // Another account was signed in between its steps: what was done is still said, and nothing of the contacts is drawn from a page that dropped them.
    vi.mocked(ports.recipients.change).mockResolvedValue({ ok: false, code: 'ACCOUNT_SESSION_CHANGED', existing: half }); expect(await run(change)).toMatchObject({ status: 'FAILED', text: expect.stringContaining('This is not finished'), card: null });
  });
});

describe('a saved plan', () => {
  const open = (leaves: PlanLeft): AccountWrite => ({ op: 'PLAN_OPEN', owner, id: 'workflow-1', name: 'Weekly DCA', leaves });
  it('is saved, renamed and copied under the wallet it belongs to, and says which when it is not the one listed', async () => {
    expect((await run({ op: 'PLAN_SAVE', id: 'workflow-9', name: 'DCA', bound: [] })).text).toBe('Saved as “DCA”.'); expect((await run({ op: 'PLAN_SAVE', id: 'workflow-8', name: 'DCA', bound: [] }, 'c'.repeat(26))).text).toBe('The plan on the Canvas changed. Ask again.');
    plans = { ...plans, canvas: { ...plans.canvas, owner: { namespace: 'solana', address: SOL } } }; expect((await run({ op: 'PLAN_SAVE', id: 'workflow-9', name: 'DCA', bound: [] }, 'd'.repeat(26))).text).toBe('Saved as “DCA” in wallet GsWtMd…evBq.');
    // The copy's own identity comes from the act, so doing it again makes the same one.
    await run({ op: 'PLAN_DUPLICATE', owner, id: 'workflow-1', from: 'DCA', name: 'DCA (copy)' }, 'e'.repeat(26)); expect(plans.copy).toHaveBeenCalledWith(owner, 'workflow-1', 'DCA (copy)', `workflow-${'e'.repeat(26)}`);
    // The one on the Canvas, when it is still the one the button named. Another one opened since is not copied in its place.
    const here: AccountWrite = { op: 'PLAN_DUPLICATE', owner, id: null, canvas: 'workflow-9', from: 'Mine', name: 'Mine (copy)' }; expect((await run(here, 'f'.repeat(26))).status).toBe('DONE'); expect(plans.copy).toHaveBeenLastCalledWith(owner, null, 'Mine (copy)', `workflow-${'f'.repeat(26)}`);
    const copies = vi.mocked(plans.copy).mock.calls.length; expect(await run({ ...here, canvas: 'workflow-8' }, 'g'.repeat(26))).toMatchObject({ status: 'FAILED', text: 'The plan on the Canvas changed. Ask again.' }); expect(plans.copy).toHaveBeenCalledTimes(copies);
    expect((await run({ op: 'PLAN_RENAME', owner, id: 'workflow-1', from: 'DCA', name: 'DCA 2', stored: true, bound: ['Friday'] }, 'f'.repeat(26))).text).toBe('“DCA” is now “DCA 2”. “Friday” runs this plan and will need to be linked again.');
  });
  it('that no wallet of this page holds is refused, and an answer that never came is not a success', async () => {
    vi.mocked(plans.rename).mockResolvedValueOnce({ ok: false, code: 'WALLET_CHANGED' }).mockResolvedValueOnce({ ok: false, code: 'WORKFLOW_UNAVAILABLE' }); const rename: AccountWrite = { op: 'PLAN_RENAME', owner, id: 'workflow-1', from: 'DCA', name: 'DCA 2', stored: true, bound: [] };
    expect((await run(rename)).text).toMatch(/Another wallet is connected now/); expect((await run(rename)).status).toBe('UNKNOWN'); expect((await run(rename)).status).toBe('DONE');
  });
  it('of a wallet that is not verified here says what is verified, for which plan, so the card can ask for it', async () => {
    vi.mocked(plans.save).mockResolvedValue({ ok: false, code: 'WALLET_SESSION_REQUIRED' }); expect(await run({ op: 'PLAN_SAVE', id: 'workflow-9', name: 'DCA', bound: [] })).toMatchObject({ status: 'FAILED', text: expect.stringContaining('verify wallet 0xa1a1…a1a1'), card: null, verify: { owner, canvas: 'workflow-9' } });
    // The same whichever wallet the Saved plans page lists.
    plans = { ...plans, owner: { namespace: 'solana', address: SOL } }; expect(await run({ op: 'PLAN_SAVE', id: 'workflow-9', name: 'DCA', bound: [] })).toMatchObject({ status: 'FAILED', text: expect.stringContaining('verify wallet 0xa1a1…a1a1'), card: null, verify: { owner, canvas: 'workflow-9' } });
  });
  it('takes the place of unfinished work only after that was saved', async () => {
    plans = { ...plans, opening: 'GUARDIAN_PREPARE_WORKFLOW_UNFINISHED' }; const kept = { as: 'KEPT', name: null, settingUp: false, bound: [] } as const;
    // Whatever keeps it from being saved, there is another way on, and it says what it loses.
    vi.mocked(plans.keep).mockResolvedValueOnce(false); const refused = await run(open(kept)); expect(refused).toMatchObject({ text: 'The plan on the Canvas could not be saved, so it stays open.', card: { kind: 'CONFIRM', write: open({ as: 'LOST' }) } }); expect(plans.open).not.toHaveBeenCalled(); expect(accountConfirmView((refused.card as { write: AccountWrite }).write, 'EN')).toMatchObject({ button: 'Discard and open', danger: true });
    expect((await run(open(kept))).text).toBe('“Weekly DCA” is on the Canvas.'); expect(order).toEqual(['keep', 'open']);
    // Nothing was open when it was asked for, and now something is: it is not lost to an old answer.
    order = []; expect((await run(open({ as: 'NOTHING' }), 'c'.repeat(26))).text).toBe('The plan on the Canvas changed. Ask again.'); expect(order).toEqual([]);
    plans = { ...plans, opening: 'POSITION_WORKFLOW_EXECUTING' }; expect((await run(open(kept), 'd'.repeat(26))).status).toBe('FAILED'); expect(order).toEqual([]);
  });
  it('whose wallet is not verified here says so, and never only that it could not be saved', async () => {
    plans = { ...plans, opening: 'GUARDIAN_PREPARE_WORKFLOW_UNFINISHED' }; vi.mocked(plans.keep).mockResolvedValue(false); vi.mocked(ports.verified).mockResolvedValue(false); const kept = { as: 'KEPT', name: null, settingUp: false, bound: null } as const;
    // The Saved plans page verifies the wallet it lists, which may be another one than that of the Canvas.
    expect(await run(open(kept))).toEqual({ status: 'FAILED', text: 'The plan stays on the Canvas. To save it, verify wallet 0xa1a1…a1a1: you sign a message, and no funds move.', recall: 'Flofi could not do what the user asked in their account, and said why.', card: null, verify: { owner, canvas: 'workflow-9' } });
    expect(ports.verified).toHaveBeenCalledWith(owner, 'workflow-9'); plans = { ...plans, owner: { namespace: 'solana', address: SOL } }; expect(await runAccountWrite(ID, { op: 'PLAN_NEW', leaves: kept }, ports, 'PT')).toMatchObject({ text: expect.stringMatching(/^O plano continua no Canvas.*0xa1a1…a1a1/), card: null });
    expect(plans.open).not.toHaveBeenCalled(); expect(plans.startNew).not.toHaveBeenCalled();
    // Any other reason, or none that could be read, is not taken for that one.
    for (const other of [true, null]) { vi.mocked(ports.verified).mockResolvedValueOnce(other); expect((await run(open(kept))).text).toBe('The plan on the Canvas could not be saved, so it stays open.'); } vi.mocked(ports.verified).mockRejectedValueOnce(Error('network')); expect((await run(open(kept))).text).toBe('The plan on the Canvas could not be saved, so it stays open.');
    // What the button said is lost is lost, and only then.
    expect((await run(open({ as: 'LOST' }))).status).toBe('DONE'); expect(plans.open).toHaveBeenCalledOnce();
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
  it('takes nothing but the account that was read for whose session it is', async () => {
    const remove: AccountWrite = { op: 'WALLET_REMOVE', key: 'k', label: 'Main', address: OWN, device: false }; vi.mocked(ports.wallets.find).mockReturnValue(entry({ account: null, saved: { id: 's' } as never }));
    for (const [answer, text] of [['ACCOUNT_SESSION_CHANGED', 'signed in to another account'], ['ACCOUNT_SESSION_REQUIRED', 'Sign in again'], ['ACCOUNT_UNCHECKED', 'could not be checked now']] as const) { vi.mocked(ports.wallets.read).mockResolvedValueOnce(answer); expect((await run(remove)).text).toContain(text); }
    vi.mocked(ports.wallets.read).mockRejectedValueOnce(Error('offline')); expect((await run(remove)).text).toContain('could not be checked now');
    expect(ports.wallets.read).toHaveBeenLastCalledWith(true); expect(ports.wallets.removeHere).not.toHaveBeenCalled(); expect(ports.wallets.disconnect).not.toHaveBeenCalled();
    // The account of this page was read and does not keep it any more: what is left here goes too.
    expect((await run(remove)).status).toBe('DONE'); expect(ports.wallets.remove).not.toHaveBeenCalled(); expect(ports.wallets.removeHere).toHaveBeenCalledWith('s');
    // A page signed out may still name a wallet of this device, and nothing it says is of an account.
    await run({ op: 'WALLET_RENAME', key: 'saved:s', from: 'Main', address: OWN, label: 'Cofre' }, 'c'.repeat(26)); expect(ports.wallets.read).toHaveBeenLastCalledWith(false); await run({ op: 'WALLET_RENAME', key: `account:evm:${OWN}`, from: 'Main', address: OWN, label: 'Cofre' }, 'd'.repeat(26)); expect(ports.wallets.read).toHaveBeenLastCalledWith(true);
  });
});
