// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: Automations in a real browser, under `next start` on the embedded PostgreSQL runtime, with the FIXTURE price
 * source, the deterministic test clock of the bearer-only scheduler endpoint and the synthetic loopback Base Sepolia read harness
 * (nothing reaches a price provider, a chat or a public chain; no transaction is ever sent):
 *
 *   the owner proves a wallet → creates a weekly DCA ("Every Monday 09:00 Europe/Lisbon, buy 50 USDC of WETH, ask me each time") →
 *   it is ACTIVE → the scheduler, at the test clock's slot, creates ONE occurrence → "Waiting for you" → Review in FloFi → /approve
 *   ("FROM FLOFI AUTOMATIONS", nothing authorized) → Load proposal (the exact workflow, PR #72) → a reload re-opens it for the same
 *   wallet, and PR #72's recovery by reference restores it for that claimant only, reissuing nothing → Continue to simulation →
 *   FloFi's own Simulate and Strategy Manifest Review are reached → the spec
 *   stops before approving: no wallet transaction or typed-data signature was ever requested.
 *
 * And a price trigger ("If ETH falls below $3,000, ask me to buy 100 USDC") fires once on the crossing, never again while the price stays
 * below; a BTC purchase shows FloFi's honest capability blocker.
 */
import { readFile } from 'node:fs/promises';
import { replayProviderLogos } from './asset-logo-replay';
import { hashArtifactBytes } from '@defi-workflow-engine/workflow-contracts';
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet.ts';
import { assertAutomationHarness, dispatch, occurrencesOf, query, ruleOf, setPrices, chooseCardOption, chooseCardTime, expectCardTime, allowEdits, conditionCard, conditionField, expressionOf } from './automation-fixtures';
import { test, expect, expectAutomationSession, readWorkflowIr } from './fixtures';
import { installJourneyWallet, walletRequests } from './journey-fixtures';
import type { Page } from '@playwright/test';
import { openV2Canvas, revealCanvas, addStep } from './app-origin';

const SIGNING = ['eth_sendTransaction', 'eth_sendRawTransaction', 'eth_signTypedData_v4', 'eth_signTransaction'];
/** BUILD-SOLANA-TRANSFER-UX-001: the proof reuses the wallet already connected in this browser (no selector); it signs the sign-in message. */
async function proveOwner(page: Page, account: string) {
  await page.goto('/app/automations');
  await expect(page.locator('[data-appv2]')).toBeVisible();
  const workspace = page.getByRole('region', { name: 'Automations', exact: true });
  await expectAutomationSession(page, workspace, account);
  // V2-QA-020: the workspace (and its "Create an automation" heading) now opens before the proof, so the proof is done only once the server
  // accepts the session, which the workspace states.
  await expect(workspace).toContainText('Wallet session verified');
  await expect(workspace.getByRole('heading', { name: 'Create an automation', exact: true })).toBeVisible();
  return workspace;
}
const form = (page: Page) => page.getByRole('form', { name: 'Create an automation', exact: true });

test.describe('BUILD-AUTOMATION-001 Automations (fixture prices, test clock, loopback reads; no transaction)', () => {
  test.beforeAll(() => assertAutomationHarness());

  test('weekly DCA → due by the test clock → one pending proposal → Review in FloFi → the owner’s Simulate and Review; nothing signed', async ({ page, networkGuard }) => {
    test.setTimeout(120_000);
    const owner = createTestWallet(), errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await installJourneyWallet(page, [owner], { chain: '0x14a34' });
    const workspace = await proveOwner(page, owner.address);

    // 1–3. Create the weekly DCA; it is ACTIVE and asks before every execution.
    await expect(form(page)).toHaveCount(0);
    await workspace.screenshot({ path: '/tmp/flofi-ux004-automations-landing.png' });
    await workspace.getByRole('button', { name: /Recurring buy/ }).click();
    const f = form(page);
    await expect(f.getByRole('heading', { name: 'What do you want to do?', exact: true })).toBeVisible();
    await expect(f.getByRole('button', { name: 'Create automation', exact: true })).toHaveCount(0);
    await f.getByRole('textbox', { name: 'Name', exact: true }).fill('Weekly ETH');
    await f.getByLabel('Network', { exact: true }).selectOption('base-sepolia');
    await f.getByRole('textbox', { name: 'Amount (USDC)', exact: true }).fill('50');
    await f.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(f.getByRole('heading', { name: 'When should it happen?', exact: true })).toBeVisible();
    await f.getByLabel('Day', { exact: true }).selectOption('1');
    await f.getByLabel('Time', { exact: true }).fill('09:00');
    // Brazil, Lisbon and UTC are one press away; the field takes any other zone, and both always say the same one.
    const zone = f.getByRole('group', { name: 'Time zone', exact: true }), typed = f.getByRole('combobox', { name: 'Time zone', exact: true });
    await zone.getByRole('radio', { name: 'UTC', exact: true }).check(); await expect(typed).toHaveValue('UTC');
    await typed.fill('Europe/Lisbon'); await expect(zone.getByRole('radio', { name: 'Lisbon', exact: true })).toBeChecked();
    await f.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(f.getByRole('heading', { name: 'Review and authorize', exact: true })).toBeVisible();
    await zone.getByRole('radio', { name: 'UTC', exact: true }).check(); await expect(f).toContainText('Every Monday at 09:00 (UTC)');
    await zone.getByRole('radio', { name: 'Lisbon', exact: true }).check();
    await expect(f).toContainText('Every Monday at 09:00 (Europe/Lisbon)');
    await expect(f).toContainText('Prepare 50 USDC → WETH on Base Sepolia');
    // P0 approved UX (board 12): the route's slippage reads as "Max price difference" in percent (100 bps = 1%).
    await expect(f).toContainText('Max price difference1%');
    // Owner decision of 2026-12-23: figures and short labels. A limit nobody set is not listed, and the mode chosen above says how it runs.
    await expect(workspace.getByRole('radio', { name: 'Ask every time', exact: true })).toBeChecked(); await expect(f).not.toContainText(/Ask me before|Limits bound|manifest review|Not set|Cooldown|Max per execution/);
    await f.screenshot({ path: '/tmp/flofi-ux004-automations-review.png' });
    await f.getByRole('button', { name: 'Create automation', exact: true }).click();
    const card = workspace.getByRole('article', { name: 'Automation Weekly ETH', exact: true });
    await expect(card).toContainText('Active');
    await card.getByText('Details and management', { exact: true }).click();
    await expect(card).toContainText('Every Monday at 09:00 (Europe/Lisbon)');
    await expect(card).toContainText('Prepare 50 USDC → WETH on Base Sepolia');
    await expect(card).toContainText('Max 50 USDC per execution');
    const rule = await ruleOf(owner.address, 'Weekly ETH');
    expect(rule.state).toBe('ACTIVE');
    expect(await occurrencesOf(rule.rule_id)).toEqual([]);

    // 4. The deterministic test clock makes the slot due; a duplicate scheduler call changes nothing; a wrong bearer gets nothing.
    expect((await dispatch(undefined, 'not-the-scheduler-token-at-all')).status).toBe(401);
    const due = new Date(new Date(rule.next_evaluation_at).getTime() + 30_000);
    expect((await dispatch(due)).status).toBe(200);
    expect((await dispatch(due)).status).toBe(200);
    const [occurrence] = await occurrencesOf(rule.rule_id);
    expect(await occurrencesOf(rule.rule_id)).toEqual([{ occurrence_id: expect.stringMatching(/^occ_/), state: 'PENDING_OWNER', trigger_key: expect.stringMatching(/^slot:\d{4}-\d{2}-\d{2}T09:00$/), handoff_id: null }]);

    // 5. The pending proposal appears for the owner.
    await workspace.getByRole('button', { name: 'Refresh', exact: true }).click();
    const pending = workspace.getByRole('article', { name: 'Proposal from Weekly ETH', exact: true });
    await expect(pending).toContainText('Awaiting you');
    await expect(pending).toContainText('Prepare 50 USDC → WETH on Base Sepolia');
    await expect(pending).toContainText('Nothing is authorized yet.');

    // So far the only wallet signature was the owner's sign-in message (the wallet's log resets with the page).
    const beforeReview = await walletRequests(page);
    expect(beforeReview.filter(m => SIGNING.includes(m))).toEqual([]);
    expect(beforeReview.filter(m => m === 'personal_sign')).toHaveLength(1);

    // 6–7. Review in FloFi enters the shared approval flow.
    await pending.getByRole('button', { name: 'Review in FloFi', exact: true }).click();
    await expect(page.getByRole('region', { name: /^Proposal from / })).toHaveCount(0);
    await expect(page).toHaveURL(/\/approve$/);
    const plan = page.locator('[data-canvas="closed"]').getByRole('region', { name: /PLAN · 1 step/i });
    await expect(plan).toBeVisible();
    await expect(page.getByText('Automation provenance')).toHaveCount(0);
    // KAN-146: one line says which automation, operation and date this is, here, after a reload and beside the Canvas.
    const inChat = page.locator('[data-automation-reference="chat"]'), onCanvas = page.locator('[data-automation-reference="canvas"]');
    const named = async (line: typeof inChat) => { await expect(line).toBeVisible(); await expect(line).toContainText('Weekly ETH'); await expect(line).toContainText('50 USDC → WETH'); await expect(line.locator('time')).toHaveText(/^\d{2} [A-Z][a-z]{2} 09:00$/); };
    await named(inChat);
    await expect(page.locator('[data-appv2][data-area="editor"]')).toBeVisible();
    await expect(page.locator('.editor-stepper')).toBeHidden();
    await expect(page.locator('.product-areas')).toHaveCount(0);
    await expect(page.getByRole('main', { name: 'Authorize with your wallet', exact: true })).toHaveCount(0);
    expect(page.url()).not.toContain('flofi_auhs_');
    const handoffOf = () => query<{ handoff_id: string; status: string; requester_kind: string; workflow_hash: string }>('SELECT handoff_id, status, requester_kind, workflow_hash FROM mcp_handoffs WHERE handoff_id = (SELECT handoff_id FROM automation_occurrences WHERE occurrence_id = $1)',
      [occurrence!.occurrence_id]);
    await expect.poll(async () => (await handoffOf())[0]?.status).toBe('APPLIED');
    const applied = (await handoffOf())[0]!;
    const exactWorkflow = await readWorkflowIr(page);
    const workflowHash = hashArtifactBytes('semantic-workflow', new TextEncoder().encode(exactWorkflow));
    expect(workflowHash).toBe(applied.workflow_hash);
    expect(applied).toMatchObject({ status: 'APPLIED', requester_kind: 'AUTOMATION_RULE' });

    // A reload keeps the approval link (only MCP's short-lived session link is consumed on apply): the same proven wallet re-opens its
    // own applied proposal idempotently. PR #72's recovery by the public `apr_` reference restores it for that claimant only. Neither
    // creates an approval or an occurrence, changes the handoff or asks the wallet for anything.
    const unchanged = async () => {
      expect(await handoffOf()).toEqual([applied]);
      expect(await query<{ n: number }>('SELECT count(*)::int AS n FROM mcp_handoffs WHERE requester_kind = $1', ['AUTOMATION_RULE'])).toEqual([{ n: 1 }]);
      expect((await occurrencesOf(rule.rule_id)).map(o => o.occurrence_id)).toEqual([occurrence!.occurrence_id]);
    };
    await page.reload();
    await expect(plan).toBeVisible();
    await named(inChat);
    expect(hashArtifactBytes('semantic-workflow', new TextEncoder().encode(await readWorkflowIr(page)))).toBe(workflowHash);
    await unchanged();
    await page.goto(new URL(`/approve#${applied.handoff_id}`, page.url()).href);
    await expect(plan).toBeVisible();
    await expect(page.getByRole('region', { name: /^Proposal from / })).toHaveCount(0);
    await unchanged();
    // FloFi's own fresh simulation of the re-opened proposal (no owner click is needed for this read-only step).
    await expect(plan).toContainText('0.025 WETH', { timeout: 30_000 });
    // The existing navigation opens Review without accepting it. Stop before the wallet action.
    await plan.locator('[data-lifecycle-action="review-operation"]').click();
    const authorize = plan.locator('.chat-step-action [data-lifecycle-action="approve"]');
    await expect(authorize).toBeEnabled();
    await expect(authorize).toHaveAttribute('data-lifecycle-action', 'approve');
    await expect(page.locator('[data-lifecycle-action="approve"]')).toHaveCount(1);

    // KAN-146: beside the Canvas the same line also says where the occurrence stands; on a phone the Canvas shows it, and the way back to the conversation keeps it.
    const viewport = page.viewportSize()!;
    await page.locator('[data-open-canvas]').click();
    await named(inChat); await expect(inChat).toContainText(/Waiting for your review|Ready to authorize/); await expect(onCanvas).toBeHidden();
    if (process.env.FLOFI_SHOTS) await page.screenshot({ path: `${process.env.FLOFI_SHOTS}/canvas-desktop.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await named(onCanvas); await expect(onCanvas).toContainText(/Waiting for your review|Ready to authorize/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (process.env.FLOFI_SHOTS) await page.screenshot({ path: `${process.env.FLOFI_SHOTS}/canvas-phone.png` });
    await page.locator('[data-canvas-close]').click();
    await named(inChat); await expect(plan).toBeVisible();
    if (process.env.FLOFI_SHOTS) await page.screenshot({ path: `${process.env.FLOFI_SHOTS}/chat-phone.png` });
    await page.setViewportSize(viewport);
    await expect(authorize).toBeEnabled();

    // 8. No automatic signature: on /approve, through Simulate and the offered Review nothing was signed or sent (the session was already proven).
    const requests = await walletRequests(page);
    expect(requests.filter(m => SIGNING.includes(m) || m === 'personal_sign')).toEqual([]);
    // The scheduler marks the occurrence COMPLETED once the proposal is in the owner's workflow.
    expect((await dispatch(due)).status).toBe(200);
    expect((await occurrencesOf(rule.rule_id))[0]!.state).toBe('COMPLETED');
    expect(errors).toEqual([]);
    networkGuard.assertClean();
  });

  test('price trigger fires once on the crossing; BTC purchases show the honest capability blocker', async ({ page, networkGuard }) => {
    test.setTimeout(90_000);
    const owner = createTestWallet();
    await installJourneyWallet(page, [owner], { chain: '0x14a34' });
    const workspace = await proveOwner(page, owner.address);
    await workspace.getByRole('button', { name: /Recurring buy/ }).click();
    const f = form(page);
    // This deployment does not admit Bitcoin. No other asset or network may be substituted.
    await f.getByLabel('Asset', { exact: true }).selectOption('BTC');
    await expect(f).toContainText('Bitcoin automation requires an enabled Relay route, a stablecoin and a recipient.');
    await expect(f.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
    await expect(f.getByRole('button', { name: 'Create automation', exact: true })).toHaveCount(0);
    // KAN-114: the same routine deposits in Aave V3. Nothing is chosen for the person, and a market this deployment does not hand over is named as such, never replaced by a trade or a test network.
    await f.getByLabel('Prepare', { exact: true }).selectOption('SUPPLY');
    await expect(f).toContainText('Recurring deposit');
    await expect(f.getByLabel('Network', { exact: true }).locator('option')).toHaveText(['Choose a network', 'Ethereum — not available here', 'Base — not available here', 'Arbitrum One — not available here']);
    await expect(f.getByLabel('Side', { exact: true })).toHaveCount(0);
    await expect(f.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
    await workspace.getByRole('button', { name: 'Close', exact: true }).click();
    await workspace.getByRole('button', { name: /Price trigger/ }).click();
    await f.getByRole('textbox', { name: 'Name', exact: true }).fill('ETH dip');
    // BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: the asset is what the rule trades; Base Sepolia trades WETH, whose price is ETH's.
    await f.getByLabel('Watched asset', { exact: true }).selectOption('WETH');
    await f.getByRole('textbox', { name: 'Amount (USDC)', exact: true }).fill('100');
    await f.getByRole('button', { name: 'Continue', exact: true }).click();
    await f.getByLabel('Condition', { exact: true }).selectOption('PRICE_BELOW');
    await f.getByRole('textbox', { name: 'Threshold (USD)', exact: true }).fill('3000');
    await f.getByRole('combobox', { name: 'Time zone', exact: true }).fill('Europe/Lisbon');
    await f.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(f.getByRole('heading', { name: 'Review and authorize', exact: true })).toBeVisible();
    await expect(f).toContainText('Price falls below $3000');
    await expect(f).toContainText('Prepare 100 USDC → WETH on Base Sepolia');
    await f.getByRole('button', { name: 'Create automation', exact: true }).click();
    const card = workspace.getByRole('article', { name: 'Automation ETH dip', exact: true });
    await card.getByText('Details and management', { exact: true }).click();
    await expect(card).toContainText('If ETH falls below $3,000 · checked every 15 min');
    const rule = await ruleOf(owner.address, 'ETH dip');

    // Above the threshold: armed. Below: one proposal. Still below on later checks: none more.
    await setPrices({ ETH: '3100' });
    let at = new Date(new Date(rule.next_evaluation_at).getTime() + 1_000);
    expect((await dispatch(at)).status).toBe(200);
    for (const price of ['2950', '2900', '2800']) {
      await setPrices({ ETH: price });
      at = new Date(Math.ceil((at.getTime() + 1) / 900_000) * 900_000 + 1_000);
      expect((await dispatch(at)).status).toBe(200);
    }
    expect((await occurrencesOf(rule.rule_id)).map(o => o.trigger_key)).toEqual(['price:1']);
    await workspace.getByRole('button', { name: 'Refresh', exact: true }).click();
    const pending = workspace.getByRole('article', { name: 'Proposal from ETH dip', exact: true });
    await expect(pending).toContainText('If ETH falls below $3,000 — met: ETH $2,950 · fixture · MOCKED');
    await expect(pending).toContainText('Prepare 100 USDC → WETH on Base Sepolia');
    await card.getByRole('button', { name: 'History', exact: true }).click();
    const history = workspace.getByRole('region', { name: 'History of ETH dip', exact: true });
    await expect(history).toContainText('Triggered — proposal created');
    await expect(history).toContainText('Condition still met — no new proposal');
    await expect(history).toContainText('Evaluations and proposals are not transaction evidence.');
    // Dismissing ends it; nothing was signed.
    await pending.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await expect(workspace.getByRole('article', { name: 'Proposal from ETH dip', exact: true })).toHaveCount(0);
    expect((await occurrencesOf(rule.rule_id))[0]!.state).toBe('DISMISSED');
    expect((await walletRequests(page)).filter(m => SIGNING.includes(m))).toEqual([]);
    networkGuard.assertClean();
  });

  test('a proven wallet reuses its session on navigation and reload; Create with FloFi Chat opens the primary chat entry without signing', async ({ page, networkGuard }) => {
    const owner = createTestWallet();
    await installJourneyWallet(page, [owner], { chain: '0x14a34' });
    await proveOwner(page, owner.address);
    expect((await walletRequests(page)).filter(m => m === 'personal_sign')).toHaveLength(1);
    await page.goto('/app/dashboard');
    await page.goto('/app/automations');
    const workspace = page.getByRole('region', { name: 'Automations', exact: true });
    await expect(workspace.getByRole('heading', { name: 'Create an automation', exact: true })).toBeVisible();
    await expect(workspace).toContainText('Wallet session verified');
    await expect(workspace.getByRole('button', { name: /^(Connect wallet and prove ownership|Verify wallet)$/ })).toHaveCount(0);
    expect((await walletRequests(page)).filter(m => SIGNING.includes(m) || m === 'personal_sign')).toEqual([]);
    await page.reload();
    await expect(workspace.getByRole('heading', { name: 'Create an automation', exact: true })).toBeVisible();
    await expect(workspace.getByRole('button', { name: /^(Connect wallet and prove ownership|Verify wallet)$/ })).toHaveCount(0);
    expect((await walletRequests(page)).filter(m => SIGNING.includes(m) || m === 'personal_sign')).toEqual([]);
    // P0 approved UX (board 12): "Prefer to describe? Create with chat" opens the Chat entry.
    await workspace.getByRole('button', { name: 'Create with chat', exact: true }).click();
    await expect(page.locator('[data-appv2][data-area="chat"] textarea')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Build on the canvas' })).toBeVisible();
    expect((await walletRequests(page)).filter(m => SIGNING.includes(m) || m === 'personal_sign')).toEqual([]);
    networkGuard.assertClean();
  });

  // BUILD-FLOFI-AUTOMATION-CANVAS-001: the Canvas's Automation card is one more interface of the same engine. One rule row backs the card, the
  // Automations page and every later change; creating, saving, pausing and cancelling ask the wallet for nothing.
  test('Canvas Automation card: creates one canonical automation, shows the page’s changes, and manages it; nothing signed', async ({ page, networkGuard }) => {
    await replayProviderLogos(page);
    test.setTimeout(120_000);
    const owner = createTestWallet(), errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await installJourneyWallet(page, [owner], { chain: '0x14a34' });
    await proveOwner(page, owner.address);
    const rules = () => query<{ rule_id: string; state: string; kind: string; proposal_id: string | null }>(
      "SELECT rule_id, state, kind, definition->'proposal'->>'id' AS proposal_id FROM automation_rules WHERE owner_account = $1 ORDER BY created_at", [owner.address.toLowerCase()]);

    // 1. The card is in the Canvas's own action list; adding it adds no workflow step and offers no Simulate or Execute.
    await openV2Canvas(page);
    await addStep(page, 'Automation');
    const card = page.getByRole('group', { name: 'Automation', exact: true });
    await expect(card).toBeVisible();
    await page.getByRole('button', { name: 'Add step', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: 'Automation', exact: true })).toBeDisabled();
    await page.keyboard.press('Escape');
    expect(JSON.parse(await readWorkflowIr(page)).nodes).toEqual([]);
    const create = page.getByRole('button', { name: 'Create automation', exact: true });
    await expect(create).toBeDisabled();
    // The Editor's one primary action is the automation's own: no Simulate, Review, Authorize or Execute action is offered beside it.
    await expect(page.locator('button[data-lifecycle-action]')).toHaveCount(1);
    await expect(page.locator('button[data-lifecycle-action]')).toHaveAttribute('data-lifecycle-action', 'automation-create');
    await expect(page.getByRole('button', { name: /^(Simulate workflow|Review operation|Authorize in wallet|Authorize workflow)$/ })).toHaveCount(0);

    // 2. Its three types are the engine's; a recurring purchase needs an operation, a daily watch has none.
    // BUILD-FLOFI-UX-POLISH-001 (P07): each type in full, as a choice of its own.
    await expect(card.getByRole('group', { name: 'Type', exact: true }).getByRole('radio')).toHaveCount(3);
    await expect(card.getByRole('group', { name: 'Type', exact: true }).locator('label')).toHaveText(['Recurring buy', 'Price trigger', 'Daily watch']);
    await card.getByLabel('Name', { exact: true }).fill('Canvas watch');
    await expect(card).toContainText('Connect the Automation card to the operation it should prepare.');
    // The same side panel as a swap. Browsing alone changes nothing, a row applies immediately without submitting this form.
    const picker = page.getByRole('dialog', { name: 'Select a token', exact: true });
    await card.getByLabel('Token', { exact: true }).click();
    await expect(picker.getByRole('searchbox')).toBeVisible();
    await picker.getByRole('button', { name: 'Hide token picker' }).click();
    await expect(picker).toHaveCount(0);
    await card.getByRole('radio', { name: 'Price trigger', exact: true }).check();
    const asset = card.getByLabel('Asset', { exact: true });
    await asset.click();
    await picker.getByRole('button', { name: /^Choose network: / }).click();
    await picker.getByRole('menuitemradio', { name: 'Bitcoin', exact: true }).click();
    await picker.locator('[data-picker-row]').filter({ hasText: 'BTC' }).click();
    await expect(picker).toHaveCount(0);
    await expect(asset).toContainText('BTC');
    expect(await rules()).toHaveLength(0);
    // P03: each condition as its direction and unit, named in full; the target follows it (a price, or a change from a reference price).
    const condition = card.getByRole('combobox', { name: /^Condition: / });
    await expect(condition).toHaveText('$'); await expect(condition).toHaveAccessibleName('Condition: Price falls below');
    // A description typed with its spaces reaches its own option, never the first one.
    await condition.focus(); await page.keyboard.type('price rises a'); await page.keyboard.press('Enter');
    await expect(condition).toHaveAccessibleName('Condition: Price rises above');
    await condition.click();
    await expect(card.getByRole('option')).toHaveText([/\$/, /\$/, /%/, /%/]);
    await card.getByRole('option', { name: 'Price rises by a percentage', exact: true }).hover();
    await expect(card.getByText('Price rises by a percentage', { exact: true })).toBeVisible();
    await expect(card.getByLabel('Target price (USD)', { exact: true })).toBeVisible();
    await card.getByRole('option', { name: 'Price rises by a percentage', exact: true }).click();
    await expect(condition).toHaveAccessibleName('Condition: Price rises by a percentage');
    await expect(card.getByLabel('Target price (USD)', { exact: true })).toHaveCount(0);
    for (const label of ['Reference price (USD)', 'Target change (%)']) await expect(card.getByLabel(label, { exact: true })).toBeVisible();
    await card.getByRole('radio', { name: 'Daily watch', exact: true }).check();
    await chooseCardOption(card, 'Frequency', 'Daily');
    await chooseCardTime(card, '08:30');
    // BUILD-FLOFI-PRODUCT-FIX-008 (P02): a watch starts empty and takes up to three assets from the Canvas's own token selector, Bitcoin among them.
    const watched = card.locator('[data-watch-asset]'), add = card.getByRole('button', { name: 'Add asset', exact: true });
    await expect(card).toContainText('Choose at least one asset to watch.');
    await expect(card.getByRole('checkbox')).toHaveCount(0);
    await expect(create).toBeDisabled();
    for (const [symbol, name] of [['BTC', 'Bitcoin'], ['SOL', 'Solana'], ['ETH', 'Ethereum']]) {
      await add.click();
      await picker.getByRole('searchbox').fill(symbol!);
      await picker.locator('[data-picker-row]').filter({ hasText: name! }).first().click();
      await expect(picker).toHaveCount(0);
    }
    // Three at most: the next one replaces or follows a removal.
    await expect(watched).toHaveText(['BTC', 'SOL', 'ETH']);
    await expect(add).toHaveCount(0);
    // The keyboard returns to the asset whose replacement was cancelled, never to another one.
    await card.getByRole('button', { name: 'Replace SOL', exact: true }).click(); await page.keyboard.press('Escape');
    await expect(card.getByRole('button', { name: 'Replace SOL', exact: true })).toBeFocused();
    await card.getByRole('button', { name: 'Remove SOL', exact: true }).click();
    await expect(watched).toHaveText(['BTC', 'ETH']);
    await card.getByRole('button', { name: 'Replace ETH', exact: true }).click();
    // An asset already watched is not offered again.
    await expect(picker.locator('[data-picker-row]').filter({ hasText: 'Bitcoin' })).toHaveCount(0);
    await picker.locator('[data-picker-row]').filter({ hasText: 'Solana' }).first().click();
    await expect(watched).toHaveText(['BTC', 'SOL']);
    // P07: Brazil, Lisbon or UTC.
    await expect(card.getByRole('group', { name: 'Time zone', exact: true }).locator('label')).toHaveText(['Brazil', 'Lisbon', 'UTC']);
    await card.getByRole('radio', { name: 'Lisbon', exact: true }).check();
    await expect(create).toBeEnabled();

    // 3. The configuration survives a reload; nothing exists on the server until it is created.
    await openV2Canvas(page, true);
    await expect(card.getByLabel('Name', { exact: true })).toHaveValue('Canvas watch');
    await expect(card.getByRole('radio', { name: 'Daily watch', exact: true })).toBeChecked();
    await expect(card.getByRole('radio', { name: 'Lisbon', exact: true })).toBeChecked();
    await expect(watched).toHaveText(['BTC', 'SOL']); await expectCardTime(card, '08:30');
    expect(await rules()).toEqual([]);

    // 4. Create: ONE rule in the engine's own table, under the card's key. It is the Automations page's rule.
    await create.click();
    await expect(card).toHaveAttribute('data-automation-state', 'ACTIVE');
    await expect(page.locator('[data-automation-action="status"]')).toContainText('Automation active');
    const [rule] = await rules();
    expect(await rules()).toEqual([{ rule_id: expect.any(String), state: 'ACTIVE', kind: 'DAILY_WATCH', proposal_id: expect.stringMatching(/^canvas\.[a-f0-9]{24}$/) }]);
    expect(await query('SELECT definition->\'watch\' AS watch FROM automation_rules WHERE rule_id = $1', [rule!.rule_id])).toEqual([{ watch: { assets: ['BTC', 'SOL'] } }]);
    await openV2Canvas(page, true);
    await expect(card).toHaveAttribute('data-automation-state', 'ACTIVE');
    await expect(card).toContainText('Canvas watch');
    await expect(create).toHaveCount(0);
    expect(await rules()).toHaveLength(1);

    // 5. A schedule change is the engine's own replacement of that rule (the old one archived): still one live automation.
    await chooseCardTime(card, '10:15');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(card).toContainText('Schedule updated.');
    const after = await rules();
    expect(after.map(r => r.state)).toEqual(['ARCHIVED', 'ACTIVE']);
    expect(after[0]!.rule_id).toBe(rule!.rule_id);

    // 6. The Automations page shows the same rule; a change made there is what the Canvas shows next.
    await page.goto('/app/automations');
    const workspace = page.getByRole('region', { name: 'Automations', exact: true });
    const listed = workspace.getByRole('article', { name: 'Automation Canvas watch', exact: true }).first();
    await expect(listed).toContainText('Active');
    await listed.getByText('Details and management', { exact: true }).click();
    await expect(listed).toContainText('Every day at 10:15 (Europe/Lisbon)');
    await listed.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(listed).toContainText('Paused');
    await listed.getByRole('button', { name: 'Open in Canvas', exact: true }).click();
    await revealCanvas(page);
    await expect(card).toHaveAttribute('data-automation-state', 'PAUSED');
    await expectCardTime(card, '10:15');
    await expect(card.getByRole('radio', { name: 'Lisbon', exact: true })).toBeDisabled();
    expect((await rules()).map(r => r.state)).toEqual(['ARCHIVED', 'PAUSED']);

    // 7. Resume and cancel from the card are the engine's own state changes of that same rule.
    await card.getByRole('button', { name: 'Resume', exact: true }).click();
    await expect(card).toHaveAttribute('data-automation-state', 'ACTIVE');
    await card.getByRole('button', { name: 'Cancel automation', exact: true }).click();
    await expect(card).toHaveAttribute('data-automation-state', 'ARCHIVED');
    expect((await rules()).map(r => r.state)).toEqual(['ARCHIVED', 'ARCHIVED']);
    expect(await query<{ n: number }>('SELECT count(*)::int AS n FROM automation_occurrences WHERE rule_id = ANY($1)', [(await rules()).map(r => r.rule_id)])).toEqual([{ n: 0 }]);

    // 8. Nothing was signed or sent after the owner's sign-in.
    expect((await walletRequests(page)).filter(m => SIGNING.includes(m))).toEqual([]);
    expect(errors).toEqual([]);
    networkGuard.assertClean();
  });

  test('chat home and Create in Canvas open a single automation without a chat turn', async ({ page, networkGuard }) => {
    const owner = createTestWallet();
    await installJourneyWallet(page, [owner], { chain: '0x14a34' });
    await page.goto('/app');
    const card = page.locator('.react-flow__node-automation');
    const home = page.locator('[data-home-automation]');
    await expect(home).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(home).toBeInViewport();
    await home.click();
    await expect(card).toBeVisible();
    await expect(card).toHaveCount(1);
    await page.setViewportSize({ width: 1280, height: 850 });
    const workspace = await proveOwner(page, owner.address);
    await expect(workspace.getByText('Availability and prices')).toHaveCount(0);
    await expect(workspace.getByText('Notification settings')).toHaveCount(0);
    await expect(workspace.getByRole('heading', { name: 'Notifications', exact: true })).toBeVisible();
    await workspace.getByRole('button', { name: 'Create in Canvas' }).click();
    await expect(card).toBeVisible();
    await expect(card).toHaveCount(1);
    expect((await walletRequests(page)).filter(m => SIGNING.includes(m))).toEqual([]);
    networkGuard.assertClean();
  });

  /**
   * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P11, P07): connecting Telegram from the page. This profile serves no chat, so the bot's side is stood in for at the
   * page's own requests: the server's refusal becomes a code, its overview says when Telegram linked it (the real webhook, code and link are proven on
   * PostgreSQL in `src/automations/account-notifications.pg.test.ts`), and the new tab is recorded instead of opened (nothing reaches Telegram).
   */
  test('Telegram: Connect opens the bot in a new tab, this page keeps the draft and shows the link by itself, and it reconnects after a disconnect', async ({ page, networkGuard }) => {
    const owner = createTestWallet(), codes = ['AAAA-BBBB-CCCC', 'DDDD-EEEE-FFFF'], bot = (code: string) => `https://t.me/FloFiAppBot?start=auto_${code}`;
    let linked = false, issued = 0;
    await installJourneyWallet(page, [owner], { chain: '0x14a34' });
    await page.addInitScript(() => {
      const tabs = window as unknown as { openedTabs: string[]; refuseTabs?: boolean };
      tabs.openedTabs = [];
      window.open = () => tabs.refuseTabs ? null : { closed: false, opener: null, close() {}, location: { replace(url: string) { tabs.openedTabs.push(url); } } } as unknown as Window;
    });
    const opened = () => page.evaluate(() => (window as unknown as { openedTabs: string[] }).openedTabs);
    await page.route('**/api/automations/overview*', async route => {
      const response = await route.fetch(), body = await response.json() as { value?: { overview?: { value?: { telegram: unknown } } } };
      if (body.value?.overview?.value) body.value.overview.value.telegram = { available: true, linked: linked ? { expiresAt: '2099-01-01T00:00:00.000Z', scope: 'WALLET' } : null, account: null };
      await route.fulfill({ response, json: body });
    });
    await page.route('**/app/automations', async route => {
      if (route.request().method() !== 'POST' || !route.request().headers()['next-action']) return route.fallback();
      const response = await route.fetch();
      let body = await response.text();
      if (body.includes('AUTOMATION_CHAT_NOTIFICATIONS_UNAVAILABLE')) {
        const code = codes[issued++]!;
        body = body.replace('{"ok":false,"code":"AUTOMATION_CHAT_NOTIFICATIONS_UNAVAILABLE"}',
          JSON.stringify({ ok: true, value: { code, command: `automations ${code}`, expiresAt: new Date(Date.now() + 600_000).toISOString(), scope: 'WALLET' } }));
      } else if (body.includes('"unlinked":false')) { linked = false; body = body.replace('"unlinked":false', '"unlinked":true'); }
      await route.fulfill({ response, body });
    });
    const workspace = await proveOwner(page, owner.address), notifications = workspace.getByRole('region', { name: 'Notifications', exact: true });
    const connect = notifications.getByRole('button', { name: 'Connect Telegram', exact: true }), disconnect = notifications.getByRole('button', { name: 'Disconnect Telegram', exact: true });
    // P07: one card. Of everything around the section's text up to the page itself, exactly one element draws a border.
    expect(await notifications.getByText('always on').evaluate(node => { let borders = 0;
      for (let e = node.parentElement; e && !e.classList.contains('automations'); e = e.parentElement) if (parseFloat(getComputedStyle(e).borderTopWidth) > 0) borders++;
      return borders; })).toBe(1);

    // An automation half written when the person decides to connect.
    await workspace.getByRole('button', { name: /Recurring buy/ }).click();
    const name = form(page).getByRole('textbox', { name: 'Name', exact: true });
    await name.fill('Draft stays');
    await connect.click();
    // Straight to the bot. Nothing is said here: no code, no steps, no link.
    await expect.poll(opened).toEqual([bot(codes[0]!)]);
    await expect(notifications).not.toContainText('AAAA-BBBB-CCCC');
    await expect(notifications.getByRole('link')).toHaveCount(0);
    // Pressed again: the same code in another tab. This page never left.
    await connect.click();
    await expect.poll(opened).toEqual([bot(codes[0]!), bot(codes[0]!)]);
    expect(issued).toBe(1);
    // Start, in Telegram. Nothing is pressed here.
    linked = true;
    await expect(disconnect).toBeVisible({ timeout: 15_000 });
    await expect(name).toHaveValue('Draft stays');

    // Disconnect, then connect again in a browser that refuses the tab: a new code, and the same link here to tap.
    await disconnect.click();
    await expect(connect).toBeVisible();
    await page.evaluate(() => { (window as unknown as { refuseTabs: boolean }).refuseTabs = true; });
    await connect.click();
    await expect(notifications.getByRole('link', { name: 'Open Telegram', exact: true })).toHaveAttribute('href', bot(codes[1]!));
    await expect(notifications).not.toContainText('DDDD-EEEE-FFFF');
    await expect(connect).toBeEnabled();
    await expect(name).toHaveValue('Draft stays');
    await expect(page).toHaveURL(/\/app\/automations$/);
    expect(await opened()).toHaveLength(2);
    networkGuard.assertClean();
  });

  /** BUILD-FLOFI-PRODUCT-FIX-009 (P04): the clock on the Canvas is a second way to the one card "Add step" adds, never a second card. */
  test('Canvas Automation card: the clock shortcut opens the one card and brings it into view, on a desktop and on a phone', async ({ page, networkGuard }) => {
    const owner = createTestWallet();
    await installJourneyWallet(page, [owner], { chain: '0x14a34' });
    await openV2Canvas(page);
    const card = page.locator('.react-flow__node-automation');
    const clock = page.locator('[data-automation-shortcut]');
    const inView = () => card.evaluate(node => { const box = node.getBoundingClientRect(), canvas = node.closest('.build-flow-surface')!.getBoundingClientRect();
      return box.top >= canvas.top - 1 && box.bottom <= canvas.bottom + 1 && box.left >= canvas.left - 1 && box.right <= canvas.right + 1; });
    await expect(clock).toHaveAccessibleName('Add automation');
    // The design system's round control in the primary blue, at the Canvas's top right, inside it; its tooltip says the same words.
    expect(await clock.evaluate(button => { const style = getComputedStyle(button), box = button.getBoundingClientRect(); return [box.width, box.height, parseFloat(style.borderTopLeftRadius) >= 20, style.backgroundColor, style.color]; }))
      .toEqual([40, 40, true, 'rgb(35, 67, 217)', 'rgb(255, 255, 255)']);
    await clock.hover();
    await expect(page.locator('[data-automation-shortcut] + [aria-hidden]')).toHaveText('Add automation');
    await expect(page.locator('[data-automation-shortcut] + [aria-hidden]')).toHaveCSS('visibility', 'visible');
    await clock.click();
    await expect(card).toHaveCount(1);
    await expect.poll(inView).toBe(true);
    // The same option stays in "Add step", which adds no second one; the clock now shows the card.
    await page.getByRole('button', { name: 'Add step', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: 'Automation', exact: true })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(clock).toHaveAccessibleName('Show the automation card');
    // Out of view (the Canvas dragged away), one press brings it back; repeated presses never add another.
    const canvas = (await page.locator('.build-flow-surface').boundingBox())!;
    await page.mouse.move(canvas.x + canvas.width - 80, canvas.y + 300);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(canvas.x + 20, canvas.y + 320, { steps: 8 });
    await page.mouse.up({ button: 'middle' });
    await expect.poll(inView).toBe(false);
    await clock.dblclick();
    await expect.poll(inView).toBe(true);
    await expect(card).toHaveCount(1);
    // On a phone it keeps its place and size of touch, whole on screen.
    await page.setViewportSize({ width: 390, height: 844 });
    await clock.click();
    await expect.poll(inView).toBe(true);
    expect(await clock.evaluate(button => { const box = button.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth && box.width === box.height; })).toBe(true);
    await expect(card).toHaveCount(1);
    // The card's own sign-in message (no authority over funds) is all the wallet may be asked, as for the card "Add step" opens.
    expect((await walletRequests(page)).filter(method => SIGNING.includes(method))).toEqual([]);
    networkGuard.assertClean();
  });

  test('Canvas Automation card: opens an automation made on the Automations page and reviews its proposal through /approve', async ({ page, networkGuard }) => {
    test.setTimeout(120_000);
    const owner = createTestWallet();
    await installJourneyWallet(page, [owner], { chain: '0x14a34' });
    const workspace = await proveOwner(page, owner.address);
    await workspace.getByRole('button', { name: /Recurring buy/ }).click();
    const f = form(page);
    await f.getByRole('textbox', { name: 'Name', exact: true }).fill('Page DCA');
    await f.getByLabel('Network', { exact: true }).selectOption('base-sepolia');
    await f.getByRole('textbox', { name: 'Amount (USDC)', exact: true }).fill('50');
    await f.getByRole('button', { name: 'Continue', exact: true }).click();
    await f.getByLabel('Day', { exact: true }).selectOption('1');
    await f.getByLabel('Time', { exact: true }).fill('09:00');
    await f.getByRole('combobox', { name: 'Time zone', exact: true }).fill('Europe/Lisbon');
    await f.getByRole('button', { name: 'Continue', exact: true }).click();
    await f.getByRole('button', { name: 'Create automation', exact: true }).click();
    const listed = workspace.getByRole('article', { name: 'Automation Page DCA', exact: true });
    await expect(listed).toContainText('Active');
    const rule = await ruleOf(owner.address, 'Page DCA');
    // The existing scheduler evaluates it: one proposal.
    expect((await dispatch(new Date(new Date(rule.next_evaluation_at).getTime() + 30_000))).status).toBe(200);
    expect((await occurrencesOf(rule.rule_id)).map(o => o.state)).toEqual(['PENDING_OWNER']);

    // Open in Canvas: the card shows the rule's actual configuration, operation and pending proposal. Nothing is created or changed.
    await listed.getByText('Details and management', { exact: true }).click();
    await listed.getByRole('button', { name: 'Open in Canvas', exact: true }).click();
    await revealCanvas(page);
    const card = page.getByRole('group', { name: 'Automation', exact: true });
    await expect(card).toHaveAttribute('data-automation-state', 'ACTIVE');
    await expect(card).toContainText('Page DCA');
    await expect(card).toContainText('Prepare 50 USDC → WETH on Base Sepolia');
    await expect(card).toContainText('1 pending proposal(s)');
    await expect(card.getByRole('combobox', { name: 'Day: Monday', exact: true })).toBeVisible();
    await expectCardTime(card, '09:00');
    await expect(card.getByRole('radio', { name: 'Lisbon', exact: true })).toBeChecked();
    expect(JSON.parse(await readWorkflowIr(page)).nodes).toEqual([]);
    expect(await query<{ n: number }>('SELECT count(*)::int AS n FROM automation_rules WHERE owner_account = $1', [owner.address.toLowerCase()])).toEqual([{ n: 1 }]);

    // The primary action opens the existing review handoff; the card itself signs and sends nothing.
    const review = page.getByRole('button', { name: 'Review proposal', exact: true });
    await expect(review).toBeEnabled();
    expect((await walletRequests(page)).filter(m => SIGNING.includes(m))).toEqual([]);
    await review.click();
    await expect(page).toHaveURL(/\/approve$/);
    await expect.poll(async () => (await occurrencesOf(rule.rule_id))[0]!.handoff_id).not.toBeNull();
    expect((await occurrencesOf(rule.rule_id))).toHaveLength(1);
    expect((await walletRequests(page)).filter(m => SIGNING.includes(m))).toEqual([]);
    networkGuard.assertClean();
  });

  test('Canvas Automation card: an operation the engine cannot automate is refused, not simulated', async ({ page, networkGuard }) => {
    const owner = createTestWallet();
    await installJourneyWallet(page, [owner], { chain: '0x14a34' });
    await proveOwner(page, owner.address);
    await openV2Canvas(page);
    await addStep(page, 'Send');
    const send = page.locator('.build-flow-surface .react-flow__node-workflow').first();
    await send.getByRole('textbox', { name: /^Source amount/ }).fill('0.000001');
    await send.getByRole('textbox', { name: /^Source amount/ }).press('Enter');
    await expect.poll(async () => JSON.parse(await readWorkflowIr(page)).nodes.length).toBe(1);
    await addStep(page, 'Automation');
    const card = page.getByRole('group', { name: 'Automation', exact: true });
    await card.getByLabel('Name', { exact: true }).fill('Not a route');
    // Adding a card moves the camera: the drag starts where the handle is once it has stopped.
    const handle = page.locator('.react-flow__node-automation .react-flow__handle.source');
    const connect = async () => {
      let last = '';
      await expect.poll(async () => { const now = JSON.stringify([await handle.boundingBox(), await send.boundingBox()]), still = now === last; last = now; return still; }, { intervals: [250] }).toBe(true);
      const from = (await handle.boundingBox())!, to = (await send.locator('.composer-action-title').boundingBox())!;
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2); await page.mouse.down();
      await page.mouse.move(to.x + 10, to.y + 10, { steps: 14 }); await page.mouse.up();
    };
    await connect();
    await expect(page.locator('.canvas-feedback')).toHaveText('Step 1 (Send 0.000001 ETH on Robinhood Chain Testnet to ): Say where it goes: a repeated transfer needs a written recipient.');
    await expect(page.locator('.react-flow__edge.automation-link')).toHaveCount(0);
    await expect(card).toContainText('Not connected');
    await expect(page.getByRole('button', { name: 'Create automation', exact: true })).toBeDisabled();
    // A daily watch prepares no operation at all.
    await card.getByRole('radio', { name: 'Daily watch', exact: true }).check();
    await connect();
    await expect(page.locator('.react-flow__edge.automation-link')).toHaveCount(0);
    expect(await query<{ n: number }>('SELECT count(*)::int AS n FROM automation_rules WHERE owner_account = $1', [owner.address.toLowerCase()])).toEqual([{ n: 0 }]);
    networkGuard.assertClean();
  });

  /** P06. Last on purpose: the owner-applied optional 0048 stays in this file's disposable database once a test adds it. */
  test('Edit changes the same automation in place: saved fields, Cancel, a new amount and schedule, history kept, nothing signed', async ({ page, networkGuard }) => {
    test.setTimeout(120_000);
    const owner = createTestWallet();
    await installJourneyWallet(page, [owner], { chain: '0x14a34' });
    const workspace = await proveOwner(page, owner.address);
    await workspace.getByRole('button', { name: /Recurring buy/ }).click();
    const f = form(page);
    await f.getByRole('textbox', { name: 'Name', exact: true }).fill('Edit me');
    await f.getByLabel('Network', { exact: true }).selectOption('base-sepolia');
    await f.getByRole('textbox', { name: 'Amount (USDC)', exact: true }).fill('50');
    await f.getByRole('button', { name: 'Continue', exact: true }).click();
    await f.getByLabel('Day', { exact: true }).selectOption('1');
    await f.getByLabel('Time', { exact: true }).fill('09:00');
    await f.getByRole('combobox', { name: 'Time zone', exact: true }).fill('Europe/Lisbon');
    await f.getByRole('button', { name: 'Continue', exact: true }).click();
    await f.getByRole('button', { name: 'Create automation', exact: true }).click();
    const listed = workspace.getByRole('article', { name: 'Automation Edit me', exact: true });
    await expect(listed).toContainText('Active');
    // Before the owner applies 0048 the page never offers an edit the server would refuse.
    await expect(listed.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
    const before = await ruleOf(owner.address, 'Edit me');
    await query(await readFile(new URL('../../../packages/cloud-runtime/optional-migrations/0048_automation_edits.sql', import.meta.url), 'utf8'));
    await page.reload();
    await expect(workspace).toContainText('Wallet session verified');

    const editor = page.getByRole('form', { name: 'Edit automation', exact: true });
    await listed.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(editor.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Edit me');
    await expect(editor.getByRole('textbox', { name: 'Amount (USDC)', exact: true })).toHaveValue('50');
    await editor.getByRole('textbox', { name: 'Name', exact: true }).fill('Never saved');
    await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect(listed).toBeVisible();

    await listed.getByRole('button', { name: 'Edit', exact: true }).click();
    await editor.getByRole('textbox', { name: 'Name', exact: true }).fill('Edited');
    await editor.getByRole('textbox', { name: 'Amount (USDC)', exact: true }).fill('25');
    await editor.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(editor.getByLabel('Day', { exact: true })).toHaveValue('1');
    await expect(editor.getByLabel('Time', { exact: true })).toHaveValue('09:00');
    await expect(editor.getByRole('combobox', { name: 'Time zone', exact: true })).toHaveValue('Europe/Lisbon');
    await editor.getByLabel('Time', { exact: true }).fill('10:30');
    await editor.getByRole('button', { name: 'Continue', exact: true }).click();
    await editor.getByRole('button', { name: 'Save changes', exact: true }).click();
    const edited = workspace.getByRole('article', { name: 'Automation Edited', exact: true });
    await expect(edited).toContainText('Active');
    await expect(edited).toContainText('25 USDC');
    await expect(editor).toHaveCount(0);
    const after = await ruleOf(owner.address, 'Edited');
    expect(after.rule_id).toBe(before.rule_id);
    expect(await query('SELECT count(*)::int AS n, max(version)::int AS version FROM automation_rules WHERE owner_account = $1', [owner.address.toLowerCase()])).toEqual([{ n: 1, version: 2 }]);
    expect(await query<{ n: number }>("SELECT count(*)::int AS n FROM automation_evaluations WHERE rule_id = $1 AND outcome = 'AUTOMATION_EDITED'", [before.rule_id])).toEqual([{ n: 1 }]);

    // A paused automation is edited too, and stays paused.
    await edited.getByText('Details and management', { exact: true }).click();
    await edited.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(edited).toContainText('Paused');
    await edited.getByRole('button', { name: 'Edit', exact: true }).click();
    await editor.getByRole('textbox', { name: 'Name', exact: true }).fill('Edited while paused');
    await editor.getByRole('button', { name: 'Continue', exact: true }).click();
    await editor.getByRole('button', { name: 'Continue', exact: true }).click();
    await editor.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(workspace.getByRole('article', { name: 'Automation Edited while paused', exact: true })).toContainText('Paused');
    expect((await walletRequests(page)).filter(m => SIGNING.includes(m))).toEqual([]);
    networkGuard.assertClean();
  });

  /** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C05). After the edit test on purpose: it uses the same optional 0048. */
  test('several conditions: write a nested one, see its values, edit it on a phone and find it whole; nothing signed', async ({ page, networkGuard }) => {
    test.setTimeout(150_000);
    const owner = createTestWallet();
    await allowEdits();
    await setPrices({ ETH: '3100', BTC: '95000', SOL: '200' });
    await installJourneyWallet(page, [owner], { chain: '0x14a34' });
    const workspace = await proveOwner(page, owner.address), f = form(page);
    await workspace.getByRole('button', { name: /Price trigger/ }).click();
    await f.getByRole('textbox', { name: 'Name', exact: true }).fill('Nested');
    await f.getByLabel('Prepare', { exact: true }).selectOption('NONE');
    await f.getByRole('button', { name: 'Continue', exact: true }).click();

    // The one price condition is the form as it was; several conditions are a choice beside it.
    await expect(f.getByRole('textbox', { name: 'Threshold (USD)', exact: true })).toBeVisible();
    await f.getByRole('textbox', { name: 'Threshold (USD)', exact: true }).fill('3000');
    // Both choices are large enough for a finger, and they do not take the name of the select below them.
    const desktop = page.viewportSize()!, modes = f.getByRole('radiogroup', { name: 'How many conditions', exact: true }).locator('label');
    await expect(f.getByLabel('Condition', { exact: true })).toHaveCount(1);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(modes).toHaveCount(2);
    expect((await modes.evaluateAll(labels => labels.map(label => label.getBoundingClientRect().height))).filter(height => height < 44)).toEqual([]);
    await page.setViewportSize(desktop);
    await f.getByRole('radio', { name: 'Several conditions', exact: true }).check();
    const editor = f.locator('[data-condition-editor]'), sentence = (within: typeof editor) => within.getByRole('region', { name: 'What FloFi will evaluate', exact: true });
    await expect(sentence(editor)).toContainText('If the ETH price is below $3,000');
    await editor.getByRole('button', { name: 'Add a group', exact: true }).click();
    // The keyboard goes on from the first condition of the new group.
    await expect(conditionField(editor, 'Condition 2.1', 'What to compare')).toBeFocused();
    await expect(sentence(editor)).toContainText('marks what is still missing');
    await conditionField(editor, 'Condition 2.1', 'Asset').selectOption('BTC');
    await conditionField(editor, 'Condition 2.1', 'Threshold (USD)').fill('90000');
    await conditionField(editor, 'Condition 2.2', 'Asset').selectOption('SOL');
    await conditionField(editor, 'Condition 2.2', 'Comparison').selectOption('GT');
    // Going on with a part missing says which one, at its own field.
    await f.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(f).toContainText('Some parts of the condition are not complete yet.');
    await expect(conditionField(editor, 'Condition 2.2', 'Threshold (USD)')).toBeFocused();
    await expect(conditionCard(editor, 'Condition 2.2')).toContainText('Enter a number.');
    await page.keyboard.type('250');
    await editor.getByRole('button', { name: 'Has to hold for a time: Group 2', exact: true }).click();
    await editor.getByRole('textbox', { name: 'Minutes Group 2 has to hold', exact: true }).fill('30');
    const whole = 'If the ETH price is below $3,000 and ((the BTC price is below $90,000 or the SOL price is above $250) at every check for 30 minutes)';
    await expect(sentence(editor)).toContainText(whole);
    await f.getByRole('combobox', { name: 'Time zone', exact: true }).fill('Europe/Lisbon');
    await f.getByRole('button', { name: 'Continue', exact: true }).click();

    // The review: the whole sentence, and every value as the engine reads it now.
    await expect(f.getByRole('heading', { name: 'Review', exact: true })).toBeVisible();
    await expect(f).toContainText(`${whole} · checked every 15 min (Europe/Lisbon)`);
    const values = f.getByRole('region', { name: 'Values now', exact: true });
    await expect(values.getByRole('listitem')).toHaveCount(3);
    await expect(values).toContainText('$3,100'); await expect(values).toContainText('$95,000'); await expect(values).toContainText('$200');
    await expect(values).toContainText('fixture · MOCKED');
    await expect(values).toContainText('The time starts counting after you save.');
    await f.screenshot({ path: '/tmp/flofi-defi-condition-review.png' });
    await f.getByRole('button', { name: 'Create automation', exact: true }).click();
    const card = workspace.getByRole('article', { name: 'Automation Nested', exact: true });
    await expect(card).toContainText(whole); await expect(card).toContainText('Condition trigger');
    await card.getByText('Details and management', { exact: true }).click();
    await expect(card).toContainText('FloFi has not read this condition yet.');
    const rule = await ruleOf(owner.address, 'Nested'), saved = await expressionOf(rule.rule_id);
    expect(saved.expression).toMatchObject({ checkEveryMinutes: 15, root: { op: 'AND', nodes: [{ op: 'IS', value: '3000' }, { op: 'SUSTAINED', minutes: 30, node: { op: 'OR', nodes: [{ value: '90000' }, { value: '250' }] } }] } });

    // One check: a price that cannot be read is said in words, and the history keeps what was read.
    await setPrices({ ETH: '2950', SOL: '200' });
    // Later than the half minute one reading is shared for, so the check asks for the prices again.
    expect((await dispatch(new Date(new Date(rule.next_evaluation_at).getTime() + 45_000))).status).toBe(200);
    await workspace.getByRole('button', { name: 'Refresh', exact: true }).click();
    const read = card.getByRole('region', { name: 'Last values read', exact: true });
    await expect(read).toContainText('$2,950'); await expect(read).toContainText('The price could not be read'); await expect(read).toContainText('Not known');
    await card.getByRole('button', { name: 'History', exact: true }).click();
    const history = workspace.getByRole('region', { name: 'History of Nested', exact: true });
    await history.getByText('What FloFi read', { exact: true }).first().click();
    await expect(history).toContainText('$2,950');

    // Edited on a phone: every part is there, nothing is wider than the screen, and one number changes one number.
    await page.setViewportSize({ width: 390, height: 844 });
    await card.getByRole('button', { name: 'Edit', exact: true }).click();
    const edit = page.getByRole('form', { name: 'Edit automation', exact: true }), again = edit.locator('[data-condition-editor]');
    await edit.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(edit.getByRole('radio', { name: 'One price condition', exact: true })).toHaveCount(0);
    await expect(sentence(again)).toContainText(whole);
    await expect(conditionField(again, 'Condition 1', 'Threshold (USD)')).toHaveValue('3000');
    await expect(conditionField(again, 'Condition 2.1', 'Threshold (USD)')).toHaveValue('90000');
    await expect(again.getByRole('textbox', { name: 'Minutes Group 2 has to hold', exact: true })).toHaveValue('30');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const small = await again.evaluate(root => [...root.querySelectorAll('button, select, input:not([type="checkbox"])')].map(node => node.getBoundingClientRect()).filter(box => box.height > 0 && box.height < 44).length);
    expect(small).toBe(0);
    await again.screenshot({ path: '/tmp/flofi-defi-condition-phone.png' });
    await conditionField(again, 'Condition 2.2', 'Threshold (USD)').fill('260');
    await edit.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(edit).toContainText(whole.replace('$250', '$260'));
    await edit.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(edit).toHaveCount(0);
    await expect(card).toContainText(whole.replace('$250', '$260'));
    const edited = await expressionOf(rule.rule_id);
    expect(Number(edited.version)).toBe(Number(saved.version) + 1);
    expect(JSON.stringify(edited.expression)).toBe(JSON.stringify(saved.expression).replace('"250"', '"260"'));
    expect((await walletRequests(page)).filter(m => SIGNING.includes(m))).toEqual([]);
    networkGuard.assertClean();
  });
});
