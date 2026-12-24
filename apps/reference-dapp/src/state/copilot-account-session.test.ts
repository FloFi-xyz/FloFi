// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: an account change asked for in the chat, from the ask to the account's own store, while another tab signs in to a second account. The chat, the page's contacts and the
 * server actions are the real ones; the session, the two accounts and the database are doubles.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AccountAsk } from '../domain/account-actions';
import { HookHarness } from '../test-utils/hook-harness';
import type { AccountShell } from './copilot-account-actions';

type Contact = { readonly id: string; readonly label: string; readonly address: string; readonly ecosystem: 'EVM'; readonly createdAt: string; readonly updatedAt: string };
type Wallet = { readonly id: string; readonly ecosystem: 'evm'; readonly address: string; readonly origin: 'external'; readonly provider: string; readonly providerName: string; readonly export: 'none'; readonly label: string; readonly addedAt: string };
const OWN = '0x' + 'a1'.repeat(20), NEW = '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed', at = '2026-12-01T12:00:00.000Z';
const f = vi.hoisted(() => ({ session: null as string | null, contacts: {} as Record<string, unknown[]>, wallets: {} as Record<string, unknown[]>, /** What happens as the server is asked for something, before it looks at the session. */ next: [] as (() => void)[], counted: [] as string[], evm: {} as Record<string, unknown>, lost: false }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks, useSyncExternalStore: (_: unknown, read: () => unknown) => read() }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-flofi-pathname': '/app' }), cookies: async () => ({ get: () => undefined, set: () => undefined }) }));
vi.mock('../accounts/account-host', () => ({ accountAvailability: () => ({ accounts: true, managedWallets: true }), currentAccountSession: async () => { f.next.shift()?.(); return f.session && { accountId: f.session }; }, accountHost: async () => ({ privy: null, service: { view: async ({ accountId }: { accountId: string }) => ({ accountId, wallets: f.wallets[accountId] }) },
  store: { walletAddresses: async () => [], renameWallet: async (account: string, _ecosystem: string, address: string, label: string) => { f.wallets[account] = (f.wallets[account] as Wallet[]).map(item => item.address === address ? { ...item, label } : item); }, removeWallet: async (account: string, _ecosystem: string, address: string) => { f.wallets[account] = (f.wallets[account] as Wallet[]).filter(item => item.address !== address); } } }) }));
vi.mock('../server/platform-state-host', () => ({ platformStateHost: async () => ({ db: {}, tenantId: 'default' }) })); vi.mock('../server/session-principal', () => ({ currentWalletPrincipals: async () => [], currentSolanaSession: async () => null, currentWalletSession: async () => null, requestOrigin: async () => ({ secure: true, domain: 'flofi.test' }) }));
const telegram = vi.hoisted(() => vi.fn<(...given: unknown[]) => Promise<unknown>>(async () => ({ ok: true, value: {} }))); vi.mock('../server/automation-operation', () => ({ automationOperation: telegram, automationAvailability: vi.fn() }));
vi.mock('../platform/fixed-window', () => ({ fixedWindow: () => ({ allow: async (bucket: string) => { f.counted.push(bucket); return true; } }) }));
vi.mock('../accounts/recipient-store', () => ({ createRecipientStore: () => ({ available: async () => true, ecosystemAvailable: async () => true, list: async (account: string) => f.contacts[account],
  create: async (account: string, { label, address }: { label: string; address: string }) => { const there = (f.contacts[account] as Contact[]).find(item => item.address === address); if (there) return { created: false, recipient: there }; const recipient = { id: `rcp_${'c'.repeat(26)}`, label, address, ecosystem: 'EVM', createdAt: at, updatedAt: at }; f.contacts[account] = [...f.contacts[account]!, recipient]; if (f.lost) { f.lost = false; throw new Error('the connection was lost after the commit'); } return { created: true, recipient }; } }) }));
vi.mock('../accounts/privy-context', () => ({ useFloFiPrivy: () => null })); vi.mock('../accounts/account-theme', () => ({ readTheme: () => 'light', selectTheme: vi.fn() })); vi.mock('./build009-wallet-store', () => ({ useBuild009Wallet: () => f.evm })); vi.mock('./jupiter-store', () => ({ useJupiter: () => ({ session: null, restoring: false }), useOptionalJupiter: () => null })); vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ state: { workflow: { nodes: [] } } }) }));
vi.mock('../app/workflow-action', () => ({ openWorkflow: vi.fn() })); vi.mock('../app/automation-reads', () => ({ AUTOMATIONS_OFF: new Set(), automationSnapshot: vi.fn() })); vi.mock('../i18n/locale', () => ({ useLocale: () => ({ language: 'EN', setLanguage: vi.fn(), t: (value: string) => value }), translate: (_: string, value: string) => value }));
const { useCopilotAccount } = await import('./copilot-account'), { forgetAccountWrites } = await import('./copilot-account-actions'), { invalidateSavedRecipients, loadSavedRecipients } = await import('./saved-recipients-store'), { conversationScopeKey, conversationScopeOf } = await import('../server/conversation-scope');

let host: HookHarness, turn = 0;
const wallet = (label: string): Wallet => ({ id: `evm:${OWN}`, ecosystem: 'evm', address: OWN, origin: 'external', provider: 'io.metamask', providerName: 'MetaMask', export: 'none', label, addedAt: at });
const shell = { plans: { owner: null }, connect: vi.fn(), navigate: vi.fn(), notifications: {} } as unknown as AccountShell;
const account = () => host.render(() => useCopilotAccount({ scope: conversationScopeOf(conversationScopeKey(process.env), 'default', 'acct_mine'), conversation: 'one', shell }));
const say = (ask: AccountAsk, words: readonly string[] = []) => account().answer(ask, { id: 'bcdefghijklmnopqrstuvwxyz'[turn++]!.repeat(26), language: 'EN', words, masks: [] });
const other = () => { f.session = 'acct_other'; }, CHANGED = 'This browser is now signed in to another account. Reload the page.', save: AccountAsk = { area: 'RECIPIENTS', op: 'SAVE', label: 'Bia', address: NEW }, words = [`save ${NEW} as Bia`];
const labels = (account: string) => (f.contacts[account] as Contact[]).map(item => item.label);
beforeEach(() => { vi.stubEnv('FLOFI_SESSION_SECRET', 's'.repeat(40)); host = new HookHarness(); forgetAccountWrites(); invalidateSavedRecipients(); turn = 0; f.session = 'acct_mine'; f.next = []; f.counted = []; f.lost = false; f.evm = { account: null, provider: null, chainId: null, restoring: false, reset: vi.fn() };
  f.contacts = { acct_mine: [], acct_other: [{ id: `rcp_${'d'.repeat(26)}`, label: 'Theirs', address: '0x' + 'd1'.repeat(20), ecosystem: 'EVM', createdAt: at, updatedAt: at }] }; f.wallets = { acct_mine: [wallet('Main')], acct_other: [wallet('Theirs')] }; });
afterEach(() => { host.unmount(); vi.unstubAllEnvs(); });

it('a contact is saved for the account of the page, with nothing asked of the server but what the change needs', async () => {
  let asked = 0; f.next = Array.from({ length: 9 }, () => () => { asked += 1; }); expect((await say(save, words)).text).toBe(`Saved “Bia”: ${NEW} (EVM).`); expect(labels('acct_mine')).toEqual(['Bia']);
  // The contacts, the account's wallets (whether the address is one of them) and the write: no question about whose session it is beside them.
  expect(asked).toBe(3); expect(f.counted).toEqual(['recipients:acct_mine']);
});
it('another tab signs in to a second account between what was read and the write: neither account changes', async () => {
  f.next = [() => undefined, () => undefined, other]; const before = structuredClone([f.contacts, f.wallets]); expect((await say(save, words)).text).toBe(CHANGED); expect([f.contacts, f.wallets]).toEqual(before); expect(f.counted).toEqual([]);
  f.session = 'acct_mine'; f.next = [() => undefined, other]; expect((await say({ area: 'WALLETS', op: 'RENAME', ref: { name: 'Main' }, label: 'Cofre' }, ['call Main Cofre'])).text).toBe(CHANGED); expect([f.contacts, f.wallets]).toEqual(before);
  f.session = 'acct_mine'; f.next = []; const { card } = await say({ area: 'WALLETS', op: 'REMOVE', ref: { name: 'Main' } }); other(); expect(await account().press({ proposalId: 'z'.repeat(26), key: 'k', card: card! }, 'EN')).toMatchObject({ status: 'FAILED', text: CHANGED }); expect([f.contacts, f.wallets]).toEqual(before);
});
it('nothing of the second account is shown as this page\'s, though a page of the app read it', async () => {
  other(); await loadSavedRecipients(); expect(account().view.recipients.recipients).toEqual([]);
  for (const area of ['RECIPIENTS', 'WALLETS'] as const) { const answer = await say({ area, op: 'LIST' }); expect(answer).toMatchObject({ text: CHANGED, card: null }); expect(JSON.stringify(answer)).not.toContain('Theirs'); }
  expect(account().view.wallets).toEqual([]); expect(account().view.recipients.recipients).toEqual([]);
});
it('a save whose answer was lost is looked for, in the same account, before it is made again', async () => {
  f.lost = true; f.next = [() => undefined, () => undefined, () => undefined, other]; const answer = await say(save, words); expect(answer).toMatchObject({ text: expect.stringContaining('not certain'), card: { kind: 'CONFIRM' } }); expect(labels('acct_mine')).toEqual(['Bia']);
  // The second account does not hold it, which proves nothing: it is not written there.
  const press = () => account().press({ proposalId: 'b'.repeat(26), key: 'k', card: answer.card! }, 'EN'); expect((await press()).text).toBe(CHANGED); expect(labels('acct_other')).toEqual(['Theirs']);
  f.session = 'acct_mine'; expect((await press()).status).toBe('DONE'); expect(labels('acct_mine')).toEqual(['Bia']); expect(f.counted).toEqual(['recipients:acct_mine']);
});
it('signed out meanwhile, nothing is written and signing in again is what is asked', async () => {
  f.next = [() => undefined, () => undefined, () => { f.session = null; }]; expect((await say(save, words)).text).toBe('Your session ended. Sign in again to continue.'); expect(labels('acct_mine')).toEqual([]); expect(f.counted).toEqual([]);
});
it('the Telegram connection asked for in the chat is the one of the page\'s account: with a second one signed in, no code is made, no grant is given and no link is ended', async () => {
  const { createTelegramLinkCode, setTelegramPortfolio, unlinkTelegram } = await import('../app/automation-action'), owner = { namespace: 'eip155' as const, address: OWN }, page = conversationScopeOf(conversationScopeKey(process.env), 'default', 'acct_mine');
  const all = (...scope: [string?]) => Promise.all([createTelegramLinkCode(owner, ...scope), setTelegramPortfolio(owner, 'rev', true, ...scope), unlinkTelegram(owner, ...scope)]); telegram.mockClear();
  other(); expect(await all(page)).toEqual(Array(3).fill({ ok: false, code: 'ACCOUNT_SESSION_CHANGED' })); expect(telegram).not.toHaveBeenCalled();
  f.session = 'acct_mine'; await all(page); const asked = [['telegramLinkCode', [], owner], ['telegramPortfolio', ['rev', true], owner], ['telegramUnlink', [], owner]]; expect(telegram.mock.calls).toEqual(asked);
  // A page that names no account is answered as it always was.
  telegram.mockClear(); other(); await all(); expect(telegram.mock.calls).toEqual(asked);
});
