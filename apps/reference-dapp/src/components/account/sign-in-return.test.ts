// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-010 (P01, P02, P03): the sign-in page itself, over a Privy double and a document double. Leaving for Google and coming back to the bare `/login`, joining
 * accounts, and leaving that mode. The server action is a double: what it decides is proven by its own suites.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { hookMocks, HookHarness } from '../../test-utils/hook-harness';
import type { AccountState } from '../../app/account-action';
import type { SignInView } from './sign-in';

vi.mock('react', async original => {
  const { hookMocks: hooks } = await import('../../test-utils/hook-harness');
  return { ...await original<typeof import('react')>(), ...hooks, useId: () => 'id', useEffectEvent: <T extends (...args: never[]) => unknown>(run: T) => { const latest = hooks.useRef(run); latest.current = run; return ((...args: never[]) => latest.current(...args)) as T; } };
});
const f = vi.hoisted(() => ({ privy: null as unknown as Record<string, unknown>, signIn: vi.fn(), move: vi.fn(), cancel: vi.fn(), start: vi.fn(), methods: vi.fn() }));
vi.mock('../../i18n/locale', () => ({ useLocale: () => ({ t: (value: string) => value, language: 'EN' }) }));
vi.mock('../../accounts/privy-client', () => ({ useFloFiPrivy: () => f.privy }));
vi.mock('../../app/account-action', () => ({ privySignIn: f.signIn, privyMoveToExisting: f.move, cancelAccountMove: f.cancel, startAccountMove: f.start, signInMethodsState: f.methods, completeAccountMove: vi.fn(), linkReadiness: vi.fn(), syncSignInMethods: vi.fn() }));
vi.mock('../../wallet/sign-in-wallet', () => ({ rememberSignIn: vi.fn() }));
vi.mock('../../state/saved-recipients-store', () => ({ invalidateSavedRecipients: vi.fn() }));
vi.mock('./account-shell', () => ({ AccountShell: () => null, accountStyles: {} }));
const { SignInScreen } = await import('./sign-in'), { SignInMethodsScreen } = await import('./sign-in-methods');
void hookMocks;

const ORIGIN = 'https://flofi.example', ANSWER = 'privy_oauth_code=c0de&privy_oauth_state=st4te';
let address: URL, visits: string[], held: Map<string, string>, view: SignInView, harness: HookHarness, login: ((event: { wasAlreadyAuthenticated: boolean }) => void) | null;
const signedOut: AccountState = { availability: { accounts: true, google: true, apple: false, email: true, wallet: true, managedWallets: true, legacyWallets: false }, account: null, privy: null };
type Props = Parameters<typeof SignInScreen>[0];
let props: Partial<Props>;
/** A fresh document at `path`, as the server renders it (`shown`); this tab's storage stays. */
function open(path: string, shown: Partial<Props> = {}) {
  address = new URL(path, ORIGIN); harness = new HookHarness(); login = null;
  props = { state: signedOut, initialError: null, returnTo: '/app', mode: null, returningFromOAuth: address.search.includes('privy_oauth_'), ...shown };
  const location = { get href() { return address.href; }, get search() { return address.search; }, get origin() { return ORIGIN; }, assign: (to: string) => { visits.push(to); }, replace: (to: string | URL) => { visits.push(String(to).replace(ORIGIN, '')); } };
  const sessionStorage = { getItem: (key: string) => held.get(key) ?? null, setItem: (key: string, value: string) => { held.set(key, value); }, removeItem: (key: string) => { held.delete(key); } };
  const history = { state: null, replaceState: (_state: unknown, _title: string, to: string) => { address = new URL(to, ORIGIN); } };
  vi.stubGlobal('window', { location, sessionStorage, history, close: vi.fn() }); vi.stubGlobal('location', location); vi.stubGlobal('sessionStorage', sessionStorage);
  f.privy = { ready: true, authenticated: false, getAccessToken: async () => 'token', logout: vi.fn(async () => { f.privy.authenticated = false; }), loginWithOAuth: vi.fn(async () => undefined), onLoginError: () => () => undefined,
    onLogin: (listener: typeof login) => { login = listener; return () => undefined; } };
  return draw();
}
const draw = () => { harness.render(() => SignInScreen({ ...props, render: shown => { view = shown; return null; } } as Props)); return view; };
const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); return draw(); };
beforeEach(() => { visits = []; held = new Map(); f.signIn.mockReset(); f.move.mockReset(); f.cancel.mockReset(); f.cancel.mockResolvedValue({ ok: true, value: null }); f.signIn.mockResolvedValue({ ok: true, value: { next: '/app', method: 'google' } }); });

describe('Google from a sign-in page that has a query (P01)', () => {
  it.each([['/login?move=1', { mode: 'move' }], ['/login?returnTo=%2Fapp%2Fcredentials', { returnTo: '/app/credentials' }], ['/login?reauth=1&returnTo=%2Faccount%2Fsign-in-methods', { mode: 'reauth', returnTo: '/account/sign-in-methods' }]] as const)(
    '%s: comes back to /login and finishes exactly the sign-in it left', async (path, shown) => {
      open(path, shown); view.google(); await settle(); expect(f.privy.loginWithOAuth).toHaveBeenCalledWith('google');
      // Google returns to the bare address: the server knows nothing of the mode, the tab does.
      open(`/login?${ANSWER}`); expect(address.href).toBe(`${ORIGIN}${path}&${ANSWER}`); expect(draw()).toMatchObject({ busy: 'finish', mode: 'mode' in shown ? shown.mode : null });
      login!({ wasAlreadyAuthenticated: false }); await settle();
      expect(f.signIn).toHaveBeenCalledExactlyOnceWith('token', 'returnTo' in shown ? shown.returnTo : '/app', { allowNew: false, ...'mode' in shown ? { mode: shown.mode } : {} });
      expect(address.href).toBe(`${ORIGIN}${path}`); expect(visits).toEqual(['/app']);
    });
  it('a link of Sign-in methods that returns here goes on there, and never signs anyone in', async () => {
    held.set('flofi.privy-link', JSON.stringify({ did: 'did:privy:one' })); open(`/login?${ANSWER}`);
    expect(visits).toEqual([`/account/sign-in-methods?${ANSWER}`]); expect(view.busy).toBe('finish');
    login?.({ wasAlreadyAuthenticated: true }); login?.({ wasAlreadyAuthenticated: false }); await settle();
    expect(f.signIn).not.toHaveBeenCalled(); expect(f.privy.logout).not.toHaveBeenCalled(); expect(view.error).toBeNull();
  });
  it('a sign-in started here ends a link left unfinished, so its return is never taken for that link', async () => {
    held.set('flofi.privy-link', JSON.stringify({ did: 'did:privy:one' })); open('/login'); view.google(); await settle(); expect(held.has('flofi.privy-link')).toBe(false);
  });
  it('a return that comes back too late to say what it was for ends with its reason, and signs nobody in', async () => {
    open('/login?move=1', { mode: 'move' }); view.google(); await settle(); held.set('flofi.sign-in-return', held.get('flofi.sign-in-return')!.replace(/"at":\d+/, '"at":1'));
    open(`/login?${ANSWER}`); expect(draw()).toMatchObject({ error: 'PRIVY_SIGN_IN_INTERRUPTED', busy: null }); login!({ wasAlreadyAuthenticated: false }); await settle();
    expect(f.signIn).not.toHaveBeenCalled(); expect(address.href).toBe(`${ORIGIN}/login`);
  });
  it('with an account already open and nothing kept, an old return address goes on to the app', () => {
    open(`/login?${ANSWER}`, { state: { ...signedOut, account: { accountId: 'a' } as unknown as AccountState['account'] } }); expect(visits).toEqual(['/app']); expect(f.privy.logout).not.toHaveBeenCalled();
  });
});

describe('joining accounts (P02, P03)', () => {
  const found = async () => { f.signIn.mockResolvedValue({ ok: false, code: 'ACCOUNT_EXISTS_FOR_EMAIL', kinds: ['google', 'admin'] }); f.move.mockResolvedValue({ ok: true, value: { next: '/login?move=1' } });
    open('/login?returnTo=%2Fapp'); view.google(); await settle(); login!({ wasAlreadyAuthenticated: false }); await settle(); view.addToExisting(); await settle(); };
  it('the page that asks for the other account knows how that account signs in: its kinds of method, never an address', async () => {
    await found(); expect(visits).toEqual(['/login?move=1']);
    expect(open('/login?move=1', { mode: 'move' }).accountKinds).toEqual(['google']); expect([...held.values()].join()).not.toContain('@');
    // The page of an ordinary sign-in says nothing of it.
    expect(open('/login').accountKinds).toBeNull();
  });
  it('can be left: the move ends in this browser, any provider session too, and an ordinary sign-in opens', async () => {
    await found(); visits = []; open('/login?move=1', { mode: 'move' }); f.privy.authenticated = true; draw().leaveMove(); await settle();
    expect(f.cancel).toHaveBeenCalledTimes(1); expect(f.privy.logout).toHaveBeenCalled(); expect(visits).toEqual(['/login?returnTo=%2Fapp']);
    expect(open('/login?move=1', { mode: 'move' }).accountKinds).toBeNull();
  });
});

describe('what an earlier join knew of its account (P02)', () => {
  type Node = ReactElement<{ readonly children?: ReactNode; readonly onClick?: () => void; readonly 'data-start-move'?: string }>;
  const nodes = (node: ReactNode): Node[] => Array.isArray(node) ? node.flatMap(nodes) : isValidElement(node) ? [node as Node, ...nodes((node as Node).props.children)] : [];
  const page = async (move: unknown, wanted: (node: Node) => boolean) => {
    open('/account/sign-in-methods'); held.set('flofi.move-target', JSON.stringify({ kinds: ['google'], at: Date.now() }));
    f.methods.mockResolvedValue({}); f.start.mockResolvedValue({ ok: true, value: { next: '/login?move=1' } });
    const initial = { signedIn: true, methods: [{ kind: 'google', hint: 'a…@flofi.test' }], fresh: true, privy: true, retirement: [], move, emailLink: true } as never;
    nodes(new HookHarness().render(() => SignInMethodsScreen({ initial })) as ReactNode).find(wanted)!.props.onClick!(); for (let i = 0; i < 8; i++) await Promise.resolve();
  };
  it('is forgotten when that join is cancelled in Sign-in methods, and when another one starts there: the next one is of another account', async () => {
    await page({ methods: [], mine: true }, node => node.type === 'button' && node.props.children === 'Cancel'); expect(f.cancel).toHaveBeenCalledOnce(); expect(held.has('flofi.move-target')).toBe(false);
    await page(null, node => node.props['data-start-move'] === 'true'); expect(f.start).toHaveBeenCalledOnce(); expect(held.has('flofi.move-target')).toBe(false);
  });
});
