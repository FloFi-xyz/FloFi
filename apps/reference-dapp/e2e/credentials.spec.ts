// SPDX-License-Identifier: AGPL-3.0-only
// Credentials: public wallet references through the canonical selector, and the secure card-provider gate. MOCKED wallets only.
import { test, expect, chooseWallet } from './fixtures';
import { installMultichainWallets, promptingCalls, WALLET_ACCOUNTS } from './wallet-fixtures';
import type { Locator, Page } from '@playwright/test';
import { walletInfo, walletSlot } from './build-entry-navigation';

const STORAGE = 'flofi.credentials.v1';
/** P0 approved UX (board 13): each wallet is a row of the Wallets list. */
const cards = (page: Page) => page.locator('section[aria-labelledby="credentials-wallets"] .ux-wallet-row');
/** Board 13: a wallet row's "More actions for …" menu includes rename, copy, export, disconnect and remove. */
async function walletAction(row: Locator, label: string, action: string) {
  await row.getByRole('button', { name: `More actions for ${label}`, exact: true }).click();
  await row.getByRole('menuitem', { name: action, exact: true }).click();
}
const stored = (page: Page) => page.evaluate(key => localStorage.getItem(key) ?? '', STORAGE);
async function addWallet(page: Page, name: string, ecosystem: 'Ethereum' | 'Solana') {
  await page.getByRole('button', { name: 'Add wallet', exact: true }).click();
  await expect(page.locator('dialog.wallet-selector[open]').getByRole('heading', { name: 'Add a wallet' })).toBeVisible();
  await chooseWallet(page, name, ecosystem);
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: Add wallet uses the canonical selector and saves distinct public references for every ecosystem`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(value => {
      localStorage.setItem('flofi.theme', value);
      const copied: string[] = [];
      Object.defineProperty(window, 'copiedAddresses', { get: () => copied });
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
    }, theme);
    await installMultichainWallets(page); await page.goto('/app/credentials');
    await expect(page.getByRole('heading', { name: 'Credentials', level: 1 })).toBeVisible();
    // Board 13: an empty list says what to do in one line (no separate empty-state heading).
    await expect(page.getByText('Add a wallet to save its public address here. FloFi never holds your keys.', { exact: true })).toBeVisible();
    // Opening Add wallet never launches a wallet; Escape returns focus to the button.
    const add = page.getByRole('button', { name: 'Add wallet', exact: true });
    // focus() does not wait for the server-rendered shell to become interactive.
    await expect(page.locator('.app-shell').first()).not.toHaveAttribute('inert', '');
    await add.focus(); await page.keyboard.press('Enter');
    await expect(page.locator('dialog.wallet-selector[open]')).toBeVisible();
    expect(await promptingCalls(page)).toEqual([]);
    await page.keyboard.press('Escape'); await expect(add).toBeFocused();

    await addWallet(page, 'MetaMask', 'Ethereum');
    await expect(cards(page)).toHaveCount(1);
    await addWallet(page, 'Phantom', 'Solana');
    await addWallet(page, 'Rabby Wallet', 'Ethereum');
    await expect(cards(page)).toHaveCount(3);
    await expect(page.locator('#credentials-wallets + .ux-count')).toHaveText('3');
    const metaMask = page.getByRole('article', { name: 'MetaMask, Ethereum' }), phantom = page.getByRole('article', { name: 'Phantom, Solana' });
    const rabby = page.getByRole('article', { name: 'Rabby Wallet, Ethereum' });
    // Board 13: "MetaMask wallet · EVM · …" — the wallet's own identity, its ecosystem and where it is in use.
    await expect(metaMask).toContainText('MetaMask wallet · EVM'); await expect(metaMask).toContainText('Saved');
    await expect(metaMask.locator('code')).toHaveAttribute('title', WALLET_ACCOUNTS.metaMask);
    await expect(phantom).toContainText('Phantom wallet · Solana'); await expect(phantom).toContainText('Solana Devnet'); await expect(phantom).toContainText('Active');
    await expect(phantom.locator('code')).toHaveAttribute('title', WALLET_ACCOUNTS.phantomSolana);
    await expect(rabby).toContainText('Active'); await expect(rabby.locator('code')).toHaveAttribute('title', WALLET_ACCOUNTS.rabby);
    // Board 13: wallet rows sit on their panel, which carries the theme's surface (graphite #15181F in Dark).
    await expect(rabby).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    const wallets = page.locator('section[aria-labelledby="credentials-wallets"]');
    await expect(wallets).toHaveCSS('background-color', theme === 'dark' ? 'rgb(21, 24, 31)' : await wallets.evaluate(() => {
      const sample = document.createElement('span'); sample.style.backgroundColor = 'var(--surface)'; document.body.append(sample);
      const color = getComputedStyle(sample).backgroundColor; sample.remove(); return color; }));

    // Adding wallets only connected them: no signature, transaction or authorization request reached any wallet.
    expect(await promptingCalls(page)).toEqual([{ wallet: 'MetaMask', method: 'eth_requestAccounts' }, { wallet: 'Phantom Solana', method: 'standard:connect' },
      { wallet: 'Rabby Wallet', method: 'eth_requestAccounts' }]);
    const saved = JSON.parse(await stored(page)) as { wallets: Record<string, unknown>[]; cards: unknown[] };
    expect(saved.wallets.map(wallet => Object.keys(wallet).sort())).toEqual(Array(3).fill(['addedAt', 'address', 'ecosystem', 'id', 'label', 'lastNetwork', 'providerKey', 'providerName']));
    expect(await stored(page)).not.toMatch(/private|seed|mnemonic|secret|signature/i);

    // Rename (Escape cancels, Enter saves), copy and the absence of any key reveal.
    await walletAction(rabby, 'Rabby Wallet', 'Rename Rabby Wallet');
    await rabby.getByRole('textbox', { name: 'Wallet name' }).fill('Should not stick'); await page.keyboard.press('Escape');
    await expect(rabby).toContainText('Rabby Wallet · EVM');
    await walletAction(rabby, 'Rabby Wallet', 'Rename Rabby Wallet');
    await rabby.getByRole('textbox', { name: 'Wallet name' }).fill('Trading'); await page.keyboard.press('Enter');
    const trading = page.getByRole('article', { name: 'Trading, Ethereum' });
    await expect(trading.getByRole('heading', { name: 'Trading', exact: true })).toBeVisible();
    await expect(trading.locator('code')).toBeVisible();
    await expect(trading.locator('code')).toHaveAttribute('title', WALLET_ACCOUNTS.rabby);
    const notice = page.getByRole('status').and(page.locator('.credentials > .workspace-notice'));
    await expect(notice).toHaveText('Wallet renamed.');
    await trading.getByRole('button', { name: 'Copy Trading address', exact: true }).click();
    await expect(trading.getByRole('status')).toHaveText('Trading address copied.');
    const copiedAddresses = () => page.evaluate(() => (window as unknown as { copiedAddresses: string[] }).copiedAddresses);
    expect(await copiedAddresses()).toEqual([WALLET_ACCOUNTS.rabby]);
    await walletAction(trading, 'Trading', 'Copy Trading address');
    await expect(notice).toHaveText('Address copied.');
    expect(await copiedAddresses()).toEqual([WALLET_ACCOUNTS.rabby, WALLET_ACCOUNTS.rabby]);
    await expect(page.getByRole('button', { name: /reveal|private key|seed/i })).toHaveCount(0);

    // Removing the active EVM wallet removes FloFi's reference and ends the session; other credentials stay.
    await walletAction(trading, 'Trading', 'Remove Trading');
    await expect(trading.getByRole('group', { name: 'Remove Trading' })).toContainText('the wallet and its assets are not affected');
    await trading.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(cards(page)).toHaveCount(2);
    // V2's card then names the other connected wallet (Solana), never the removed one.
    await expect(walletInfo(page)).toHaveAttribute('title', /^Phantom · /);
    await expect(walletInfo(page)).not.toHaveAttribute('title', new RegExp(WALLET_ACCOUNTS.rabby, 'i'));
    await expect(notice).toHaveText('Trading removed from FloFi. Your wallet and its funds are unchanged.');
    expect(JSON.parse(await stored(page)).wallets).toHaveLength(2);
    // No EVM session is left behind the Solana one: once that is disconnected too, no wallet is connected.
    await walletAction(phantom, 'Phantom', 'Disconnect Phantom');
    await expect(walletSlot(page)).toHaveAttribute('data-state', 'disconnected');
    expect(errors).toEqual([]);
  });
}

test('Connect activates a saved wallet only after an explicit click, through exactly its provider', async ({ page }) => {
  await installMultichainWallets(page); await page.goto('/app/credentials');
  await addWallet(page, 'MetaMask', 'Ethereum');
  await addWallet(page, 'Phantom', 'Ethereum');
  const metaMask = page.getByRole('article', { name: 'MetaMask, Ethereum' });
  await expect(metaMask).toContainText('Saved');
  const before = (await promptingCalls(page)).length;
  await metaMask.getByRole('button', { name: 'Connect MetaMask' }).click();
  await expect(metaMask).toContainText('Active');
  expect((await promptingCalls(page)).slice(before)).toEqual([{ wallet: 'MetaMask', method: 'eth_requestAccounts' }]);
  await expect(page.getByRole('article', { name: 'Phantom, Ethereum' })).toContainText('Saved');
  await walletAction(metaMask, 'MetaMask', 'Disconnect MetaMask');
  await expect(metaMask).toContainText('Saved');
  await expect(page.getByRole('button', { name: 'Connect Wallet', exact: true })).toBeVisible();
});

test('Add card opens only the secure-provider gate: no card fields, nothing stored, prerequisite stated', async ({ page }) => {
  await page.goto('/app/credentials');
  const add = page.getByRole('button', { name: 'Add card', exact: true });
  await add.click();
  const dialog = page.getByRole('dialog', { name: 'Add a card' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('status')).toContainText('Secure card entry isn’t available yet.'.replace('’', "'"));
  await expect(dialog.getByRole('status')).toContainText('no card provider is connected to FloFi yet');
  await expect(dialog.locator('input, textarea, select, iframe')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0); await expect(add).toBeFocused();
  expect(await stored(page)).toBe('');
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }))).not.toMatch(/\d{13,19}|cvv|cvc/i);
  // Board 13: Pix and boleto do not exist yet — one row with its "Coming soon" status and no controls.
  const payments = page.locator('section[aria-labelledby="credentials-payments"]');
  await expect(payments).toContainText('Pix and boleto'); await expect(payments).toContainText('Coming soon');
  await expect(payments.getByRole('button')).toHaveCount(0);
  await expect(page.getByText(/PixBlock/)).toHaveCount(0);
});
