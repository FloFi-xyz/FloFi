// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 — Kamino Lend and Jupiter Lend on the existing Supply / Borrow cards, in the public Mainnet-only product,
 * on the MOCKED loopback chains of e2e/solana-devnet-harness.mjs (127.0.0.1:8552 `/kamino-rpc` + `/kamino-control`, `/jupiter-lend-rpc` +
 * `/jupiter-lend-control` and `/jupiter-lend-api`, the loopback of the official Lend API; all served from the compiler's MOCKED chains):
 *
 *   Create: Add supply (or borrow) → Solana in the card's network picker → the protocol (Kamino Lend / Jupiter Lend) on the card → one market of
 *   the protocol's own list (MOCKED-labelled facts, base APR read on chain) → the amount; the canonical IR names the protocol and the market.
 *   Simulate: the header names the workflow's network, the owner connects the Solana wallet there, and Simulate runs the real server action (a
 *   `kamino-` / `jlend-` run of the app's in-process MOCKED runtime of that protocol). Execute keeps the provenance boundary: a MOCKED result
 *   never offers an enabled Authorize and nothing is asked of the wallet. The opted-in loopback diagnostics show the run's own Review: operation,
 *   protocol, market, what the wallet spends at most or receives at least, the position, the protocol's limits (Kamino: max LTV / liquidation LTV;
 *   Jupiter Lend vault: collateral factor / liquidation threshold / liquidation max limit) and FloFi's 2x liquidation margin where it applies —
 *   labelled MOCKED and never an Aave health factor.
 *   Execute: the owner's explicit acceptance of that Review and the run's ONE signed transaction are made by the test through the very runtime the
 *   server action runs (same journal, loopback RPC and Lend API, MOCKED provenance; the orca-position-management pattern), signed by the existing
 *   MOCKED Solana wallet (createMockedSolanaWallet: its disposable key lives in this test process). The server verifies and sends the exact bytes
 *   once to the loopback chain and reconciles them; after a new page load the browser recovers the run and shows it reconciled, with MOCKED
 *   evidence. The page itself never asks the wallet for a transaction.
 *
 * Covered: a Kamino Lend USDC supply (a first deposit that creates the owner's obligation) and a Jupiter Lend Borrow vault 1 (SOL/USDC) USDC borrow
 * against SOL collateral opened outside FloFi. MOCKED loopback only: the browser reaches only the app origin (the shared network guard); nothing
 * is broadcast to a public network, and none of this is evidence of a mainnet execution.
 */
import type { Locator, Page } from '@playwright/test';
import { solanaLendingProfile } from '@defi-workflow-engine/action-registry';
import { createMockedSolanaWallet } from '@defi-workflow-engine/reference-compiler';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createSolanaLendingService, solanaLendingTransport, type SolanaLendingRecord } from '../src/server/solana-lending-service';
import { openBuilder, openEditorSection } from './build-entry-navigation';
import { assertNoFinancialCanvasAction, assertPassiveWallet, chooseWallet, continueToAuthorization, expect, installPassiveWallet, openSimulationDetails,
  readWorkflowIr, test } from './fixtures';
import { installSolanaWallet, MOCKED_SOLANA_WALLET, signRequests } from './jupiter-fixtures';

/**
 * Selected (FLOFI_SOLANA_LENDING_E2E), this proof runs or FAILS: a missing prerequisite is never a skip the guarded runner would count as a pass.
 * Not selected, it is skipped. Only the names of what is missing are reported, never a value.
 */
const SELECTED = process.env.FLOFI_SOLANA_LENDING_E2E === 'MOCKED_LOOPBACK_ONLY';
const MISSING = [...process.env.GRYLOO_SOLANA_DEVNET_E2E === 'MOCKED_LOOPBACK_ONLY' ? [] : ['GRYLOO_SOLANA_DEVNET_E2E'],
  ...process.env.GRYLOO_KAMINO_LENDING_JOURNAL?.trim() ? [] : ['GRYLOO_KAMINO_LENDING_JOURNAL'],
  ...process.env.GRYLOO_JUPITER_LEND_JOURNAL?.trim() ? [] : ['GRYLOO_JUPITER_LEND_JOURNAL'],
  ...process.env.FLOFI_E2E_NETWORK_SCOPE === 'PUBLIC_MAINNET' ? [] : ['FLOFI_E2E_NETWORK_SCOPE']];
if (SELECTED && MISSING.length) throw new Error(`SOLANA_LENDING_E2E_PREREQUISITE_MISSING: ${MISSING.join(', ')}`);
test.skip(!SELECTED, 'Runs only in the MOCKED Solana lending profile (FLOFI_SOLANA_LENDING_E2E=MOCKED_LOOPBACK_ONLY)');
test.setTimeout(180_000);

type Protocol = 'kamino-lend' | 'jupiter-lend';
type Wallet = ReturnType<typeof createMockedSolanaWallet>;
const HARNESS = 'http://127.0.0.1:8552';
const CONTROL: Readonly<Record<Protocol, string>> = { 'kamino-lend': 'kamino-control', 'jupiter-lend': 'jupiter-lend-control' };
/** One validated control of a MOCKED lending chain (loopback only; the harness refuses anything outside its closed set). */
async function lendingControl<T>(protocol: Protocol, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(`${HARNESS}/${CONTROL[protocol]}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const value = await response.json() as { result?: T; error?: string };
  if (!response.ok || value.error) throw new Error(`MOCK_HARNESS_ERROR ${value.error ?? response.status}`);
  return value.result as T;
}
type Balances = { lamports: string; usdc: string; usdt: string };
/**
 * The runtime the app's server action runs in MOCKED harness mode (src/app/solana-lending-action.ts `current`): the same journal (inherited from
 * the Playwright config, refused unless it is this run's own), the same loopback transport, MOCKED provenance, execution enabled only because it
 * is the harness.
 */
function ownerRuntime(protocol: Protocol) {
  const variable = protocol === 'kamino-lend' ? 'GRYLOO_KAMINO_LENDING_JOURNAL' : 'GRYLOO_JUPITER_LEND_JOURNAL';
  const journalDir = process.env[variable], profile = solanaLendingProfile(protocol);
  if (!SELECTED || !journalDir || !/\/gryloo-(kamino-lending|jupiter-lend)-[0-9]+-[0-9]+$/.test(journalDir) || !profile) throw new Error('MOCK_JOURNAL_DENIED');
  const { rpc, ports } = solanaLendingTransport(protocol, 'harness', process.env);
  return createSolanaLendingService({ profile, rpc, ports, journalDir, provenance: 'MOCKED', executionEnabled: true });
}
/**
 * The owner's explicit acceptance of the run's current Review, then its ONE signed transaction (prepared durably → signed by the owner's MOCKED
 * wallet in this process → verified and sent once by the runtime → observed until reconciled).
 */
async function ownerExecutes(protocol: Protocol, id: string, wallet: Wallet): Promise<SolanaLendingRecord> {
  const runtime = ownerRuntime(protocol), run = await runtime.load(id);
  await runtime.review(id, run.review.commitment, run.review.workflow as SemanticWorkflow);
  const begun = await runtime.begin(id, wallet.owner, run.review.workflow as SemanticWorkflow);
  expect(begun.walletChain).toBe('solana:mainnet');
  await runtime.submit(id, wallet.sign(begun.unsignedTransaction));
  let record = await runtime.observe(id);
  await expect.poll(async () => (record = await runtime.observe(id)).verdict, { timeout: 60_000, intervals: [1_000] }).toBe('RECONCILED');
  return record;
}

const RUN_KEY = 'flofi:solana-lending';
const lendingRun = (page: Page) => page.evaluate(key => (JSON.parse(window.localStorage.getItem(key) ?? 'null') as { id?: string } | null)?.id ?? null, RUN_KEY);
const cards = (page: Page) => page.locator('.build-flow-surface .composer-card');
const panel = (page: Page) => page.getByRole('region', { name: 'Solana lending', exact: true });
async function addCard(page: Page, action: 'supply' | 'borrow') {
  await page.getByRole('button', { name: `Add ${action}`, exact: true }).click();
  return cards(page).last();
}
/** The card's own picker: Solana in its network column, then the protocol on the card and one market of the protocol's list. */
async function chooseLendingMarket(page: Page, card: Locator, protocol: 'Kamino Lend' | 'Jupiter Lend', market: string) {
  await card.getByRole('button', { name: 'Select source token', exact: true }).click();
  await page.getByRole('region', { name: 'Action network picker', exact: true }).getByRole('button', { name: 'Solana', exact: true }).click();
  const protocols = card.getByRole('group', { name: 'Lending protocol', exact: true });
  await expect(protocols.getByRole('button')).toHaveText(['Kamino Lend', 'Jupiter Lend']);
  const choice = protocols.getByRole('button', { name: protocol, exact: true });
  if (await choice.getAttribute('aria-pressed') !== 'true') await choice.click();
  await expect(choice).toHaveAttribute('aria-pressed', 'true');
  await expect(card.locator('.composer-provider')).toHaveText(protocol);
  if (!(await page.getByRole('region', { name: 'Source token picker', exact: true }).count()))
    await card.getByRole('button', { name: 'Select source token', exact: true }).click();
  const picker = page.getByRole('region', { name: 'Source token picker', exact: true });
  const list = picker.locator('.solana-lending-picker');
  await expect(list).toHaveAttribute('data-live', 'LIVE', { timeout: 30_000 });
  // The market read is the MOCKED loopback chain, labelled as such; nothing is presented as a live market, nothing as an Aave health factor.
  await expect(list).toHaveAttribute('data-provenance', 'MOCKED');
  await expect(picker).toContainText('Test fixture data (MOCKED): not a live market read.');
  await expect(picker).not.toContainText(/health factor/i);
  const option = picker.getByRole('radio', { name: market, exact: true });
  if (!(await option.isChecked())) await picker.locator('label.lending-card-option').filter({ has: option }).click();
  await expect(option).toBeChecked();
  await page.getByRole('region', { name: 'Source asset picker', exact: true }).getByRole('button', { name: 'Hide token picker', exact: true }).click();
}
async function enterAmount(page: Page, card: Locator, symbol: string, amount: string) {
  const field = card.getByRole('textbox', { name: `Source amount (${symbol})`, exact: true });
  await field.fill(amount); await field.press('Enter');
  await expect(page.locator('.summary-bar')).not.toHaveAttribute('data-workflow-revision', '0');
}
/** The single authored Solana lending node, read from the canonical IR (never from the card text). */
async function lendingNode(page: Page) {
  const workflow = JSON.parse(await readWorkflowIr(page)) as { nodes: { actionType: string; chainId: string; adapterConstraints?: { protocols?: string[] };
    inputs: { name: string; value: unknown }[] }[] };
  expect(workflow.nodes).toHaveLength(1);
  const node = workflow.nodes[0]!;
  return { actionType: node.actionType, chainId: node.chainId, protocol: node.adapterConstraints?.protocols?.[0],
    amount: node.inputs.find(input => input.name === 'amount')?.value, market: node.inputs.find(input => input.name === 'market')?.value };
}
/**
 * Simulate in the product: the header names the workflow's network (Solana) and the owner connects the Solana wallet there (connecting never
 * signs); Simulate runs the real server action and the product's simulation names the step. Returns the new run's id. Nothing is signed or sent.
 */
async function simulateInProduct(page: Page, protocol: Protocol, summary: RegExp): Promise<string> {
  await page.getByRole('button', { name: 'Simulate workflow', exact: true }).click();
  await page.getByRole('group', { name: 'Wallet connection', exact: true }).getByRole('button', { name: 'Connect Wallet', exact: true }).click();
  await chooseWallet(page, MOCKED_SOLANA_WALLET, 'Solana');
  const simulation = page.getByRole('region', { name: 'Simulation', exact: true });
  await simulation.getByRole('button', { name: 'Simulate workflow', exact: true }).click();
  await expect(simulation.getByRole('region', { name: 'Workflow actions', exact: true })).toContainText(summary, { timeout: 60_000 });
  const pattern = protocol === 'kamino-lend' ? /^kamino-[a-f0-9]{32}$/ : /^jlend-[a-f0-9]{32}$/;
  await expect.poll(async () => pattern.test(await lendingRun(page) ?? ''), { timeout: 30_000 }).toBe(true);
  expect(await lendingControl<number>(protocol, { action: 'sent' })).toBe(0);
  expect(await signRequests(page)).toBe(0);
  return (await lendingRun(page))!;
}
/** Execute presents the step; a MOCKED result never offers an enabled Authorize, and nothing is asked of the wallet or sent. */
async function mockedBoundary(page: Page, protocol: Protocol) {
  await continueToAuthorization(page).click();
  await expect(page.getByRole('main', { name: 'Execution workspace', exact: true })).toBeVisible();
  await assertNoFinancialCanvasAction(page);
  expect(await lendingControl<number>(protocol, { action: 'sent' })).toBe(0);
  expect(await signRequests(page)).toBe(0);
}
/**
 * The opted-in loopback diagnostics (the same workspace, no reload) show the run's own Review in the Solana lending panel: MOCKED-labelled,
 * protocol-native, never an Aave health factor, never "safe"; MOCKED offers no acceptance there either.
 */
async function lendingReview(page: Page) {
  await openEditorSection(page, 'Simulate');
  await openSimulationDetails(page);
  const review = panel(page).getByLabel('Lending review', { exact: true });
  await expect(review).toBeVisible({ timeout: 30_000 });
  await expect(panel(page).locator('[data-provenance="MOCKED"]')).toHaveText('MOCKED: a closed-replay test run on a simulated chain. Nothing here is a public Solana execution.');
  await expect(page.locator('body')).not.toContainText(/health factor/i);
  await expect(panel(page)).not.toContainText(/\bsafe\b|guaranteed/i);
  await expect(panel(page).getByRole('button', { name: /^(Accept .* review|Execute)$/ })).toHaveCount(0);
  return review;
}
/** The value of one term of a description list: only the list's own term/value pairs (direct children), never a nested list's row. */
const exactText = (label: string) => new RegExp('^' + label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
const row = (list: Locator, label: string) => list.locator(':scope > div').filter({ has: list.page().locator(':scope > dt', { hasText: exactText(label) }) }).locator(':scope > dd');
/**
 * After a new page load the browser recovers the run from FloFi (its pointer): Execute shows it completed and reconciled as a local (MOCKED
 * loopback) execution with what the wallet actually moved, and the opted-in diagnostics show the run's recorded evidence (protocol and market).
 * Nothing is asked of the wallet or sent again.
 */
async function recoveredResult(page: Page, protocol: Protocol, id: string, provider: 'Kamino Lend' | 'Jupiter Lend', moved: RegExp, market: string) {
  await page.goto('/app');
  await openEditorSection(page, 'Execute');
  await expect(page.locator('#workspace')).toContainText('Execution status: Reconciled', { timeout: 30_000 });
  const shown = page.locator('body');
  await expect(shown).toContainText('Execution completed');
  await expect(shown).toContainText(provider);
  await expect(shown).toContainText(moved);
  await expect(shown).toContainText('Local execution · no public-chain transactions');
  await expect(shown).not.toContainText(/health factor/i);
  await page.evaluate(() => {
    if (!(window as unknown as { __flofiEngineeringWorkflow?: string }).__flofiEngineeringWorkflow) throw Error('ENGINEERING_HARNESS_REQUIRED');
    window.history.pushState(null, '', '/__engineering');
  });
  const technical = page.locator('.execute-technical');
  await expect(technical).toBeVisible();
  if (!(await technical.evaluate(element => (element as HTMLDetailsElement).open))) await technical.locator('> summary').click();
  const record = technical.locator('.execution-evidence-details > dl');
  await expect(row(record, 'Protocol')).toHaveText(provider);
  await expect(row(record, 'Market')).toHaveText(market);
  expect(await lendingRun(page)).toBe(id);
  expect(await lendingControl<number>(protocol, { action: 'sent' })).toBe(1);
  expect(await signRequests(page)).toBe(0);
}

const pageErrors = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => {
  const errors: string[] = []; pageErrors.set(page, errors); page.on('pageerror', error => errors.push(error.message));
});
test.afterEach(async ({ page }) => { expect(pageErrors.get(page)).toEqual([]); });
/**
 * A fresh MOCKED chain and owner. The page's Wallet Standard double connects on mainnet-beta and refuses any transaction request (the owner signs
 * through the runtime below). The Canvas toolbar adds a Supply / Borrow card only with an EVM account or an already connected Solana mainnet session
 * (then it starts on Solana); these specs connect Solana only at Simulate, so the existing passive authoring identity is kept: it answers
 * eth_accounts / eth_chainId only and refuses every other request (asserted at the end), and the card starts on its Aave default network.
 */
async function setup(page: Page, protocol: Protocol, funding: Record<string, string>): Promise<Wallet> {
  const wallet = createMockedSolanaWallet();
  await lendingControl(protocol, { action: 'reset', owner: wallet.owner, ...funding });
  await installSolanaWallet(page, wallet, { chains: ['solana:mainnet'], forbidTransactions: true });
  await installPassiveWallet(page);
  await openBuilder(page);
  return wallet;
}

test('Kamino Lend: a USDC supply on the Supply card — Solana, protocol, market, amount, Simulate, the protocol\'s Review, one owner signature, reconciled', async ({ page }) => {
  const wallet = await setup(page, 'kamino-lend', { lamports: '5000000000', usdc: '50000000' });
  const card = await addCard(page, 'supply');
  await chooseLendingMarket(page, card, 'Kamino Lend', 'USDC · Main Market');
  await expect(card.locator('.composer-chain')).toHaveText('Solana');
  await enterAmount(page, card, 'USDC', '10');
  expect(await lendingNode(page)).toMatchObject({ actionType: 'supply', protocol: 'kamino-lend', amount: { amount: '10000000', asset: { decimals: 6 } } });
  const id = await simulateInProduct(page, 'kamino-lend', /Supply\s*10 USDC · Kamino Main Market · USDC/);
  await mockedBoundary(page, 'kamino-lend');
  const review = await lendingReview(page);
  await expect(row(review, 'Operation')).toHaveText('Supply');
  await expect(row(review, 'Protocol')).toHaveText('Kamino Lend');
  await expect(row(review, 'Amount')).toHaveText('10 USDC');
  // Authorization never exceeds the owner's amount.
  await expect(row(review, 'Spends at most')).toHaveText('10 USDC');
  await expect(row(review, 'Position')).toHaveText('Kamino Lend obligation');
  // Kamino's own limits (max LTV, liquidation LTV); a supply adds no debt, so FloFi's margin does not apply.
  const limits = panel(page).getByLabel('Protocol limits', { exact: true });
  await expect(row(limits, 'Max LTV')).toHaveText(/^\d+\.\d{2}%$/);
  await expect(row(limits, 'Liquidation LTV')).toHaveText(/^\d+\.\d{2}%$/);
  await expect(panel(page)).toContainText('This operation adds no debt; the protocol re-checks its own limits on chain.');

  const record = await ownerExecutes('kamino-lend', id, wallet);
  expect(record).toMatchObject({ provenance: 'MOCKED', verdict: 'RECONCILED', evidenceClass: 'MOCKED', review: { owner: wallet.owner, maximumSpend: '10000000' } });
  expect((await lendingControl<Balances>('kamino-lend', { action: 'balances', owner: wallet.owner })).usdc).toBe('40000000');
  await recoveredResult(page, 'kamino-lend', id, 'Kamino Lend', /Actually spent\s*10 USDC/, record.review.marketLabel);
  await assertPassiveWallet(page);
});

test('Jupiter Lend: a USDC borrow from the SOL/USDC Borrow vault against SOL collateral — the vault\'s limits and FloFi\'s 2x margin, one owner signature, reconciled', async ({ page }) => {
  const wallet = await setup(page, 'jupiter-lend', { lamports: '5000000000' });
  // A vault position opened outside FloFi: 2 SOL of collateral and no debt yet (bound at Simulate as the owner's DEFAULT position in vault 1).
  await lendingControl('jupiter-lend', { action: 'seed', owner: wallet.owner, vaultId: 1, collateral: '2000000000' });
  const card = await addCard(page, 'borrow');
  await chooseLendingMarket(page, card, 'Jupiter Lend', 'USDC · Borrow vault SOL/USDC');
  await enterAmount(page, card, 'USDC', '5');
  expect(await lendingNode(page)).toMatchObject({ actionType: 'borrow', protocol: 'jupiter-lend', amount: { amount: '5000000', asset: { decimals: 6 } } });
  const id = await simulateInProduct(page, 'jupiter-lend', /Borrow\s*5 USDC · Jupiter Lend/);
  await mockedBoundary(page, 'jupiter-lend');
  const review = await lendingReview(page);
  await expect(row(review, 'Operation')).toHaveText('Borrow');
  await expect(row(review, 'Protocol')).toHaveText('Jupiter Lend');
  await expect(row(review, 'Receives at least')).toHaveText('5 USDC');
  await expect(row(review, 'Position')).toHaveText('Jupiter Lend vault position');
  await expect(row(review, 'Existing position')).toHaveText(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  // The vault's own limits and its debt ratio before → after; FloFi keeps the debt at or below half of the liquidation limit.
  const limits = panel(page).getByLabel('Protocol limits', { exact: true });
  await expect(row(limits, 'Max LTV (collateral factor)')).toHaveText(/^\d+\.\d{2}%$/);
  await expect(row(limits, 'Liquidation threshold')).toHaveText(/^\d+\.\d{2}%$/);
  await expect(row(limits, 'Liquidation max limit')).toHaveText(/^\d+\.\d{2}%$/);
  await expect(panel(page).getByRole('table', { name: 'Position before and after', exact: true }).getByRole('row', { name: /^Debt ratio/ })).toBeVisible();
  await expect(panel(page).locator('[data-lending-policy="FLOFI_LIQUIDATION_MULTIPLE_2"]'))
    .toHaveText(/^FloFi keeps debt at or below half of the liquidation limit: Debt ratio \d+\.\d{2}% · FloFi limit \d+\.\d{2}% · liquidation \d+\.\d{2}%$/);

  const record = await ownerExecutes('jupiter-lend', id, wallet);
  expect(record).toMatchObject({ provenance: 'MOCKED', verdict: 'RECONCILED', evidenceClass: 'MOCKED', review: { owner: wallet.owner, minimumReceive: '5000000' } });
  expect((await lendingControl<Balances>('jupiter-lend', { action: 'balances', owner: wallet.owner })).usdc).toBe('5000000');
  await recoveredResult(page, 'jupiter-lend', id, 'Jupiter Lend', /Actually received\s*5 USDC/, record.review.marketLabel);
  await assertPassiveWallet(page);
});
