// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AI-ORCHESTRATION-001: the account as the chat reads it, from one ask to its answer. The page's stores and the client reads are doubles; what is decided and done with them is real.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountAsk } from '../domain/account-actions';
import type { SavedRecipientView } from '../domain/saved-recipients';
import { HookHarness } from '../test-utils/hook-harness';
import type { AccountShell, PlanShell } from './copilot-account-actions';

const at = '2026-12-01T12:00:00.000Z', OWN = '0x' + 'a1'.repeat(20), SOL = 'GsWtMd3S5133XPhnfeR1CvPLcLxBSknhVhmaW7fHevBq', NEW = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
const ana: SavedRecipientView = { id: `rcp_${'b'.repeat(26)}`, label: 'Ana', address: '0x52908400098527886e0f7030069857d2e4169ee7', ecosystem: 'EVM', createdAt: at, updatedAt: at, status: 'EXTERNAL' };
const f = vi.hoisted(() => ({ bitcoin: vi.fn(), evm: {} as Record<string, unknown>, solana: {} as Record<string, unknown>, account: vi.fn(), rename: vi.fn(), remove: vi.fn(), overview: vi.fn(), load: vi.fn(), save: vi.fn(), compare: vi.fn(), dropped: vi.fn(), select: vi.fn(), theme: vi.fn(), language: vi.fn() }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks, useSyncExternalStore: (_: unknown, read: () => unknown) => read() }));
vi.mock('../accounts/privy-context', () => ({ useFloFiPrivy: () => ({ ready: true, authenticated: true, getAccessToken: async () => 'token' }) }));
vi.mock('./build009-wallet-store', () => ({ useBuild009Wallet: () => f.evm })); vi.mock('./jupiter-store', () => ({ useJupiter: () => f.solana, useOptionalJupiter: () => f.solana })); vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ state: { workflow: { nodes: [] } } }) }));
vi.mock('../app/account-action', () => ({ accountState: f.account, bitcoinWalletList: f.bitcoin, renameAccountWallet: f.rename, removeAccountWallet: f.remove })); vi.mock('../app/automation-reads', () => ({ AUTOMATIONS_OFF: new Set(['AUTOMATIONS_NOT_ENABLED']), automationSnapshot: f.overview }));
vi.mock('./saved-recipients-store', () => ({ useSavedRecipients: () => ({ status: 'READY', recipients: [ana], code: null }), savedRecipientsSnapshot: () => ({ status: 'READY', recipients: [ana], code: null }), loadSavedRecipients: f.load, saveRecipientReference: f.save, renameRecipientReference: vi.fn(), removeRecipientReference: vi.fn(),
  changeRecipientAddress: vi.fn(), invalidateSavedRecipients: f.dropped }));
vi.mock('../appv2/conversation-sync', () => ({ readConversationPage: f.compare })); vi.mock('../wallet/wallet-hint', () => ({ beginWalletSelection: (ecosystem: string) => () => f.select(ecosystem) })); vi.mock('../accounts/account-theme', () => ({ readTheme: () => 'light', selectTheme: f.theme }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ language: 'EN', setLanguage: f.language, t: (value: string) => value }), translate: (_: string, value: string) => value }));
const { boundPlans, useCopilotAccount } = await import('./copilot-account'), { forgetAccountWrites } = await import('./copilot-account-actions');

const owner = { namespace: 'eip155' as const, address: OWN }, item = (workflowId: string, name: string, saved = true) => ({ workflowId, name, saved, version: 1, updatedAt: at, runCount: 0, lastRunId: null, lastStatus: null, hasEvidence: false });
let host: HookHarness, plans: { [K in keyof PlanShell]: PlanShell[K] }, scope: string | null;
const shell = (): AccountShell => ({ plans, connect: vi.fn(async () => null), navigate: vi.fn(), notifications: { owner, proof: {} as never, restoring: false } });
let conversation = 'one';
const account = () => host.render(() => useCopilotAccount({ scope, conversation, shell: shell() }));
let turn = 0;
const say = (ask: AccountAsk, words: readonly string[] = [], picked?: string) => account().answer(ask, { id: 'bcdefghijklmnopqrstuvwxyz234567'[turn++]!.repeat(26), language: 'EN', words, masks: [] }, picked);
beforeEach(() => {
  host = new HookHarness(); forgetAccountWrites(); vi.resetAllMocks(); turn = 0; scope = 'scope'; conversation = 'one';
  f.evm = { account: OWN, provider: { key: 'io.metamask', name: 'MetaMask' }, chainId: '0x1', restoring: false, connectWith: vi.fn(), reset: vi.fn() }; f.solana = { session: { account: { address: SOL }, wallet: { name: 'Phantom' }, chain: 'solana:mainnet' }, restoring: false, walletChain: 'solana:mainnet', connectWith: vi.fn(), disconnect: vi.fn() };
  plans = { owner, items: [item('workflow-1', 'Weekly DCA'), item('run-only', 'Ran once', false)], error: null, loading: false, opening: null, canvas: { id: 'workflow-9', name: null, steps: 0, settingUp: false, incomplete: false, saved: false, owner }, save: vi.fn(), rename: vi.fn(async (_who, id: string, name: string) => ({ ok: true as const, id, name })), name: vi.fn(),
    copy: vi.fn(), keep: vi.fn(async () => true), open: vi.fn(async () => true), prepare: vi.fn(), startNew: vi.fn(), change: vi.fn() };
  f.account.mockResolvedValue({ availability: { accounts: true, managedWallets: true }, privy: null, account: { accountId: 'a', wallets: [{ id: `evm:${OWN}`, ecosystem: 'evm', address: OWN, origin: 'external', provider: 'io.metamask', providerName: 'MetaMask', export: 'none', label: 'Main', addedAt: at }] } });
  f.bitcoin.mockResolvedValue({ ok: true, value: { embedded: ['bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'], external: null, externalLinked: false } });
  f.load.mockResolvedValue({ status: 'READY', recipients: [ana], code: null }); f.save.mockImplementation(async ({ label, address }: { label: string; address: string }) => ({ ok: true, value: { ...ana, id: `rcp_${'c'.repeat(26)}`, label, address } })); f.compare.mockResolvedValue({ ok: false, code: 'CONVERSATION_NOT_FOUND' });
  f.overview.mockResolvedValue({ availability: null, overview: { ok: true, value: { rules: [] } } });
});
afterEach(() => host.unmount());

describe('one ask, answered', () => {
  it('saves a contact for the account this page is for, and remembers it as the last one', async () => {
    expect(await say({ area: 'RECIPIENTS', op: 'SAVE', label: 'Bia', address: NEW }, [`guarda ${NEW} como Bia`])).toEqual({ text: `Saved “Bia”: ${NEW.toLowerCase()} (EVM).`, recall: 'Flofi saved the contact the user asked for.', card: null }); expect(f.compare).toHaveBeenCalledWith(expect.stringMatching(/^cnv_/), 0, 'scope');
    f.load.mockResolvedValue({ status: 'READY', recipients: [ana, { ...ana, id: `rcp_${'c'.repeat(26)}`, label: 'Bia', address: NEW.toLowerCase() }], code: null });
    expect(await say({ area: 'RECIPIENTS', op: 'REMOVE', ref: { which: 'LAST' } }, [`guarda ${NEW} como Bia`, 'apaga ela'])).toMatchObject({ card: { kind: 'CONFIRM', write: { op: 'RECIPIENT_REMOVE', label: 'Bia' } } });
  });
  it('writes nothing when another tab signed in to another account, and drops what this page held', async () => {
    f.compare.mockResolvedValue({ ok: false, code: 'ACCOUNT_SESSION_CHANGED' }); const answer = await say({ area: 'RECIPIENTS', op: 'SAVE', label: 'Bia', address: NEW }, [`save ${NEW} as Bia`]);
    expect(answer.text).toBe('This browser is now signed in to another account. Reload the page.'); expect(f.save).not.toHaveBeenCalled(); expect(f.dropped).toHaveBeenCalled();
  });
  it('whose write was never answered waits on a card under the same change, which looks before it writes', async () => {
    f.save.mockResolvedValueOnce({ ok: false, code: 'RECIPIENTS_REQUEST_FAILED' }); f.load.mockResolvedValueOnce({ status: 'READY', recipients: [ana], code: null }).mockResolvedValueOnce({ status: 'ERROR', recipients: [], code: 'RECIPIENTS_REQUEST_FAILED' });
    const answer = await say({ area: 'RECIPIENTS', op: 'SAVE', label: 'Bia', address: NEW }, [`save ${NEW} as Bia`]); expect(answer).toMatchObject({ text: expect.stringContaining('not certain'), card: { kind: 'CONFIRM', write: { op: 'RECIPIENT_SAVE' } } });
    f.load.mockResolvedValueOnce({ status: 'READY', recipients: [{ ...ana, id: `rcp_${'c'.repeat(26)}`, label: 'Bia', address: NEW.toLowerCase() }], code: null });
    expect((await account().press({ proposalId: 'b'.repeat(26), key: 'k', card: answer.card! }, 'EN')).status).toBe('DONE'); expect(f.save).toHaveBeenCalledOnce();
  });
  it('lists the wallets of the account, of this page and the Bitcoin one, and switches between the connected ones', async () => {
    expect(await say({ area: 'WALLETS', op: 'LIST' })).toMatchObject({ text: 'You have 3 wallets.', card: { kind: 'LIST', area: 'WALLETS' } }); expect(account().view.wallets.map(wallet => [wallet.label, wallet.ecosystem, wallet.shown])).toEqual([['Main', 'EVM', true], ['Solana Default', 'SOLANA', false], ['Bitcoin', 'BITCOIN', false]]);
    expect(await say({ area: 'WALLETS', op: 'SELECT', ecosystem: 'SOLANA' })).toMatchObject({ text: 'Now using “Solana Default”.' }); expect(f.select).toHaveBeenCalledWith('solana');
    f.rename.mockResolvedValue({ ok: true, value: null }); expect(await say({ area: 'WALLETS', op: 'RENAME', ref: { which: 'CURRENT' }, label: 'Cofre' }, ['chama essa carteira de Cofre'])).toMatchObject({ text: '“Main” is now “Cofre”.' }); expect(f.rename).toHaveBeenCalledWith(`evm:${OWN}`, 'Cofre');
    f.account.mockRejectedValue(Error('network')); expect((await say({ area: 'WALLETS', op: 'LIST' })).text).toContain('could not be read now');
  });
  it('lists only the plans that were saved, names their wallet, and asks about an automation before a plan changes', async () => {
    expect(await say({ area: 'PLANS', op: 'LIST' })).toMatchObject({ text: 'You have 1 saved plan in wallet 0xa1a1…a1a1.' }); expect(f.overview).not.toHaveBeenCalled();
    const rename: AccountAsk = { area: 'PLANS', op: 'RENAME', ref: { name: 'Weekly DCA' }, label: 'Friday' }; expect(await say(rename, ['rename Weekly DCA to Friday'])).toMatchObject({ text: '“Weekly DCA” is now “Friday”.' }); expect(plans.rename).toHaveBeenCalledWith(owner, 'workflow-1', 'Friday');
    f.overview.mockResolvedValue({ availability: null, overview: { ok: true, value: { rules: [{ name: 'DCA rule', state: 'PAUSED', source: { workflowId: 'workflow-1', version: 1 } }, { name: 'Old', state: 'ARCHIVED', source: { workflowId: 'workflow-1', version: 1 } }] } } });
    expect(await say(rename, ['rename Weekly DCA to Friday'])).toMatchObject({ card: { kind: 'CONFIRM', write: { bound: ['DCA rule'] } } }); expect(plans.rename).toHaveBeenCalledOnce(); expect(await say({ area: 'PLANS', op: 'OPEN' }, [], 'workflow-1')).toMatchObject({ text: '“Weekly DCA” is on the Canvas.' });
  });
  it('counts in the choice it showed, and in the whole list once that was answered', async () => {
    const paula = { ...ana, id: `rcp_${'d'.repeat(26)}`, label: 'Paula', address: `0x${'d1'.repeat(20)}` }, anaB = { ...ana, id: `rcp_${'e'.repeat(26)}`, label: 'Ana Beatriz', address: `0x${'e1'.repeat(20)}` }, anaC = { ...ana, id: `rcp_${'f'.repeat(26)}`, label: 'Ana Clara', address: `0x${'f1'.repeat(20)}` };
    f.load.mockResolvedValue({ status: 'READY', recipients: [paula, anaB, anaC], code: null });
    expect(await say({ area: 'RECIPIENTS', op: 'REMOVE', ref: { name: 'Ana' } })).toMatchObject({ card: { kind: 'PICK', items: [{ label: 'Ana Beatriz' }, { label: 'Ana Clara' }] } });
    expect(await say({ area: 'RECIPIENTS', op: 'REMOVE', ref: { place: 2 } }, ['a segunda'])).toMatchObject({ card: { write: { label: 'Ana Clara' } } });
    await say({ area: 'RECIPIENTS', op: 'REMOVE', ref: { name: 'Ana' } }, [], anaB.id); expect(await say({ area: 'RECIPIENTS', op: 'REMOVE', ref: { place: 1 } })).toMatchObject({ card: { write: { label: 'Paula' } } });
    // The list was read again meanwhile, and is not the one they counted in.
    await say({ area: 'RECIPIENTS', op: 'LIST' }); f.load.mockResolvedValue({ status: 'READY', recipients: [anaC, anaB], code: null }); expect(await say({ area: 'RECIPIENTS', op: 'REMOVE', ref: { place: 1 } })).toMatchObject({ text: 'Do you mean “Ana Clara”?', card: { kind: 'PICK' } });
    await say({ area: 'RECIPIENTS', op: 'LIST' }); f.load.mockResolvedValue({ status: 'READY', recipients: [anaB, anaC], code: null }); expect(await say({ area: 'RECIPIENTS', op: 'REMOVE', ref: { place: 1 } })).toMatchObject({ card: { kind: 'PICK' } });
  });
  it('never takes "it" for one that was discussed before another', async () => {
    const bob = { ...ana, id: `rcp_${'c'.repeat(26)}`, label: 'Bob', address: `0x${'b1'.repeat(20)}` }, it_ = (op: 'RENAME' | 'REMOVE', words: readonly string[]) => say({ area: 'RECIPIENTS', op, ref: { which: 'LAST' } }, words); f.load.mockResolvedValue({ status: 'READY', recipients: [ana, bob], code: null });
    const show: AccountAsk = { area: 'RECIPIENTS', op: 'LIST', ref: { name: 'Bob' } }; await say(show, ['a']); expect(await it_('REMOVE', ['a', 'b'])).toMatchObject({ card: { write: { label: 'Bob' } } });
    // A name that is taken: the one renamed is still Ana, whoever's card is on screen.
    expect(await say({ area: 'RECIPIENTS', op: 'RENAME', ref: { name: 'Ana' }, label: 'Bob' }, ['a', 'b', 'c'])).toMatchObject({ text: expect.stringContaining('already have a contact called “Bob”') }); expect(await it_('REMOVE', ['a', 'b', 'c', 'd'])).toMatchObject({ card: { write: { label: 'Ana' } } });
    // A choice between several, or a message about something else in between, leaves nothing to assume.
    await say(show, ['e']); await say({ area: 'RECIPIENTS', op: 'REMOVE' }, ['e', 'f']); expect(await it_('REMOVE', ['e', 'f', 'g'])).toMatchObject({ card: { kind: 'PICK' } });
    await say(show, ['h']); expect(await it_('REMOVE', ['h', 'manda 10 USDC pra Ana', 'agora apaga ela'])).toMatchObject({ text: 'Do you mean “Bob”?', card: { kind: 'PICK' } });
  });
  it('keeps "the last one" to the conversation it was said in', async () => {
    const remove: AccountAsk = { area: 'RECIPIENTS', op: 'REMOVE', ref: { which: 'LAST' } }; await say({ area: 'RECIPIENTS', op: 'LIST', ref: { name: 'Ana' } }); expect(await say(remove)).toMatchObject({ card: { kind: 'CONFIRM', write: { label: 'Ana' } } });
    conversation = 'two'; expect(await say(remove)).toMatchObject({ text: 'Which saved contact?', card: { kind: 'PICK' } });
  });
  it('says that a Bitcoin address is their own, and reads that wallet for no other address', async () => {
    const own = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'; expect((await say({ area: 'RECIPIENTS', op: 'SAVE', label: 'Cofre', address: NEW }, [`Cofre ${NEW}`])).text).not.toContain('own wallet'); expect(f.bitcoin).not.toHaveBeenCalled();
    expect((await say({ area: 'RECIPIENTS', op: 'SAVE', label: 'Meu BTC', address: own }, [`guarda ${own} como Meu BTC`])).text).toBe(`Saved “Meu BTC”: ${own} (Bitcoin). It is your own wallet “Bitcoin”.`);
  });
  it('renames in the account from a card that came back with its conversation, though nothing was read yet', async () => {
    f.rename.mockResolvedValue({ ok: true, value: null }); expect((await account().press({ proposalId: 'z'.repeat(26), key: 'k', card: { kind: 'CONFIRM', write: { op: 'WALLET_RENAME', key: `account:evm:${OWN}`, from: 'Main', address: OWN, label: 'Cofre' } } }, 'EN')).status).toBe('DONE'); expect(f.rename).toHaveBeenCalledWith(`evm:${OWN}`, 'Cofre');
  });
  it('waits a moment for wallets and plans that are still being read', async () => {
    vi.useFakeTimers(); plans = { ...plans, loading: true, items: null }; const work = say({ area: 'PLANS', op: 'LIST' }); await vi.advanceTimersByTimeAsync(500); plans = { ...plans, loading: false, items: [item('workflow-1', 'Weekly DCA')] }; account(); await vi.advanceTimersByTimeAsync(200);
    expect((await work).text).toContain('1 saved plan'); vi.useRealTimers();
  });
  it('signed out, reads no account and changes only what is on this device', async () => {
    scope = null; f.load.mockResolvedValue({ status: 'SIGNED_OUT', recipients: [], code: 'ACCOUNT_SESSION_REQUIRED' }); expect((await say({ area: 'RECIPIENTS', op: 'LIST' })).text).toBe('Sign in to save and use contacts.'); expect((await say({ area: 'WALLETS', op: 'LIST' })).text).toBe('You have 2 wallets.'); expect(f.account).not.toHaveBeenCalled();
    await say({ area: 'PREFERENCES', op: 'THEME', value: 'dark' }); expect(f.theme).toHaveBeenCalledWith('dark'); await say({ area: 'PREFERENCES', op: 'LANGUAGE', value: 'PT' }); expect(f.language).toHaveBeenCalledWith('PT');
  });
});
it('an automation that could not be read is never said not to exist', async () => {
  expect(await boundPlans(owner, async () => { throw Error('AUTOMATIONS_NOT_ENABLED'); })).toEqual({}); expect(await boundPlans(owner, async () => { throw Error('AUTOMATION_UNAVAILABLE'); })).toBeNull();
  expect(await boundPlans(owner, async () => ({ availability: null, overview: { ok: false, code: 'WALLET_SESSION_REQUIRED' } }))).toBeNull(); expect(await boundPlans(owner, async () => ({ availability: null, overview: { ok: false, code: 'AUTOMATIONS_NOT_ENABLED' } }))).toEqual({});
});
