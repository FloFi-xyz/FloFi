// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P10, P11, P17): a Guardian from the screen that starts it to the workflow it prepares, on the public product with its own database, worker pass and wallet
 * reads. The positions are the MOCKED loopback Base's (`e2e/base-mainnet-serve.ts`): invented figures, no provider, no transaction. Nothing is signed but the wallet's own proof.
 *
 * Wallet readings are stamped with the real clock and are stale after ten minutes, so a check is made due by moving `next_evaluation_at` back and the worker runs at the real time.
 */
import type { Locator, Page } from '@playwright/test';
import { createTestWallet, type TestWallet } from '../../../packages/reference-reconciler/test/test-wallet';
import { test, expect, readWorkflowIr } from './fixtures';
import { installJourneyWallet, walletRequests } from './journey-fixtures';
import { chooseTheme, portfolioPositions } from './build-entry-navigation';
import { allowEdits, assertAutomationHarness, dispatch, occurrencesOf, query, setPrices } from './automation-fixtures';
import { positionsControl, type SeededPositions } from './liquidity-position-fixtures';

test.beforeAll(async () => {
  assertAutomationHarness();
  if (process.env.FLOFI_E2E_NETWORK_SCOPE !== 'PUBLIC_MAINNET' || process.env.GRYLOO_BASE_MAINNET_E2E !== 'MOCKED_LOOPBACK_ONLY') throw Error('Guardians require the public network scope and loopback Base fixtures');
  await allowEdits();
});

/** Where the MOCKED USDC/WETH pool stands (`BASE_POSITION_TICK`), about 3,000 USDC per WETH. */
const POOL_TICK = -196_250;
const harness = async (path: string, body: object) => { const response = await fetch(`http://127.0.0.1:8562/__harness/${path}`, { method: 'POST', body: JSON.stringify(body) }); expect(response.ok, await response.clone().text()).toBe(true); };
/** The MOCKED Aave account: 1,000 USDC supplied and this much WETH owed. */
const loan = (debt: string) => harness('aave', { reserves: { USDC: { supplied: '1000' }, WETH: { debt } } });
const guardiansOf = (page: Page) => page.getByRole('region', { name: 'Guardians', exact: true });
/** What the database holds of this owner's Guardians. */
const stored = (wallet: TestWallet) => query<{ rule_id: string; version: number; state: string; guardian: { type: string; mode: string; scope: Record<string, unknown>; expression: { root: Record<string, unknown> } } }>(
  "SELECT rule_id, version, state, definition->'guardian' AS guardian FROM automation_rules WHERE owner_account = $1 ORDER BY created_at", [wallet.address.toLowerCase()]);
/** One worker pass with this rule's check due now. */
async function check(ruleId: string) {
  await query("UPDATE automation_rules SET next_evaluation_at = now() - interval '1 second' WHERE rule_id = $1", [ruleId]);
  expect((await dispatch()).status).toBe(200);
}
async function choose(form: Locator, field: string, option: string | RegExp) { await form.getByRole('combobox', { name: new RegExp(`^${field}: `) }).click(); await form.getByRole('option', { name: option, exact: typeof option === 'string' }).click(); }
/** No page is wider than its window, and neither is the section; the page scrolls inside its frame, so the window itself never does. */
const fits = (page: Page) => page.evaluate(() => { const root = document.querySelector('[data-guardians]') ?? document.querySelector('main#workspace'); return document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight && [root, ...root?.querySelectorAll('*') ?? []].every(node => !node || node.getBoundingClientRect().right <= innerWidth + 1); });
async function open(page: Page, wallet: TestWallet) {
  await installJourneyWallet(page, [wallet], { chain: '0x2105' });
  await page.goto('/app/agents');
  // The wallet is connected and not verified yet: nothing of it is shown, and the one thing to do is offered.
  await guardiansOf(page).getByRole('button', { name: 'Verify wallet', exact: true }).click();
  await expect(guardiansOf(page)).toContainText('No Guardian yet.');
}

test('from a position of the Portfolio: it watches exactly that position, tells once, and is paused, edited and deleted on the Agents page', async ({ page, networkGuard }) => {
  test.setTimeout(120_000);
  const wallet = createTestWallet();
  await harness('chain', { action: 'reset' }); await loan('0.01');
  await open(page, wallet);
  const app = page.locator('[data-appv2]'), nav = app.getByRole('navigation', { name: 'Main' });
  await nav.getByRole('link', { name: 'Portfolio' }).click();
  // The account's deposits and debts are one position, so they are one card, with one line about its Guardian.
  const cards = portfolioPositions(page).getByRole('listitem').filter({ hasText: 'Aave V3 · ' }), card = cards.first();
  await expect(cards).toHaveCount(1); await expect(card).toContainText('Supplied and borrowed'); await expect(card).toContainText('Health factor');
  await card.getByRole('button', { name: 'Monitor position', exact: true }).click();
  const form = card.getByRole('form', { name: 'New Guardian', exact: true });
  await expect(form).toContainText('Aave V3 · Base'); await expect(form.getByRole('group', { name: 'Wallets' })).toHaveCount(0);
  await form.getByRole('textbox', { name: 'Condition 1: Value', exact: true }).fill('');
  await form.getByRole('button', { name: 'Create Guardian', exact: true }).click(); await expect(form).toContainText('Enter a number.'); expect(await stored(wallet)).toEqual([]);
  await form.getByRole('textbox', { name: 'Condition 1: Value', exact: true }).fill('1.5');
  await expect(form.getByRole('group', { name: 'Now', exact: true })).toContainText(/Health factor is below 1\.5\..*Aave V3 · Base.*Health factor/s);
  await form.getByRole('button', { name: 'Create Guardian', exact: true }).click();
  await expect(card).toContainText('Monitoring'); await expect(form).toHaveCount(0);
  const [rule] = await stored(wallet);
  expect(rule!.guardian).toMatchObject({ type: 'LENDING', mode: 'NOTIFY', scope: { kind: 'POSITION', network: 'base', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', asset: null }, expression: { root: { metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.5' } } });

  await card.getByRole('link', { name: 'Manage Guardian', exact: true }).click(); await expect(page).toHaveURL(new RegExp(`/app/agents\\?guardian=${rule!.rule_id}$`));
  const row = guardiansOf(page).getByRole('listitem', { name: 'Loan Guardian · Aave V3 · Base', exact: true });
  // The link opens it: its condition, its figures and its history are there.
  await expect(row.getByRole('button', { name: 'Hide details', exact: true })).toBeVisible(); await expect(row).toContainText('Health factor is below 1.5.'); await expect(row.getByRole('region', { name: 'History', exact: true })).toContainText('Created'); await expect(row).not.toContainText('Needs attention');

  // A scan of a wallet is shared for half a minute, so the change is seen by the first check after that. A check that finds it still so tells nobody again.
  await loan('0.25'); await expect.poll(async () => { await check(rule!.rule_id); return (await occurrencesOf(rule!.rule_id)).length; }, { timeout: 45_000, intervals: [2_000] }).toBe(1);
  await check(rule!.rule_id); expect(await occurrencesOf(rule!.rule_id)).toHaveLength(1);
  await page.reload(); await expect(row).toContainText('Needs attention'); await expect(row.getByRole('region', { name: 'History', exact: true })).toContainText('Alert');
  // The same record on the Automations page: once, with its alert and no second form.
  await nav.getByRole('link', { name: 'Automations' }).click();
  const automations = app.getByRole('region', { name: 'Automations', exact: true }), listed = automations.getByRole('article', { name: 'Automation Loan Guardian · Aave V3 · Base', exact: true });
  await expect(listed).toHaveCount(1); await expect(listed.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0); const alert = automations.getByRole('article', { name: 'Alert from Loan Guardian · Aave V3 · Base', exact: true });
  await expect(alert).toContainText('Health factor'); await expect(alert.getByRole('button', { name: 'Prepare workflow', exact: true })).toHaveCount(0); await alert.getByRole('button', { name: 'Dismiss', exact: true }).click(); await expect(alert).toHaveCount(0);

  await listed.getByRole('link', { name: 'Manage Guardian', exact: true }).click();
  await row.getByRole('button', { name: 'Pause', exact: true }).click(); await expect(row).toContainText('Paused'); await row.getByRole('button', { name: 'Resume', exact: true }).click(); await expect(row).toContainText('Monitoring');
  await row.getByRole('button', { name: 'Edit', exact: true }).click(); const edit = row.getByRole('form', { name: 'Edit Guardian', exact: true });
  await edit.getByRole('textbox', { name: 'Name', exact: true }).fill('My loan'); await edit.getByRole('textbox', { name: 'Condition 1: Value', exact: true }).fill('1.2'); await edit.getByRole('button', { name: 'Save changes', exact: true }).click();
  const renamed = guardiansOf(page).getByRole('listitem', { name: 'My loan', exact: true }); await expect(renamed).toBeVisible(); expect((await stored(wallet)).map(item => [item.rule_id, item.guardian.expression.root.value])).toEqual([[rule!.rule_id, '1.2']]);
  await renamed.getByRole('button', { name: 'Delete', exact: true }).click(); expect((await stored(wallet))[0]!.state).toBe('ACTIVE');
  await renamed.getByRole('group', { name: 'Delete this Guardian?', exact: true }).getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(guardiansOf(page)).toContainText('No Guardian yet.'); expect((await stored(wallet))[0]!.state).toBe('ARCHIVED');
  expect((await walletRequests(page)).filter(method => /sendTransaction|signTypedData|signTransaction/i.test(method))).toEqual([]);
  networkGuard.assertClean();
});

test('from the Agents page: every pool of the wallet, and what it prepares opens in Build as exactly that step', async ({ page, networkGuard }) => {
  test.setTimeout(120_000);
  const wallet = createTestWallet(), out = POOL_TICK + 1_000;
  // This chain has no batch reader, so the pool's own price cannot say what the position is worth: a Guardian of the whole wallet follows it by the price of ether.
  await harness('chain', { action: 'reset' }); await setPrices({ ETH: '3000' });
  const seeded = await positionsControl<SeededPositions>({ action: 'reset', owner: wallet.address.toLowerCase(), positions: [{ tickLower: out, tickUpper: out + 2_000, liquidity: '2000000000000000' }] });
  await open(page, wallet);
  const section = guardiansOf(page); await section.getByRole('button', { name: 'New Guardian', exact: true }).click();
  const form = section.getByRole('form', { name: 'New Guardian', exact: true });
  await choose(form, 'Type', 'Pool Guardian'); await expect(form.getByRole('combobox', { name: 'What to watch: All positions', exact: true })).toBeVisible();
  await form.getByText('Prepare a workflow', { exact: true }).click(); await choose(form, 'Workflow', 'Remove the liquidity');
  await expect(form.getByRole('group', { name: 'Now', exact: true })).toContainText('Out of range');
  await form.getByRole('button', { name: 'Create Guardian', exact: true }).click(); const row = section.getByRole('listitem', { name: 'Pool Guardian', exact: true }); await expect(row).toBeVisible();
  const [rule] = await stored(wallet); expect(rule!.guardian).toMatchObject({ type: 'LIQUIDITY', mode: 'PREPARE', scope: { kind: 'WALLET', networks: [], protocols: [], assets: [] } });
  await check(rule!.rule_id); expect(await occurrencesOf(rule!.rule_id)).toHaveLength(1); await page.reload(); await expect(row).toContainText('Action available'); await expect(row).toContainText('Out of range');
  // Phone and desktop, light and dark: nothing is wider than the window, with everything of the row open.
  await row.getByRole('button', { name: 'Details', exact: true }).click(); await row.getByRole('button', { name: 'Edit', exact: true }).click(); await expect(row.getByRole('form', { name: 'Edit Guardian', exact: true })).toBeVisible();
  for (const theme of ['light', 'dark'] as const) { await page.setViewportSize({ width: 1440, height: 900 }); await chooseTheme(page, theme); for (const width of [1440, 768, 390, 320]) { await page.setViewportSize({ width, height: 844 }); expect(await fits(page), `${theme} at ${width}px`).toBe(true); } }
  await page.setViewportSize({ width: 1440, height: 900 }); await row.getByRole('form', { name: 'Edit Guardian', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click();

  await row.getByRole('button', { name: 'Prepare workflow', exact: true }).click(); const prepared = row.getByRole('group', { name: 'Prepared workflow', exact: true });
  await expect(prepared).toContainText('Remove all liquidity from'); await expect(prepared).toContainText('You get back'); await prepared.getByRole('button', { name: 'Open in Build', exact: true }).click();
  await expect(page).toHaveURL(/\/app$/); await expect(page.locator('[data-appv2] [data-canvas="open"]')).toBeVisible();
  const steps = (JSON.parse(await readWorkflowIr(page)) as { nodes: { actionType: string }[] }).nodes.filter(node => !node.actionType.startsWith('mock-')); expect(steps).toHaveLength(1);
  expect(JSON.stringify(steps[0])).toContain(seeded.tokenIds[0]!); expect((await walletRequests(page)).filter(method => /sendTransaction|signTypedData|signTransaction/i.test(method))).toEqual([]);
  networkGuard.assertClean();
});

test('without a wallet the page says the one thing to do, on a phone too', async ({ page, networkGuard }) => {
  await page.goto('/app/agents'); await expect(guardiansOf(page)).toContainText('Connect a wallet to create a Guardian.'); await expect(guardiansOf(page).getByRole('button')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Connect an agent', exact: true })).toBeVisible(); await page.setViewportSize({ width: 320, height: 640 }); expect(await fits(page)).toBe(true); networkGuard.assertClean();
});
