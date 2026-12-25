// SPDX-License-Identifier: AGPL-3.0-only
// The approved Login design is the presentation of /login: a presentation of the existing sign-in screen. It never offers a method the deployment cannot run, never simulates
// one, and names no wallet provider FloFi cannot open from this page.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AccountState } from '../app/account-action';
import { FloFiPrivyContext, type FloFiPrivy } from '../accounts/privy-client';
import { LocaleProvider } from '../i18n/locale';
import { LoginView, SignInV2 } from './login';
import { AppV2Locale } from './locale';
import type { SignInView } from '../components/account/sign-in';

vi.mock('../app/account-action', () => ({ privySignIn: vi.fn() }));

const none = { accounts: false, google: false, apple: false, email: false, wallet: false, managedWallets: false, legacyWallets: false };
const state = (availability: Partial<typeof none>): AccountState => ({ availability: { ...none, ...availability }, account: null, privy: null });
const privy = { ready: true, authenticated: false, userId: null, embedded: [], onLogin: () => () => undefined, onLoginError: () => () => undefined } as unknown as FloFiPrivy;
const render = (value: AccountState, configured = true, mode: 'reauth' | 'move' | null = null) => renderToStaticMarkup(<FloFiPrivyContext.Provider value={configured ? privy : null}>
  <SignInV2 state={value} initialError={null} returnTo="/app" mode={mode}/></FloFiPrivyContext.Provider>);
const button = (html: string, label: string) => { const at = html.indexOf(label), start = html.lastIndexOf('<button', at); return html.slice(start, html.indexOf('>', start)); };

describe('APPV2 sign-in', () => {
  it('without accounts on this deployment, both rows are disabled, say so, and the way back to V2 stays open', () => {
    const html = render(state({}), false);
    expect(button(html, 'Create a wallet with email or Google')).toContain('disabled=""');
    expect(button(html, 'Browser wallet')).toContain('disabled=""');
    expect(html.match(/Not available yet/g)).toHaveLength(2);
    expect(html).toContain('Accounts aren&#x27;t available on this deployment yet.');
    expect(html).toMatch(/href="\/app">Continue to FloFi<\/a>/);
  });
  it('with accounts but without the wallet provider, sign-in says it is not configured and nothing can be started', () => {
    const html = render(state({ accounts: true }), false);
    expect(html).toContain('Sign-in isn&#x27;t configured on this deployment yet.');
    expect(button(html, 'Create a wallet with email or Google')).toContain('disabled=""');
    expect(button(html, 'Browser wallet')).toContain('disabled=""');
  });
  it('offers the managed methods behind one row and the wallet sign-in in one row, and no provider FloFi cannot open here', () => {
    const html = render(state({ accounts: true, google: true, email: true, wallet: true, managedWallets: true }));
    expect(html).toContain('The wallet is yours. Ready in seconds.');
    expect(html).toContain('or use your wallet');
    expect(html).toContain('Browser wallet');
    for (const absent of ['WalletConnect', 'Phantom', 'QR code']) expect(html).not.toContain(absent);
    expect(html).toMatch(/href="\/terms">Terms<\/a>/); expect(html).toMatch(/href="\/privacy">Privacy<\/a>/);
  });
  it('MASTER-003 P09: the wallet sign-in is offered once, by the row that names examples and says there are more; the second row that opened the same chooser is gone, in either language', () => {
    const offered = state({ accounts: true, google: true, apple: true, email: true, wallet: true, managedWallets: true });
    for (const [language, row, gone] of [['EN', 'Browser wallet', 'Other wallets'], ['PT', 'Carteira do navegador', 'Outras carteiras']] as const) {
      const html = renderToStaticMarkup(<LocaleProvider initialLanguage={language}><FloFiPrivyContext.Provider value={privy}><SignInV2 state={offered} initialError={null} returnTo="/app" mode={null}/></FloFiPrivyContext.Provider></LocaleProvider>);
      const rows = html.slice(html.indexOf(language === 'EN' ? 'or use your wallet' : 'ou use a sua carteira')).match(/<button[^>]*>.*?<\/button>/g)!;
      expect(rows).toHaveLength(1); expect(rows[0]).toContain(row); expect(rows[0]).toContain('MetaMask, Rabby…');
      expect(html).not.toContain(gone);
      // The managed entry beside it is untouched.
      expect(button(html, language === 'EN' ? 'Create a wallet with email or Google' : 'Criar carteira com email ou Google')).toContain('aria-expanded="false"');
    }
  });
  it('keeps the step-up and move modes of the existing screen', () => {
    expect(render(state({ accounts: true, google: true }), true, 'reauth')).toContain('data-sign-in-mode="reauth"');
    expect(render(state({ accounts: true, google: true }), true, 'move')).toContain('Sign in to the account that keeps everything');
  });
  // BUILD-FLOFI-PRODUCT-FIX-010 (P02, P03): the page that asks for the account that keeps everything.
  const joining = (kinds: readonly string[] | null, language: 'EN' | 'PT' = 'PT', error: string | null = null) => renderToStaticMarkup(<LocaleProvider initialLanguage={language}><AppV2Locale><LoginView view={{
    availability: { ...none, accounts: true, google: true, email: true, wallet: true, managedWallets: true }, configured: true, prepared: true, busy: null, error, notice: '', mode: 'move', existing: null, returnTo: '/app',
    emailOpen: false, email: '', code: '', sent: null, accountKinds: kinds, unavailable: () => false } as unknown as SignInView}/></AppV2Locale></LocaleProvider>);
  it('joining accounts names how the other account signs in, offers that alone first, and never speaks of creating a wallet', () => {
    const html = joining(['google']);
    expect(html).toContain('Essa conta usa Google para entrar.'); expect(html).toMatch(/>Google<\/button>/);
    expect(html).not.toContain('Criar carteira com email ou Google'); expect(html).not.toContain('A carteira é sua');
    for (const other of ['Carteira do navegador', '>E-mail<']) expect(html).not.toContain(other);
    expect(html).toContain('Usar outro método de login');
    // An account that signs in with a wallet: that row, and no other.
    const wallet = joining(['eip155']); expect(wallet).toContain('Carteira do navegador'); expect(wallet).not.toMatch(/>Google<\/button>/);
    // Unknown methods: every one, still named as a sign-in.
    const unknown = joining(null, 'EN'); expect(unknown).toContain('Sign in with email or Google'); expect(unknown).toContain('Browser wallet'); expect(unknown).toContain('Use the sign-in for the account you want to keep.');
  });
  it('joining accounts says how long there is and always offers the way out, also after a sign-in that opens no account', () => {
    for (const html of [joining(['google']), joining(null, 'PT', 'ACCOUNT_MOVE_TARGET_UNKNOWN')]) {
      expect(html).toContain('Você tem 15 minutos para concluir.'); expect(html).toMatch(/<button[^>]*>Cancelar e entrar normalmente<\/button>/);
    }
    expect(joining(null, 'PT', 'ACCOUNT_MOVE_TARGET_UNKNOWN')).toContain('cancele a junção');
  });
  it('names the language control by the language shown, its PT · EN marks unchanged (FRONTEND-UX-14)', () => {
    for (const language of ['EN', 'PT'] as const) {
      const html = renderToStaticMarkup(<LocaleProvider initialLanguage={language}><FloFiPrivyContext.Provider value={privy}>
        <SignInV2 state={state({ accounts: true, google: true })} initialError={null} returnTo="/app" mode={null}/></FloFiPrivyContext.Provider></LocaleProvider>);
      const control = /<button[^>]*>(<span[^>]*lang="pt-BR">PT<\/span><span aria-hidden="true"> · <\/span><span[^>]*lang="en">EN<\/span>)<\/button>/.exec(html);
      expect(control?.[0]).toContain(language === 'EN' ? 'aria-label="Language: English"' : 'aria-label="Idioma: Português"');
      expect(control?.[1]).toBe(language === 'EN' ? '<span lang="pt-BR">PT</span><span aria-hidden="true"> · </span><span data-on="true" lang="en">EN</span>'
        : '<span data-on="true" lang="pt-BR">PT</span><span aria-hidden="true"> · </span><span lang="en">EN</span>');
    }
  });
});

// V2-UX-POLISH-001: the first row's title ("Create a wallet with email or Google", 280px at 16px) wrapped in the 420px card. It takes the V2 row-name
// size and the row a 10px gap (a 270px column); the card keeps its width and a narrow card still wraps it.
describe('V2-UX-POLISH-001 sign-in title', () => {
  const css = readFileSync(new URL('./login.module.css', import.meta.url), 'utf8');
  it('fits the title on one line without changing the card', () => {
    expect(css).toContain('.rowTitle { font: 600 15px/1.3 var(--v2-font-sans); }');
    expect(css).toContain('.managed { min-height: 64px; gap: 10px; background: var(--v2-blue-soft); }');
    expect(css).toContain('width: 100%; max-width: 420px; padding: 22px 20px 20px;');
    expect(css).not.toMatch(/rowTitle[^}]*(nowrap|ellipsis)/);
  });
});
