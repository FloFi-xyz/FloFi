// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): scheduled Solana payments in a real browser, under `next start` on the embedded PostgreSQL runtime. The person writes the payment, sets the deposits aside, signs every
 * payment in one request, pauses, resumes, cancels and gets the deposits back. The worker is the real one, run here on its own clock. Solana is this spec's in-memory double on 127.0.0.1:8591 (MOCKED evidence).
 */
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { sign } from 'node:crypto';
import type { Page } from '@playwright/test';
import { createDatabase } from '@defi-workflow-engine/cloud-runtime';
import { scheduledPaymentSweep } from '../src/scheduled-payments/host.ts';
import { solanaNetwork, solanaTestKey, USDC, walletSigns, type TestKey } from '../src/scheduled-payments/network.test-harness.ts';
import { assertAutomationHarness, query } from './automation-fixtures';
import { expect, test } from './fixtures';
import { misfits } from './misfits';

let skew = 0, net: ReturnType<typeof solanaNetwork>, server: Server;
const seconds = () => Math.floor(Date.now() / 1000) + skew, NAME = 'QA Solana wallet';
test.beforeAll(async () => {
  assertAutomationHarness();
  if (!(await query<{ there: boolean }>("SELECT to_regclass('scheduled_payments') IS NOT NULL AS there"))[0]!.there) await query(await readFile(new URL('../../../packages/cloud-runtime/optional-migrations/0052_scheduled_payments.sql', import.meta.url), 'utf8'));
  server = createServer((request, response) => { let body = ''; request.on('data', chunk => { body += chunk; }); request.on('end', () => { const { id, method, params } = JSON.parse(body) as { id: number; method: string; params: unknown[] };
    net.rpc(method, params).then(result => ({ result }), (cause: unknown) => ({ error: { message: (cause as Error).message } })).then(answer => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ jsonrpc: '2.0', id, ...answer })); }, () => response.end('{}')); }); });
  await new Promise<void>(resolve => { server.listen(8591, '127.0.0.1', resolve); });
});
test.afterAll(async () => { await new Promise(resolve => { server.close(resolve); }); });
test.beforeEach(async () => { skew = 0; net = solanaNetwork(seconds); await worker(); });

/** A Wallet Standard wallet as Phantom and Solflare are: one request, every transaction, nothing changed. Its key stays in this process. `refuse`: the next request. */
async function installWallet(page: Page, wallet: TestKey) {
  const asked: number[] = [], next = { refuse: false };
  await page.exposeFunction('qaSign', (list: string[]) => { asked.push(list.length); if (next.refuse) { next.refuse = false; return null; } return list.map(wire => walletSigns(wallet, wire)); });
  await page.exposeFunction('qaSignMessage', (text: string) => sign(null, Buffer.from(text, 'base64'), wallet.key).toString('base64'));
  await page.addInitScript(({ address, name }) => {
    const w = window as unknown as { qaSign(list: string[]): Promise<string[] | null>; qaSignMessage(text: string): Promise<string> }, to = (b: Uint8Array) => btoa(Array.from(b, x => String.fromCharCode(x)).join('')), from = (t: string) => Uint8Array.from(atob(t), c => c.charCodeAt(0));
    const account = { address, publicKey: new Uint8Array(32), chains: ['solana:mainnet', 'solana:devnet'], features: ['solana:signTransaction', 'solana:signMessage'] };
    const item = { version: '1.0.0', name, icon: 'data:image/svg+xml;base64,PHN2Zy8+', chains: ['solana:mainnet', 'solana:devnet'], accounts: [account], features: { 'standard:connect': { version: '1.0.0', connect: async () => ({ accounts: [account] }) },
      'solana:signMessage': { version: '1.0.0', signMessage: async (input: { message: Uint8Array }) => [{ signedMessage: input.message, signature: from(await w.qaSignMessage(to(input.message))) }] },
      'solana:signTransaction': { version: '1.0.0', supportedTransactionVersions: [0], signTransaction: async (...inputs: { transaction: Uint8Array }[]) => { const signed = await w.qaSign(inputs.map(i => to(i.transaction))); if (!signed) throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); return signed.map(t => ({ signedTransaction: from(t) })); } } } };
    const register = (api: { register(w: unknown): void }) => { api.register(item); };
    window.addEventListener('wallet-standard:app-ready', event => register((event as CustomEvent).detail)); window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: register }));
  }, { address: wallet.address, name: NAME });
  return { asked, next };
}
async function worker(): Promise<void> {
  const db = createDatabase({ connectionString: process.env.FLOFI_E2E_DATABASE_URL! });
  try { const parts = await scheduledPaymentSweep({ FLOFI_SCHEDULED_PAYMENTS: 'enabled', FLOFI_SCHEDULED_PAYMENTS_KEY: process.env.FLOFI_E2E_SCHEDULED_PAYMENTS_KEY!, FLOFI_SCHEDULED_PAYMENTS_TEST_RPC: 'http://127.0.0.1:8591/' }, db, 'default', { info: () => undefined }, { now: () => new Date(seconds() * 1000) }); if (!('sweep' in parts)) throw new Error(parts.disabled); await parts.sweep(); } finally { await db.close(); }
}

test('schedules payments with two confirmations, pays on the day, pauses, cancels and gives the deposits back', async ({ page, networkGuard }) => {
  test.setTimeout(120_000); page.setDefaultTimeout(12_000);
  const owner = solanaTestKey(), payee = solanaTestKey(), errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  net.fund(owner.address, 10n ** 9n, 100_000_000n); net.fund(payee.address, 10n ** 9n); const wallet = await installWallet(page, owner);
  await page.goto('/app/automations'); await page.getByRole('button', { name: 'Connect Wallet', exact: true }).click();
  await page.locator('dialog.wallet-selector[open]').getByRole('button', { name: `${NAME} on Solana`, exact: true }).click();
  const section = page.getByRole('region', { name: 'Scheduled payments on Solana', exact: true });
  // Private until this wallet is proven in this browser.
  await page.getByRole('button', { name: /^(Show automations|Verify wallet)$/ }).first().click();
  await section.getByRole('button', { name: 'Schedule a payment', exact: true }).click();
  await section.getByLabel('To', { exact: true }).fill(payee.address); await section.getByLabel('Amount', { exact: true }).fill('25'); await section.getByLabel('Token', { exact: true }).selectOption('USDC');
  await section.getByLabel('Repeat', { exact: true }).selectOption('DAILY'); await section.getByLabel('Number of payments', { exact: true }).fill('3');
  await section.screenshot({ path: '/tmp/flofi-scheduled-form.png' });
  await section.getByRole('button', { name: 'Review', exact: true }).click(); await expect(section).toContainText('75 USDC'); await expect(section).toContainText('0.00434304 SOL'); await expect(section).toContainText(payee.address);
  await section.screenshot({ path: '/tmp/flofi-scheduled-review.png' }); expect(wallet.asked).toEqual([]);

  // Refused in the wallet: nothing signed, and the plan waits where it was.
  wallet.next.refuse = true; await section.getByRole('button', { name: 'Continue', exact: true }).click(); await expect(section.getByRole('alert')).toHaveText('You refused it in your wallet. Nothing was used.'); expect(net.nonces()).toBe(0);
  const plan = section.getByRole('article'); await plan.getByRole('button', { name: 'Set the deposits aside', exact: true }).click(); await expect(plan.getByRole('button', { name: 'Sign the 3 payments', exact: true })).toBeEnabled({ timeout: 20_000 }); expect(net.nonces()).toBe(3);
  await section.screenshot({ path: '/tmp/flofi-scheduled-sign.png' });
  await plan.getByRole('button', { name: 'Sign the 3 payments', exact: true }).click(); await expect(plan).toContainText('Active'); await expect(plan).toContainText('Paid: 0 of 3'); expect(wallet.asked).toEqual([1, 1, 3]);

  await plan.getByRole('button', { name: 'Pause', exact: true }).click(); await expect(plan).toContainText('What you signed stays valid until you cancel.'); await plan.getByRole('button', { name: 'Resume', exact: true }).click(); await expect(plan.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  const [first] = await query<{ at: string }>('SELECT extract(epoch FROM min(not_before))::bigint::text AS at FROM scheduled_payments s JOIN scheduled_payment_plans p USING (tenant_id,plan_id) WHERE p.owner_account=$1', [owner.address]);
  skew = Number(first!.at) - Math.floor(Date.now() / 1000) + 5; await worker(); skew += 60; await worker(); expect(net.usdc(payee.address)).toBe(25_000_000n); expect(net.usdc(owner.address)).toBe(75_000_000n); skew = 0;
  await page.reload(); await expect(plan).toContainText('Paid: 1 of 3'); await plan.getByText('Payments', { exact: true }).click(); await expect(plan.getByRole('listitem')).toHaveCount(3);
  for (const width of [390, 1440]) { await page.setViewportSize({ width, height: 900 }); expect(await misfits(page), String(width)).toEqual([]); await section.screenshot({ path: `/tmp/flofi-scheduled-plan-${width}.png` }); }

  await plan.getByRole('button', { name: 'Cancel', exact: true }).click(); await expect(plan).toContainText('A payment already sent is not undone.'); await plan.getByRole('button', { name: 'Cancel this plan', exact: true }).click();
  await expect(section).toContainText('The plan is over and its deposits are back in your wallet.', { timeout: 20_000 }); expect(net.nonces()).toBe(0); await expect(section.getByText('Past plans (1)', { exact: true })).toBeVisible();
  skew = Number(first!.at) - Math.floor(Date.now() / 1000) + 86_405; await worker(); expect(net.usdc(payee.address)).toBe(25_000_000n); expect(USDC).toBeTruthy(); expect(errors).toEqual([]); networkGuard.assertClean();
});
