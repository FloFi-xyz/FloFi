// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-009: Market Monitoring (CG-008) in a real browser, on the Automations harness (embedded PostgreSQL runtime, bearer-only scheduler endpoint) and
 * the MOCKED CoinGecko loopback (e2e/coingecko-harness.mjs): a token discovered in the chat is monitored by its exact mint through the existing
 * proposal card; the scheduler observes CoinGecko's reference price (MOCKED here), arms, and creates ONE occurrence on the crossing; the owner sees
 * it in the existing Automations workspace and uses the existing lifecycle controls. No price provider, chat channel or chain is contacted; the
 * wallet signs only the sign-in message, and no funds move because a condition is met.
 *
 * And any token, not only ETH, BTC and SOL, is found by its name, symbol or mint on the Automations page, in the chat and in the Canvas card. Swap
 * estimates are answered by the test (`noRoute`), so no route check reaches a swap provider.
 */
import type { Page } from '@playwright/test';
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet.ts';
import { assetPicker, assertAutomationHarness, dispatch, occurrencesOf, query, ruleOf } from './automation-fixtures';
import { test, expect, expectAutomationSession } from './fixtures';
import { installJourneyWallet, walletRequests } from './journey-fixtures';
import { addStep, openV2Canvas as openBuilder } from './app-origin';
import { ensureProviderLogoReplay } from './asset-logo-replay';

if (process.env.FLOFI_MARKET_E2E !== 'MOCKED_LOOPBACK_ONLY') throw new Error('market-monitoring.spec.ts requires FLOFI_MARKET_E2E=MOCKED_LOOPBACK_ONLY');
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', WIF = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
// The harness's two tokens with the same symbol (e2e/coingecko-harness.mjs).
const WOJAK = '8J69rbLTzWWgUJziFY8jeu5tDwEPBwUz4pKBMr5rpump', WOJAK_TWO = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const SIGNING = ['eth_sendTransaction', 'eth_sendRawTransaction', 'eth_signTypedData_v4', 'eth_signTransaction'];
const replies = (page: Page) => page.getByRole('log', { name: 'Conversation' }).locator('.message.ai');
async function ask(page: Page, text: string): Promise<string> {
  const before = await replies(page).count();
  await page.locator('#mock-prompt').fill(text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(replies(page)).toHaveCount(before + 1, { timeout: 30_000 });
  await expect(replies(page).last()).not.toContainText(/Interpreting your message|Interpretando/, { timeout: 30_000 });
  return (await replies(page).last().innerText()).trim();
}
const marketControl = async (body: Record<string, unknown>): Promise<unknown> =>
  (await (await fetch('http://127.0.0.1:8572/control', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as { result: unknown }).result;
const outcomesOf = async (ruleId: string) => (await query<{ outcome: string }>('SELECT outcome FROM automation_evaluations WHERE rule_id = $1 ORDER BY evaluation_id', [ruleId])).map(row => row.outcome);
/** Every swap estimate answers "no route"; returns how many were asked. */
async function noRoute(page: Page): Promise<() => number> {
  let asked = 0;
  await page.route('**/api/build-estimate', route => { asked++; return route.fulfill({ json: { ok: false, code: 'JUPITER_NO_ROUTE' } }); });
  return () => asked;
}
/** One scheduler pass with the rule due now. CoinGecko observations are dated by real time, so the rule's next check is moved instead of the clock. */
async function evaluate(ruleId: string) {
  await query('UPDATE automation_rules SET next_evaluation_at = now() - interval \'1 second\' WHERE rule_id = $1', [ruleId]);
  expect((await dispatch()).status).toBe(200);
}

test.describe('CG-009 Market Monitoring (MOCKED CoinGecko prices, loopback; no transaction)', () => {
  test.beforeAll(() => assertAutomationHarness());

  test('a discovered token is monitored by its exact mint: proposal card → rule → armed → one occurrence on the crossing → pause and resume; nothing signed', async ({ page, networkGuard }) => {
    test.setTimeout(300_000);
    await marketControl({ action: 'reset' });
    await noRoute(page);
    const owner = createTestWallet();
    await installJourneyWallet(page, [owner], { chain: '0x14a34' });
    await page.goto('/app/automations');
    await expectAutomationSession(page, page.locator('body'), owner.address);
    await expect(page.getByRole('region', { name: 'Automations', exact: true })).toContainText('Wallet session verified');
    await openBuilder(page);
    const beforeAuthoring = (await walletRequests(page)).length;

    // Discover, then ask for a notification in other words than the build's own examples.
    // The trending table shows full mints here: two of its rows share the symbol WOJAK (BUILD-FLOFI-UX-AUTOMATION-001).
    expect(await ask(page, 'What is trending on Solana right now?')).toContain(`Bonk · ${BONK}`);
    const proposed = await ask(page, 'Let me know when Bonk goes above $0.00002');
    expect(proposed).toContain(`mint ${BONK} (Solana)`);
    expect(proposed).toContain('every 15 minutes');
    expect(proposed).toContain('Checked periodically, not in real time');
    expect(proposed).toContain('never a quote');
    const card = page.locator('.copilot-automation-proposal');
    await expect(card).toBeVisible();
    await expect(card).toContainText(`Bonk · ${BONK}`);
    await expect(card).toContainText('CoinGecko reference price, read at each check (not real-time)');
    const rows = () => query<{ rule_id: string; execution_mode: string; state: string; definition: { condition: Record<string, unknown> }; binding: unknown }>(
      'SELECT rule_id, execution_mode, state, definition, action_strategy AS binding FROM automation_rules WHERE owner_account = $1', [owner.address.toLowerCase()]);
    expect(await rows()).toEqual([]);
    await card.getByRole('button', { name: 'Create automation', exact: true }).click();
    await expect(card.getByRole('status')).toContainText('Automation created');
    const [rule] = await rows();
    expect(rule).toMatchObject({ execution_mode: 'CONFIRM_EACH_TIME', state: 'ACTIVE', binding: null,
      definition: { condition: { type: 'PRICE_ABOVE', asset: 'TOKEN', threshold: '0.00002', checkEveryMinutes: 15, token: { network: 'solana', mint: BONK, decimals: 5, symbol: 'Bonk' } } } });

    // A conditional swap is proposed with its exact token and terms. Each execution is a Solana swap that a Solana wallet signs, and this owner
    // connected only an EVM wallet: the card asks for the Solana wallet instead of creating the rule for the EVM one (BUILD-FLOFI-UX-AUTOMATION-001;
    // the swap rule's own lifecycle runs on PostgreSQL with a Solana owner: automations/market-monitoring.pg.test.ts).
    const swap = await ask(page, 'When the second token reaches $0.05, prepare a swap of 10 USDC into it');
    expect(swap).toContain('FloFi prepares a Jupiter swap of 10 USDC into Bonk on Solana');
    expect(swap).toContain('Nothing is authorized, spent or sent');
    await expect(card.last()).toContainText('Connect your Solana wallet to create this automation: each execution is a Solana swap that your Solana wallet signs.');
    await expect(card.last().getByRole('button', { name: 'Create automation', exact: true })).toBeDisabled();
    expect(await rows()).toHaveLength(1);

    // The scheduler observes CoinGecko's reference price (MOCKED): below the threshold it arms and creates nothing.
    await evaluate(rule!.rule_id);
    expect(await occurrencesOf(rule!.rule_id)).toEqual([]);
    expect(await outcomesOf(rule!.rule_id)).toEqual(['AUTOMATION_CREATED', 'ARMED']);
    // The price crosses. A rule's check reads CoinGecko itself, never a copy an earlier check left in a shared cache, so the very next check
    // sees the new price; the crossing creates exactly ONE occurrence, and later checks at the same price none.
    await marketControl({ action: 'price', mint: BONK, price: '0.00003' });
    await evaluate(rule!.rule_id);
    expect(await occurrencesOf(rule!.rule_id)).toHaveLength(1);
    await evaluate(rule!.rule_id);
    await evaluate(rule!.rule_id);
    const occurrences = await query<{ trigger_key: string; state: string; kind: string; spend_amount: string | null; handoff_id: string | null; observation: Record<string, unknown> }>(
      'SELECT trigger_key, state, kind, spend_amount::text, handoff_id, observation FROM automation_occurrences WHERE rule_id = $1', [rule!.rule_id]);
    expect(occurrences).toHaveLength(1);
    expect(occurrences[0]).toMatchObject({ trigger_key: 'price:1', state: 'PENDING_OWNER', kind: 'PRICE', spend_amount: null, handoff_id: null,
      observation: { asset: 'TOKEN', priceUsd: '0.00003', source: 'COINGECKO', evidence: 'MOCKED', provider: 'coingecko', token: { mint: BONK } } });
    expect(await outcomesOf(rule!.rule_id)).toEqual(expect.arrayContaining(['ARMED', 'TRIGGERED', 'CONDITION_STILL_MET']));
    // A met condition moved nothing: no run, no approval handoff, no wallet request beyond the sign-in.
    expect(await query('SELECT 1 FROM execution_runs WHERE owner_account = $1', [owner.address.toLowerCase()])).toEqual([]);
    expect((await walletRequests(page)).slice(beforeAuthoring).filter(method => /sign|send/i.test(method))).toEqual([]);

    // The existing workspace shows the rule and its occurrence, and the existing lifecycle controls manage it.
    await page.goto('/app/automations');
    const workspace = page.getByRole('region', { name: 'Automations', exact: true });
    const automation = workspace.getByRole('article', { name: 'Automation Bonk price alert', exact: true });
    await automation.getByText('Details and management', { exact: true }).click();
    await expect(automation).toContainText('If Bonk (DezX…B263) rises above $0.00002 · checked every 15 min');
    // The last observation names the token and its real source (the MOCKED CoinGecko loopback here), never an internal label.
    await expect(automation).toContainText('Bonk (DezX…B263) $0.00003 · CoinGecko reference price · MOCKED');
    const pending = workspace.getByRole('article', { name: 'Proposal from Bonk price alert', exact: true });
    await expect(pending).toContainText('Bonk (DezX…B263) $0.00003');
    await expect(pending).toContainText('MOCKED');
    await automation.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect.poll(async () => (await ruleOf(owner.address, 'Bonk price alert')).state).toBe('PAUSED');
    await automation.getByRole('button', { name: 'Resume', exact: true }).click();
    await expect.poll(async () => (await ruleOf(owner.address, 'Bonk price alert')).state).toBe('ACTIVE');
    expect((await walletRequests(page)).filter(method => SIGNING.includes(method))).toEqual([]);
    networkGuard.assertClean();
  });

  test('any token by name, symbol or mint: the page, the chat and the Canvas card watch the exact mint without a Solana wallet; nothing signed', async ({ page, networkGuard }) => {
    test.setTimeout(300_000);
    await marketControl({ action: 'reset' });
    // The token selector lists the network's catalog until the search is typed: its logos are answered here, as in the other Canvas specs.
    await ensureProviderLogoReplay(page);
    const estimates = await noRoute(page), owner = createTestWallet();
    await installJourneyWallet(page, [owner], { chain: '0x14a34' });
    await page.goto('/app/automations');
    await expectAutomationSession(page, page.locator('body'), owner.address);
    const workspace = page.getByRole('region', { name: 'Automations', exact: true });
    await expect(workspace).toContainText('Wallet session verified');
    const rules = () => query<{ kind: string; namespace: string; definition: { condition?: Record<string, unknown>; watch?: Record<string, unknown> }; binding: unknown }>(
      "SELECT kind, owner_namespace AS namespace, definition, action_strategy AS binding FROM automation_rules WHERE owner_account = $1 ORDER BY created_at", [owner.address.toLowerCase()]);

    // 1. The Automations page, on a phone: two tokens share the symbol WOJAK, so each is listed with its own mint and only the one pressed is chosen.
    await page.setViewportSize({ width: 390, height: 844 });
    await workspace.getByRole('button', { name: /Price trigger/ }).click();
    const form = page.getByRole('form', { name: 'Create an automation', exact: true });
    await form.getByRole('textbox', { name: 'Name', exact: true }).fill('Second WOJAK');
    await form.getByLabel('Watched asset', { exact: true }).selectOption('TOKEN');
    await form.getByRole('searchbox', { name: 'Search by name, symbol or address', exact: true }).fill('wojak');
    const found = form.getByRole('list', { name: 'Tokens found', exact: true });
    await expect(found.getByRole('button')).toHaveCount(2);
    await expect(form).toContainText('Names and symbols can repeat. Check the address before you choose.');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await found.locator(`[data-token="${WOJAK_TWO}"]`).click();
    await expect(form).toContainText(WOJAK_TWO);
    await expect(form).not.toContainText(WOJAK);
    await form.getByLabel('Prepare', { exact: true }).selectOption('NONE');
    await form.getByRole('button', { name: 'Continue', exact: true }).click();
    await form.getByLabel('Condition', { exact: true }).selectOption('PRICE_ABOVE');
    await form.getByRole('textbox', { name: 'Threshold (USD)', exact: true }).fill('0.75');
    await form.getByRole('button', { name: 'Continue', exact: true }).click();
    await form.getByRole('button', { name: 'Create automation', exact: true }).click();
    await expect(workspace.getByRole('article', { name: 'Automation Second WOJAK', exact: true })).toBeVisible();
    expect(await rules()).toMatchObject([{ kind: 'PRICE_TRIGGER', namespace: 'eip155', binding: null,
      definition: { condition: { type: 'PRICE_ABOVE', asset: 'TOKEN', threshold: '0.75', token: { network: 'solana', mint: WOJAK_TWO, decimals: 6 } } } }]);
    // An alert needs no swap, so no route was asked for it.
    expect(estimates()).toBe(0);
    await page.setViewportSize({ width: 1440, height: 900 });

    // 2. The chat, with no list in the conversation: a name finds its token, a shared symbol is asked about and never guessed.
    await openBuilder(page);
    const cards = page.locator('.copilot-automation-proposal');
    expect(await ask(page, 'Notify me when dogwifhat drops below $1.50')).toContain(WIF);
    await expect(cards).toHaveCount(1);
    const question = await ask(page, 'Notify me when WOJAK rises above $1');
    expect(question).toContain(WOJAK);
    expect(question).toContain(WOJAK_TWO);
    // The question withdraws the proposal the owner had not created, and proposes neither token until they choose.
    await expect(cards).toHaveCount(0);
    expect(await ask(page, WOJAK)).toContain(WOJAK);
    await expect(cards.last()).toContainText(WOJAK);
    // A recurring purchase is a Solana swap: this owner has no Solana wallet, so it is proposed with its exact mint and cannot be created.
    expect(await ask(page, 'Buy 10 USDC of dogwifhat every Monday at 9:00')).toContain(WIF);
    await expect(cards.last()).toContainText('Scheduled DCA');
    await expect(cards.last().getByRole('button', { name: 'Create automation', exact: true })).toBeDisabled();
    expect(await rules()).toHaveLength(1);

    // 3. The Canvas card: a pasted mint names its token and its network.
    await openBuilder(page);
    await addStep(page, 'Automation');
    const card = page.getByRole('group', { name: 'Automation', exact: true });
    await card.getByLabel('Name', { exact: true }).fill('Canvas tokens');
    await card.getByRole('radio', { name: 'Daily watch', exact: true }).check();
    // The Canvas's token selector: a coin by its own price, then an exact token of the network it is on, found by its mint.
    const picker = assetPicker(page), add = card.getByRole('button', { name: 'Add asset', exact: true });
    await add.click(); await picker.locator('[data-picker-row]').filter({ hasText: 'Bitcoin' }).first().click();
    await add.click();
    await picker.getByRole('button', { name: /^Choose network: / }).click();
    await picker.getByRole('menuitemradio', { name: 'Solana', exact: true }).click();
    await picker.getByRole('searchbox', { name: 'Search Solana tokens', exact: true }).fill(BONK);
    await picker.locator('[data-picker-row]').filter({ hasText: /Bonk/i }).first().click();
    await expect(card.locator('[data-watch-asset]')).toHaveText(['BTC', /Bonk/i]);
    await expect(card.locator(`[data-watch-asset="${BONK}"]`)).toHaveAttribute('title', BONK);
    await page.getByRole('button', { name: 'Create automation', exact: true }).click();
    await expect(card).toHaveAttribute('data-automation-state', 'ACTIVE');
    expect((await rules())[1]).toMatchObject({ kind: 'DAILY_WATCH', namespace: 'eip155', binding: null, definition: { watch: { assets: ['BTC'], tokens: [{ network: 'solana', mint: BONK, decimals: 5 }] } } });
    expect((await walletRequests(page)).filter(method => SIGNING.includes(method))).toEqual([]);
    networkGuard.assertClean();
  });
});
