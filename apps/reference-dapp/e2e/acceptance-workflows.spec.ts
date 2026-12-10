// SPDX-License-Identifier: AGPL-3.0-only
/** Integrated acceptance on disposable PostgreSQL and MOCKED loopback chains. No public broadcasts. */
import { test, expect, sendChatCommand, openSimulationDetails, proveConnectedEvmWallet, readWorkflowIr } from './fixtures';
import { CROSSCHAIN_ROUTER_BASE_SEPOLIA_ARBITRUM_SEPOLIA as TESTNET } from '@defi-workflow-engine/action-registry';
import { createRouterHarness } from './router-harness';
import type { Locator, Page } from '@playwright/test';
import { createDatabase, createLogger } from '@defi-workflow-engine/cloud-runtime';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createBackend, type FlowResult } from '../backend/app';
import type { RouterBegin, RouterRecord } from '../src/server/router-service';
import { createTestWallet, type TestWallet } from '../../../packages/reference-reconciler/test/test-wallet';
import { installJourneyWallet, resetJourneyHarness, journeySends, switchAccount, walletRequests, setWalletChain } from './journey-fixtures';
import { chooseWorkflowMenuItem, continueToBuilder, type EditorSection, openBuilder, openDashboard, openEditorSection, openNavigation, openPublicReviewPanel, reloadBuilder, simulationReviewPanel } from './build-entry-navigation';

const stage = (page: Page, name: EditorSection) => openEditorSection(page, name);
async function author(page: Page) {
  await sendChatCommand(page, 'Bridge 1 USDC from Base Sepolia to Arbitrum Sepolia');

}
async function savedCanonical(owner: string) {
  if (!process.env.FLOFI_E2E_DATABASE_URL) throw Error('MOCK_DATABASE_REQUIRED');
  const db = createDatabase({ connectionString: process.env.FLOFI_E2E_DATABASE_URL, maxConnections: 1 });
  try { return (await db.query<{ semantic_workflow: SemanticWorkflow }>('SELECT semantic_workflow FROM saved_workflows WHERE owner_account=$1', [owner])).rows[0]!.semantic_workflow; }
  finally { await db.close(); }
}
async function libraryWorkspace(page: Page, language: 'EN' | 'PT' = 'EN') {
  const label = language === 'PT' ? 'Seus fluxos' : 'Your workflows';
  // BUILD UX POLISH 004 (UX-01): on a desktop the navigation is a persistent rail (nothing to open); a phone opens the ☰ drawer first.
  await openNavigation(page);
  const sidebar = page.getByRole('complementary', { name: language === 'PT' ? 'Navegação da FloFi' : 'FloFi navigation' });
  await expect(sidebar.getByRole('link', { name: label, exact: true })).toBeVisible();
  for (const text of ['Refresh', 'Loading', 'temporarily unavailable', 'Save workflow', 'No workflows yet.', 'Ainda não há workflows.']) await expect(sidebar).not.toContainText(text);
  await expect(sidebar.locator('.saved-workflows, .navigation-workflows')).toHaveCount(0);
  await sidebar.getByRole('link', { name: label, exact: true }).click();
  await expect(page).toHaveURL('/app/workflows');
  await expect(page.locator('main').getByRole('heading', { name: label, exact: true })).toBeVisible();
  return page.locator('main').getByRole('region', { name: label, exact: true });
}
/** Compact execution rows disclose their existing workflow/reconciliation metadata on request (P0 approved UX, board 11: rows of one list). */
async function expandRecordedWorkflows(library: Locator, language: 'EN' | 'PT' = 'EN') {
  const records = library.locator('.ux-workflow-rows .ux-record');
  await expect(records).toHaveCount(3);
  for (const record of await records.all()) {
    const disclosure = record.getByRole('button', { name: language === 'PT' ? /^Mostrar detalhes de / : /^Show details for / });
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    await expect(record.locator('.dashboard-run-message')).toBeHidden();
    await disclosure.click();
    await expect(record.getByRole('button', { name: language === 'PT' ? /^Ocultar detalhes de / : /^Hide details for / })).toHaveAttribute('aria-expanded', 'true');
    await expect(record.locator('.dashboard-run-message')).toBeVisible();
  }
}
const ok = <T,>(result: FlowResult): T => { if (!result.ok) throw Error(result.code); return result.value as T; };
const workflowSaved = (page: Page) => page.getByRole('main', { name: 'Workflow workspace', exact: true })
  .getByRole('status').filter({ hasText: /^Workflow saved\.$/ });
/** Existing owner runtime creates the durable execution fixtures; the only sends go to the MOCKED loopback chain. */
let fixtureNonce = 3n;
async function executeFixture(workflow: SemanticWorkflow, owner: TestWallet) {
  if (process.env.GRYLOO_CLOUD_RUNTIME_E2E !== 'EMBEDDED_LOOPBACK_ONLY' || !process.env.FLOFI_E2E_DATABASE_URL) throw Error('MOCK_SEED_DENIED');
  const db = createDatabase({ connectionString: process.env.FLOFI_E2E_DATABASE_URL, maxConnections: 2 });
  const harness = createRouterHarness({ profile: TESTNET, owner: owner.address, nonce: fixtureNonce });
  try {
    const backend = createBackend({ db, env: { GRYLOO_ROUTER_TESTNET_HARNESS: 'MOCKED_LOOPBACK_ONLY' }, tenantId: 'default', holderId: 'acceptance-seed', evidenceStore: null,
      logger: createLogger({ service: 'acceptance', sink: () => undefined }), rpc: { 'crosschain-router-testnet': harness.baseRpc },
      routers: { 'crosschain-router-testnet': { destinationRpc: harness.arbitrumRpc, providers: harness.providers } } });
    const call = (method: string, args: unknown[]) => backend.callFlow('crosschain-router-testnet', method, args, undefined, owner.address);
    const run = ok<RouterRecord>(await call('simulate', [workflow, owner.address]));
    ok(await call('review', [run.id, run.review.commitment, workflow]));
    // Explicit test-wallet operations, through the same attempt/handoff/report/observe contract as the owner browser.
    for (let i = 0; i < 2; i++) {
      const next = ok<RouterBegin>(await call('begin', [run.id, owner.address, workflow]));
      ok(await call('handoff', [run.id]));
      const hash = harness.wallet.send(next.transaction);
      ok(await call('report', [run.id, { kind: 'HASH', hash }]));
      const current = ok<RouterRecord>(await call('observe', [run.id]));
      if (next.attempt.step === 'DEPOSIT' || current.phase === 'RECONCILED') break;
    }
    harness.advance(20);
    ok<RouterRecord>(await call('observe', [run.id]));
    // The fill is mined when MOCK_advance processes it; advance again past destination safe-head lag.
    harness.advance(12);
    const final = ok<RouterRecord>(await call('observe', [run.id]));
    expect(final.verdict).toBe('RECONCILED'); expect(final.evidence?.bundle.environment).toBe('MOCKED');
    fixtureNonce += BigInt(harness.counters.sends);
    return final.id;
  } finally { await db.close(); }
}

test.beforeEach(async ({ page }) => {
  // Build estimates must never contact a public provider from this browser suite.
  await page.route('**/api/build-estimate', route => route.fulfill({ json: { ok: false, code: 'ESTIMATE_UNAVAILABLE' } }));
});

test('new workflow identity is unique per load and matches the serialized server identity after hydration', async ({ page, networkGuard }) => {
  const response = await page.goto('/app');
  // The initial Build page keeps the technical IR inspector closed. The request
  // identity is still serialized in the server component's provider props.
  const server = (await response!.text()).match(/initialWorkflowId.{0,12}(workflow-[0-9a-f-]{36})/)?.[1];
  expect(server).toBeDefined();
  await continueToBuilder(page);
  await sendChatCommand(page, 'Swap 1 USDC to WETH on Base slippage 50 bps');
  const client = JSON.parse(await readWorkflowIr(page)).workflowId;
  expect(client).toBe(server); expect(client).toMatch(/^workflow-[0-9a-f-]{36}$/);
  const reload = await page.reload();
  expect((await reload!.text()).match(/initialWorkflowId.{0,12}(workflow-[0-9a-f-]{36})/)?.[1]).not.toBe(client);
  networkGuard.assertClean();
});

test('normal Build removes the entire QA panel, keeps the header wallet and authors/simulates the permissionless bridge', async ({ page, networkGuard }) => {
  const owner = createTestWallet(); await resetJourneyHarness([owner]); await installJourneyWallet(page, [owner]); await openBuilder(page);
  await expect(page.getByRole('group', { name: 'Wallet connection' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Wallet connection' })).toContainText(owner.address.slice(0, 6));
  for (const text of ['PERMISSIONLESS TESTNET JOURNEY', 'Bridge test USDC from Base Sepolia to Arbitrum Sepolia with your own wallet',
    'Connect your wallet', 'Create the bridge workflow', 'Refresh runs']) await expect(page.locator('main')).not.toContainText(text);
  await expect(page.getByRole('region', { name: 'Testnet journey' })).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Journey steps' })).toHaveCount(0);
  expect(await page.locator('main').evaluate(element => element.firstElementChild?.classList.contains('build-grid'))).toBe(true);
  const layout = await page.locator('main').evaluate(element => ({ main: element.getBoundingClientRect().top, build: element.querySelector('.build-grid')!.getBoundingClientRect().top, padding: parseFloat(getComputedStyle(element).paddingTop) }));
  expect(layout.build - layout.main).toBeCloseTo(layout.padding, 1);
  await author(page);
  const card = page.locator('.build-flow-surface .composer-card').first();
  await expect(card.getByRole('button', { name: 'Configure source asset', exact: true })).toHaveAttribute('title', 'USDC on Base Sepolia');
  await expect(card.getByRole('button', { name: 'Configure destination asset', exact: true })).toHaveAttribute('title', 'USDC on Arbitrum Sepolia');
  await stage(page, 'Simulate'); await openSimulationDetails(page);
  const bridge = page.getByRole('region', { name: 'Cross-chain bridge', exact: true });
  await bridge.getByRole('button', { name: 'Sign in with wallet', exact: true }).click();
  await bridge.getByRole('button', { name: 'Get route and simulate', exact: true }).click();
  await expect(bridge.getByRole('list', { name: 'Route steps' })).toBeVisible();
  await expect(bridge).toContainText('Base Sepolia'); await expect(bridge).toContainText('Arbitrum Sepolia');
  // MOCKED evidence must never authorize the normal product execution path.
  await expect(page.getByRole('button', { name: 'Authorize in wallet', exact: true })).toBeDisabled();
  expect(await journeySends()).toBe(0); expect(await walletRequests(page)).not.toContain('eth_sendTransaction');
  networkGuard.assertClean();
});

test('Save → Your workflows → exact Canvas restoration; grouped executions, ownership, EN/PT and Dashboard evidence stay separate', async ({ page, networkGuard }) => {
  test.setTimeout(90_000);
  const A = createTestWallet(), B = createTestWallet(); await resetJourneyHarness([A, B]); await installJourneyWallet(page, [A, B]); await openBuilder(page);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await author(page);
  const name = 'Save workflow'; // User data that happens to be a catalog key must stay unchanged.
  await page.getByRole('button', { name: /^Rename workflow: / }).click();
  await page.getByRole('textbox', { name: 'Workflow name', exact: true }).fill(name);
  await page.getByRole('textbox', { name: 'Workflow name', exact: true }).press('Enter');
  // P0 approved UX (board 04): Save is an item of the Canvas header's ··· menu.
  await chooseWorkflowMenuItem(page, 'Save workflow');
  // BUILD-SOLANA-TRANSFER-UX-001: the proof reuses the wallet already connected (A); no selector opens and the wallet signs the sign-in message.
  await proveConnectedEvmWallet(page, page.locator('body'), A.address);
  await expect(page.getByRole('button', { name: /^(Connect wallet and prove ownership|Verify wallet)$/ })).toHaveCount(0);
  await chooseWorkflowMenuItem(page, 'Save workflow');
  await expect(workflowSaved(page)).toBeVisible();
  const workflow = await savedCanonical(A.address);
  expect(workflow.nodes.some(n => n.actionType === 'asset.bridge' && n.chainId === 'eip155:84532')).toBe(true);
  // P0 approved UX (board 11): a saved workflow is a row named by its (untranslated) name, opened by its row's Open.
  let library = await libraryWorkspace(page); await expect(library.getByRole('heading', { name, exact: true })).toHaveCount(1);
  await expect(library.getByRole('button', { name: `Open workflow: ${name}`, exact: true })).toHaveCount(1);
  await stage(page, 'Build');
  const card = page.locator('.build-flow-surface .composer-card').first();
  await card.getByRole('textbox', { name: 'Source amount (USDC)', exact: true }).fill('2');
  await card.getByRole('textbox', { name: 'Source amount (USDC)', exact: true }).press('Enter');
  const run1 = await executeFixture(workflow, A), run2 = await executeFixture(workflow, A);
  const executed = { ...workflow, workflowId: 'executed-only-' + crypto.randomUUID() };
  await executeFixture(executed, A);
  await openDashboard(page);
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1, exact: true })).toBeVisible();
  await expect(page.locator('main .navigation-workflows, main .saved-workflows')).toHaveCount(0);
  await expect(page.locator('main').getByRole('heading', { name: 'Workflows', exact: true })).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('Workflows are temporarily unavailable. Try again.');
  // BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: the Dashboard summarizes the records; the executed history is in Your workflows. P0 approved UX
  // (board 10): the Dashboard's History is one line.
  await expect(page.getByRole('region', { name: 'History', exact: true })).toContainText('3 workflows executed');
  await expect(page.locator('.dashboard-run-list')).toHaveCount(0);
  library = await libraryWorkspace(page);
  // Board 11: one list behind filter chips; the three runs are the Executed records.
  const chips = library.getByRole('group', { name: 'Filter workflows', exact: true });
  await chips.getByRole('button', { name: /^Executed/ }).click();
  await expect(library.getByRole('list', { name: 'Executed', exact: true }).locator('.ux-record')).toHaveCount(3);
  // The saved workflow ran, so it is listed with its records (reopenable there), not under Saved.
  await chips.getByRole('button', { name: /^Saved/ }).click();
  await expect(library.locator('.ux-workflow-list')).not.toContainText(name);
  await chips.getByRole('button', { name: /^All/ }).click();
  await expandRecordedWorkflows(library);
  await expect(library.getByRole('button', { name: `Open workflow: ${name}`, exact: true })).toHaveCount(2);
  await page.locator(`a[href="/app/dashboard/runs/${run1}#from-workflows"]`).click();
  // V2 UX cleanup 001: the record opens on its receipt (the run identifier and evidence stay in the record); its provenance is stated.
  await expect(page).toHaveURL(new RegExp(`/app/dashboard/runs/${run1}`));
  await expect(page.locator('main .execution-receipt')).toContainText('Bridge — Completed');
  await expect(page.locator('main .execution-receipt')).toContainText('Local execution · no public-chain transactions');
  expect(run1).not.toBe(run2);
  await reloadBuilder(page);
  library = await libraryWorkspace(page);
  await expandRecordedWorkflows(library);
  await expect(library.getByRole('button', { name: `Open workflow: ${name}`, exact: true })).toHaveCount(2);
  await expect(library.getByRole('button', { name: 'Open workflow', exact: true })).toHaveCount(1);
  expect(await library.innerText()).not.toMatch(/RECONCILED|0x[0-9a-f]{40}|crx-/);
  await library.getByRole('button', { name: `Open workflow: ${name}`, exact: true }).first().click();
  await expect(page).toHaveURL('/app');
  await expect(page.locator('.build-flow-surface .composer-card').first().getByRole('textbox', { name: 'Source amount (USDC)', exact: true })).toHaveValue('1');
  await chooseWorkflowMenuItem(page, 'Save workflow');
  await expect.poll(() => savedCanonical(A.address)).toEqual(workflow);
  await expect(page.locator('.canvas-name h2')).toHaveText(name);
  await stage(page, 'Simulate');
  // V2 UX cleanup 001 (owner-authorized): the public Review panel has no Technical details (nor the Review & Authorization summary it held).
  const panel = await openPublicReviewPanel(page);
  // BUILD-FLOFI-UX-EDITOR-FINOPS-001 (Caio, B2): Simulate's one action is in its panel; nothing is authorized from Simulate.
  await expect(simulationReviewPanel(page).getByRole('button', { name: 'Simulate workflow', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Authorize (in wallet|workflow)$/ })).toHaveCount(0);
  await expect(panel).not.toContainText('Review approved');
  // Changing locale is presentation only; wallet identity and canonical IR remain unchanged.
  await stage(page, 'Build');
  const requests = await walletRequests(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click(); await page.getByRole('switch', { name: 'Language', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR'); await page.keyboard.press('Escape');
  library = await libraryWorkspace(page, 'PT');
  await expandRecordedWorkflows(library, 'PT');
  await expect(library.getByRole('button', { name: `Abrir fluxo: ${name}`, exact: true })).toHaveCount(2);
  await expect(page.getByRole('group', { name: 'Conexão da carteira' })).toContainText(A.address.slice(0, 6));
  await library.getByRole('button', { name: `Abrir fluxo: ${name}`, exact: true }).first().click();
  await expect(page.locator('.build-flow-surface .composer-card').first().getByRole('textbox', { name: 'Valor de origem (USDC)', exact: true })).toHaveValue('1');
  await chooseWorkflowMenuItem(page, 'Salvar fluxo');
  await expect.poll(() => savedCanonical(A.address)).toEqual(workflow);
  expect((await walletRequests(page)).filter(method => method !== 'eth_accounts' && method !== 'eth_chainId')).toEqual(requests.filter(method => method !== 'eth_accounts' && method !== 'eth_chainId'));
  await switchAccount(page, B.address);
  library = await libraryWorkspace(page, 'PT');
  await expect(library.getByRole('button', { name: `Abrir fluxo: ${name}`, exact: true })).toHaveCount(0);
  // The proof reuses the account the wallet now exposes (B), never A's earlier session; no selector opens.
  await expect(page.locator('.build009-wallet-info')).toHaveAttribute('title', new RegExp(B.address, 'i'));
  await library.getByRole('button', { name: /^(Conectar carteira e verificar titularidade|Verificar carteira)$/ }).click();
  await expect(page.locator('dialog.wallet-selector[open]')).toHaveCount(0);
  await expect(library).toContainText('Nenhum fluxo salvo aguardando.');
  await expect(library.locator('.ux-record')).toHaveCount(0);
  expect(errors).toEqual([]); networkGuard.assertClean();
});


// BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (PERF-01): opening an execution record never waits behind the page's Server Actions. Next.js dispatches
// Server Actions one at a time per client, so a record read as an action waited for every slow action already in flight (production: a 10.7 s swap
// preview, an observation, the workflow list) and showed "Loading execution…" for ~30 s. Every action of the page is held here for 10 s; the
// owned record, read over its GET route, must still render well before the first held action could answer (8 s budget on CI runners; measured
// locally ≈1.3 s; the production target is 2 s at p95).
test('an owned execution record opens while every Server Action of the page is still pending', async ({ page }) => {
  test.setTimeout(120_000);
  const A = createTestWallet(); await resetJourneyHarness([A]); await installJourneyWallet(page, [A]); await openBuilder(page);
  await author(page);
  // Saving asks this browser to prove the connected wallet first (one sign-in signature), exactly as in the test above.
  await chooseWorkflowMenuItem(page, 'Save workflow');
  await proveConnectedEvmWallet(page, page.locator('body'), A.address);
  await chooseWorkflowMenuItem(page, 'Save workflow');
  await expect(workflowSaved(page)).toBeVisible();
  const runId = await executeFixture(await savedCanonical(A.address), A);
  const held: string[] = [];
  await page.route('**/*', async route => {
    const request = route.request();
    if (request.method() !== 'POST' || !request.headers()['next-action']) { await route.fallback(); return; }
    held.push(request.url()); await new Promise(resolve => setTimeout(resolve, 10_000)); await route.fallback().catch(() => undefined);
  });
  // Completed record reads (an effect re-run during hydration may abort a request; only answered reads count).
  const reads: string[] = [];
  page.on('response', response => { const url = new URL(response.url()); if (url.pathname === '/api/dashboard/history') reads.push(url.searchParams.get('view') ?? ''); });
  const started = Date.now();
  await page.goto(`/app/dashboard/runs/${runId}`);
  await expect(page.locator('main .execution-receipt')).toContainText('Bridge — Completed', { timeout: 8_000 });
  await expect(page.locator('main .execution-receipt')).toContainText('Local execution · no public-chain transactions', { timeout: 8_000 });
  const elapsed = Date.now() - started;
  test.info().annotations.push({ type: 'perf-01', description: `record visible after ${elapsed} ms with ${held.length} Server Actions held for 10 s; record reads: ${reads.join(',')}` });
  expect(elapsed).toBeLessThan(8_000);
  // One record read (no duplicate), and nothing about it was sent through the Server Action queue.
  expect(reads.filter(view => view === 'detail')).toHaveLength(1);
  await expect(page.locator('main')).not.toContainText('Loading execution');
  // The history list is read the same way: this wallet's executed record is listed while every action is still held.
  const listed = Date.now();
  await page.goto('/app/workflows');
  await expect(page.locator(`a[href="/app/dashboard/runs/${runId}#from-workflows"]`)).toHaveCount(1, { timeout: 8_000 });
  test.info().annotations.push({ type: 'perf-01', description: `history list visible after ${Date.now() - listed} ms; list reads: ${reads.filter(view => view === 'list').length}` });
  expect(reads.filter(view => view === 'list')).toHaveLength(1);
});

for (const [initialChain, initialLabel] of [['0x1', 'Ethereum Mainnet'], ['0xaa36a7', 'Ethereum Sepolia']] as const) {
test(`header tracks external chain changes and reloads the actual provider on ${initialLabel}`, async ({ page, networkGuard }) => {
  const owner = createTestWallet(); await resetJourneyHarness([owner]); await installJourneyWallet(page, [owner], { chain: initialChain }); await openBuilder(page);
  const header = page.getByRole('group', { name: 'Wallet connection' });
  const walletSlot = header.locator('.wallet-connection');
  await expect(header).toContainText(owner.address.slice(0, 6));
  await expect(walletSlot).toHaveAttribute('title', new RegExp(initialLabel.replace(/[()]/g, '\\$&')));
  await reloadBuilder(page); await expect(walletSlot).toHaveAttribute('title', new RegExp(initialLabel.replace(/[()]/g, '\\$&')));
  for (const [chain, label] of [['0x2105', 'Base (8453)'], ['0x1', 'Ethereum Mainnet'], ['0xa4b1', 'Arbitrum (42161)'], ['0x14a34', 'Base Sepolia'], ['0xaa36a7', 'Ethereum Sepolia'], ['0xdeadbeef', 'Other chain (0xdeadbeef)']]) {
    await setWalletChain(page, chain!);
    await expect(header).toContainText(owner.address.slice(0, 6));
    await expect(walletSlot).toHaveAttribute('title', new RegExp(label!.replace(/[()]/g, '\\$&')));
  }
  // A new browser load must read eth_chainId; it never infers chain from the selected product environment.
  expect(await walletRequests(page)).not.toContain('eth_sendTransaction'); networkGuard.assertClean();
});
}
