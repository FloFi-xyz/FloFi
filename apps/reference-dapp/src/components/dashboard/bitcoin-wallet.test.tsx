// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P03): the Bitcoin wallet panel with the FloFi embedded Bitcoin wallet. Only the address UniSat holds now can send
 * or bridge, also when it is the embedded one (its key exported into UniSat); the person reads that FloFi cannot spend from the wallet before creating it
 * and before its address; the wallet is asked for once per page and never waited for without end; a closed Privy window is not a failure.
 * Every server action and wallet is a double (no network, nothing signed).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { deferred, HookHarness } from '../../test-utils/hook-harness';
import type { FloFiPrivy } from '../../accounts/privy-context';

vi.mock('react', async original => {
  const { hookMocks } = await import('../../test-utils/hook-harness');
  let ids = 0;
  return { ...await original<typeof import('react')>(), ...hookMocks, useId: () => hookMocks.useState(() => `id-${++ids}`)[0] };
});
const f = vi.hoisted(() => ({ language: 'EN' as 'EN' | 'PT', privy: null as unknown,
  wallets: { embedded: [] as string[], external: null as string | null, externalLinked: false } }));
vi.mock('../../i18n/locale', async original => {
  const actual = await original<typeof import('../../i18n/locale')>();
  return { ...actual, useLocale: () => ({ language: f.language, t: (text: string, ...values: (string | number)[]) => actual.translate(f.language, text, ...values) }) };
});
vi.mock('../../accounts/privy-context', async original => ({ ...await original<typeof import('../../accounts/privy-context')>(), useFloFiPrivy: () => f.privy }));
// As the server answers: the embedded addresses only for the person's Privy token, the UniSat address from its own proof.
const actions = vi.hoisted(() => ({ bitcoinWalletList: vi.fn(async (token: string | null) => ({ ok: true, value: { ...f.wallets, embedded: token ? f.wallets.embedded : [] } })) }));
vi.mock('../../app/account-action', () => ({ ...actions, beginBitcoinWalletConnection: vi.fn(), finishBitcoinWalletConnection: vi.fn(), disconnectBitcoinWallet: vi.fn(),
  bitcoinReceivingAddress: vi.fn(), bitcoinReceivingQr: vi.fn(),
  bitcoinWalletSnapshot: async (_token: string | null, address: string) => ({ ok: true, value: { address, confirmedSats: '0', pendingDeltaSats: '0', transactions: [], nextCursor: null } }) }));
vi.mock('../../app/bitcoin-transfer-action', () => ({ bitcoinUsdPrice: async () => ({ ok: false, code: 'BITCOIN_PRICE_UNAVAILABLE' }) }));
vi.mock('../../appv2/portfolio-store', () => ({ watchPortfolio: () => () => undefined }));
vi.mock('../brand-icon', () => ({ NetworkBrandIcon: () => null }));
vi.mock('./bitcoin-send', () => ({ BitcoinSend: ({ owner }: { owner: string }) => `[Send from ${owner}]`, usdOf: () => '' }));
vi.mock('./bitcoin-bridge', () => ({ BitcoinBridge: ({ owner }: { owner: string }) => `[Bridge from ${owner}]` }));

const { BitcoinWallet } = await import('./bitcoin-wallet');
const { privyErrorCode } = await import('../../accounts/privy-context');

const A = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', B = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const NOTICE = 'This wallet receives bitcoin. FloFi cannot send or bridge from it yet: to spend, export its key, or connect UniSat, Xverse or Leather.';
const AVISO = 'Esta carteira recebe bitcoin. A FloFi ainda não consegue enviar nem fazer bridge a partir dela: para gastar, exporte a chave, ou conecte a UniSat, a Xverse ou a Leather.';
const REQUESTED = 'Your Bitcoin wallet was requested. Refresh to check when it is ready.', WAITING = 'Waiting for your Bitcoin wallet…';

type Element = ReactElement<{ children?: ReactNode; disabled?: boolean; id?: string; 'aria-describedby'?: string; onClick?(): void }>;
/** The hooks of every mounted component, by its place and key: a component that stays keeps its state, one that leaves loses it, as in React. */
let hosts = new Map<string, HookHarness>();
function expand(node: ReactNode, at: string, seen: Set<string>): ReactNode {
  if (Array.isArray(node)) return node.map((child: ReactNode, index) => expand(child, `${at}.${index}`, seen));
  if (!isValidElement(node)) return node;
  const { type, key, props } = node as Element;
  if (typeof type !== 'function') return cloneElement(node as Element, {}, ...[expand(props.children, at, seen)].flat() as ReactNode[]);
  const id = `${at}/${type.name}:${key}`, host = hosts.get(id) ?? new HookHarness();
  hosts.set(id, host); seen.add(id);
  return expand(host.render(() => (type as (given: unknown) => ReactNode)(props)), id, seen);
}
function draw(activityOnly = false): Element {
  for (;;) {
    const seen = new Set<string>(), tree = expand(<BitcoinWallet activityOnly={activityOnly}/>, 'panel', seen) as Element;
    for (const [id, host] of hosts) if (!seen.has(id)) { host.unmount(); hosts.delete(id); }
    if (![...hosts.values()].some(host => host.dirty)) return tree;
  }
}
const leave = () => { for (const host of hosts.values()) host.unmount(); hosts = new Map(); };
const elements = (node: ReactNode): Element[] => Array.isArray(node) ? node.flatMap(elements) : isValidElement(node) ? [node as Element, ...elements((node as Element).props.children)] : [];
const textOf = (node: ReactNode): string => Array.isArray(node) ? node.map(textOf).join('') : isValidElement(node) ? textOf((node as Element).props.children)
  : typeof node === 'string' || typeof node === 'number' ? String(node) : '';
const shown = () => renderToStaticMarkup(draw());
const button = (label: string) => elements(draw()).find(el => el.type === 'button' && textOf(el) === label);
/** Draws and lets every pending answer arrive (the list, then the UniSat check it starts, then the balance of the address shown). */
const settle = async () => { for (let round = 0; round < 4; round++) { draw(); for (let i = 0; i < 20; i++) await Promise.resolve(); } };
const click = async (label: string) => { const target = button(label); expect(target, label).toBeDefined(); target!.props.onClick!(); await settle(); };
const open = () => click(f.language === 'PT' ? 'Abrir carteira Bitcoin' : 'Open Bitcoin wallet');
const count = (text: string, part: string) => text.split(part).length - 1;

let person = 0;
/** One signed-in Privy user of its own per test: what a page asked for is remembered per person until the page is loaded again. */
const privyOf = (patch: Partial<FloFiPrivy> = {}) => ({ ready: true, authenticated: true, userId: `did:privy:${++person}`, getAccessToken: async () => 'token',
  createBitcoinWallet: vi.fn(async () => { f.wallets = { ...f.wallets, embedded: [A] }; }), exportBitcoinWallet: vi.fn(async () => undefined), ...patch }) as unknown as FloFiPrivy;
type UniSatDouble = { address: string; chain: string; emit(event: string): void };
function uniSatOn(address: string, chain = 'BITCOIN_MAINNET'): UniSatDouble {
  const listeners = new Map<string, () => void>();
  const wallet = { address, chain, getAccounts: async () => [wallet.address], getChain: async () => ({ enum: wallet.chain }),
    on: (event: string, listener: () => void) => { listeners.set(event, listener); }, removeListener: (event: string) => { listeners.delete(event); },
    emit: (event: string) => listeners.get(event)?.() };
  vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined, unisat: wallet });
  return wallet;
}
beforeEach(() => {
  f.language = 'EN'; f.privy = privyOf(); f.wallets = { embedded: [], external: null, externalLinked: false };
  vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined });
});
afterEach(() => { leave(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('who may send or bridge from the address shown', () => {
  it.each<[string, string[], string | null, [string, string?] | null, boolean]>([
    ['a UniSat address, with UniSat on it', [], A, [A], true],
    ['the embedded address alone', [A], null, null, false],
    ['the embedded address shown while UniSat holds another', [A], B, [B], false],
    ['the embedded address whose key UniSat holds, with UniSat on it', [A], A, [A], true],
    ['the same address after UniSat switched to another account', [A], A, [B], false],
    ['the same address with UniSat on another network', [A], A, [A, 'BITCOIN_TESTNET'], false],
  ])('%s', async (_situation, embedded, external, uniSat, spends) => {
    f.wallets = { embedded, external, externalLinked: external !== null };
    if (uniSat) uniSatOn(...uniSat);
    await open();
    const html = shown(), receive = html.slice(html.indexOf('>Receive Bitcoin<'));
    expect(receive).toContain(`>${A}</code>`);
    expect(html.includes(`[Send from ${A}]`)).toBe(spends);
    expect(html.includes(`[Bridge from ${A}]`)).toBe(spends);
    // Told once, before the address, exactly when it can do neither; the sentence below the address that this replaced is gone.
    expect(count(receive, NOTICE)).toBe(spends ? 0 : 1);
    expect(count(receive.slice(0, receive.indexOf(A)), NOTICE)).toBe(spends ? 0 : 1);
    expect(html).not.toContain('Sending from the FloFi embedded Bitcoin wallet is not available yet');
    // Receiving and exporting never depend on UniSat.
    expect(Boolean(button('Export wallet'))).toBe(embedded.length > 0);
  });

  it('follows UniSat: another account selected there takes Send and Bridge away and brings the notice back', async () => {
    f.wallets = { embedded: [A], external: A, externalLinked: true };
    const uniSat = uniSatOn(A);
    await open();
    expect(shown()).toContain(`[Send from ${A}]`);
    uniSat.address = B; uniSat.emit('accountsChanged'); await settle();
    const html = shown();
    expect(html).not.toContain('[Send from'); expect(html).not.toContain('[Bridge from'); expect(html).toContain(NOTICE);
  });
});

describe('the person knows FloFi cannot spend from the wallet before it exists and before its address', () => {
  it('says it next to Create, ties it to the button, then says it once before the address of the new wallet', async () => {
    await open();
    let html = shown();
    expect(count(html, NOTICE)).toBe(1);
    expect(html.indexOf(NOTICE)).toBeLessThan(html.indexOf('>Create Bitcoin wallet<'));
    const notice = elements(draw()).find(el => el.type === 'p' && textOf(el) === NOTICE)!;
    expect(notice.props.id).toMatch(/^id-/);
    expect(button('Create Bitcoin wallet')!.props['aria-describedby']).toBe(notice.props.id);
    await click('Create Bitcoin wallet');
    html = shown();
    expect((f.privy as FloFiPrivy).createBitcoinWallet).toHaveBeenCalledTimes(1);
    expect(html).not.toContain('Create Bitcoin wallet');
    expect(count(html, NOTICE)).toBe(1);
    expect(html.indexOf(NOTICE)).toBeLessThan(html.indexOf(`>${A}</code>`));
  });

  it('says it for the wallet Create would make, never for the UniSat address below it', async () => {
    f.wallets = { embedded: [], external: B, externalLinked: true };
    uniSatOn(B);
    await open();
    const html = shown();
    expect(count(html, NOTICE)).toBe(1);
    expect(html.indexOf(NOTICE)).toBeLessThan(html.indexOf('>Create Bitcoin wallet<'));
    expect(html).toContain(`[Send from ${B}]`);
  });

  it('says nothing where Create is not offered, and reads in Portuguese on a Portuguese page', async () => {
    f.privy = null;
    await open();
    expect(shown()).not.toContain(NOTICE); expect(button('Create Bitcoin wallet')).toBeUndefined();
    leave();
    f.privy = privyOf(); f.language = 'PT';
    await open();
    expect(shown().indexOf(AVISO)).toBeGreaterThan(-1); expect(shown().indexOf(AVISO)).toBeLessThan(shown().indexOf('>Criar carteira Bitcoin<'));
    await click('Criar carteira Bitcoin');
    expect(count(shown(), AVISO)).toBe(1); expect(shown().indexOf(AVISO)).toBeLessThan(shown().indexOf(`>${A}</code>`));
  });
});

describe('creating the wallet', () => {
  it('stops waiting after 60 seconds, frees the buttons and never asks for a second wallet on this page', async () => {
    vi.useFakeTimers();
    const answer = deferred<void>(), create = vi.fn(() => answer.promise);
    f.privy = privyOf({ createBitcoinWallet: create });
    await open();
    await click('Create Bitcoin wallet');
    await vi.advanceTimersByTimeAsync(59_999);
    expect(shown()).toContain(WAITING);
    for (const label of ['Create Bitcoin wallet', 'Connect UniSat', 'Refresh']) expect(button(label)!.props.disabled, label).toBe(true);
    await vi.advanceTimersByTimeAsync(1); await settle();
    expect(shown()).toContain(REQUESTED); expect(shown()).not.toContain(WAITING);
    for (const label of ['Connect UniSat', 'Refresh']) expect(button(label)!.props.disabled, label).toBe(false);
    expect(button('Create Bitcoin wallet')).toBeUndefined();
    // Not listed yet: the same answer, still without Create, also after another page of the app and back.
    await click('Refresh');
    expect(shown()).toContain(REQUESTED); expect(button('Create Bitcoin wallet')).toBeUndefined();
    leave(); await open();
    expect(shown()).toContain(REQUESTED); expect(button('Create Bitcoin wallet')).toBeUndefined();
    // Privy answers late: the one wallet is listed on Refresh.
    answer.resolve(); f.wallets = { ...f.wallets, embedded: [A] };
    await click('Refresh');
    expect(shown()).toContain(`>${A}</code>`); expect(shown()).not.toContain(REQUESTED);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('keeps Create away while the first request is unanswered, even from a panel opened again; another person keeps their own', async () => {
    vi.useFakeTimers();
    const create = vi.fn(() => new Promise<void>(() => undefined));
    f.privy = privyOf({ createBitcoinWallet: create });
    await open(); await click('Create Bitcoin wallet');
    leave(); await open();
    expect(button('Create Bitcoin wallet')).toBeUndefined(); expect(shown()).toContain(REQUESTED);
    leave(); f.privy = privyOf(); await open();
    expect(button('Create Bitcoin wallet')).toBeDefined(); expect(shown()).not.toContain(REQUESTED);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('a refusal that comes after the wait changes nothing', async () => {
    vi.useFakeTimers();
    const answer = deferred<void>();
    f.privy = privyOf({ createBitcoinWallet: () => answer.promise });
    await open(); await click('Create Bitcoin wallet');
    await vi.advanceTimersByTimeAsync(60_000); await settle();
    answer.reject(new Error('PRIVY_UNAVAILABLE')); await settle();
    expect(shown()).toContain(REQUESTED); expect(button('Create Bitcoin wallet')).toBeUndefined();
  });
});

describe('closing Privy’s window', () => {
  // The words the installed Privy SDK rejects with when its wallet window is closed, through FloFi's own mapping.
  const closed = async () => { throw new Error(privyErrorCode(new Error('User exited before wallet could be connected'))); };
  const CLOSED = 'You closed the window before it finished. Nothing changed.', GENERIC = 'The Bitcoin wallet request could not finish. Try again.';

  it('during creation says so and offers Create again', async () => {
    f.privy = privyOf({ createBitcoinWallet: vi.fn(closed) });
    await open(); await click('Create Bitcoin wallet');
    expect(shown()).toContain(CLOSED); expect(shown()).not.toContain(GENERIC); expect(shown()).not.toContain(REQUESTED);
    await click('Create Bitcoin wallet');
    expect((f.privy as FloFiPrivy).createBitcoinWallet).toHaveBeenCalledTimes(2);
    // A refusal in time leaves nothing pending: the wallet may be asked for again, also from a panel opened later.
    leave(); await open();
    expect(button('Create Bitcoin wallet')).toBeDefined(); expect(shown()).not.toContain(REQUESTED);
  });

  it('during export says so, in both languages, and keeps the address', async () => {
    for (const [language, label, sentence] of [['EN', 'Export wallet', CLOSED], ['PT', 'Exportar carteira', 'Você fechou a janela antes de terminar. Nada mudou.']] as const) {
      f.language = language; f.wallets = { ...f.wallets, embedded: [A] }; f.privy = privyOf({ exportBitcoinWallet: vi.fn(closed) });
      await open(); await click(label);
      expect((f.privy as FloFiPrivy).exportBitcoinWallet).toHaveBeenCalledWith(A);
      expect(shown()).toContain(sentence); expect(shown()).toContain(`>${A}</code>`);
      leave();
    }
  });
});

it('Portfolio keeps Bitcoin activity and signed operations without wallet management', async () => {
  f.wallets = { embedded: [A], external: A, externalLinked: true };
  uniSatOn(A);
  const details = draw(true);
  expect(details.type).toBe('details');
  (details.props as { onToggle(event: { currentTarget: { open: boolean } }): void }).onToggle({ currentTarget: { open: true } });
  for (let round = 0; round < 4; round++) { draw(true); for (let i = 0; i < 20; i++) await Promise.resolve(); }
  const html = renderToStaticMarkup(draw(true));
  for (const label of ['Bitcoin balance and history', '[Send from', '[Bridge from', 'Receive Bitcoin']) expect(html).toContain(label);
  expect(html).not.toMatch(/Open Bitcoin wallet|Create Bitcoin wallet|Disconnect |Export wallet/);
});
