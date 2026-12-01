// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-SECURITY-HARDENING-001: with bot protection on in the Privy dashboard, Privy requires its `<Captcha />` beside a custom sign-in form
 * (email codes, OAuth). FloFi mounts it only inside the real Privy provider, on login and sign-in methods (where the policy admits the provider's
 * loader) and only when the deployment declares the protection; the MOCKED loopback emulator and every other configuration render nothing, so
 * production without `FLOFI_PRIVY_BOT_PROTECTION` is unchanged. Privy's SDK is a stand-in; its config is read from the server like production.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const page = vi.hoisted(() => ({ path: '/login', modal: false }));
const unused = () => { throw new Error('not used by this test'); };
vi.mock('@privy-io/react-auth', () => ({
  Captcha: () => createElement('div', { 'data-privy-captcha': 'mounted' }),
  PrivyProvider: ({ children }: { children: unknown }) => children,
  usePrivy: () => ({ ready: true, authenticated: false, getAccessToken: async () => null, user: null, isModalOpen: page.modal }),
  useWallets: () => ({ wallets: [], ready: true }),
  useLogin: () => ({ login: unused }), useLoginWithOAuth: () => ({ initOAuth: unused }), useLoginWithEmail: () => ({ sendCode: unused, loginWithCode: unused }),
  useLinkEmail: () => ({ sendCode: unused, linkWithCode: unused }), useLinkWithOAuth: () => ({ initOAuth: unused, state: { status: 'initial' } }),
  useLogout: () => ({ logout: unused }), useCreateWallet: () => ({ createWallet: unused }), useImportWallet: () => ({ importWallet: unused }),
  useExportWallet: () => ({ exportWallet: unused }), useSignTransaction: () => ({ signTransaction: unused }), useSignMessage: () => ({ signMessage: unused }),
  useSignTypedData: () => ({ signTypedData: unused }), useSign7702Authorization: () => ({ signAuthorization: unused }),
}));
vi.mock('@privy-io/react-auth/solana', () => ({
  defaultSolanaRpcsPlugin: () => ({}), toSolanaWalletConnectors: () => ({}),
  useCreateWallet: () => ({ createWallet: unused }), useImportWallet: () => ({ importWallet: unused }), useExportWallet: () => ({ exportWallet: unused }),
  useSignTransaction: () => ({ signTransaction: unused }), useSignMessage: () => ({ signMessage: unused }), useWallets: () => ({ wallets: [], ready: true }),
}));
vi.mock('next/navigation', () => ({ usePathname: () => page.path }));
const { FloFiPrivyProvider, PrivyCaptcha } = await import('./privy-client');
const { privyBrowserConfig } = await import('./privy-server');

const APP = { NEXT_PUBLIC_PRIVY_APP_ID: 'cm' + 'a'.repeat(23), PRIVY_APP_SECRET: 'b'.repeat(64) };
const render = (config: Parameters<typeof FloFiPrivyProvider>[0]['config']) =>
  renderToStaticMarkup(createElement(FloFiPrivyProvider, { config, children: createElement(PrivyCaptcha) }));

describe('BUILD-FLOFI-SECURITY-HARDENING-001 Privy CAPTCHA on the sign-in page', () => {
  it('carries the declared provider to the browser only when it is turnstile or hcaptcha', () => {
    expect(privyBrowserConfig(APP)).not.toHaveProperty('botProtection');
    for (const value of ['turnstile', 'hcaptcha'] as const) expect(privyBrowserConfig({ ...APP, FLOFI_PRIVY_BOT_PROTECTION: value })).toMatchObject({ botProtection: value });
    for (const value of ['', 'recaptcha', 'TURNSTILE']) expect(privyBrowserConfig({ ...APP, FLOFI_PRIVY_BOT_PROTECTION: value })).not.toHaveProperty('botProtection');
  });

  it('mounts Privy\'s CAPTCHA on login and sign-in methods only when declared', () => {
    const declared = privyBrowserConfig({ ...APP, FLOFI_PRIVY_BOT_PROTECTION: 'turnstile' })!;
    page.path = '/login';
    expect(render(declared)).toContain('data-privy-captcha');
    expect(render(privyBrowserConfig(APP))).not.toContain('data-privy-captcha');
    expect(render({ ...declared, e2e: true })).not.toContain('data-privy-captcha');
    // Privy's own modal (wallet sign-in) mounts its own CAPTCHA: FloFi's is unmounted meanwhile (only one may exist).
    page.modal = true;
    expect(render(declared)).not.toContain('data-privy-captcha');
    page.modal = false;
    page.path = '/account/sign-in-methods';
    expect(render(declared)).toContain('data-privy-captcha');
    for (const path of ['/onboarding/wallets', '/app']) {
      page.path = path;
      expect(render(declared), path).not.toContain('data-privy-captcha');
    }
  });
});
