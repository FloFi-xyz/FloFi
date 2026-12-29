// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AI-ORCHESTRATION-001: the account cards of the chat, pressed as their owner would. Doubles only: what the page holds and the one function a button calls.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import type { AccountAsk, AccountCard, AccountCardRecord, AccountWrite, OwnWallet } from '../domain/account-actions';
import type { SavedRecipientView } from '../domain/saved-recipients';
import type { CopilotAccount } from '../state/copilot-account';
import type { AccountOutcome } from '../state/copilot-account-actions';
import { deferred, HookHarness } from '../test-utils/hook-harness';

const f = vi.hoisted(() => ({ language: 'EN', runs: vi.fn(), section: vi.fn(), telegram: {} as Record<string, unknown>, given: {} as Record<string, unknown> }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks, useId: () => 'card' }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ language: f.language, t: (value: string, ...args: unknown[]) => value.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)])) }) }));
vi.mock('../app/dashboard-reads', () => ({ dashboardSnapshot: f.runs })); vi.mock('../appv2/account-dialog', () => ({ openAccount: f.section })); vi.mock('./automations-workspace', () => ({ AccountTelegram: ({ render, ...given }: { render: (view: unknown) => ReactNode }) => { f.given = given; return render(f.telegram); } }));
const { AccountCards } = await import('./copilot-account-card');

type Element = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
const drawn = (node: ReactNode): ReactNode => Array.isArray(node) ? node.map(drawn) : !isValidElement(node) ? node : typeof node.type === 'function' ? drawn((node.type as (props: unknown) => ReactNode)(node.props)) : { ...node, props: { ...(node as Element).props, children: drawn((node as Element).props.children) } } as Element;
const all = (node: ReactNode): Element[] => Array.isArray(node) ? node.flatMap(all) : isValidElement(node) ? [node as Element, ...all((node as Element).props.children)] : [];
const text = (node: ReactNode): string => Array.isArray(node) ? node.map(text).join(' ') : isValidElement(node) ? text((node as Element).props.children) : node == null || typeof node === 'boolean' ? '' : String(node);
const at = '2026-12-01T12:00:00.000Z', EVM = '0x52908400098527886e0f7030069857d2e4169ee7', SOL = 'GsWtMd3S5133XPhnfeR1CvPLcLxBSknhVhmaW7fHevBq', owner = { namespace: 'eip155' as const, address: EVM };
const person = (id: string, label: string, address: string, status: SavedRecipientView['status'] = 'EXTERNAL'): SavedRecipientView => ({ id: `rcp_${id.repeat(26)}`, label, address, ecosystem: address === SOL ? 'SOLANA' : 'EVM', createdAt: at, updatedAt: at, status });
const wallet = (key: string, over: Partial<OwnWallet> = {}): OwnWallet => ({ key, ecosystem: 'EVM', address: EVM, label: key, provider: 'MetaMask', connected: true, shown: false, accountId: null, managed: false, savedId: null, ...over });
let host: HookHarness, records: readonly AccountCardRecord[], said: unknown[], chosen: [AccountAsk, string][], press: ReturnType<typeof vi.fn<CopilotAccount['press']>>, verify: ReturnType<typeof vi.fn<CopilotAccount['verify']>>, read: ReturnType<typeof vi.fn>, navigate: ReturnType<typeof vi.fn>, view: CopilotAccount['view'];
const show = () => host.render(() => drawn(<AccountCards records={records} account={{ press, verify, read, navigate, view, answer: vi.fn() } as unknown as CopilotAccount} scope="page" disabled={false} onChoose={(ask, id) => chosen.push([ask, id])}
  onChange={(id, card, outcome) => { records = records.flatMap(record => record.proposalId !== id ? [record] : card ? [{ ...record, card }] : []); if (outcome) said.push(outcome); }}/>));
const button = (label: string) => all(show()).find(node => node.type === 'button' && text(node).trim() === label)!, click = async (label: string) => { (button(label).props.onClick as () => unknown)(); for (let i = 0; i < 8; i++) await Promise.resolve(); };
const put = (card: AccountCard) => { records = [{ proposalId: 'b'.repeat(26), key: 'k', card }]; }, done = (over: Partial<AccountOutcome> = {}): AccountOutcome => ({ status: 'DONE', text: 'Done.', recall: 'Flofi did it.', card: null, ...over });
beforeEach(() => {
  host = new HookHarness(); vi.resetAllMocks(); f.language = 'EN'; said = []; chosen = []; press = vi.fn<CopilotAccount['press']>(); verify = vi.fn<CopilotAccount['verify']>(); read = vi.fn(); navigate = vi.fn();
  view = { recipients: { status: 'READY', recipients: [person('b', 'Ana', EVM), person('c', 'Bob', SOL, 'ACCOUNT_WALLET')], code: null }, wallets: [wallet('Main', { shown: true }), wallet('Phantom', { ecosystem: 'SOLANA', address: SOL }), wallet('Bitcoin', { ecosystem: 'BITCOIN' })],
    plans: { owner, items: [{ workflowId: 'w1', name: 'DCA', saved: true, updatedAt: at }, { workflowId: 'w2', name: null, saved: false, updatedAt: at }] } as never, several: false, notifications: { owner, proof: {} as never, restoring: false } };
});
afterEach(() => host.unmount());

describe('a change', () => {
  const change: AccountWrite = { op: 'RECIPIENT_CHANGE_ADDRESS', id: `rcp_${'b'.repeat(26)}`, label: 'Ana', from: EVM, address: SOL, ecosystem: 'SOLANA', own: 'Phantom' };
  it('shows both addresses whole and whose the new one is, and does nothing before its button', async () => {
    put({ kind: 'CONFIRM', write: change }); const drawnText = text(show()); for (const part of [EVM, SOL, 'Ana', 'Solana', 'your own wallet “Phantom”']) expect(drawnText).toContain(part); expect(press).not.toHaveBeenCalled();
    press.mockResolvedValue(done()); await click('Change address'); expect(press).toHaveBeenCalledWith(expect.objectContaining({ proposalId: 'b'.repeat(26) }), 'EN'); expect(said).toEqual([{ text: 'Done.', recall: 'Flofi did it.', card: null }]); expect(records).toEqual([]);
  });
  it('pressed twice is asked for once, and waits for its answer', async () => {
    const pending = deferred<AccountOutcome>(); press.mockReturnValue(pending.promise); put({ kind: 'CONFIRM', write: change }); const first = button('Change address').props.onClick as () => void; first(); first(); expect(press).toHaveBeenCalledOnce(); expect(button('Change address').props.disabled).toBe(true); expect(said).toEqual([]);
    pending.resolve(done()); for (let i = 0; i < 8; i++) await Promise.resolve(); expect(said).toHaveLength(1);
  });
  it('that did not happen says why on the card, which stays, and one the person closed says nothing', async () => {
    put({ kind: 'CONFIRM', write: change }); press.mockResolvedValueOnce(done({ status: 'FAILED', text: 'That address is already saved as “Bob”.', card: { kind: 'LIST', area: 'RECIPIENTS', only: [`rcp_${'c'.repeat(26)}`] } })); await click('Change address');
    expect(all(show()).find(node => node.props.role === 'alert')).toBeTruthy(); expect(text(show())).toContain('already saved as “Bob”'); expect(said).toEqual([]); expect(records).toHaveLength(1);
    press.mockResolvedValueOnce(done({ status: 'CANCELLED', text: '' })); await click('Try again'); expect(said).toEqual([]); expect(records).toHaveLength(1); await click('Close'); expect(records).toEqual([]); expect(said).toEqual([]);
  });
  it('that cannot save the plan on the Canvas first offers the other way on, by what it does, and does it once', async () => {
    const kept: AccountWrite = { op: 'PLAN_OPEN', owner, id: 'w1', name: 'Rent', leaves: { as: 'KEPT', name: null, settingUp: false, bound: [] } }, lost: AccountWrite = { ...kept, leaves: { as: 'LOST' } } as AccountWrite;
    put({ kind: 'CONFIRM', write: kept }); press.mockResolvedValueOnce(done({ status: 'FAILED', text: 'The plan on the Canvas could not be saved, so it stays open.', card: { kind: 'CONFIRM', write: lost } })); await click('Save and open'); expect(said).toEqual([]);
    const buttons = all(show()).filter(node => node.type === 'button').map(node => [text(node).trim(), node.props['data-variant']]); expect(buttons).toEqual([['Try again', 'primary'], ['Discard and open', 'destructive'], ['Close', 'secondary']]);
    press.mockResolvedValueOnce(done()); await click('Discard and open'); expect(press.mock.calls.map(([record]) => record.card)).toEqual([{ kind: 'CONFIRM', write: kept }, { kind: 'CONFIRM', write: lost }]); expect(said).toHaveLength(1); expect(records).toEqual([]);
  });
  it('that waits for the wallet of the plan asks for its proof from the card, then does the same change once, and a refusal saves nothing (P05)', async () => {
    const save: AccountWrite = { op: 'PLAN_SAVE', id: 'w1', name: 'Rent', bound: [] }, asked = { owner, canvas: 'w1' };
    put({ kind: 'CONFIRM', write: save }); press.mockResolvedValueOnce(done({ status: 'FAILED', text: 'To save it, verify the wallet.', verify: asked })); await click('Save'); expect(verify).not.toHaveBeenCalled(); expect(button('Try again')).toBeUndefined();
    verify.mockResolvedValueOnce(false); await click('Verify wallet'); expect(verify).toHaveBeenCalledWith(asked, expect.any(Function)); expect(press).toHaveBeenCalledOnce(); expect(text(show())).toContain('nothing was saved'); expect(records).toHaveLength(1);
    verify.mockResolvedValueOnce(true); press.mockResolvedValueOnce(done()); await click('Verify wallet'); expect(press.mock.calls.map(([record]) => record)).toEqual([records[0] ?? expect.anything(), expect.objectContaining({ proposalId: 'b'.repeat(26), card: { kind: 'CONFIRM', write: save } })]); expect(said).toHaveLength(1); expect(records).toEqual([]);
  });
  it('that takes something away has the button of one, in both languages', () => {
    put({ kind: 'CONFIRM', write: { op: 'PLAN_DELETE', owner, id: 'w1', name: 'DCA' } }); expect(button('Delete').props['data-variant']).toBe('destructive'); f.language = 'PT'; expect(button('Excluir')).toBeTruthy(); expect(button('Fechar')).toBeTruthy();
  });
});
describe('a list', () => {
  it('of contacts is what the page holds now, numbered as it can be said, with each address whole', () => {
    put({ kind: 'LIST', area: 'RECIPIENTS' }); const lines = all(show()).filter(node => node.type === 'li').map(text); expect(lines[0]).toMatch(new RegExp(`1.*Ana.*EVM.*${EVM}`)); expect(lines[1]).toMatch(new RegExp(`2.*Bob.*Yours.*Solana.*${SOL}`)); expect(read).toHaveBeenCalledWith('RECIPIENTS');
    view = { ...view, recipients: { ...view.recipients, recipients: [person('c', 'Roberto', SOL)] } }; expect(text(show())).toContain('Roberto'); expect(text(show())).not.toContain('Ana');
    view = { ...view, recipients: { ...view.recipients, recipients: [person('b', 'Ana', EVM), person('c', 'Bob', SOL), person('d', 'Caio', `0x${'c1'.repeat(20)}`)] } }; put({ kind: 'LIST', area: 'RECIPIENTS', only: [`rcp_${'c'.repeat(26)}`, `rcp_${'d'.repeat(26)}`] });
    expect(all(show()).filter(node => node.type === 'li').map(node => text(node).trim().split(/\s+/).slice(0, 2).join(' '))).toEqual(['1 Bob', '2 Caio']); put({ kind: 'LIST', area: 'RECIPIENTS', only: [`rcp_${'c'.repeat(26)}`] }); expect(text(show()).trim()).toMatch(/^Bob/);
    put({ kind: 'LIST', area: 'RECIPIENTS', only: ['gone'] }); expect(all(show()).filter(node => node.type === 'li')).toHaveLength(0);
  });
  it('with nothing to draw says so: that it could not be read, or that there is nothing; while it is read it says neither', () => {
    const contacts = (status: string, recipients: readonly SavedRecipientView[] = []) => { view = { ...view, recipients: { status, recipients, code: null } as never }; put({ kind: 'LIST', area: 'RECIPIENTS' }); return [text(show()).trim(), all(show()).some(node => node.props.role === 'alert')]; };
    expect(contacts('ERROR')).toEqual(['This could not be read now.', true]); expect(contacts('SIGNED_OUT')).toEqual(['This could not be read now.', true]); expect(contacts('READY')).toEqual(['Nothing here yet.', false]); expect(contacts('LOADING')).toEqual(['', false]); expect(contacts('IDLE')).toEqual(['', false]);
    contacts('READY', [person('b', 'Ana', EVM)]); put({ kind: 'LIST', area: 'RECIPIENTS', only: ['gone'] }); expect(text(show())).toContain('Nothing here yet.');
    const plans = (more: object) => { view = { ...view, plans: { owner, items: null, loading: false, error: null, ...more } as never }; put({ kind: 'LIST', area: 'PLANS' }); return text(show()).trim(); };
    expect(plans({ error: 'WORKFLOWS_UNAVAILABLE' })).toBe('This could not be read now.'); expect(plans({ loading: true })).toBe(''); expect(plans({ items: [] })).toBe('Nothing here yet.'); f.language = 'PT'; expect(plans({ error: 'X' })).toBe('Isso não pôde ser lido agora.');
  });
  it('of wallets says which is in use, and offers the others; of plans, opens one that is saved', async () => {
    put({ kind: 'LIST', area: 'WALLETS' }); expect(text(show())).toContain('In use'); await click('Use'); expect(chosen).toEqual([[{ area: 'WALLETS', op: 'SELECT' }, 'Phantom']]);
    chosen = []; put({ kind: 'LIST', area: 'PLANS' }); expect(all(show()).filter(node => node.type === 'li')).toHaveLength(1); await click('Open'); expect(chosen).toEqual([[{ area: 'PLANS', op: 'OPEN' }, 'w1']]);
  });
  it('of activity reads the wallet shown, says what each became, and says when there is none or it could not be read', async () => {
    const run = (runId: string, status: string) => ({ runId, workflowId: 'w', flow: 'jupiter-swap', status, provenance: '', ownerAccount: EVM, errorCode: null, needsObservation: false, attentionRequired: false, hasEvidence: true, createdAt: at, updatedAt: at });
    const settled = async () => { show(); for (let i = 0; i < 6; i++) await Promise.resolve(); return text(show()); };
    f.runs.mockResolvedValue({ connection: 'CONNECTED', account: EVM, hasMore: true, runs: Array.from({ length: 9 }, (_, index) => run(`r${index}`, 'RECONCILED')) }); put({ kind: 'LIST', area: 'ACTIVITY' }); expect(all(show()).filter(node => node.type === 'li')).toHaveLength(0);
    expect(await settled()).toContain('Completed'); expect(all(show()).filter(node => node.type === 'li')).toHaveLength(5); expect(f.runs).toHaveBeenCalledWith(EVM, null, expect.anything()); await click('See all activity'); expect(f.section).toHaveBeenCalledWith('history');
    host.unmount(); host = new HookHarness(); f.runs.mockResolvedValue({ connection: 'CONNECTED', account: EVM, hasMore: false, runs: [] });
    // Nothing listed is not nothing sent.
    expect(await settled()).toContain('No sent transaction is listed for this wallet. Check the wallet itself'); host.unmount(); host = new HookHarness(); f.runs.mockRejectedValue(Error('x')); expect(await settled()).toContain('could not be read now');
    host.unmount(); host = new HookHarness(); f.runs.mockResolvedValue({ connection: 'SIGN_IN_REQUIRED', account: null, hasMore: false, runs: [] }); expect(await settled()).toContain('Verify this wallet to see its activity.');
    // BUILD-FLOFI-AGENTIC-HARNESS-002: one that did not simply complete says what became of it.
    host.unmount(); host = new HookHarness(); f.runs.mockResolvedValue({ connection: 'CONNECTED', account: EVM, hasMore: false, runs: [run('r0', 'SUBMITTING')] }); const waiting = await settled(); expect(waiting).toContain('Unresolved'); expect(waiting).toContain('No transaction is repeated');
  });
});
describe('a choice, Telegram and a page', () => {
  it('answers with the one pressed, and is no message of the person\'s', async () => {
    const ask: AccountAsk = { area: 'RECIPIENTS', op: 'REMOVE' }; put({ kind: 'PICK', ask, items: [{ id: 'x', label: 'Ana', detail: `EVM · ${EVM}` }] }); const only = all(show()).find(node => node.type === 'button')!; expect(text(only)).toContain(EVM); (only.props.onClick as () => void)(); expect(chosen).toEqual([[ask, 'x']]);
  });
  it('connects and disconnects Telegram with the app\'s own connection', async () => {
    const connect = vi.fn(), disconnect = vi.fn(); f.telegram = { state: 'unlinked', busy: false, connect, disconnect, detail: null }; put({ kind: 'TELEGRAM', op: 'STATUS' }); expect(text(show())).toContain('Not connected'); await click('Connect Telegram'); expect(connect).toHaveBeenCalledOnce();
    f.telegram = { ...f.telegram, state: 'linked' }; expect(button('Disconnect Telegram').props['data-variant']).toBe('destructive'); await click('Disconnect Telegram'); expect(disconnect).toHaveBeenCalledOnce();
    f.telegram = { ...f.telegram, state: 'loading' }; expect(all(show()).filter(node => node.type === 'button')).toHaveLength(0); f.telegram = { ...f.telegram, state: 'unavailable' }; expect(text(show())).toContain('Not available here yet.');
  });
  it('is Telegram\'s for the account of the page, without the grant of the portfolio, which is given on a page', () => { f.telegram = { state: 'linked', busy: false, connect: vi.fn(), disconnect: vi.fn(), detail: null }; put({ kind: 'TELEGRAM', op: 'STATUS' }); show(); expect(f.given).toMatchObject({ scope: 'page', grant: false }); });
  it('is taken once, however fast it is pressed, and can be taken again when the chat is free', () => {
    const ask: AccountAsk = { area: 'PLANS', op: 'DUPLICATE' }; put({ kind: 'PICK', ask, items: [{ id: 'w1', label: 'DCA', detail: '' }, { id: 'w2', label: 'Rent', detail: '' }] }); const [first, second] = all(show()).filter(node => node.type === 'button').map(node => node.props.onClick as () => void);
    first!(); first!(); second!(); expect(chosen).toEqual([[ask, 'w1']]);
  });
  it('never offers the opposite of what was asked of Telegram', () => {
    const buttons = () => all(show()).filter(node => node.type === 'button').map(node => text(node).trim()), view = (state: string) => { f.telegram = { state, busy: false, connect: vi.fn(), disconnect: vi.fn(), detail: null }; };
    put({ kind: 'TELEGRAM', op: 'DISCONNECT_TELEGRAM' }); view('unlinked'); expect(text(show())).toContain('Not connected'); expect(buttons()).toEqual([]); view('linked'); expect(buttons()).toEqual(['Disconnect Telegram']); expect(text(show())).toContain('You will stop receiving FloFi alerts');
    put({ kind: 'TELEGRAM', op: 'CONNECT_TELEGRAM' }); expect(text(show())).toContain('Connected'); expect(buttons()).toEqual([]); view('unlinked'); expect(buttons()).toEqual(['Connect Telegram']); put({ kind: 'TELEGRAM', op: 'STATUS' }); view('linked'); expect(text(show())).not.toContain('will stop');
  });
  it('opens a page inside the workspace, a section of My account, or a document of its own', async () => {
    put({ kind: 'PAGE', page: 'CONTACTS' }); await click('Saved contacts'); expect(navigate).toHaveBeenCalledWith('/app/credentials#credentials-recipients'); put({ kind: 'PAGE', page: 'EXPORT_KEY' }); await click('Export a key'); expect(f.section).toHaveBeenCalledWith('wallets');
    put({ kind: 'PAGE', page: 'SIGN_IN_METHODS' }); expect(all(show()).find(node => node.type === 'a')!.props.href).toBe('/account/sign-in-methods');
  });
});
