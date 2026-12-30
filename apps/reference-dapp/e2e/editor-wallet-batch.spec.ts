// SPDX-License-Identifier: AGPL-3.0-only
/**
 * P0 universal execution (case D): the Editor's whole-workflow path really asks the browser wallet for ONE EIP-5792 `wallet_sendCalls` batch —
 * proven at the wallet boundary, not by a button label.
 *
 *   signed-in FloFi account → Swap 3 USDC → WETH, Supply the swap's WETH, Borrow 0.8 USDC on Base (chat) → Execute → "Review whole workflow"
 *   (the Editor footer's ONE action, board 06; `wallet_getCapabilities` only; nothing is sent) → "Execute workflow" (the same footer action) → exactly one `wallet_sendCalls` with the prepared atomic batch
 *   (chain 0x2105, the owner as `from`, `atomicRequired`, no capabilities, approve/swap/approve/supply/borrow) → the wallet double executes it on
 *   the MOCKED Base chain (one transaction from the owner's own account) → `wallet_getCallsStatus` → FloFi reconciles every step from the chain
 *   → reload: the run is recovered from FloFi, and the wallet is never asked to send again.
 *
 * MOCKED loopback only: the Base authoring harness (127.0.0.1:8562), the user-funded chain double (https://127.0.0.1:8567, e2e/
 * user-funded-chain-serve.ts) and disposable PostgreSQL. The wallet is this spec's double; nothing reaches a public network, nothing is
 * signed with a real key, and none of this is evidence of a mainnet execution.
 */
import type { Page } from '@playwright/test';
import { createDatabase } from '@defi-workflow-engine/cloud-runtime';
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet';
import { BASE, chainControl as control, disposeChainControl, installBatchWallet, signedIn, type SentBatch } from './batch-wallet-fixtures';
import { openBuilder, openEditorSection } from './build-entry-navigation';
import { continueToAuthorization, expect, simulateStageAction, test } from './fixtures';
import { installJourneyWallet } from './journey-fixtures';

/**
 * Selected (FLOFI_USER_FUNDED_E2E), this proof runs or FAILS: a missing or empty prerequisite (e.g. an inherited empty session secret, which
 * the config's `??=` keeps) is never a skip that the guarded runner, judging a profile by its exit code, would count as a PASS. Not selected,
 * it is skipped. Only the names of what is missing are reported, never a value.
 */
const SELECTED = process.env.FLOFI_USER_FUNDED_E2E === 'MOCKED_LOOPBACK_ONLY';
const PREREQUISITES: Readonly<Record<string, string | null>> = { GRYLOO_BASE_MAINNET_E2E: 'MOCKED_LOOPBACK_ONLY', FLOFI_WORKFLOW_RUNS: 'enabled',
  FLOFI_E2E_SESSION_SECRET: null, FLOFI_E2E_DATABASE_URL: null };
const MISSING = Object.entries(PREREQUISITES).filter(([name, value]) => value === null ? !process.env[name]?.trim() : process.env[name] !== value).map(([name]) => name);
if (SELECTED && MISSING.length) throw new Error(`USER_FUNDED_E2E_PREREQUISITE_MISSING: ${MISSING.join(', ')}`);
test.skip(!SELECTED, 'Runs only in the MOCKED user-funded profile (FLOFI_USER_FUNDED_E2E=MOCKED_LOOPBACK_ONLY)');
test.setTimeout(240_000);

const BASE_HARNESS = 'http://127.0.0.1:8562';
const BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', BASE_WETH = '0x4200000000000000000000000000000000000006';

test.afterAll(disposeChainControl);
async function query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const db = createDatabase({ connectionString: process.env.FLOFI_E2E_DATABASE_URL!, maxConnections: 1 });
  try { return (await db.query(sql, params)).rows as T[]; } finally { await db.close(); }
}
// The owner's EIP-5792 wallet (atomic batching on Base; `wallet_sendCalls` executed as ONE transaction from the owner's own account on the MOCKED
// chain; every request logged in the test process, across reloads) and the FloFi account session: e2e/batch-wallet-fixtures.ts.
/** One command of the Canvas's own grammar; it adds exactly one card (`label`) to the workflow. */
async function say(page: Page, text: string, label: string) {
  const cards = page.locator('.build-flow-surface .composer-card'), before = await cards.count();
  await page.locator('#mock-prompt').fill(text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(cards).toHaveCount(before + 1, { timeout: 20_000 });
  await expect(cards.nth(before)).toContainText(label);
}
const AUTHORIZE = 'Sign and execute';
const panel = (page: Page) => page.getByRole('region', { name: 'Whole workflow', exact: true });
/** Board 06: before anything is authorized, the Review's ONE primary action is the Editor footer's (the panel has no button of its own). */
/** BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P04): with the Canvas open the Review's ONE action is the round button under the card to sign. */
const cardAction = (page: Page) => page.locator('.canvas-step-action');
/**
 * BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: the run card (progress, and the receipt restored after a reload) keeps its heading, status, steps, rows and
 * links inside its border with the Review card's inset, at desktop and mobile widths, in the light and dark themes (the inset is the layout's, not
 * the theme's). Measured in CSS pixels from the card's border box.
 */
async function expectRunCardInset(page: Page) {
  for (const [width, height, minimum] of [[1440, 1000, 20], [390, 844, 20]] as const) for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width, height });
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    const insets = await page.locator('.execution-navigation').evaluate(card => {
      const box = card.getBoundingClientRect(), border = parseFloat(getComputedStyle(card).borderLeftWidth);
      return [...card.querySelectorAll('.editor-run-links, .editor-run-links a')]
        .map(item => { const r = item.getBoundingClientRect(); return [item.className || item.tagName, Math.round(r.left - box.left - border), Math.round(box.right - r.right - border)] as const; });
    });
    // BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P05): beside the Canvas a completed run keeps one link per step; its amounts are on the card.
    expect(insets.length, `${width} ${theme}`).toBe(3);
    // Nothing (a full recipient, a long fee) overflows the card sideways.
    expect(await page.locator('.execution-navigation').evaluate(card => card.scrollWidth <= card.clientWidth), `${width} ${theme} overflow`).toBe(true);
    for (const [name, left, right] of insets) expect([name, left >= minimum, right >= minimum], `${width} ${theme} ${name}: ${left} / ${right}`).toEqual([name, true, true]);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
}

test('Swap → Supply → Borrow on Base: the Editor asks the wallet for ONE wallet_sendCalls batch, reconciles it, and never sends it again', async ({ page, networkGuard }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const wallet = createTestWallet(), owner = wallet.address.toLowerCase();
  const response = await fetch(`${BASE_HARNESS}/__harness/chain`, { method: 'POST', body: JSON.stringify({ action: 'reset' }) });
  expect(response.ok).toBe(true);
  await control('MOCK_reset', [owner, '10000000', '100000000000000000']);
  await installJourneyWallet(page, [wallet], { chain: BASE, transactionControl: async () => { throw Error('FINANCIAL_REQUEST_FORBIDDEN'); } });
  const log = await installBatchWallet(page, owner);
  await signedIn(page, owner);
  await openBuilder(page);
  // The Canvas's own command grammar (deterministic, no Copilot): the Supply is funded by the swap's WETH; the beneficiary is the connected wallet.
  await say(page, 'swap 3 USDC to WETH on Base slippage 50 bps', 'Swap');
  await say(page, 'supply 0.0013 WETH to Aave on Base', 'Supply');
  await say(page, 'borrow 0.8 USDC on Base', 'Borrow');
  await expect(page.locator('.build-flow-surface .composer-card').nth(1)).toContainText(/Funded by step 1/);
  await expect(page.locator('.build-flow-surface .composer-card')).toHaveCount(3);

  // Review: read-only. The wallet is asked what it can do (no prompt) and nothing else. BUILD-FLOFI-UX-EDITOR-FINOPS-001 (Caio, B2/C1, intentional
  // change): the whole-workflow Review is this workflow's simulation and runs from Simulate (its panel's one action); "Continue to authorization" (UX-05) opens
  // Execute, where it is authorized. Execute stays closed until then.
  await openEditorSection(page, 'Simulate');
  await simulateStageAction(page).getByRole('button', { name: 'Simulate workflow', exact: true }).click();
  await expect(page.locator('.simulation-context-panel')).toHaveAttribute('data-review-state', 'ready', { timeout: 60_000 });
  // UX-05: Simulate's "Continue to authorization", in V2's footer (navigation to Execute only).
  await continueToAuthorization(page).click();
  await expect(page.locator('.execute-workspace .canvas-review-dock, .execution-summary')).toHaveCount(0);
  await page.locator('.execution-terms > summary').click();
  // No action in the Review panel (the footer hosts Authorize); only disclosures (an exact value, a hint, a recipient) may be buttons here.
  await expect(panel(page).locator('button:not([aria-expanded]):visible')).toHaveCount(0);
  // Board 06: what is being authorized in plain words. V2 UX cleanup 001 (owner-authorized): no Technical details; the Aave health factor after the
  // batch and its floor are a visible row before signing, and the batch's calls are checked exactly on the wallet request below.
  await expect(panel(page).getByRole('heading', { name: 'Check your operation', exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(panel(page).getByRole('list', { name: 'Steps', exact: true }).first()).toContainText(/Swap\s*3 USDC → (≈ )?[\d.,]+ WETH/, { timeout: 60_000 });
  await expect(panel(page).locator('.review-wallet-asks')).toContainText('Expected wallet confirmations1');
  await expect(panel(page).locator('.editor-run-mechanism')).toHaveCount(0);
  await expect(panel(page)).not.toContainText('Technical details');
  await expect(panel(page).locator('.review-block-rows')).toContainText('(FloFi requires at least 2.00)');
  expect(log.methods).toContain('wallet_getCapabilities');
  expect(log.sent).toEqual([]);

  // Authorize: the sign-in proof, then exactly ONE wallet_sendCalls carrying the prepared atomic batch.
  // Reading terms never opens a wallet. Only the round button signs.
  await expect(cardAction(page).getByRole('button', { name: AUTHORIZE, exact: true })).toHaveCount(1);
  await page.locator('.execution-terms > summary').click();
  await cardAction(page).getByRole('button', { name: AUTHORIZE, exact: true }).click();
  await expect(panel(page).locator('[role=status]', { hasText: 'Workflow completed' })).toBeVisible({ timeout: 90_000 });
  expect(log.sent).toHaveLength(1);
  const batch = log.sent[0]!;
  expect(batch).toMatchObject({ version: '2.0.0', chainId: BASE, from: owner, atomicRequired: true });
  expect(batch.id).toMatch(/^0x[0-9a-f]{64}$/);
  expect(batch).not.toHaveProperty('capabilities');
  const router = batch.calls[1]!.to;
  expect(batch.calls.map(c => [c.to, c.data.slice(0, 10), c.value])).toEqual([
    [BASE_USDC, '0x095ea7b3', '0x0'], [router, '0x5ae401dc', '0x0'], [BASE_WETH, '0x095ea7b3', '0x0'], [batch.calls[3]!.to, '0x617ba037', '0x0'],
    [batch.calls[3]!.to, '0xa415bcad', '0x0']]);
  // The calls the wallet received are exactly the ones FloFi prepared and stored for the run's group.
  const [group] = await query<{ request: SentBatch; state: string }>(`SELECT prepared->'request' AS request, state FROM workflow_run_groups ORDER BY created_at DESC LIMIT 1`);
  expect(group!.state).toBe('RECONCILED');
  expect(group!.request.calls).toEqual(batch.calls);
  expect(group!.request.id).toBe(batch.id);
  // One atomic transaction on the chain, from the owner's own account; the owner's Aave health factor stays at least 2.0.
  expect(await control<number>('MOCK_batches')).toBe(1);
  expect(BigInt((await control<{ hf: string }>('MOCK_accountData', [owner])).hf)).toBeGreaterThanOrEqual(2n * 10n ** 18n);
  const [run] = await query<{ state: string; mode: string }>(`SELECT state, mode FROM workflow_runs ORDER BY created_at DESC LIMIT 1`);
  expect(run).toEqual({ state: 'COMPLETED', mode: 'USER_FUNDED' });

  // Reload: P0 hotfix (execution continuity) — the Canvas keeps its workflow id across the reload (`domain/editor-persistence.ts`), so the run
  // is THIS workflow's own (never offered as an earlier visit's run). Its progress is loaded only by the owner's click (the read may need the
  // session's wallet sign-in; never a send). It must be loaded, and show its result read from FloFi, before anything below is asserted: a
  // check made before the run loads would pass even if the recovered run sent the batch again.
  await page.reload();
  await openEditorSection(page, 'Execute');
  const load = panel(page).getByRole('button', { name: 'Load workflow progress', exact: true });
  await expect(load).toBeVisible({ timeout: 30_000 });
  await expect(panel(page).getByRole('button', { name: 'Show its progress', exact: true })).toHaveCount(0);
  await expect(panel(page)).not.toContainText('Workflow completed');
  await load.click();
  await expect(panel(page)).toHaveAttribute('data-run-state', 'COMPLETED', { timeout: 60_000 });
  await expect(panel(page).locator('[role=status]', { hasText: 'Workflow completed' })).toBeVisible();
  // BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P04): what ran, its amounts, its fee and its explorer links are in view; no disclosure hides anything else.
  await expect(panel(page).locator('details')).toHaveCount(0);
  await expect(panel(page).getByRole('button', { name: AUTHORIZE, exact: true })).toHaveCount(0);
  // Settled: a finished run, once shown, has nothing left to do (no automatic recovery or status poll applies to a COMPLETED run). For 5 more
  // seconds the wallet must never be asked to send again (even a duplicate the wallet refuses is logged), and the chain still holds exactly
  // the one batch. (Reading back a batch the wallet holds after a reload is covered by the unit tests of the Editor's recovery.)
  const settledFrom = Date.now();
  await expect.poll(() => log.sent.length !== 1 ? `SENT ${log.sent.length}` : Date.now() - settledFrom < 5_000 ? 'SETTLING' : 'SETTLED',
    { timeout: 15_000, intervals: [250] }).toBe('SETTLED');
  expect(log.sent).toHaveLength(1);
  expect(log.methods.filter(m => m === 'eth_sendTransaction' || m === 'eth_sendRawTransaction')).toEqual([]);
  expect(await control<number>('MOCK_batches')).toBe(1);
  expect(errors).toEqual([]);
  networkGuard.assertClean();
});

test('Batch Payment reviews two 0.1 USDC legs, sends one atomic batch and restores its receipt', async ({ page, networkGuard }) => {
  const wallet = createTestWallet(), owner = wallet.address.toLowerCase();
  const recipients = ['0x' + 'a1'.repeat(20), '0x' + 'b2'.repeat(20)];
  await control('MOCK_reset', [owner, '10000000', '100000000000000000']);
  await installJourneyWallet(page, [wallet], { chain: BASE, transactionControl: async () => { throw Error('FINANCIAL_REQUEST_FORBIDDEN'); } });
  const log = await installBatchWallet(page, owner);
  await signedIn(page, owner, 'batch-payment');
  await openBuilder(page);
  await say(page, `pay 0.1 USDC to ${recipients[0]} and 0.1 USDC to ${recipients[1]} on Base`, 'Batch Payment');
  await openEditorSection(page, 'Simulate');
  await simulateStageAction(page).getByRole('button', { name: 'Simulate workflow', exact: true }).click();
  await expect(page.locator('.simulation-context-panel')).toHaveAttribute('data-review-state', 'ready', { timeout: 60_000 });
  await continueToAuthorization(page).click();
  await expect(page.locator('.execute-workspace .canvas-review-dock, .execution-summary')).toHaveCount(0);
  await page.locator('.execution-terms > summary').click();
  await expect(panel(page)).toContainText(/Planned total\s*0\.2 USDC/);
  expect(log.sent).toHaveLength(0);
  await page.locator('.execution-terms > summary').click();
  await cardAction(page).getByRole('button', { name: AUTHORIZE, exact: true }).click();
  await expect(panel(page)).toHaveAttribute('data-run-state', 'COMPLETED', { timeout: 90_000 });
  expect(log.sent).toHaveLength(1);
  expect(log.sent[0]).toMatchObject({ chainId: BASE, from: owner, atomicRequired: true });
  const transfers = log.sent[0]!.calls.filter(c => c.to === BASE_USDC && c.data.startsWith('0xa9059cbb'));
  expect(transfers.map(c => c.data)).toEqual(recipients.map(to => '0xa9059cbb' + to.slice(2).padStart(64, '0') + (100_000).toString(16).padStart(64, '0')));
  for (const to of recipients) expect(BigInt(await control<string>('MOCK_tokenBalance', [BASE_USDC, to]))).toBe(100_000n);
  await expectRunCardInset(page);
  await page.reload();
  await openEditorSection(page, 'Execute');
  await panel(page).getByRole('button', { name: 'Load workflow progress', exact: true }).click();
  await expect(panel(page)).toHaveAttribute('data-run-state', 'COMPLETED', { timeout: 60_000 });
  // The card states what was sent; the panel keeps each payment's transaction and none of the step-by-step path's advice.
  const paid = page.locator('.composer-card').filter({ hasText: 'Batch Payment' }).first();
  for (const text of ['Completed', '0.2', 'USDC', '2 recipients']) await expect(paid).toContainText(text);
  await expect(panel(page).getByRole('link', { name: /View transaction/ })).toHaveCount(2);
  await expect(page.locator('.canvas-review-dock')).toHaveCount(0);
  await expect(page.locator('.execution-navigation')).not.toContainText('Simulate again');
  await expect(page.getByRole('button', { name: /^Back to (the )?Canvas$/ })).toHaveCount(1);
  await expectRunCardInset(page);
  expect(log.sent).toHaveLength(1);
  expect(await control<number>('MOCK_batches')).toBe(1);
  networkGuard.assertClean();
});
