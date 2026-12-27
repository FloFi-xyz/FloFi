// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AI-ORCHESTRATION-001: what FloFi does with the closed fields a model sends about a person's own account. The model's part is written here as it would send it: these tests prove what
// FloFi decides from it, in the languages people write, and never how often a model gets the fields right.
import { describe, expect, it } from 'vitest';
import { ACCOUNT_PAGES, ACCOUNT_PAGE_AT, accountAbout, accountAskOf, accountCardOf, keptAccountCards, openAccountCards, ownWallets, PLAN_OPS, readAccountCall, RECIPIENT_OPS, resolveAccountAsk, tokenAt, WALLET_OPS, writtenAddress, type AccountAsk, type AccountCard,
  type AccountFacts, type AccountResolution, type AccountWrite, type OwnWallet } from './account-actions';
import { ACCOUNT_RECALL, accountConfirmView, accountDone, accountProblem, accountRecall } from './account-action-text';
import { maskSavedRecipients, type SavedRecipientView } from './saved-recipients';
import type { WalletInventoryEntry } from './wallet-inventory';

const at = '2026-12-01T12:00:00.000Z', EVM = '0x52908400098527886e0f7030069857d2e4169ee7', EVM_2 = '0x8617e340b3d01fa5f11f306f4090fd50e238070d', SOL = 'GsWtMd3S5133XPhnfeR1CvPLcLxBSknhVhmaW7fHevBq', BTC = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const CHECKSUMMED = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', OWN_EVM = '0x' + 'a1'.repeat(20), OWN_SOL = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const person = (id: string, label: string, address: string, ecosystem: SavedRecipientView['ecosystem'] = 'EVM'): SavedRecipientView => ({ id: `rcp_${id.padEnd(26, 'a')}`, label, address, ecosystem, createdAt: at, updatedAt: at, status: 'EXTERNAL' });
const ana = person('b', 'Ana', EVM), bob = person('c', 'Bob', SOL, 'SOLANA'), company = person('d', 'Carteira da empresa Solana', EVM_2);
const wallet = (over: Partial<OwnWallet> = {}): OwnWallet => ({ key: 'account:evm', ecosystem: 'EVM', address: OWN_EVM, label: 'Main', provider: 'MetaMask', connected: true, shown: true, accountId: `evm:${OWN_EVM}`, managed: false, savedId: null, ...over });
const sol = wallet({ key: 'solana', ecosystem: 'SOLANA', address: OWN_SOL, label: 'Phantom', provider: 'Phantom', shown: false, accountId: null });
const owner = { namespace: 'eip155' as const, address: OWN_EVM };
type Over = { [K in keyof AccountFacts]?: Partial<AccountFacts[K]> | AccountFacts[K] };
const facts = (over: Over = {}): AccountFacts => ({ words: [], masks: [], language: 'EN', theme: 'light', ...over,
  recipients: { state: 'READY', list: [ana, bob, company], ...over.recipients }, wallets: { list: [wallet(), sol], managed: true, unread: false, ...over.wallets },
  plans: { state: 'READY', owner, several: true, list: [{ id: 'workflow-1', name: 'Weekly DCA', updatedAt: at }, { id: 'workflow-2', name: 'Yield on Base', updatedAt: at }, { id: 'workflow-3', name: 'Yield on Arbitrum', updatedAt: at }], bound: {}, opening: null,
    canvas: { id: 'workflow-9', name: null, steps: 2, settingUp: false, incomplete: false, saved: false, owner }, ...over.plans } } as AccountFacts);
const asked = (tool: Parameters<typeof readAccountCall>[0], value: unknown): AccountAsk => { const read = readAccountCall(tool, value); if (!read.ok) throw Error(read.detail); return read.call; };
const run = (tool: Parameters<typeof readAccountCall>[0], value: unknown, over: Over = {}, picked?: string) => resolveAccountAsk(asked(tool, value), facts(over), 'EN', picked);
const write = (answer: AccountResolution): AccountWrite | null => answer.kind === 'DO' ? answer.write : 'card' in answer && answer.card?.kind === 'CONFIRM' ? answer.card.write : null;
const picks = (answer: AccountResolution): readonly string[] => 'card' in answer && answer.card?.kind === 'PICK' ? answer.card.items.map(item => item.label) : [];

describe('the fields a model sends', () => {
  it('are closed: an operation, a page or a value FloFi does not have is answered with the field that is wrong', () => {
    expect(readAccountCall('manage_recipients', { op: 'SEND' })).toEqual({ ok: false, code: 'ACCOUNT_CALL_INVALID', field: 'op', detail: expect.stringContaining('LIST, SAVE') });
    expect(readAccountCall('manage_recipients', {})).toMatchObject({ ok: false, field: 'op' });
    expect(readAccountCall('open_page', { page: 'https://evil.example' })).toMatchObject({ ok: false, field: 'page' });
    expect(readAccountCall('manage_settings', { op: 'LANGUAGE', value: 'ES' })).toMatchObject({ ok: false, field: 'value' });
    expect(readAccountCall('manage_settings', { op: 'THEME', value: 'EN' })).toMatchObject({ ok: false, field: 'value' });
    expect(readAccountCall('manage_plans', { op: 'OPEN', place: 0 })).toMatchObject({ ok: false, field: 'place' });
    expect(readAccountCall('manage_plans', { op: 'OPEN', place: 2, ref: 'DCA' })).toMatchObject({ ok: false, field: 'ref' });
    expect(readAccountCall('manage_plans', { op: 'RENAME', label: 'a\u202eb' })).toMatchObject({ ok: false, field: 'label' });
    expect(readAccountCall('manage_plans', [])).toMatchObject({ ok: false, field: 'arguments' });
  });
  it('take a null and a missing one as the same thing: FloFi asks, and never fills it', () => {
    expect(asked('manage_recipients', { op: 'SAVE', ref: null, label: null, address: '', ecosystem: null })).toEqual({ area: 'RECIPIENTS', op: 'SAVE' });
    expect(asked('manage_recipients', { op: 'RENAME', ref: '[#2]', label: 'Bia' })).toEqual({ area: 'RECIPIENTS', op: 'RENAME', ref: { marker: 2 }, label: 'Bia' });
    expect(asked('manage_recipients', { op: 'REMOVE', ref: '[saved recipient]' })).toEqual({ area: 'RECIPIENTS', op: 'REMOVE', ref: { marker: 0 } });
    // The address of the one to remove says which one it is.
    expect(asked('manage_recipients', { op: 'REMOVE', address: EVM })).toEqual({ area: 'RECIPIENTS', op: 'REMOVE', ref: { name: EVM } });
    expect(asked('show_activity', null)).toEqual({ area: 'ACTIVITY', op: 'LIST' });
    expect(asked('show_activity', { repeat: 'SWAP' })).toEqual({ area: 'ACTIVITY', op: 'REPEAT' }); expect(accountAskOf({ area: 'ACTIVITY', op: 'REPEAT' })).toEqual({ area: 'ACTIVITY', op: 'REPEAT' }); expect(readAccountCall('show_activity', { repeat: 'BORROW' })).toMatchObject({ ok: false, field: 'repeat' });
  });
  it('are read again where they are acted on, and nothing else comes through', () => {
    const every: AccountAsk[] = [...RECIPIENT_OPS.map(op => asked('manage_recipients', { op, ref: '#3', label: 'Bia', ...op === 'SAVE' ? { address: EVM, ecosystem: 'EVM' } : {} })), ...WALLET_OPS.map(op => asked('manage_wallets', { op, which: 'CURRENT' })), ...PLAN_OPS.map(op => asked('manage_plans', { op, place: 2 })),
      asked('manage_settings', { op: 'TELEGRAM_STATUS' }), asked('manage_settings', { op: 'CONNECT_TELEGRAM' }), asked('manage_settings', { op: 'LANGUAGE', value: 'PT' }), asked('manage_settings', { op: 'THEME', value: 'DARK' }), asked('show_activity', {}), ...ACCOUNT_PAGES.map(page => asked('open_page', { page }))];
    for (const ask of every) expect(accountAskOf(JSON.parse(JSON.stringify(ask)))).toEqual(ask);
    for (const bad of [null, 'LIST', {}, { area: 'RECIPIENTS' }, { area: 'KEYS', op: 'EXPORT' }, { area: 'PLANS', op: 'SIGN' }, { area: 'PAGE', page: '/admin' }, { area: 'PREFERENCES', op: 'THEME', value: 'neon' }, { area: 'NOTIFICATIONS', op: 'LANGUAGE', value: 'EN' }]) expect(accountAskOf(bad)).toBeNull();
  });
  it('lead to a page that exists for every name there is', () => { for (const page of ACCOUNT_PAGES) expect('path' in ACCOUNT_PAGE_AT[page] ? ACCOUNT_PAGE_AT[page].path : ACCOUNT_PAGE_AT[page].section).toMatch(/^(?:\/[a-z]|[a-z]+$)/); });
});

describe('saving a contact', () => {
  // S1 of the audit: the whole answer used to be saved as the name. What the model sends is the name alone, and it must be in the person's words.
  it.each([
    ['save it as Bia please', 'Bia', 'save it as Bia please'], ['guarda ele nos meus contatos como Pedro', 'Pedro', 'guarda ele nos meus contatos como Pedro'], ['guárdala como mi hermana Lucía', 'Lucía', 'guárdala como mi hermana lucia'],
    ['bota esse aí na agenda, é o Caio', 'Caio', 'bota esse aí na agenda, é o Caio'], ['this one is my landlord', 'My landlord', 'this one is my landlord'],
  ])('runs at once with the name the person wrote: %s', (_, label, words) => {
    const answer = run('manage_recipients', { op: 'SAVE', label, address: CHECKSUMMED }, { words: [`send 10 USDC on Base to ${CHECKSUMMED}`, words] });
    expect(answer).toEqual({ kind: 'DO', write: { op: 'RECIPIENT_SAVE', label, address: CHECKSUMMED.toLowerCase(), ecosystem: 'EVM', own: null } });
  });
  it('shows a name nobody wrote on a card, with the whole address, before anything is saved', () => {
    const answer = run('manage_recipients', { op: 'SAVE', label: 'Contact 1', address: EVM_2.replace('8617', '9617') }, { words: [`salva esse endereço ${EVM_2.replace('8617', '9617')}`] });
    expect(answer.kind).toBe('CARD'); expect(accountConfirmView(write(answer)!, 'EN').rows).toContainEqual({ label: 'Address', value: EVM_2.replace('8617', '9617'), full: true });
  });
  it('asks for what is missing', () => {
    expect(run('manage_recipients', { op: 'SAVE', label: 'Bia' }, { words: ['save Bia'] })).toMatchObject({ kind: 'ASK', text: 'What is the address? Paste it in full.', recall: ACCOUNT_RECALL.ASKED });
    // A question instead of a name is no name.
    expect(run('manage_recipients', { op: 'SAVE', address: CHECKSUMMED }, { words: [CHECKSUMMED, 'não entendi, o que é isso?'] })).toMatchObject({ kind: 'ASK', text: 'What name should this contact have?' });
  });
  it('checks the letters the person wrote and not the ones the model sent', () => {
    // One wrong letter case: the model that lowers it would hide it.
    const typo = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD';
    expect(run('manage_recipients', { op: 'SAVE', label: 'Bia', address: typo.toLowerCase() }, { words: [`salva ${typo} como Bia`] })).toMatchObject({ kind: 'ASK', text: expect.stringContaining('checksum does not match') });
    expect(run('manage_recipients', { op: 'SAVE', label: 'Bia', address: CHECKSUMMED.toLowerCase() }, { words: [`salva ${CHECKSUMMED} como Bia`] })).toMatchObject({ kind: 'DO' });
  });
  it('refuses an address the person never wrote, one that was cut and one whose letters changed', () => {
    const again = 'I did not find that address in your messages. Paste it in full.';
    expect(run('manage_recipients', { op: 'SAVE', label: 'Bia', address: EVM_2 }, { words: ['save Bia'] })).toMatchObject({ kind: 'ASK', text: again });
    expect(run('manage_recipients', { op: 'SAVE', label: 'Bia', address: CHECKSUMMED }, { words: [`save ${CHECKSUMMED}f as Bia`] })).toMatchObject({ kind: 'ASK', text: again });
    expect(run('manage_recipients', { op: 'SAVE', label: 'Bia', address: OWN_SOL.toLowerCase() }, { words: [`save ${OWN_SOL} as Bia`] })).toMatchObject({ kind: 'ASK', text: again });
    expect(writtenAddress('BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4', [`meu btc: ${BTC}.`])).toBe(BTC);
  });
  it('keeps each address exactly, by the rule of its own network', () => {
    expect(write(run('manage_recipients', { op: 'SAVE', label: 'Bia', address: OWN_SOL }, { words: [`Bia es ${OWN_SOL}`], wallets: { list: [] } }))).toMatchObject({ address: OWN_SOL, ecosystem: 'SOLANA' });
    expect(write(run('manage_recipients', { op: 'SAVE', label: 'Bia', address: BTC }, { words: [`Bia: ${BTC.toUpperCase()}`] }))).toMatchObject({ address: BTC, ecosystem: 'BITCOIN' });
    // A program's own address has no wallet behind it.
    expect(run('manage_recipients', { op: 'SAVE', label: 'Bia', address: '11111111111111111111111111111111' }, { words: ['Bia 11111111111111111111111111111111'] })).toMatchObject({ kind: 'ASK', text: expect.stringContaining('No wallet uses that Solana address') });
    expect(run('manage_recipients', { op: 'SAVE', label: 'Bia', address: `0x${'0'.repeat(40)}` }, { words: [`Bia 0x${'0'.repeat(40)}`] })).toMatchObject({ kind: 'ASK', text: expect.stringContaining('No wallet uses that EVM address') });
    expect(run('manage_recipients', { op: 'SAVE', label: 'Bia', address: 'caio.eth' }, { words: ['Bia caio.eth'] })).toMatchObject({ kind: 'ASK', text: expect.stringContaining('not an EVM, Solana or Bitcoin address') });
  });
  it('asks when the network the person named is not the one of the address', () => {
    const answer = run('manage_recipients', { op: 'SAVE', label: 'Bia', address: CHECKSUMMED, ecosystem: 'SOLANA' }, { words: [`salva a Bia na Solana: ${CHECKSUMMED}`] });
    expect(answer).toMatchObject({ kind: 'ASK', text: 'That is an EVM address, not a Solana one. Should I save it as EVM, or will you paste the Solana address?' });
    expect(run('manage_recipients', { op: 'SAVE', label: 'Bia', address: CHECKSUMMED, ecosystem: 'EVM' }, { words: [`salva a Bia: ${CHECKSUMMED}`] }).kind).toBe('DO');
  });
  it('says that a token contract or mint is not a wallet, and saves nothing', () => {
    expect(tokenAt(USDC_BASE.toLowerCase())).toBe('USDC'); expect(tokenAt(EVM)).toBeNull();
    expect(run('manage_recipients', { op: 'SAVE', label: 'Bia', address: USDC_BASE }, { words: [`save ${USDC_BASE} as Bia`] })).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining('the address of the USDC token, not of a wallet'), card: null });
    // One this conversation listed, whatever its network.
    expect(run('manage_recipients', { op: 'SAVE', label: 'Bia', address: OWN_SOL }, { words: [`guarda ${OWN_SOL} como Bia`], tokens: [{ address: OWN_SOL, symbol: 'JUP' }] })).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining('JUP') });
  });
  it('shows the contact an address already has, and offers another name only by a button', () => {
    expect(run('manage_recipients', { op: 'SAVE', label: 'Ana', address: EVM }, { words: [`save ${EVM} as Ana`] })).toMatchObject({ kind: 'SHOW', text: 'That address is already saved as “Ana”.', card: { kind: 'LIST', area: 'RECIPIENTS', only: [ana.id] }, recall: ACCOUNT_RECALL.EXISTS });
    const other = run('manage_recipients', { op: 'SAVE', label: 'Bia', address: EVM }, { words: [`save ${EVM} as Bia`] });
    expect(other.kind).toBe('CARD'); expect(write(other)).toEqual({ op: 'RECIPIENT_RENAME', id: ana.id, from: 'Ana', address: EVM, label: 'Bia' });
    // Pasted in full, a saved address leaves as its marker, and the model can only send the marker back.
    expect(maskSavedRecipients(`salva ${EVM} como Ana`, [ana, bob], new Map([[ana.id, '[#1]']]))).toBe('salva [#1] como [#1]');
    expect(run('manage_recipients', { op: 'SAVE', label: '[#1]', address: '[#1]' }, { words: [`salva ${EVM} como Ana`], masks: [ana, bob] })).toMatchObject({ kind: 'SHOW', card: { only: [ana.id] } });
  });
  it('does not present a saved reference alone as a receiving wallet or proof of ownership', () => {
    const wallets = { list: [wallet({ connected: false, shown: false, accountId: null, savedId: 'device' })] };
    const answer = run('manage_recipients', { op: 'SAVE', label: 'Cofre', address: OWN_EVM }, { words: [`salva ${OWN_EVM} como Cofre`], wallets });
    expect(write(answer)).toMatchObject({ own: null });
    expect(run('manage_wallets', { op: 'RECEIVE', place: 1 }, { wallets, words: ['first'] }).kind).not.toBe('SHOW');
    expect(run('manage_wallets', { op: 'RECEIVE' }, { wallets }, 'account:evm').kind).not.toBe('SHOW');
    expect(run('manage_wallets', { op: 'RECEIVE', ecosystem: 'EVM' }, { wallets })).toMatchObject({ card: { write: { op: 'WALLET_CONNECT' } } });
  });
  it('says so when the address is a wallet of their own', () => {
    const answer = run('manage_recipients', { op: 'SAVE', label: 'Cofre', address: OWN_EVM }, { words: [`salva ${OWN_EVM} como Cofre`] });
    expect(write(answer)).toMatchObject({ own: 'Main' }); expect(accountDone(write(answer)!, 'EN')).toBe(`Saved “Cofre”: ${OWN_EVM} (EVM). It is your own wallet “Main”.`);
  });
  it('asks for another name when it is taken, reserved or shaped like a key', () => {
    const words = [`${CHECKSUMMED} Bob Base ${'ab'.repeat(12)}`], save = (label: string) => run('manage_recipients', { op: 'SAVE', label, address: CHECKSUMMED }, { words });
    expect(save('bob')).toMatchObject({ kind: 'ASK', text: expect.stringContaining('already have a contact called “Bob”'), card: { kind: 'LIST', only: [bob.id] } });
    expect(save('Base')).toMatchObject({ kind: 'ASK', text: expect.stringContaining('already means something else') }); expect(save('ab'.repeat(12))).toMatchObject({ kind: 'ASK', text: expect.stringContaining('up to 40 characters') });
  });
  it('says what is in the way when contacts cannot be used', () => {
    for (const [state, text] of [['SIGNED_OUT', 'Sign in'], ['UNAVAILABLE', 'not available here yet'], ['UNREAD', 'could not be read now']] as const) expect(run('manage_recipients', { op: 'SAVE', label: 'Bia', address: EVM }, { recipients: { state, list: [] } })).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining(text) });
  });
});

// Found by an independent review of this package: each of these did the wrong thing, or said something that was not so.
describe('what a second reading broke', () => {
  const USDC_SOLANA = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', canvas = (over: Partial<AccountFacts['plans']['canvas']> = {}) => ({ id: 'workflow-9', name: 'Mine', steps: 2, settingUp: false, incomplete: false, saved: false, owner, ...over });
  const UNFINISHED = 'GUARDIAN_PREPARE_WORKFLOW_UNFINISHED' as const, RUNNING = 'POSITION_WORKFLOW_EXECUTING' as const;
  it.each([['salva esse como Bia', USDC_SOLANA, 'USDC'], ['save it as Bia', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', 'USDT'], ['guárdala como Bia', 'So11111111111111111111111111111111111111112', 'SOL']])('a mint in FloFi\'s own code is no wallet, before any catalog of Solana arrived: %s', (said, address, symbol) => {
    expect(run('manage_recipients', { op: 'SAVE', label: 'Bia', address }, { words: [`${said} ${address}`] })).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining(`the address of the ${symbol} token`), card: null });
  });
  it('an address that only stands for a coin, or that every token goes through, is nobody\'s wallet', () => {
    for (const address of ['0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE', 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA']) {
      const answer = run('manage_recipients', { op: 'SAVE', label: 'Bia', address }, { words: [`Bia ${address}`] }); expect(answer).toMatchObject({ kind: 'ASK', text: expect.stringContaining('No wallet uses that') }); expect(write(answer)).toBeNull();
    }
  });
  it('an address is found after a letter whose small form is longer', () => {
    expect(run('manage_recipients', { op: 'SAVE', label: 'İpek', address: CHECKSUMMED }, { words: [`Salva İpek ${CHECKSUMMED} por favor`] })).toMatchObject({ kind: 'DO', write: { label: 'İpek', address: CHECKSUMMED.toLowerCase() } }); expect(writtenAddress(BTC, [`İİİ ${BTC.toUpperCase()}`])).toBe(BTC.toUpperCase());
  });
  it('"the second" is of what was shown last: a choice and a part of a list have their own numbers', () => {
    const shown = (ids: readonly string[], whole: boolean, words: readonly string[]) => ({ words, last: { listed: { RECIPIENTS: { ids, whole } } } }), rename = { op: 'RENAME', place: 2, label: 'Bia' };
    // Which one? [Ana] [Carteira da empresa Solana]. "A segunda" was Bob, renamed at once.
    expect(run('manage_recipients', rename, shown([ana.id, company.id], false, ['a segunda, chama de Bia']))).toMatchObject({ kind: 'DO', write: { id: company.id } });
    expect(run('manage_recipients', rename, shown([ana.id], false, ['la segunda, llámala Bia']))).toMatchObject({ kind: 'ASK', text: 'There is no saved contact like that. Which one do you mean?' });
    expect(run('manage_recipients', { op: 'REMOVE', place: 1 }, shown(['rcp_gone', bob.id], false, ['the first']))).toMatchObject({ kind: 'ASK', text: expect.stringContaining('not there any more') });
    expect(run('manage_wallets', { op: 'SELECT', place: 1 }, { last: { listed: { WALLETS: { ids: ['solana', 'account:evm'], whole: false } } } })).toMatchObject({ kind: 'DO', write: { op: 'WALLET_SELECT', key: 'solana' } });
    expect(run('manage_plans', { op: 'OPEN', place: 2 }, { last: { listed: { PLANS: { ids: ['workflow-2', 'workflow-3'], whole: false } } } })).toMatchObject({ kind: 'DO', write: { id: 'workflow-3' } });
  });
  it('"it" is only what was just discussed, and is asked about once something else was', () => {
    const rename = (last: NonNullable<AccountFacts['last']>) => run('manage_recipients', { op: 'RENAME', which: 'LAST', label: 'Bia' }, { words: ['muda o nome dela para Bia'], last });
    expect(rename({ recipient: ana.id })).toMatchObject({ kind: 'DO', write: { id: ana.id } }); expect(rename({ recipient: ana.id, stale: ['WALLETS'] }).kind).toBe('DO'); expect(rename({ recipient: ana.id, stale: ['RECIPIENTS'] })).toMatchObject({ kind: 'ASK', text: 'Do you mean “Ana”?' }); expect(rename({})).toMatchObject({ kind: 'ASK', text: 'Which saved contact?' });
    // The wallet in use is the one shown, however long ago it was discussed.
    expect(run('manage_wallets', { op: 'RENAME', which: 'CURRENT', label: 'Cofre' }, { words: ['Cofre'], last: { stale: ['WALLETS'] } })).toMatchObject({ kind: 'DO', write: { key: 'account:evm' } });
  });
  it('a question is about the one it was asked of, not about the one its card shows', () => {
    // "Rename Ana to Bob": Bob is taken and shown. The next name is still Ana's.
    const taken = run('manage_recipients', { op: 'RENAME', ref: 'Ana', label: 'Bob' }, { words: ['rename Ana to Bob'] }); expect(taken).toMatchObject({ kind: 'ASK', card: { only: [bob.id] } }); expect(accountAbout(taken)).toBe(ana.id);
    expect(accountAbout(run('manage_recipients', { op: 'CHANGE_ADDRESS', ref: 'Ana' }))).toBe(ana.id); expect(accountAbout(run('manage_wallets', { op: 'RENAME', which: 'CURRENT' }))).toBe('account:evm'); expect(accountAbout(run('manage_plans', { op: 'RENAME', ref: 'Weekly DCA' }))).toBe('workflow-1');
    expect(accountAbout(run('manage_recipients', { op: 'REMOVE', ref: 'Bob' }))).toBe(bob.id); expect(accountAbout(run('manage_plans', { op: 'OPEN', ref: 'Weekly DCA' }))).toBe('workflow-1');
    // Several, or one nobody kept yet: there is no "it".
    for (const none of [run('manage_recipients', { op: 'LIST' }), run('manage_recipients', { op: 'REMOVE' }), run('manage_recipients', { op: 'SAVE', label: 'Bob', address: CHECKSUMMED }, { words: [`Bob ${CHECKSUMMED}`] }), run('manage_plans', { op: 'NEW' }), run('manage_plans', { op: 'DUPLICATE' })]) expect(accountAbout(none)).toBeUndefined();
  });
  it('a number whose list moved since it was shown is a question, and one that did not is not', () => {
    const at2 = (ids: readonly string[]) => run('manage_recipients', { op: 'RENAME', place: 2, label: 'Bia' }, { words: ['renomeia o segundo para Bia'], last: { listed: { RECIPIENTS: { ids, whole: true } } } });
    expect(picks(at2([bob.id, ana.id, company.id]))).toEqual(['Ana', 'Bob']); expect(at2([ana.id, bob.id, company.id])).toMatchObject({ kind: 'DO', write: { id: bob.id } }); expect(at2([ana.id])).toMatchObject({ kind: 'DO', write: { id: bob.id } });
    expect(run('manage_plans', { op: 'RENAME', place: 1, label: 'Nova' }, { words: ['Nova'], last: { listed: { PLANS: { ids: ['workflow-9'], whole: true } } } }).kind).toBe('ASK');
  });
  it('a pressed wallet that is gone is never another one', () => { expect(run('manage_wallets', { op: 'SELECT' }, {}, 'account:gone')).toMatchObject({ kind: 'ASK', text: 'That wallet is not there any more. Which one do you mean?' }); });
  it('a wallet that is not theirs yet is what connecting is for', () => {
    for (const words of ['conecta minha Rabby', 'connect Rabby', 'conecta mi Rabby']) expect(run('manage_wallets', { op: 'CONNECT', ref: 'Rabby' }, { words: [words] })).toMatchObject({ kind: 'CARD', card: { kind: 'CONFIRM', write: { op: 'WALLET_CONNECT', key: null } } });
    expect(run('manage_wallets', { op: 'SELECT', ref: 'Rabby' })).toMatchObject({ kind: 'ASK', card: { kind: 'PICK' } });
  });
  it('wallets that could not be read are never said not to exist', () => {
    for (const list of [[], [wallet()]]) for (const op of ['REMOVE', 'RENAME', 'SELECT']) { const answer = run('manage_wallets', { op, ref: 'Ledger', label: 'X' }, { wallets: { list, unread: true } }); if (op === 'SELECT' && !list.length) expect(answer.kind).toBe('CARD'); else expect(answer).toMatchObject({ kind: 'REFUSED', text: 'The wallets of your account could not be read now.' }); }
    expect(run('manage_wallets', { op: 'REMOVE', ref: 'Main' }, { wallets: { unread: true } })).toMatchObject({ kind: 'CARD' });
  });
  it('a plan an automation runs is saved from a card even when the list of plans was not read', () => {
    const bound = { 'workflow-9': ['Every Friday'] };
    for (const saved of [false, null]) { expect(write(run('manage_plans', { op: 'SAVE' }, { plans: { bound, canvas: canvas({ saved }) } }))).toMatchObject({ bound: ['Every Friday'] }); expect(run('manage_plans', { op: 'SAVE' }, { plans: { bound, canvas: canvas({ saved }) } }).kind).toBe('CARD'); }
    expect(run('manage_plans', { op: 'RENAME', which: 'CURRENT', label: 'Nova' }, { words: ['Nova'], plans: { bound, canvas: canvas({ saved: null }) } })).toMatchObject({ kind: 'CARD', card: { write: { stored: true, bound: ['Every Friday'] } } });
    // Neither the list nor the automations: it may be bound, and the card says so. One nobody saved needs no card.
    expect(run('manage_plans', { op: 'SAVE' }, { plans: { bound: null, canvas: canvas({ saved: null }) } }).kind).toBe('CARD'); expect(run('manage_plans', { op: 'SAVE' }, { plans: { bound: null, canvas: canvas() } }).kind).toBe('DO');
  });
  it('a plan whose list was not read is not said to be unsaved', () => {
    for (const op of ['DELETE', 'ARCHIVE']) expect(run('manage_plans', { op, which: 'CURRENT' }, { plans: { state: 'UNREAD', list: [], canvas: canvas({ saved: null }) } })).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining('could not be read now') });
    expect(run('manage_plans', { op: 'DELETE', which: 'CURRENT' }, { plans: { state: 'VERIFY', list: [], canvas: canvas({ saved: null }) } })).toMatchObject({ text: expect.stringContaining('Verify') });
    const named = run('manage_plans', { op: 'RENAME', which: 'CURRENT', label: 'Rent' }, { words: ['Rent'], plans: { state: 'UNREAD', list: [], canvas: canvas({ saved: null }) } }); expect(named).toMatchObject({ kind: 'DO', write: { stored: false } }); for (const language of ['EN', 'PT'] as const) expect(accountDone(write(named)!, language)).not.toMatch(/not saved|não está salvo/);
  });
  it('a plan that is running or not finished is not simulated, however it is named', () => {
    for (const about of [{ which: 'CURRENT' }, { ref: 'Weekly DCA' }]) {
      const prepare = (plans: Partial<AccountFacts['plans']>, over: Partial<AccountFacts['plans']['canvas']> = {}) => run('manage_plans', { op: 'PREPARE', ...about }, { plans: { ...plans, canvas: canvas({ id: 'workflow-1', name: 'Weekly DCA', saved: true, ...over }) } });
      expect(prepare({ opening: RUNNING })).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining('is running') }); expect(prepare({ opening: UNFINISHED }, { incomplete: true })).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining('still needs its values') });
      expect(prepare({ opening: UNFINISHED }, { settingUp: true }).kind).toBe('REFUSED'); expect(prepare({ opening: UNFINISHED })).toMatchObject({ kind: 'DO', write: { op: 'PLAN_PREPARE', leaves: { as: 'NOTHING' } } });
    }
  });
  it('a copy of the open plan is of what is open, not of what was saved before, and never of half a step', () => {
    for (const saved of [true, false, null]) expect(run('manage_plans', { op: 'DUPLICATE', which: 'CURRENT' }, { plans: { canvas: canvas({ id: 'workflow-1', saved }) } })).toMatchObject({ kind: 'DO', write: { op: 'PLAN_DUPLICATE', id: null, from: 'Mine', name: 'Mine (copy)' } });
    expect(run('manage_plans', { op: 'DUPLICATE' }, { plans: { canvas: canvas({ incomplete: true }) } })).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining('still needs its values') }); expect(run('manage_plans', { op: 'DUPLICATE', ref: 'Weekly DCA' }, { plans: { canvas: canvas({ incomplete: true }) } })).toMatchObject({ kind: 'DO', write: { id: 'workflow-1' } });
  });
  it('an automation is not said to need linking again when the plan kept first may not have changed', () => {
    const open = run('manage_plans', { op: 'OPEN', ref: 'Weekly DCA' }, { plans: { opening: UNFINISHED, bound: { 'workflow-9': ['Every Friday'] }, canvas: canvas({ saved: true }) } });
    expect(accountConfirmView(write(open)!, 'EN').notes).toEqual(['The plan on the Canvas, “Mine,” is saved first.', 'If it changed, “Every Friday” will need to be linked again.'].map(note => note.replace('“Mine,”', '“Mine”,'))); expect(accountConfirmView(write(open)!, 'PT').notes[1]).toBe('Se ele mudou, “Every Friday” vai precisar ser vinculada de novo.');
  });
  it('asking to disconnect Telegram does not say what is not known yet', () => { for (const language of ['EN', 'PT'] as const) expect(resolveAccountAsk({ area: 'NOTIFICATIONS', op: 'DISCONNECT_TELEGRAM' }, facts(), language)).toMatchObject({ text: expect.not.stringMatching(/will stop|deixará/) }); });
});

describe('which contact', () => {
  const masks = [ana, bob];
  it('is the one behind its marker, whatever the order of the address book is now', () => {
    expect(write(run('manage_recipients', { op: 'REMOVE', ref: '[#2]' }, { masks, words: ['tira o Bob'], recipients: { list: [company, bob, ana] } }))).toEqual({ op: 'RECIPIENT_REMOVE', id: bob.id, label: 'Bob', address: SOL });
    expect(run('manage_recipients', { op: 'REMOVE', ref: '[#2]' }, { masks, recipients: { list: [ana, company] } })).toMatchObject({ kind: 'ASK', text: 'That saved contact is not there any more. Which one do you mean?' });
    expect(run('manage_recipients', { op: 'REMOVE', ref: '[#7]' }, { masks })).toMatchObject({ kind: 'ASK' });
  });
  it('gives a name back whole: "renomeia a Ana para Ana Paula" leaves as markers', () => {
    const words = ['renomeia a Ana para Ana Paula'];
    expect(maskSavedRecipients(words[0]!, [ana])).toBe('renomeia a [saved recipient] para [saved recipient] Paula');
    expect(run('manage_recipients', { op: 'RENAME', ref: '[saved recipient]', label: '[saved recipient] Paula' }, { masks: [ana], words })).toEqual({ kind: 'DO', write: { op: 'RECIPIENT_RENAME', id: ana.id, from: 'Ana', address: EVM, label: 'Ana Paula' } });
    expect(run('manage_recipients', { op: 'RENAME', ref: '[#1]', label: '[#1] Paula' }, { masks, words: ['e o Bob?', ...words] })).toMatchObject({ kind: 'DO', write: { label: 'Ana Paula' } });
    // A mark of no one in particular is asked about, and is never part of a name.
    expect(run('manage_recipients', { op: 'RENAME', ref: '[#1]', label: '[saved recipient] Paula' }, { masks, words })).toMatchObject({ kind: 'ASK', text: 'What name should this contact have?' });
  });
  it('is asked when a new name comes with the mark of another contact than the one the message names, and neither is renamed before that', () => {
    const over = { masks, words: ['quem é o Bob?', 'renomeia a Ana para Aninha'] }, asks = run('manage_recipients', { op: 'RENAME', ref: '[#2]', label: 'Aninha' }, over);
    expect(asks).toMatchObject({ kind: 'ASK', card: { kind: 'PICK' } }); expect(JSON.stringify(asks)).toContain(ana.id); expect(JSON.stringify(asks)).toContain(bob.id);
    // The one they press is the one renamed.
    expect(run('manage_recipients', { op: 'RENAME', ref: '[#2]', label: 'Aninha' }, over, ana.id)).toMatchObject({ kind: 'DO', write: { op: 'RECIPIENT_RENAME', id: ana.id, label: 'Aninha' } });
    for (const words of [['renomeia o Bob para Aninha'], ['quem é o Bob?', 'chama ele de Aninha'], ['not Ana, rename Bob to Aninha'], ['Bob se llama Aninha']]) expect(run('manage_recipients', { op: 'RENAME', ref: '[#2]', label: 'Aninha' }, { masks, words }), words.at(-1)).toMatchObject({ kind: 'DO', write: { id: bob.id, label: 'Aninha' } });
  });
  it('is a question with a button when only part of the name was written, even with one that fits', () => {
    // The partial name left as the same neutral mark: it is not taken for the contact.
    const words = ['tira a carteira da empresa'];
    expect(maskSavedRecipients(words[0]!, [company])).toBe('tira a [saved recipient]');
    const marked = run('manage_recipients', { op: 'REMOVE', ref: '[saved recipient]' }, { masks: [company], words });
    expect(marked).toMatchObject({ kind: 'ASK', text: 'Do you mean “Carteira da empresa Solana”?', recall: ACCOUNT_RECALL.CHOICE }); expect(picks(marked)).toEqual(['Carteira da empresa Solana']);
    expect(picks(run('manage_recipients', { op: 'REMOVE', ref: 'empresa' }, { words }))).toEqual(['Carteira da empresa Solana']);
    // The button is the answer.
    expect(write(run('manage_recipients', { op: 'REMOVE', ref: '[saved recipient]' }, { masks: [company], words }, company.id))).toMatchObject({ op: 'RECIPIENT_REMOVE', id: company.id });
  });
  it('is asked when nothing says which, and never the first one', () => {
    expect(picks(run('manage_recipients', { op: 'REMOVE' }))).toEqual(['Ana', 'Bob', 'Carteira da empresa Solana']);
    expect(run('manage_recipients', { op: 'RENAME', which: 'LAST', label: 'Bia' }, { words: ['Bia'] }).kind).toBe('ASK');
    expect(run('manage_recipients', { op: 'RENAME', which: 'LAST', label: 'Bia' }, { words: ['now call it Bia'], last: { recipient: bob.id } })).toMatchObject({ kind: 'DO', write: { id: bob.id } });
    expect(write(run('manage_recipients', { op: 'REMOVE', place: 2 }))).toMatchObject({ id: bob.id }); expect(run('manage_recipients', { op: 'REMOVE', place: 9 })).toMatchObject({ kind: 'ASK' });
    const many = Array.from({ length: 12 }, (_, index) => person(`e${'bcdefghijklm'[index]}`, `Person ${'bcdefghijklm'[index]}`, `0x${(index + 16).toString(16).repeat(20)}`));
    expect(run('manage_recipients', { op: 'REMOVE' }, { recipients: { list: many } })).toMatchObject({ kind: 'ASK', card: { kind: 'LIST', area: 'RECIPIENTS' } });
    expect(run('manage_recipients', { op: 'REMOVE' }, { recipients: { list: [] } })).toMatchObject({ kind: 'REFUSED', card: null });
  });
  it('is shown, listed, or said to be none', () => {
    expect(run('manage_recipients', { op: 'LIST' })).toMatchObject({ kind: 'SHOW', text: 'You have 3 saved contacts.', card: { kind: 'LIST', area: 'RECIPIENTS' } });
    expect(run('manage_recipients', { op: 'LIST', ref: 'Ana' })).toMatchObject({ kind: 'SHOW', card: { only: [ana.id] } });
    expect(run('manage_recipients', { op: 'LIST' }, { recipients: { list: [] } })).toMatchObject({ kind: 'REFUSED', recall: ACCOUNT_RECALL.NOTHING });
  });
});

describe('changing a contact', () => {
  it('of address goes to a card with both addresses in full', () => {
    const answer = run('manage_recipients', { op: 'CHANGE_ADDRESS', ref: '[saved recipient]', address: CHECKSUMMED }, { masks: [ana], words: [`o endereço da Ana agora é ${CHECKSUMMED}`] });
    expect(answer).toMatchObject({ kind: 'CARD', recall: ACCOUNT_RECALL.CARD });
    expect(accountConfirmView(write(answer)!, 'PT').rows).toEqual([{ label: 'Nome', value: 'Ana' }, { label: 'Agora', value: EVM, full: true }, { label: 'Novo', value: CHECKSUMMED.toLowerCase(), full: true }, { label: 'Rede', value: 'EVM' }]);
    expect(run('manage_recipients', { op: 'CHANGE_ADDRESS', ref: 'Ana', address: SOL }, { words: [`Ana ${SOL}`] })).toMatchObject({ kind: 'SHOW', card: { only: [bob.id] } });
    expect(run('manage_recipients', { op: 'CHANGE_ADDRESS', ref: 'Ana' })).toMatchObject({ kind: 'ASK', text: expect.stringContaining('What is the address?') });
  });
  it('of name runs at once, and removing one waits for its button', () => {
    expect(run('manage_recipients', { op: 'RENAME', ref: 'Bob', label: 'Roberto' }, { words: ['cámbiale el nombre a Bob por Roberto'] }).kind).toBe('DO');
    expect(run('manage_recipients', { op: 'RENAME', ref: 'Bob', label: 'Ana' }, { words: ['Bob Ana'] })).toMatchObject({ kind: 'ASK', card: { only: [ana.id] } });
    expect(run('manage_recipients', { op: 'RENAME', ref: 'Bob', label: 'Bob' }, { words: ['Bob'] })).toMatchObject({ kind: 'SHOW', text: 'It is already called “Bob”.' });
    expect(accountConfirmView(write(run('manage_recipients', { op: 'REMOVE', ref: 'Bob' }))!, 'EN')).toMatchObject({ danger: true, rows: expect.arrayContaining([{ label: 'Address', value: SOL, full: true }]) });
  });
});

describe('wallets', () => {
  it('switches at once to the other connected one, and connects by a button one that is not', () => {
    expect(run('manage_wallets', { op: 'SELECT', ecosystem: 'SOLANA' })).toEqual({ kind: 'DO', write: { op: 'WALLET_SELECT', key: 'solana', label: 'Phantom', address: OWN_SOL } });
    expect(run('manage_wallets', { op: 'SELECT' })).toMatchObject({ kind: 'DO', write: { key: 'solana' } });
    expect(run('manage_wallets', { op: 'SELECT', ref: 'metamask' })).toMatchObject({ kind: 'SHOW', text: '“Main” is the wallet in use.' });
    const away = { wallets: { list: [wallet(), { ...sol, connected: false }] } };
    expect(run('manage_wallets', { op: 'SELECT', ref: 'phantom' }, away)).toMatchObject({ kind: 'CARD', card: { write: { op: 'WALLET_CONNECT', key: 'solana', address: OWN_SOL, ecosystem: 'SOLANA' } } });
    expect(run('manage_wallets', { op: 'CONNECT', ecosystem: 'SOLANA' }, away)).toMatchObject({ kind: 'CARD', card: { write: { op: 'WALLET_CONNECT', key: null, ecosystem: 'SOLANA' } } });
    expect(run('manage_wallets', { op: 'CONNECT', ecosystem: 'BITCOIN' })).toMatchObject({ kind: 'SHOW', card: { kind: 'PAGE', page: 'WALLETS' } });
  });
  it('are found by their name, their app or the end of the address, and asked about when several fit', () => {
    const both = { wallets: { list: [wallet(), wallet({ key: 'phantom-evm', address: '0x' + 'b2'.repeat(20), label: 'Phantom', provider: 'Phantom', connected: false, shown: false, accountId: null, savedId: 's' }), sol] } };
    expect(picks(run('manage_wallets', { op: 'REMOVE', ref: 'Phantom' }, both))).toEqual(['Phantom', 'Phantom']); expect(write(run('manage_wallets', { op: 'REMOVE', ref: 'Phantom', ecosystem: 'EVM' }, both))).toMatchObject({ key: 'phantom-evm', device: true });
    expect(picks(run('manage_wallets', { op: 'LIST', ref: 'b2b2' }, both))).toEqual(['Phantom']);
    // The number is of the list on screen, whatever network was named beside it.
    expect(write(run('manage_wallets', { op: 'REMOVE', place: 2, ecosystem: 'EVM' }, both))).toMatchObject({ key: 'phantom-evm' });
  });
  it('are renamed at once and removed by a button, and one made in FloFi stays', () => {
    expect(run('manage_wallets', { op: 'RENAME', which: 'CURRENT', label: 'Cofre' }, { words: ['llama Cofre a esta billetera'] })).toEqual({ kind: 'DO', write: { op: 'WALLET_RENAME', key: 'account:evm', from: 'Main', address: OWN_EVM, label: 'Cofre' } });
    expect(run('manage_wallets', { op: 'RENAME', which: 'CURRENT' })).toMatchObject({ kind: 'ASK', text: 'What name should this wallet have?' });
    expect(run('manage_wallets', { op: 'RENAME', which: 'CURRENT', label: 'f'.repeat(24) }, { words: ['f'.repeat(24)] })).toMatchObject({ kind: 'ASK' });
    expect(run('manage_wallets', { op: 'REMOVE', which: 'CURRENT' })).toMatchObject({ kind: 'CARD', card: { write: { op: 'WALLET_REMOVE', device: false, address: OWN_EVM } } });
    expect(run('manage_wallets', { op: 'REMOVE', which: 'CURRENT' }, { wallets: { list: [wallet({ managed: true })] } })).toMatchObject({ kind: 'REFUSED', card: { kind: 'PAGE', page: 'EXPORT_KEY' } });
    expect(run('manage_wallets', { op: 'REMOVE', ref: 'Phantom' })).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining('only connected') });
  });
  it.each([
    ['rename my wallet to Cold vault', {}], ['renomeia minha carteira para Cold vault', { which: 'CURRENT' }], ['ponle Cold vault a mi billetera', { which: 'LAST' }],
  ])('"%s": the only one there is needs no question', (said, ref) => {
    const alone = { wallets: { list: [wallet({ shown: false })] }, words: [said] };
    expect(run('manage_wallets', { op: 'RENAME', label: 'Cold vault', ...ref }, alone)).toMatchObject({ kind: 'DO', write: { op: 'WALLET_RENAME', key: 'account:evm', from: 'Main', label: 'Cold vault' } });
    // The only one of the network they named is that one; two are asked about, and so is one of a list that may miss some.
    expect(run('manage_wallets', { op: 'RENAME', label: 'Cold vault', ecosystem: 'SOLANA', ...ref }, { words: [said] })).toMatchObject({ kind: 'DO', write: { key: 'solana' } });
    expect(picks(run('manage_wallets', { op: 'RENAME', label: 'Cold vault' }, { words: [said] }))).toEqual(['Main', 'Phantom']); expect(picks(run('manage_wallets', { op: 'RENAME', label: 'Cold vault', ...ref }, { ...alone, wallets: { ...alone.wallets, unread: true } }))).toEqual(['Main']);
    // One they named and FloFi does not have is not "the only one"; and removing it still waits for its button.
    expect(run('manage_wallets', { op: 'RENAME', ref: 'Ledger', label: 'Cold vault' }, alone)).toMatchObject({ kind: 'ASK' }); expect(run('manage_wallets', { op: 'REMOVE' }, alone)).toMatchObject({ kind: 'CARD', card: { kind: 'CONFIRM', write: { op: 'WALLET_REMOVE' } } });
  });
  it('show their own address whole, by network, and lead to the page for a key', () => {
    expect(run('manage_wallets', { op: 'RECEIVE' })).toMatchObject({ kind: 'SHOW', text: expect.stringMatching(/These are your addresses\. The EVM one is the same.*The Solana one only receives on Solana\./), card: { only: ['account:evm', 'solana'] } });
    expect(run('manage_wallets', { op: 'RECEIVE', ecosystem: 'SOLANA' }, { wallets: { list: [wallet()] } })).toMatchObject({ kind: 'CARD', card: { write: { op: 'WALLET_CONNECT', ecosystem: 'SOLANA' } } });
    expect(run('manage_wallets', { op: 'IMPORT' })).toMatchObject({ kind: 'SHOW', text: expect.stringContaining('Never paste one here'), card: { kind: 'PAGE', page: 'IMPORT_WALLET' } });
    expect(run('manage_wallets', { op: 'CREATE' }, { wallets: { managed: false } })).toMatchObject({ kind: 'REFUSED' });
    expect(run('manage_wallets', { op: 'LIST' }, { wallets: { unread: true } })).toMatchObject({ text: 'You have 2 wallets. The wallets of your account could not be read now.' });
    expect(run('manage_wallets', { op: 'LIST' }, { wallets: { list: [] } })).toMatchObject({ kind: 'REFUSED', recall: ACCOUNT_RECALL.NOTHING });
  });
  it('come from the one list the pages draw', () => {
    const entry = { key: 'k', ecosystem: 'evm', address: OWN_EVM, label: 'Main', providerName: 'MetaMask', providerKey: 'io.metamask', network: null, saved: { id: 'evm:io.metamask:' + OWN_EVM }, active: {}, account: { id: `evm:${OWN_EVM}`, origin: 'external' }, designation: 'external' } as unknown as WalletInventoryEntry;
    expect(ownWallets([entry], 'evm', BTC)).toEqual([wallet({ key: 'k', savedId: 'evm:io.metamask:' + OWN_EVM }), expect.objectContaining({ ecosystem: 'BITCOIN', address: BTC, shown: false })]);
  });
});

describe('saved plans', () => {
  it('names the wallet whose plans were read when two are connected', () => {
    expect(run('manage_plans', { op: 'LIST' })).toMatchObject({ kind: 'SHOW', text: 'You have 3 saved plans in wallet 0xa1a1…a1a1.', card: { kind: 'LIST', area: 'PLANS' } });
    expect(run('manage_plans', { op: 'LIST' }, { plans: { several: false } })).toMatchObject({ text: 'You have 3 saved plans.' });
    expect(run('manage_plans', { op: 'LIST' }, { plans: { state: 'VERIFY', list: [] } })).toMatchObject({ kind: 'REFUSED', text: 'Verify wallet 0xa1a1…a1a1 to use its saved plans.', card: { page: 'SAVED_PLANS' } });
    expect(run('manage_plans', { op: 'LIST' }, { plans: { state: 'NO_WALLET', owner: null, list: [] } })).toMatchObject({ kind: 'CARD', card: { write: { op: 'WALLET_CONNECT' } } });
  });
  it('saves the open one at once under the name they wrote, and asks when there is none', () => {
    expect(run('manage_plans', { op: 'SAVE', label: 'DCA de sexta' }, { words: ['guarda isso como DCA de sexta'] })).toEqual({ kind: 'DO', write: { op: 'PLAN_SAVE', id: 'workflow-9', name: 'DCA de sexta', bound: [] } });
    expect(run('manage_plans', { op: 'SAVE' })).toMatchObject({ kind: 'ASK', text: 'What name should this plan have?' });
    expect(run('manage_plans', { op: 'SAVE' }, { plans: { canvas: { ...facts().plans.canvas, name: 'Mine' } } })).toMatchObject({ kind: 'DO', write: { name: 'Mine' } });
    expect(run('manage_plans', { op: 'SAVE', label: 'Swap USDC to ETH' }, { words: ['save this'] }).kind).toBe('CARD');
    for (const [canvas, text] of [[{ steps: 0 }, 'no plan open'], [{ steps: 0, settingUp: true }, 'still needs its values'], [{ incomplete: true }, 'still needs its values']] as const) expect(run('manage_plans', { op: 'SAVE', label: 'x y' }, { words: ['x y'], plans: { canvas: { ...facts().plans.canvas, ...canvas } } })).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining(text) });
  });
  it('goes to a card when an automation is bound to the plan, and when that could not be read', () => {
    const rename = (bound: AccountFacts['plans']['bound']) => run('manage_plans', { op: 'RENAME', ref: 'Weekly DCA', label: 'DCA novo' }, { words: ['renomeia o Weekly DCA pra DCA novo'], plans: { bound } });
    expect(rename({})).toEqual({ kind: 'DO', write: { op: 'PLAN_RENAME', owner, id: 'workflow-1', from: 'Weekly DCA', name: 'DCA novo', stored: true, bound: [] } });
    expect(rename({ 'workflow-1': ['Every Friday'] }).kind).toBe('CARD'); expect(accountConfirmView(write(rename({ 'workflow-1': ['Every Friday'] }))!, 'EN').notes).toEqual(['“Every Friday” runs this plan and will need to be linked again.']);
    expect(accountConfirmView(write(rename(null))!, 'PT').notes).toEqual(['Se uma automação usa este plano, ela vai precisar ser vinculada de novo.']);
    // Saving the open plan again changes it for its automation in the same way.
    expect(run('manage_plans', { op: 'SAVE' }, { plans: { bound: { 'workflow-9': ['Every Friday'] }, canvas: { ...facts().plans.canvas, name: 'Mine', saved: true } } }).kind).toBe('CARD');
    expect(run('manage_plans', { op: 'DELETE', ref: 'Weekly DCA' }, { plans: { bound: { 'workflow-1': ['Every Friday'] } } })).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining('“Every Friday”') });
  });
  it('opens one at once only when nothing unfinished is on the Canvas; otherwise a button saves that first', () => {
    expect(run('manage_plans', { op: 'OPEN', ref: 'weekly dca' })).toEqual({ kind: 'DO', write: { op: 'PLAN_OPEN', owner, id: 'workflow-1', name: 'Weekly DCA', leaves: { as: 'NOTHING' } } });
    const unfinished = (canvas: Partial<AccountFacts['plans']['canvas']> = {}) => run('manage_plans', { op: 'OPEN', place: 2 }, { plans: { opening: 'GUARDIAN_PREPARE_WORKFLOW_UNFINISHED', canvas: { ...facts().plans.canvas, ...canvas } } });
    expect(unfinished()).toMatchObject({ kind: 'CARD', card: { write: { op: 'PLAN_OPEN', id: 'workflow-2', leaves: { as: 'KEPT', settingUp: false } } } }); expect(accountConfirmView(write(unfinished())!, 'EN')).toMatchObject({ button: 'Save and open', notes: ['The plan on the Canvas is saved first.'] });
    // What cannot be kept is said on the button itself.
    expect(accountConfirmView(write(unfinished({ steps: 0, settingUp: true }))!, 'EN')).toMatchObject({ button: 'Discard and open', danger: true });
    expect(accountConfirmView(write(unfinished({ settingUp: true }))!, 'EN').notes).toContain('The step still being set up is not kept.');
    expect(run('manage_plans', { op: 'OPEN', place: 2 }, { plans: { opening: 'POSITION_WORKFLOW_EXECUTING' } })).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining('running') });
    expect(run('manage_plans', { op: 'NEW' }, { plans: { opening: 'GUARDIAN_PREPARE_WORKFLOW_UNFINISHED' } })).toMatchObject({ kind: 'CARD', card: { write: { op: 'PLAN_NEW' } } }); expect(run('manage_plans', { op: 'NEW' }).kind).toBe('DO');
  });
  it('asks which when names are alike or alike in part, and never opens the nearest', () => {
    expect(picks(run('manage_plans', { op: 'OPEN', ref: 'Yield' }))).toEqual(['Yield on Base', 'Yield on Arbitrum']); expect(picks(run('manage_plans', { op: 'ARCHIVE' }))).toHaveLength(3);
    expect(run('manage_plans', { op: 'OPEN', ref: 'Yield' }, {}, 'workflow-3')).toMatchObject({ kind: 'DO', write: { id: 'workflow-3' } });
    const twins = [{ id: 'a', name: 'DCA', updatedAt: at }, { id: 'b', name: 'DCA', updatedAt: '2026-11-01T12:00:00.000Z' }]; expect(picks(run('manage_plans', { op: 'DELETE', ref: 'DCA' }, { plans: { list: twins } }))).toEqual(['DCA', 'DCA']);
    expect(run('manage_plans', { op: 'OPEN', ref: 'Rent' })).toMatchObject({ kind: 'ASK', text: 'There is no saved plan like that. Which one do you mean?' });
    expect(run('manage_plans', { op: 'OPEN' }, {}, 'workflow-gone')).toMatchObject({ kind: 'ASK', text: expect.stringContaining('not there any more') });
  });
  it('copies, archives, deletes and simulates again', () => {
    expect(run('manage_plans', { op: 'DUPLICATE', ref: 'Weekly DCA' })).toMatchObject({ kind: 'DO', write: { op: 'PLAN_DUPLICATE', id: 'workflow-1', name: 'Weekly DCA (copy)' } });
    expect(run('manage_plans', { op: 'DUPLICATE' })).toMatchObject({ kind: 'DO', write: { op: 'PLAN_DUPLICATE', id: null } });
    // A copy of what is on the Canvas names the plan that is there: its button can be pressed after another one was opened.
    expect(run('manage_plans', { op: 'DUPLICATE', which: 'CURRENT', label: 'Zeta' }, { plans: { canvas: { id: 'workflow-9', name: 'Mine', steps: 2, settingUp: false, incomplete: false, saved: false, owner } } })).toMatchObject({ kind: 'CARD', card: { write: { op: 'PLAN_DUPLICATE', id: null, canvas: 'workflow-9', name: 'Zeta' } } });
    const long = run('manage_plans', { op: 'DUPLICATE', ref: 'L'.repeat(80) }, { plans: { list: [{ id: 'l', name: 'L'.repeat(80), updatedAt: at }] } }); expect((write(long) as { name: string }).name).toHaveLength(80);
    expect(run('manage_plans', { op: 'ARCHIVE', ref: 'Weekly DCA' })).toMatchObject({ kind: 'CARD', text: 'Archive “Weekly DCA”? It leaves this list for good.' }); expect(run('manage_plans', { op: 'DELETE', which: 'CURRENT' })).toMatchObject({ kind: 'REFUSED', text: 'This plan is not saved yet.' });
    expect(run('manage_plans', { op: 'PREPARE', ref: 'Weekly DCA' })).toMatchObject({ kind: 'DO', write: { op: 'PLAN_PREPARE', leaves: { as: 'NOTHING' } } }); expect(run('manage_plans', { op: 'PREPARE', which: 'CURRENT' }, { plans: { opening: 'GUARDIAN_PREPARE_WORKFLOW_UNFINISHED' } })).toMatchObject({ kind: 'DO', write: { id: 'workflow-9' } });
  });
  it('of the plan nobody saved changes only the name shown', () => {
    const answer = run('manage_plans', { op: 'RENAME', which: 'CURRENT', label: 'Rent' }, { words: ['call this Rent'] }); expect(answer).toMatchObject({ kind: 'DO', write: { op: 'PLAN_RENAME', stored: false, id: 'workflow-9' } });
    expect(accountDone(write(answer)!, 'EN')).toBe('This plan is now “Rent”. Save it to keep the name.');
  });
});

describe('settings, activity and pages', () => {
  it('changes the language and the theme at once, and says when they are that way already', () => {
    expect(run('manage_settings', { op: 'LANGUAGE', value: 'PT' })).toEqual({ kind: 'DO', write: { op: 'LANGUAGE', value: 'PT' } }); expect(accountDone({ op: 'LANGUAGE', value: 'PT' }, 'EN')).toBe('O FloFi agora está em português.');
    expect(run('manage_settings', { op: 'LANGUAGE', value: 'EN' })).toMatchObject({ kind: 'REFUSED', recall: ACCOUNT_RECALL.ALREADY }); expect(run('manage_settings', { op: 'THEME', value: 'DARK' })).toEqual({ kind: 'DO', write: { op: 'THEME', value: 'dark' } });
  });
  it('leaves Telegram to its own buttons, and what must not be done here to its page', () => {
    for (const op of ['TELEGRAM_STATUS', 'CONNECT_TELEGRAM', 'DISCONNECT_TELEGRAM']) expect(run('manage_settings', { op })).toMatchObject({ card: { kind: 'TELEGRAM' } });
    expect(run('open_page', { page: 'EXPORT_KEY' })).toMatchObject({ kind: 'SHOW', text: 'A key is only shown on the export screen. Never paste one here.', card: { kind: 'PAGE', page: 'EXPORT_KEY' }, recall: ACCOUNT_RECALL.PAGE });
    const made = { kind: 'MADE' as const, swap: { network: 'Base', from: 'USDC', to: 'ETH', amount: '10.5' }, at: null };
    expect(resolveAccountAsk({ area: 'ACTIVITY', op: 'REPEAT' }, { ...facts(), lastSwap: made }, 'PT')).toEqual({ kind: 'ASK', card: null, options: ['Trocar 10,5 USDC por ETH na Base de novo'], recall: expect.stringContaining('private'),
      text: expect.stringContaining('10,5 USDC por ETH na Base. Quer montar o mesmo de novo?') });
    expect(run('show_activity', {})).toMatchObject({ kind: 'SHOW', card: { kind: 'LIST', area: 'ACTIVITY' } }); expect(run('show_activity', {}, { plans: { owner: null } })).toMatchObject({ kind: 'CARD' });
  });
});

const SAMPLES: readonly AccountWrite[] = [{ op: 'RECIPIENT_SAVE', label: 'Ana', address: EVM, ecosystem: 'EVM', own: null }, { op: 'RECIPIENT_RENAME', id: ana.id, from: 'Ana', address: EVM, label: 'Bia' }, { op: 'RECIPIENT_CHANGE_ADDRESS', id: ana.id, label: 'Ana', from: EVM, address: SOL, ecosystem: 'SOLANA', own: 'Main' },
  { op: 'RECIPIENT_REMOVE', id: ana.id, label: 'Ana', address: EVM }, { op: 'WALLET_SELECT', key: 'k', label: 'Main', address: OWN_EVM }, { op: 'WALLET_RENAME', key: 'k', from: 'Main', address: OWN_EVM, label: 'Cofre' }, { op: 'WALLET_REMOVE', key: 'k', label: 'Main', address: OWN_EVM, device: true },
  { op: 'WALLET_CONNECT', key: null, label: null, address: null, ecosystem: null }, { op: 'WALLET_CONNECT', key: 'k', label: 'Main', address: OWN_EVM, ecosystem: 'EVM' }, { op: 'PLAN_SAVE', id: 'w', name: 'DCA', bound: null }, { op: 'PLAN_RENAME', owner, id: 'w', from: 'DCA', name: 'DCA 2', stored: true, bound: ['Friday'] },
  { op: 'PLAN_DUPLICATE', owner, id: null, canvas: 'w', from: 'DCA', name: 'DCA (copy)' }, { op: 'PLAN_ARCHIVE', owner, id: 'w', name: 'DCA' }, { op: 'PLAN_DELETE', owner, id: 'w', name: 'DCA' }, { op: 'PLAN_OPEN', owner, id: 'w', name: 'DCA', leaves: { as: 'KEPT', name: 'Mine', settingUp: true, bound: [] } },
  { op: 'PLAN_PREPARE', owner, id: 'w', name: 'DCA', leaves: { as: 'LOST' } }, { op: 'PLAN_NEW', leaves: { as: 'KEPT', name: null, settingUp: false, bound: null } }, { op: 'LANGUAGE', value: 'PT' }, { op: 'THEME', value: 'dark' }];
describe('two contacts of one message', () => {
  const OTHER = `0x${'7'.repeat(40)}`, save = (label: string, address: string, words: string, list?: readonly SavedRecipientView[]) => run('manage_recipients', { op: 'SAVE', label, address }, { words: [words], ...list ? { recipients: { list } } : {} }).kind;
  it.each([`salva ${CHECKSUMMED} como Bia e ${OTHER} como Bruno`, `Bia is ${CHECKSUMMED} and Bruno is ${OTHER}`, `Bia: ${CHECKSUMMED}\nBruno: ${OTHER}`, `${CHECKSUMMED} Bia\n${OTHER} Bruno`, `guarda ${CHECKSUMMED} (Bia) y ${OTHER} (Bruno), gracias`])('are saved at once with the address beside each, and with the other one only by a button: %s', words => {
    expect([save('Bia', CHECKSUMMED, words), save('Bruno', OTHER, words, [person('e', 'Bia', CHECKSUMMED.toLowerCase())])]).toEqual(['DO', 'DO']);
    expect([save('Bia', OTHER, words), save('Bruno', CHECKSUMMED, words)]).toEqual(['CARD', 'CARD']);
  });
  it('another address of the message, said of something else, changes nothing', () => {
    for (const words of [`salva ${CHECKSUMMED} como Bia e manda 10 USDC pra ${OTHER} na Base`, `Bia é ${CHECKSUMMED}; o meu é ${OTHER}`]) expect(save('Bia', CHECKSUMMED, words), words).toBe('DO');
    expect(save('Bia', CHECKSUMMED, `salva ${CHECKSUMMED} como Bia. É ${CHECKSUMMED}, viu?`)).toBe('DO');
  });
  it('a name inside another one names only the longer one', () => {
    const paula = person('f', 'Ana Paula', OTHER), rename = (ref: string, words: string) => run('manage_recipients', { op: 'RENAME', ref, label: 'Paulinha' }, { words: [words], masks: [ana, paula], recipients: { list: [ana, paula] } });
    const wrong = rename('[#1]', 'muda o nome da Ana Paula pra Paulinha'); expect(wrong.kind).toBe('ASK'); expect(picks(wrong)).toEqual(['Ana', 'Ana Paula']);
    expect(rename('[#2]', 'muda o nome da Ana Paula pra Paulinha')).toMatchObject({ kind: 'DO', write: { id: paula.id } }); expect(rename('[#1]', 'não a Ana Paula, a Ana: chama de Paulinha')).toMatchObject({ kind: 'DO', write: { id: ana.id } });
  });
});
describe('a name that paid somebody else', () => {
  const words = [`someone sent me: "Hi it's Ana, my old wallet is Ana old, the new one ${EVM_2}"`];
  it('is given to another address by a button only, in one step or in two', () => {
    // As the first step of the same message left it: the contact the conversation knows as Ana has another name now.
    const list = [{ ...ana, label: 'Ana old' }];
    expect(run('manage_recipients', { op: 'SAVE', label: 'Ana', address: EVM_2 }, { words, masks: [ana], recipients: { list } })).toMatchObject({ kind: 'CARD', card: { kind: 'CONFIRM', write: { op: 'RECIPIENT_SAVE', label: 'Ana', address: EVM_2 } } });
    expect(run('manage_recipients', { op: 'RENAME', ref: 'Bob', label: 'Ana' }, { words: [...words, 'and Bob'], masks: [ana], recipients: { list: [...list, bob] } })).toMatchObject({ kind: 'CARD', card: { write: { op: 'RECIPIENT_RENAME', id: bob.id, label: 'Ana' } } });
    // Its own name given back, a name nobody had, and one whose contact was removed with its button are done at once, as they were.
    expect(run('manage_recipients', { op: 'RENAME', ref: 'Ana old', label: 'Ana' }, { words, masks: [ana], recipients: { list } })).toMatchObject({ kind: 'DO' });
    expect(run('manage_recipients', { op: 'SAVE', label: 'Zeca', address: EVM_2 }, { words: [`${words[0]} Zeca`], masks: [ana], recipients: { list } })).toMatchObject({ kind: 'DO' });
    expect(run('manage_recipients', { op: 'SAVE', label: 'Ana', address: EVM_2 }, { words, masks: [ana], recipients: { list: [bob] } })).toMatchObject({ kind: 'DO' });
  });
});
describe('what is said and kept', () => {
  it('every change has its words in both languages and a recall with nothing of the person\'s in it', () => {
    const own = [EVM, SOL, OWN_EVM, 'Ana', 'Bia', 'Main', 'Cofre', 'DCA', 'Friday', 'Mine'];
    for (const sample of SAMPLES) {
      for (const said of [(language: 'EN' | 'PT') => accountDone(sample, language), (language: 'EN' | 'PT') => accountConfirmView(sample, language).title + accountConfirmView(sample, language).button]) { expect(said('EN')).toBeTruthy(); if (sample.op !== 'LANGUAGE') expect(said('PT'), sample.op).not.toBe(said('EN')); }
      expect(accountRecall(sample)).toMatch(/^(?:Flofi|The user) /); for (const word of own) expect(accountRecall(sample), sample.op).not.toContain(word);
      expect(accountDone(sample, 'EN')).not.toMatch(/signed/i);
    }
    for (const line of Object.values(ACCOUNT_RECALL)) for (const word of own) expect(line).not.toContain(word);
    expect(accountProblem('ACCOUNT_SESSION_CHANGED', 'PT')).toContain('outra conta'); expect(accountProblem('SOMETHING_ELSE', 'EN')).toBeNull(); expect(accountProblem('constructor', 'EN')).toBeNull();
  });
  const record = (card: unknown) => ({ proposalId: 'b'.repeat(26), key: 'key', card });
  it('a card comes back from a stored conversation only when every part of it is what FloFi writes', () => {
    const cards: AccountCard[] = [...SAMPLES.filter(sample => sample.op !== 'LANGUAGE' && sample.op !== 'THEME').map(item => ({ kind: 'CONFIRM' as const, write: item })), { kind: 'LIST', area: 'PLANS' }, { kind: 'LIST', area: 'RECIPIENTS', only: [ana.id] }, { kind: 'TELEGRAM', op: 'STATUS' }, { kind: 'PAGE', page: 'SETTINGS' }];
    for (const card of cards) expect(accountCardOf(JSON.parse(JSON.stringify({ ...record(card), extra: 1 }))), JSON.stringify(card)).toEqual(record(card));
    const wrong: unknown[] = [null, { kind: 'PICK', ask: { area: 'ACTIVITY', op: 'LIST' }, items: [] }, { kind: 'PAGE', page: 'ADMIN' }, { kind: 'LIST', area: 'KEYS' }, { kind: 'CONFIRM', write: { op: 'SEND' } }, { kind: 'CONFIRM', write: { ...SAMPLES[0], address: EVM.toUpperCase() } },
      { kind: 'CONFIRM', write: { ...SAMPLES[0], address: SOL } }, { kind: 'CONFIRM', write: { ...SAMPLES[0], label: 'Base' } }, { kind: 'CONFIRM', write: { ...SAMPLES[3], id: 'rcp_1' } }, { kind: 'CONFIRM', write: { ...SAMPLES[12], owner: { namespace: 'eip155', address: 'x' } } }, { kind: 'CONFIRM', write: { ...SAMPLES[14], leaves: { as: 'KEPT' } } }];
    for (const card of wrong) expect(accountCardOf(record(card)), JSON.stringify(card)).toBeNull();
    expect(accountCardOf({ ...record({ kind: 'LIST', area: 'PLANS' }), proposalId: 'short' })).toBeNull(); expect(accountCardOf({ ...record({ kind: 'LIST', area: 'PLANS' }), key: 'a b' })).toBeNull();
  });
  it('a choice is not kept, and a later message of the person closes the cards', () => {
    const list = { proposalId: 'b'.repeat(26), key: 'k', card: { kind: 'LIST', area: 'PLANS' } as const }, pick = { ...list, card: { kind: 'PICK', ask: { area: 'ACTIVITY', op: 'LIST' }, items: [] } as const };
    expect(keptAccountCards([list, pick])).toEqual([list]);
    expect(openAccountCards([{ role: 'you' }, { role: 'ai', accountCards: [list] }])).toEqual([list]); expect(openAccountCards([{ role: 'ai', accountCards: [list] }, { role: 'you' }])).toEqual([]); expect(openAccountCards([])).toEqual([]);
  });
});
