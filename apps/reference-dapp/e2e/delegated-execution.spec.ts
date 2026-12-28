// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-002 → BUILD-FLOFI-UNIVERSAL-WORKFLOW-002 (ADR-0008, invariant S1: FloFi never pays a user's network fees).
 *
 * "Automatic within limits" executed every step from FloFi's delegated executor, whose session address SENT and PAID FOR each redemption.
 * This build retires that executor: it can no longer send, sign for or pay for anything, and every operation that would create new
 * executor-paid authority is refused at the product boundary (EXECUTOR_FUNDED_GAS_RETIRED; unit and PostgreSQL proofs in
 * src/delegation/*.test.ts). This profile used to prove the delegated journey end to end; it now proves, in a real browser under
 * `next start` on the same MOCKED loopback harness WITH delegation configured (virtual passkey, disposable session signers under /tmp, the
 * deterministic test clock), that the retired path cannot be entered from any authoring surface and that nothing is signed or sent:
 *
 *   Credentials  the enrollment form is gone and the retirement reason is shown; no wallet signature is requested.
 *   Automations  "Automatic within limits" is disabled with the reason; "Ask every time" stays the choice.
 *   Chat         the same for a typed price-trigger draft (the committed replay; the AI only interprets).
 *   Canvas       the same for "Automate this workflow"; a multi-step workflow is pointed to the Canvas run, where the owner's wallet pays.
 *
 * Owner-confirmed automations ("Ask every time") are unchanged and certified by the automations profiles.
 *
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 (ADR-0012): the one way an automation runs by itself now, end to end on the same harness. The owner's own automation wallet at the MOCKED Privy stand-in
 * (which evaluates the policy before it signs), their limits, their passkey, a deposit, a due run with no wallet or passkey asked again, pause, and revocation confirmed by the wallet service.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Locator, Page } from '@playwright/test';
import { dispatch, query } from './automation-fixtures';
import { assertDelegationHarness, chainControl, createDelegationOwner, delegationDispatch, DELEGATION_ORIGIN, evmWalletRequests, expect, installDelegationEvmWallet, SIGNING_METHODS, test, virtualAuthenticator } from './delegation-fixtures';
import { answeredProductTour, signInMethod } from './app-origin';
import { sendChatCommand, proveConnectedEvmWallet } from './fixtures';
import { chooseWorkflowMenuItem, openBuilder } from './build-entry-navigation';

type Sends = { evm: number; solana: number };
/** ADR-0012: what these surfaces trade is on a test network, where automatic mode is never on. The choice says so in one short sentence and in nothing else. */
const NETWORK_OFF = 'Automatic mode is not turned on for this network yet.', RETIRED = 'it ran from FloFi\'s account', LONG = 'Your wallet confirms and pays network fees.';
/** This owner's executor-funded records: none may exist (rules other than owner-confirmed, Credentials, delegated authority, executions). */
const delegatedRows = async (owner: string) => {
  const of = (table: string) => `SELECT count(*)::int AS n FROM ${table} WHERE owner_account = $1`, account = [owner.toLowerCase()];
  const count = async (sql: string) => (await query<{ n: number }>(sql, account))[0]!.n;
  return { rules: await count(`${of('automation_rules')} AND execution_mode <> 'CONFIRM_EACH_TIME'`), grants: await count(of('credential_grants')),
    authorizations: await count(of('delegated_authorizations')), executions: await count(of('delegated_executions')) };
};

/** A fresh owner with a funded MOCKED account, its wallet proven once; returns what must stay untouched. */
async function provenOwner(page: Page) {
  await chainControl('MOCK_reset');
  const owner = await createDelegationOwner();
  await chainControl('MOCK_evmOwner', [owner.address, '1000000000']);
  await installDelegationEvmWallet(page, owner);
  await page.goto('/app/passkeys');
  // BUILD-SOLANA-TRANSFER-UX-001: the sign-in reuses the EVM wallet already connected in this browser (no selector).
  await proveConnectedEvmWallet(page, page.locator('body'), owner.address);
  // Proven: the passkey form appears only for a verified owner (the proof must finish before the next navigation).
  await expect(page.getByRole('region', { name: 'Passkeys', exact: true }).getByRole('textbox', { name: 'Passkey name', exact: true })).toBeVisible();
  // The wallet's request log is per page: every page after the sign-in must ask the wallet to sign nothing at all.
  const signing = async () => (await evmWalletRequests(page)).filter(m => SIGNING_METHODS.includes(m));
  return { owner, signing, sends: await chainControl<Sends>('MOCK_sends') };
}

test.describe('BUILD-FLOFI-UNIVERSAL-WORKFLOW-002 retired executor-funded automation (MOCKED loopback chains, delegation configured)', () => {
  test.beforeAll(() => assertDelegationHarness());

  test('Credentials and Automations: no enrollment and no "Automatic within limits"; the connected wallet confirms and pays; nothing is signed, sent or stored', async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    const { owner, signing, sends } = await provenOwner(page);

    // The verified owner can still reach existing grants on Passkeys.
    await expect(page.locator('#grant-revocation')).toBeVisible();
    await expect(page.locator('.delegation-credentials')).toContainText('Existing Credentials can still be revoked.');
    await page.goto('/app/credentials');
    const execution = page.getByRole('region', { name: 'Automatic execution', exact: true });
    await expect(page.getByRole('heading', { name: 'Credentials', exact: true })).toBeVisible();
    await expect(execution).toHaveCount(0);
    await expect(page.locator('.delegation-credentials, #credentials-execution')).toHaveCount(0);
    await expect(page.getByRole('form', { name: 'Enroll a wallet for automatic execution', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Enroll with my wallet', exact: true })).toHaveCount(0);
    expect(await signing()).toEqual([]);

    // Automations: "Automatic within limits" is visible, disabled, and one short sentence says why; "Ask every time" is the choice. The page has no subtitle.
    await page.goto('/app/automations');
    const workspace = page.getByRole('region', { name: 'Automations', exact: true });
    await workspace.getByRole('button', { name: /Recurring buy/ }).click();
    const mode = workspace.getByRole('radiogroup', { name: 'Execution', exact: true });
    await expect(mode.getByRole('radio', { name: 'Ask every time', exact: true })).toBeChecked();
    await expect(mode.getByRole('radio', { name: 'Automatic within limits', exact: true })).toBeDisabled();
    await expect(mode.getByRole('paragraph')).toHaveCount(1); await expect(workspace).not.toContainText(LONG); await expect(workspace.locator('.ux-page-head p')).toHaveCount(0);
    await expect(workspace).not.toContainText(RETIRED);
    await expect(workspace.getByRole('form', { name: 'Create an automatic workflow', exact: true })).toHaveCount(0);

    expect(await signing()).toEqual([]);
    expect(await chainControl<Sends>('MOCK_sends')).toEqual(sends);
    expect(await delegatedRows(owner.address)).toEqual({ rules: 0, grants: 0, authorizations: 0, executions: 0 });
    expect(errors).toEqual([]);
  });

  test('Chat: a draft that says "automatically" still offers only "Ask every time"; automatic execution is disabled with the reason', async ({ page }) => {
    if (process.env.FLOFI_COPILOT !== 'replay') throw new Error('REPLAY_REQUIRED');
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    const { owner, signing, sends } = await provenOwner(page);

    // The committed replay is the AI's typed reading of this message: a PRICE_TRIGGER draft with no mode, limit, expiry or Credential.
    await openBuilder(page);
    await page.locator('#mock-prompt').fill('If ETH drops 5% from $3000, buy 50 USDC of WETH on Base Sepolia automatically, max 200 USDC/week.');
    await page.locator('.chat-form button[type=submit]').click();
    const proposal = page.getByRole('region', { name: 'Automation proposal', exact: true });
    await expect(proposal).toContainText('Price falls 5% from $3000');
    const mode = proposal.getByRole('radiogroup', { name: 'Execution', exact: true });
    await expect(mode.getByRole('radio', { name: 'Ask every time', exact: true })).toBeChecked();
    await expect(mode.getByRole('radio', { name: 'Automatic within limits', exact: true })).toBeDisabled();
    await expect(mode).toContainText(NETWORK_OFF);
    await expect(proposal.getByRole('button', { name: 'Check credentials and limits', exact: true })).toHaveCount(0);

    expect(await signing()).toEqual([]);
    expect(await chainControl<Sends>('MOCK_sends')).toEqual(sends);
    expect(await delegatedRows(owner.address)).toEqual({ rules: 0, grants: 0, authorizations: 0, executions: 0 });
    expect(errors).toEqual([]);
  });

  test('Canvas: "Automate this workflow" disables automatic execution, says why and points a two-step workflow to the Canvas run', async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    const { owner, signing, sends } = await provenOwner(page);

    // The owner authors a two-step workflow on the Canvas (FloFi's deterministic grammar, applied through the normal proposal review).
    await openBuilder(page);
    for (const sentence of ['swap 50 USDC to WETH on Base Sepolia slippage 50 bps', 'swap 40 USDC to WETH on Base Sepolia slippage 50 bps']) {
      await sendChatCommand(page, sentence);
    }
    // UX-002 / P0 approved UX (board 04): the existing action is an item of the Canvas header's ··· (More options) menu.
    await chooseWorkflowMenuItem(page, 'Automate this workflow');

    await expect(page).toHaveURL(/\/app\/automations$/);
    const panel = page.getByRole('region', { name: 'Automate this workflow', exact: true });
    await expect(panel.locator('.delegation-steps > li')).toHaveText(['Step 1 · 50 USDC → WETH · Base Sepolia', 'Step 2 · 40 USDC → WETH · Base Sepolia']);
    const mode = panel.getByRole('radiogroup', { name: 'Execution', exact: true });
    await expect(mode.getByRole('radio', { name: 'Ask every time', exact: true })).toBeChecked();
    await expect(mode.getByRole('radio', { name: 'Automatic within limits', exact: true })).toBeDisabled();
    await expect(mode).toContainText('Only a single step can be automatic.'); await expect(mode).not.toContainText(LONG);
    await expect(mode).not.toContainText(RETIRED);
    await expect(panel).toContainText('Ask every time runs one-step workflows. This workflow has 2 steps: run it from the Canvas, where your own wallet confirms and pays for each step.');
    await expect(panel.getByRole('button', { name: 'Check credentials and limits', exact: true })).toHaveCount(0);

    expect(await signing()).toEqual([]);
    expect(await chainControl<Sends>('MOCK_sends')).toEqual(sends);
    expect(await delegatedRows(owner.address)).toEqual({ rules: 0, grants: 0, authorizations: 0, executions: 0 });
    expect(errors).toEqual([]);
  });
});

const PRIVY = 'http://127.0.0.1:8581', PAYEE = `0x${'c0'.repeat(20)}`, WEEK_MS = 7 * 86_400_000;
/** The person signs in to a FloFi account at the MOCKED Privy stand-in: its browser half and the calls it makes, through the app's own origin (the suite's guard refuses any other). */
async function withAccount(page: Page, subject: string) {
  await answeredProductTour(page.context());
  await page.context().route(`${DELEGATION_ORIGIN}/__privy-e2e/**`, async route => {
    const answer = await fetch(`${PRIVY}/client/${new URL(route.request().url()).pathname.slice('/__privy-e2e/'.length)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: route.request().postData() ?? '{}' });
    await route.fulfill({ status: answer.status, contentType: 'application/json', body: await answer.text() });
  });
  await page.addInitScript({ content: `window.__FLOFI_PRIVY_E2E_IDENTITY__ = ${JSON.stringify({ google: subject })};\n${await readFile(fileURLToPath(new URL('./privy-emulator-client.js', import.meta.url)), 'utf8')}` });
}
/** What a person sees fits a desktop and two phones. A run that asks for it (FLOFI_E2E_SHOTS=enabled) also keeps the pictures. */
async function shot(page: Page, name: string, at: Locator) {
  for (const [size, width, height] of [['desktop', 1440, 900], ['phone', 390, 844], ['small', 360, 800]] as const) {
    await page.setViewportSize({ width, height });
    await at.scrollIntoViewIfNeeded();
    expect(await at.evaluate(node => node.scrollWidth - node.clientWidth), `${name} on ${size}`).toBeLessThanOrEqual(1);
    if (process.env.FLOFI_E2E_SHOTS === 'enabled') await at.screenshot({ path: test.info().outputPath(`${name}-${size}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}
/**
 * What the card says is left of a budget of 100 after the one run of 25. A card shows the month it is now, and a run is on the rule's next Monday, which from the last days of a month is in the next one: its
 * spend is then in that month's budget, and this month's is whole. Where it was counted is read from the ledger in both cases.
 */
async function leftThisMonth(owner: string, run: Date): Promise<string> {
  const month = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon', year: 'numeric', month: '2-digit' }).format(at);
  expect(await query(`SELECT to_char(e.month_start AT TIME ZONE 'Europe/Lisbon', 'YYYY-MM') AS month, e.state, e.spent_amount::text AS spent FROM delegated_budget_entries e JOIN delegated_authorizations a ON a.tenant_id = e.tenant_id AND a.authorization_id = e.authorization_id
    WHERE a.owner_account = $1 AND e.asset ILIKE '%833589fcd6edb6e08f4c7c32d4f71b54bda02913'`, [owner.toLowerCase()])).toEqual([{ month: month(run), state: 'SPENT', spent: '25000000' }]);
  return month(run) === month(new Date()) ? '75 of 100 USDC this month' : '100 of 100 USDC this month';
}
const privyDialog = (page: Page) => page.getByRole('dialog', { name: 'Privy confirmation (MOCKED)' });

test.describe('BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 automatic within limits, from an automation wallet (MOCKED Privy and Base)', () => {
  test.beforeAll(() => assertDelegationHarness());

  test('one authorization, then a due payment with no signature; pause holds it; revoking is confirmed by the wallet service', async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await withAccount(page, 'e2e-automatic');
    await virtualAuthenticator(page);
    const { owner, signing } = await provenOwner(page);
    await page.goto('/login');
    await (await signInMethod(page, 'Google')).click();
    await expect(page).not.toHaveURL(/\/login/);

    // The transfer that is repeated: built on the Canvas and saved, as for any automation of a workflow.
    await openBuilder(page);
    await sendChatCommand(page, `send 25 USDC on Base to ${PAYEE}`);
    await chooseWorkflowMenuItem(page, 'Save plan');
    await page.goto('/app/automations');
    const workspace = page.getByRole('region', { name: 'Automations', exact: true }), create = workspace.getByRole('form', { name: 'Create an automation', exact: true });
    await workspace.getByRole('button', { name: /Recurring buy/ }).click();
    const automatic = workspace.getByRole('radio', { name: 'Automatic within limits', exact: true });
    await expect(automatic).toBeDisabled();
    await create.getByLabel('Name', { exact: true }).fill('Rent');
    await create.getByLabel('Prepare', { exact: true }).selectOption('PLAN');
    await create.getByLabel('Saved workflow', { exact: true }).selectOption({ index: 1 });
    await expect(automatic).toBeEnabled(); await automatic.check();
    await create.getByRole('button', { name: 'Continue', exact: true }).click();
    await create.getByRole('button', { name: 'Continue', exact: true }).click();
    const setup = create.locator('.automatic-setup');
    await expect(setup).toContainText(`Send exactly 25 USDC on Base to ${PAYEE}.`);
    // Every limit is written by the person; the screen only says what a run costs now.
    await expect(setup.getByLabel('Budget (USDC)', { exact: true })).toHaveValue(''); await expect(setup).toContainText(/A run sets aside about 0\.0+\d{1,2} ETH now/);
    await setup.getByLabel('Budget (USDC)', { exact: true }).fill('100');
    await setup.getByLabel('Highest network fee per run (ETH)', { exact: true }).fill('0.01');
    await setup.getByLabel('Last day', { exact: true }).fill(new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10));
    await setup.getByRole('button', { name: 'Create FloFi Wallet', exact: true }).click();
    await setup.getByRole('button', { name: 'Add a passkey', exact: true }).click();
    await shot(page, 'limits', setup);
    const walletAsked = (await signing()).length;
    await setup.getByRole('button', { name: 'Set up and review', exact: true }).click();
    await expect(privyDialog(page)).toContainText(`Send exactly 25 USDC on Base to ${PAYEE}.`);
    await privyDialog(page).getByRole('button', { name: 'Approve' }).click();
    const review = page.getByRole('region', { name: 'Authorization review', exact: true });
    await expect(review).toContainText('100 USDC per month'); await expect(review).toContainText('up to 0.01 ETH in network fees per run'); await expect(review).toContainText(PAYEE);
    await review.getByText('What is enforced where').click(); await expect(review).toContainText('By the wallet service (Privy)'); await expect(review).not.toContainText('on-chain delegation');
    await shot(page, 'review', review);
    // Nothing can run before the passkey signs these limits.
    expect(await query(`SELECT state FROM automation_rules WHERE owner_account = $1 AND execution_mode = 'DELEGATED_WITH_LIMITS'`, [owner.address.toLowerCase()])).toEqual([{ state: 'PAUSED' }]);
    await review.getByRole('button', { name: 'Authorize with passkey', exact: true }).click();
    await expect(create).toContainText('Now deposit in the automation wallet.');
    const [grant] = await query<{ wallet: string }>(`SELECT session_address AS wallet FROM credential_grants WHERE owner_account = $1 AND state = 'ACTIVE'`, [owner.address.toLowerCase()]);
    await expect(create).toContainText('No run yet: one needs 25 USDC'); await shot(page, 'deposit', create);

    // A deposit, then the hour comes: the run is paid from the automation wallet, and neither the wallet, the passkey nor Privy's window is asked for anything.
    await chainControl('MOCK_baseFund', [grant!.wallet, '100000000', '100000000000000000']);
    await workspace.getByRole('button', { name: 'Close', exact: true }).first().click();
    const card = workspace.getByRole('article', { name: 'Automatic automation Rent', exact: true }), base = () => chainControl<{ usdc: string; sends: number }>('MOCK_baseBalance', [PAYEE]);
    // Its next hour, as the scheduler keeps it, a few seconds later: both dispatches run on the suite's test clock.
    const hour = async () => new Date(new Date((await query<{ at: string }>('SELECT next_evaluation_at AS at FROM automation_rules WHERE owner_account = $1', [owner.address.toLowerCase()]))[0]!.at).getTime() + 20_000);
    const run = async (at: Date) => { expect((await dispatch(at)).status).toBe(200); for (let i = 0; i < 2; i++) expect((await delegationDispatch(at)).status).toBe(200); };
    const due = await hour(); await run(due);
    expect(await base()).toEqual({ usdc: '25000000', sends: 1 }); expect((await signing()).length).toBe(walletAsked);
    await page.reload(); await expect(card).toContainText(await leftThisMonth(owner.address, due)); await expect(card).toContainText('75 USDC'); await expect(card).toContainText('Settled'); await expect(card).toContainText('3 runs');
    await shot(page, 'card', card);

    // Paused: the next hour starts nothing. Resumed, it would.
    await card.getByRole('button', { name: 'Pause', exact: true }).click(); await expect(card).toContainText('Paused');
    const later = new Date(due.getTime() + WEEK_MS); await run(later); expect(await base()).toEqual({ usdc: '25000000', sends: 1 });
    await card.getByRole('button', { name: 'Resume', exact: true }).click(); await expect(card.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();

    // The funds go back to the owner's wallet and to no other, signed by the person. Revoking takes FloFi's key off, and says so once the wallet service has said it.
    await card.getByRole('button', { name: 'Return USDC', exact: true }).click(); await expect(privyDialog(page)).toContainText(owner.address.toLowerCase()); await privyDialog(page).getByRole('button', { name: 'Approve' }).click();
    await expect.poll(async () => (await chainControl<{ usdc: string }>('MOCK_baseBalance', [owner.address.toLowerCase()])).usdc).toBe('75000000');
    await card.getByRole('button', { name: 'Revoke authorization', exact: true }).click(); await expect(card.locator('.automation-badge')).toHaveText('Revoked');
    expect(await query(`SELECT state FROM credential_grants WHERE owner_account = $1`, [owner.address.toLowerCase()])).toEqual([{ state: 'REVOKED' }]);
    await run(new Date(later.getTime() + WEEK_MS)); expect((await base()).sends).toBe(2);
    expect(errors).toEqual([]);
  });

  test('BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-002: a recurring buy authorized once swaps on its due date into the owner\'s wallet; buying ETH itself is refused in one sentence', async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await withAccount(page, 'e2e-automatic-swap');
    await virtualAuthenticator(page);
    const { owner, signing } = await provenOwner(page);
    await page.goto('/login');
    await (await signInMethod(page, 'Google')).click();
    await expect(page).not.toHaveURL(/\/login/);
    // The swap that is repeated, built on the Canvas and saved: the routes of the form itself are on test networks here.
    await openBuilder(page);
    await sendChatCommand(page, 'swap 25 USDC to WETH on Base slippage 100 bps');
    await chooseWorkflowMenuItem(page, 'Save plan');
    await page.goto('/app/automations');
    const workspace = page.getByRole('region', { name: 'Automations', exact: true }), create = workspace.getByRole('form', { name: 'Create an automation', exact: true });
    // Nothing runs by itself yet: one quiet line, in a panel no taller than the one above it.
    const none = workspace.locator('section[aria-labelledby="automation-delegated"]'), above = workspace.locator('section[aria-labelledby="automation-rules"]');
    await expect(none).toContainText('No automatic automations yet.'); await expect(none.locator('.workspace-empty')).toHaveCount(0); await shot(page, 'empty', none); await shot(page, 'page', workspace);
    expect((await none.boundingBox())!.height).toBeLessThanOrEqual((await above.boundingBox())!.height + 4);
    await workspace.getByRole('button', { name: /Recurring buy/ }).click();
    const automatic = workspace.getByRole('radio', { name: 'Automatic within limits', exact: true }), mode = workspace.getByRole('radiogroup', { name: 'Execution', exact: true });
    await create.getByLabel('Name', { exact: true }).fill('Weekly WETH');
    await create.getByLabel('Asset', { exact: true }).selectOption('ETH'); await create.getByLabel('Network', { exact: true }).selectOption('base');
    await expect(automatic).toBeDisabled(); await expect(mode).toContainText('Buying ETH cannot be automatic. Choose WETH.'); await shot(page, 'refused', create.locator('..'));
    await create.getByLabel('Prepare', { exact: true }).selectOption('PLAN'); await create.getByLabel('Saved workflow', { exact: true }).selectOption({ index: 1 });
    await expect(automatic).toBeEnabled(); await automatic.check(); await expect(mode.getByRole('paragraph')).toHaveCount(0);
    await create.getByRole('button', { name: 'Continue', exact: true }).click();
    await create.getByRole('button', { name: 'Continue', exact: true }).click();
    const setup = create.locator('.automatic-setup'), into = owner.address.toLowerCase();
    await expect(setup).toContainText(`Swap exactly 25 USDC for WETH on Base, into your wallet ${into}.`); await expect(setup).toContainText('One run would bring about 0.01 WETH now.');
    await setup.getByLabel('Budget (USDC)', { exact: true }).fill('100');
    await setup.getByLabel('Highest network fee per run (ETH)', { exact: true }).fill('0.01');
    await setup.getByLabel('Last day', { exact: true }).fill(new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10));
    await setup.getByRole('button', { name: 'Create FloFi Wallet', exact: true }).click();
    await setup.getByRole('button', { name: 'Add a passkey', exact: true }).click();
    // The least it may bring is the owner's to write, and nothing goes on without it.
    await expect(setup.getByRole('button', { name: 'Set up and review', exact: true })).toBeDisabled(); await setup.getByLabel('Least to receive per run (WETH)', { exact: true }).fill('0.009'); await shot(page, 'swap-limits', setup);
    const walletAsked = (await signing()).length;
    await setup.getByRole('button', { name: 'Set up and review', exact: true }).click();
    await expect(privyDialog(page)).toContainText('Swap exactly 25 USDC for WETH on Base'); await privyDialog(page).getByRole('button', { name: 'Approve' }).click();
    const review = page.getByRole('region', { name: 'Authorization review', exact: true });
    await expect(review).toContainText('at least 0.009 WETH received per run'); await expect(review).toContainText('1% slippage'); await expect(review).toContainText(into); await review.getByText('What is enforced where').click(); await expect(review).toContainText('least you receive per execution'); await shot(page, 'swap-review', review);
    await review.getByRole('button', { name: 'Authorize with passkey', exact: true }).click();
    await expect(create).toContainText('Now deposit in the automation wallet.');
    const [grant] = await query<{ wallet: string }>(`SELECT session_address AS wallet FROM credential_grants WHERE owner_account = $1 AND state = 'ACTIVE'`, [into]);
    await chainControl('MOCK_baseFund', [grant!.wallet, '100000000', '100000000000000000']);
    const at = new Date(new Date((await query<{ at: string }>('SELECT next_evaluation_at AS at FROM automation_rules WHERE owner_account = $1', [into]))[0]!.at).getTime() + 20_000), run = async (when: Date) => { expect((await dispatch(when)).status).toBe(200); for (let i = 0; i < 2; i++) expect((await delegationDispatch(when)).status).toBe(200); };
    await run(at);
    expect(await chainControl('MOCK_baseWeth', [into])).toBe('10000000000000000'); expect(await chainControl('MOCK_baseBalance', [grant!.wallet])).toMatchObject({ usdc: '75000000' }); expect(await chainControl('MOCK_baseWeth', [grant!.wallet])).toBe('0'); expect((await signing()).length).toBe(walletAsked);
    await page.reload(); const card = workspace.getByRole('article', { name: 'Automatic automation Weekly WETH', exact: true });
    await expect(card).toContainText('Swap 25 USDC for WETH on Base'); await expect(card).toContainText('Settled'); await expect(card).toContainText('+0.01 WETH'); await expect(card).toContainText(await leftThisMonth(owner.address, at)); await shot(page, 'swap-card', card);
    await card.getByRole('button', { name: 'Revoke authorization', exact: true }).click(); await expect(card.locator('.automation-badge')).toHaveText('Revoked');
    await run(new Date(at.getTime() + WEEK_MS)); expect(await chainControl('MOCK_baseWeth', [into])).toBe('10000000000000000');
    expect(errors).toEqual([]);
  });
});
