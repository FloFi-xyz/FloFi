// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AUTH-WALLETS-001: the "Continue in FloFi Wallet" prompt appears only while a request waits for the person's click, is a
// labelled dialog with Continue and Cancel, and the Authorize hint speaks only for FloFi Wallet addresses.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const nav = vi.hoisted(() => ({ pathname: null as string | null }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));
const ADDRESS = '0x' + '1'.repeat(40);
async function load() {
  vi.resetModules();
  const channel = await import('../wallet/flofi-wallet-channel'), component = await import('./flofi-wallet-continue');
  channel.configureFloFiWallet({ walletOrigin: 'https://wallet.flofi.test', handoff: async () => ({ ok: false, code: 'FLOFI_WALLET_UNAVAILABLE' }) });
  return { channel, ...component };
}
afterEach(() => vi.resetModules());

describe('Continue in FloFi Wallet', () => {
  it('renders nothing while no request waits', async () => {
    const { FloFiWalletContinue } = await load();
    expect(renderToStaticMarkup(createElement(FloFiWalletContinue))).toBe('');
  });
  it('renders a labelled dialog with the purpose, Continue and Cancel while a request waits', async () => {
    const { channel, FloFiWalletContinue } = await load();
    const pending = channel.requestThroughFloFiWallet({ op: 'evm_sign_message', address: ADDRESS, message: 'hello' }).catch((error: Error) => error.message);
    const html = renderToStaticMarkup(createElement(FloFiWalletContinue));
    expect(html).toMatch(/^<dialog class="wallet-selector flofi-wallet-continue" aria-labelledby="[^"]+" aria-describedby="[^"]+">/);
    expect(html).toContain('FloFi Wallet needs to open to sign FloFi&#x27;s sign-in message.');
    expect(html).toContain('Nothing is signed until you confirm there.');
    expect(html.match(/<button type="button"/g)).toHaveLength(2);
    expect(html).toContain('>Continue in FloFi Wallet</button>');
    expect(html).toContain('>Cancel</button>');
    channel.cancelFloFiWalletRequest();
    expect(await pending).toBe('FLOFI_WALLET_REJECTED');
  });
});

describe('FloFi Wallet hint next to Authorize', () => {
  it('speaks only for FloFi wallet addresses, says Authorize opens it (Privy’s confirmation), and shows a recorded issue', async () => {
    const { channel, FloFiWalletLockHint } = await load();
    expect(renderToStaticMarkup(createElement(FloFiWalletLockHint, { account: ADDRESS }))).toBe('');
    channel.markFloFiAccount(ADDRESS, true);
    expect(renderToStaticMarkup(createElement(FloFiWalletLockHint, { account: ADDRESS }))).toContain('Authorize opens your FloFi wallet, where you confirm the exact transaction.');
    const locked = renderToStaticMarkup(createElement(FloFiWalletLockHint, { account: ADDRESS, issue: 'FLOFI_WALLET_LOCKED' }));
    expect(locked).toContain('role="status"');
    expect(locked).toContain('Unlock FloFi Wallet first, then authorize again.');
  });
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): a stopped Authorize whose only way forward is signing in again carries that way.
  it('offers "Sign in again" when Authorize stopped because Privy\'s session ended, and only then', async () => {
    const { channel, FloFiWalletLockHint } = await load();
    const { FloFiPrivyContext } = await import('../accounts/privy-context'), { LocaleProvider } = await import('../i18n/locale');
    channel.markFloFiAccount(ADDRESS, true);
    const hint = (privy: { ready: boolean; authenticated: boolean } | null, issue: string | null = 'FLOFI_WALLET_SIGN_IN_REQUIRED', path = '/app', language: 'EN' | 'PT' = 'EN') => { nav.pathname = path;
      return renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: language, children: createElement(FloFiPrivyContext.Provider, { value: privy as never, children: createElement(FloFiWalletLockHint, { account: ADDRESS, issue }) }) })); };
    const ended = { ready: true, authenticated: false }, link = '<a class="secondary" href="/login?reauth=1&amp;returnTo=';
    expect(hint(ended)).toBe(`<p role="status" data-flofi-wallet-hint="issue">Sign in to FloFi again in this browser to use your FloFi wallet. Nothing was signed. ${link}%2Fapp">Sign in again</a></p>`);
    expect(hint(ended, undefined, '/approve', 'PT')).toBe(`<p role="status" data-flofi-wallet-hint="issue">Entre no FloFi de novo neste navegador para usar sua carteira FloFi. Nada foi assinado. ${link}%2Fapprove">Entrar novamente</a></p>`);
    // Privy only loading, signed in, absent, another reason or no stopped Authorize: today's hint, with no way out it does not need.
    for (const [privy, issue] of [[{ ready: false, authenticated: false }, 'FLOFI_WALLET_SIGN_IN_REQUIRED'], [{ ready: true, authenticated: true }, 'FLOFI_WALLET_SIGN_IN_REQUIRED'], [null, 'FLOFI_WALLET_SIGN_IN_REQUIRED'],
      [ended, 'FLOFI_WALLET_NOT_READY'], [ended, null]] as const) {
      expect(hint(privy, issue)).toContain('<p class="canvas-sequence-note" role="status"');
      expect(hint(privy, issue)).not.toContain('<a');
    }
    // Never for a wallet that is not FloFi's.
    channel.markFloFiAccount(ADDRESS, false);
    expect(hint(ended)).toBe('');
  });
});

describe('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P09): the sign-in page, coming back', () => {
  it('names a page this browser is on, and the server alone decides whether sign-in returns to it', async () => {
    const { signInHref } = await load(), { safeReturnPath } = await import('../accounts/account-session');
    expect(signInHref('/approve')).toBe('/login?returnTo=%2Fapprove');
    expect(signInHref('/connections', true)).toBe('/login?reauth=1&returnTo=%2Fconnections');
    const back = (path: string | null) => safeReturnPath(new URL(signInHref(path), 'https://flofi.test').searchParams.get('returnTo'));
    for (const path of ['/app', '/app/dashboard/runs/base-swap-1', '/app/dashboard/runs/a%3Ab', '/approve', '/connections']) expect(back(path)).toBe(path);
    for (const path of [null, '/mcp/approve', '/__engineering', '//evil.example', '/docs']) expect(back(path)).toBe('/app');
  });
});
