// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UX-EDITOR-FINOPS-001 (Caio's approved UX, references A2 / B2 / C1 / C2) on the Editor's whole-workflow path:
 *
 *   Create (stage indicator in the Editor header, Execute closed until a simulation exists, no authorization copy) → "Simulate workflow" runs the
 *   read-only whole-workflow Review IN Simulate, whose panel states the result with no authorization copy and no Authorize control → the footer's
 *   "Continue to authorization" (UX-05) opens Execute → the valid Review (C1: its round button opens the wallet, its details one press away) → its validity passes
 *   (client clock only) → C2: the expiry said once beside the Canvas, no Authorize, "Refresh review"
 *   as the one action → "Refresh review" prepares a fresh Review in place → Authorize is offered again.
 *
 * Nothing is authorized: the wallet double answers `wallet_getCapabilities` only and any request that would ask the owner for anything fails the
 * test. MOCKED loopback only (the Base authoring harness, disposable PostgreSQL); nothing reaches a public network or is signed.
 *
 * Local evidence only: FLOFI_UX_EVIDENCE_DIR saves screenshots of each state and FLOFI_UX_EVIDENCE_LANG=PT runs it in Portuguese. Neither is set in CI.
 */
import { request as apiRequest, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { createDatabase } from '@defi-workflow-engine/cloud-runtime';
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet';
import { createAccountStore } from '../src/accounts/account-store';
import { ACCOUNT_SESSION_COOKIE, sealAccountSession } from '../src/accounts/account-session';
import { APP_ORIGIN, chooseLanguage } from './app-origin';
import { editorSectionAction, editorStep, editorSteps, chooseTheme, expectEditorSection, openBuilder, canvasColumn } from './build-entry-navigation';
import { expect, readable, runAction, signingDetails, simulationFacts, test } from './fixtures';
import { installJourneyWallet } from './journey-fixtures';

const SELECTED = process.env.FLOFI_USER_FUNDED_E2E === 'MOCKED_LOOPBACK_ONLY';
const PREREQUISITES: Readonly<Record<string, string | null>> = { GRYLOO_BASE_MAINNET_E2E: 'MOCKED_LOOPBACK_ONLY', FLOFI_WORKFLOW_RUNS: 'enabled',
  FLOFI_E2E_SESSION_SECRET: null, FLOFI_E2E_DATABASE_URL: null };
const MISSING = Object.entries(PREREQUISITES).filter(([name, value]) => value === null ? !process.env[name]?.trim() : process.env[name] !== value).map(([name]) => name);
if (SELECTED && MISSING.length) throw new Error(`EDITOR_STAGES_E2E_PREREQUISITE_MISSING: ${MISSING.join(', ')}`);
test.skip(!SELECTED, 'Runs only in the MOCKED user-funded profile (FLOFI_USER_FUNDED_E2E=MOCKED_LOOPBACK_ONLY)');
test.setTimeout(240_000);

const BASE = '0x2105', BASE_HARNESS = 'http://127.0.0.1:8562', CHAIN_HARNESS = 'https://127.0.0.1:8567';
const PT = process.env.FLOFI_UX_EVIDENCE_LANG === 'PT';
const EVIDENCE = process.env.FLOFI_UX_EVIDENCE_DIR ?? null;
/** The few visible words this proof reads, in the interface language it runs in. */
const W = PT ? { simulate: 'Simular fluxo', review: 'Continuar para autorização', authorizing: 'Confira sua operação', authorize: 'Assinar e executar', validFor: /Revisão válida por \d+:\d\d/,
  expired: 'A simulação expirou. Atualize para continuar.', refresh: 'Atualizar revisão', executeClosed: /Simule o fluxo primeiro/, simulateClosed: /Adicione uma ação ao seu fluxo primeiro/,
  facts: [/^Você troca3 USDC$/, /^Você recebe0,8 USDC$/, /^Taxa de rede≈ [\d,]+ ETH$/], fee: /^Taxa estimada da rede≈ [\d,]+ ETH$/, redundant: /Resultado da simulação|Válida até|Mínimo que você recebe|Orçamento|Taxa de rede máxima|Paga pela sua carteira/,
  details: ['Confirmações previstas na carteira', 'Taxa de rede máxima', 'Mínimo'], card: ['Trocar', 'Depositar', 'Pedir emprestado'] }
  : { simulate: 'Simulate workflow', review: 'Continue to authorization', authorizing: 'Check your operation', authorize: 'Sign and execute', validFor: /Review valid for \d+:\d\d/,
  expired: 'Simulation expired. Refresh it to continue.', refresh: 'Refresh review', executeClosed: /Simulate the workflow first/, simulateClosed: /Add an action to your workflow first/,
  facts: [/^You swap3 USDC$/, /^You receive0\.8 USDC$/, /^Network fee≈ [\d.]+ ETH$/], fee: /^Estimated network fee≈ [\d.]+ ETH$/, redundant: /Simulation result|Valid until|Minimum you receive|Budget|Max network fee|Paid by your wallet/,
  details: ['Expected wallet confirmations', 'Max network fee', 'Minimum'], card: ['Swap', 'Supply', 'Borrow'] };
/** Wallet methods that would ask the owner for anything (a signature, a transaction, a network or permission change). */
const ASKING = /^(personal_sign|eth_sign|eth_signTypedData.*|eth_sendTransaction|eth_sendRawTransaction|wallet_sendCalls|wallet_switchEthereumChain|wallet_addEthereumChain|wallet_requestPermissions)$/;

let api: APIRequestContext | null = null;
test.afterAll(async () => { await api?.dispose(); api = null; });
/** The MOCKED chain double's test-only control (loopback only; its per-run certificate is self-signed, as for the other loopback harnesses). */
async function control<T>(method: string, params: unknown[] = []): Promise<T> {
  api ??= await apiRequest.newContext({ ignoreHTTPSErrors: true });
  const response = await api.post(`${CHAIN_HARNESS}/control`, { data: { jsonrpc: '2.0', id: 1, method, params } });
  expect(response.ok()).toBe(true);
  const value = await response.json() as { result?: T; error?: { message: string } };
  if (value.error) throw new Error(value.error.message);
  return value.result as T;
}
async function signedIn(page: Page, wallet: string) {
  const db = createDatabase({ connectionString: process.env.FLOFI_E2E_DATABASE_URL!, maxConnections: 1 });
  try {
    const store = createAccountStore(db, 'default');
    const session = await store.signIn({ kind: 'email', subject: `editor-stages-${Date.now()}@flofi-e2e.test`, label: null });
    await store.setOnboarding(session.accountId, 'completed');
    await store.saveWallet(session.accountId, { ecosystem: 'evm', address: wallet, origin: 'external', provider: 'io.metamask', providerName: 'MetaMask',
      providerResource: null, label: 'MetaMask' });
    await page.context().addCookies([{ name: ACCOUNT_SESSION_COOKIE, url: APP_ORIGIN, httpOnly: true, sameSite: 'Lax',
      value: sealAccountSession({ FLOFI_SESSION_SECRET: process.env.FLOFI_E2E_SESSION_SECRET! }, session, new URL(APP_ORIGIN).host, new Date()) }]);
  } finally { await db.close(); }
}
/** The owner's EIP-5792 wallet as far as a Review needs it: it reports atomic batching on Base. Every other request is logged. */
async function installCapabilitiesWallet(page: Page) {
  const methods: string[] = [];
  await page.exposeFunction('flofiStagesWallet', async (method: string) => {
    methods.push(method);
    return method === 'wallet_getCapabilities' ? { result: { [BASE]: { atomic: { status: 'supported' } } } } : { passthrough: true };
  });
  await page.addInitScript(() => {
    const w = window as unknown as { ethereum: { request: (input: { method: string; params?: unknown[] }) => Promise<unknown> };
      flofiStagesWallet: (method: string) => Promise<{ result?: unknown; passthrough?: boolean }> };
    const request = w.ethereum.request;
    w.ethereum.request = async input => { const answer = await w.flofiStagesWallet(input.method); return answer.passthrough ? request(input) : answer.result; };
    window.addEventListener('eip6963:requestProvider', () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', {
      detail: { provider: w.ethereum, info: { rdns: 'io.metamask', name: 'MetaMask', uuid: 'editor-stages-metamask' } } })));
  });
  return methods;
}
async function say(page: Page, text: string, label: string) {
  const cards = page.locator('.build-flow-surface .composer-card'), before = await cards.count();
  await page.locator('#mock-prompt').fill(text);
  await page.locator('.chat-form button[type=submit]').click();
  await expect(cards).toHaveCount(before + 1, { timeout: 20_000 });
  await expect(cards.nth(before)).toContainText(label);
}
async function evidence(page: Page, name: string) {
  if (!EVIDENCE) return;
  mkdirSync(EVIDENCE, { recursive: true });
  await page.screenshot({ path: `${EVIDENCE}/${PT ? 'pt' : 'en'}-${name}.png` });
}
/** The stage's status and its ONE action: V2 draws them in the footer that closes the Canvas column. */
const footer = (page: Page) => page.locator('[data-v2-foot]');
/** BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P04): Execute's one action is the round button under the card to sign. */
const cardAction = (page: Page) => page.locator('.canvas-step-action');
/** On a desktop viewport V2's Editor fits it: the Canvas ends above its footer, and the footer is whole on screen. */
async function fitsViewport(page: Page) {
  await expect.poll(() => canvasColumn(page).evaluate(() => {
    const graph = document.querySelector('[data-canvas="open"] .react-flow')!.getBoundingClientRect(), foot = document.querySelector('[data-v2-foot]')!.getBoundingClientRect();
    return graph.height > 0 && graph.bottom <= foot.top + 1 && foot.bottom <= innerHeight + 1;
  })).toBe(true);
}
/** Everywhere on the page: said once, whatever the surface. */
const once = async (page: Page, text: string) => expect(page.getByText(text, { exact: true }).filter({ visible: true })).toHaveCount(1);

test('Create → Simulate → Execute: simulated in Simulate, authorized only from Execute, an expired Review must be refreshed; the wallet is never asked', async ({ page, networkGuard }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const wallet = createTestWallet(), owner = wallet.address.toLowerCase();
  const response = await fetch(`${BASE_HARNESS}/__harness/chain`, { method: 'POST', body: JSON.stringify({ action: 'reset' }) });
  expect(response.ok).toBe(true);
  await control('MOCK_reset', [owner, '10000000', '100000000000000000']);
  await installJourneyWallet(page, [wallet], { chain: BASE, transactionControl: async () => { throw Error('FINANCIAL_REQUEST_FORBIDDEN'); } });
  const methods = await installCapabilitiesWallet(page);
  await signedIn(page, owner);
  if (PT) await chooseLanguage(page.context(), 'PT');
  // The client clock flows normally; it is moved forward only to let the Review's own validity pass (C2).
  await page.clock.install();
  await page.setViewportSize({ width: 1440, height: 900 });
  await openBuilder(page);

  // The stage indicator lives once, in the header of V2's Canvas column.
  await expect(editorSteps(page)).toHaveCount(1);
  await expect(page.locator('[data-appv2] [data-canvas="open"]').locator(editorSteps(page))).toBeVisible();
  // Create, empty: the future stages are closed and say why.
  await expect(editorSectionAction(page, 'Simulate')).toHaveAccessibleName(W.simulateClosed);
  // Creation is V2's one "Add step" menu, on Create only; the previous shell's tool rows are never drawn.
  const addStepMenu = page.getByRole('button', { name: /^(Add step|Adicionar passo)$/ });
  await expect(addStepMenu).toBeVisible();
  await expect(page.getByRole('toolbar', { name: /^(Canvas tools|Ferramentas do Canvas)$/ })).toHaveCount(0);
  // Pressing a closed stage says why (no hover needed) and opens nothing; Escape dismisses it (forced past Playwright's aria-disabled check).
  await editorSectionAction(page, 'Simulate').click({ force: true });
  await expect(editorSteps(page).getByRole('status')).toHaveText(W.simulateClosed);
  await expectEditorSection(page, 'Build');
  await page.keyboard.press('Escape');
  await expect(editorSteps(page).getByRole('status')).toHaveCount(0);
  await fitsViewport(page);
  await evidence(page, 'create-empty');
  await say(page, 'swap 3 USDC to WETH on Base slippage 50 bps', W.card[0]!);
  await say(page, 'supply 0.0013 WETH to Aave on Base', W.card[1]!);
  // The approved references' size (two steps): Simulate before a result fits the desktop viewport too. Opening it simulates and requests nothing.
  await editorStep(page, 'Simulate').click();
  await expectEditorSection(page, 'Simulate');
  await expect(page.locator('.canvas-review-dock')).toHaveCount(0);
  await fitsViewport(page);
  await editorStep(page, 'Build').click();
  await expectEditorSection(page, 'Build');
  await say(page, 'borrow 0.8 USDC on Base', W.card[2]!);
  await expect(editorSectionAction(page, 'Simulate')).not.toHaveAttribute('aria-disabled', 'true');
  // A reason is never left on screen for a stage that has since opened.
  await expect(editorSteps(page).getByRole('status')).toHaveCount(0);
  await expect(editorSectionAction(page, 'Execute')).toHaveAccessibleName(W.executeClosed);
  // No authorization copy on Create; its one primary action is the footer's Simulate.
  await expect(page.locator('main')).not.toContainText(W.authorizing);
  await expect(page.locator('.workflow-control').getByRole('button', { name: W.simulate, exact: true })).toBeEnabled();
  await fitsViewport(page);
  await evidence(page, 'create-populated');

  // Simulate before a simulation (B2): the stage indicator opens it; its panel lists the operations and the footer holds the ONE primary action.
  // UX-05: no second action anywhere, and "Continue to authorization" appears only with a valid result. Nothing is simulated or requested by
  // opening it.
  await editorStep(page, 'Simulate').click();
  await expectEditorSection(page, 'Simulate');
  // BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: before a result there is nothing to say beside the Canvas, so there is no card.
  const simulation = simulationFacts(page);
  await expect(page.locator('.canvas-review-dock')).toHaveCount(0);
  await expect(page.locator('.workflow-control').getByRole('button', { name: W.simulate, exact: true })).toBeEnabled();
  await expect(page.locator('main, .summary-bar').getByRole('button', { name: W.simulate, exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: W.review, exact: true })).toHaveCount(0);
  await expect(footer(page).locator('button[data-lifecycle-action]')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(W.authorizing);
  // BUILD-FLOFI-UX-REFINEMENT-HISTORY-001 (approved reference "Simular"): networks read as names (no chain number), and Simulate has no creation
  // tools. V2 UX cleanup 001 (owner-authorized): no Technical details section, so no chain identifier is shown at all.
  await expect(page.locator('main')).not.toContainText('8453');
  await expect(addStepMenu).toHaveCount(0);
  await evidence(page, 'simulate-awaiting');
  await editorStep(page, 'Build').click();
  await expectEditorSection(page, 'Build');

  // Simulate (B2): the whole-workflow Review is the simulation; it runs here, and its result has no authorization copy and no Authorize control.
  await page.locator('.workflow-control').getByRole('button', { name: W.simulate, exact: true }).click();
  await expectEditorSection(page, 'Simulate');
  await expect(simulation).toHaveAttribute('data-review-state', 'ready', { timeout: 60_000 });
  const reviewSeenAt = Date.now();
  // The card at the Canvas's top right: what leaves the wallet, what is expected back at the end, the network fee.
  await expect(simulation.locator('[data-simulation-fact]')).toHaveText(W.facts);
  await expect(page.locator('main')).not.toContainText(W.redundant);
  await expect(page.locator('.step-summary-card, .operation-summary, .simulation-panel-head')).toHaveCount(0);
  const beside = (card: Locator) => card.evaluate(element => { const box = element.getBoundingClientRect(), stage = document.querySelector('.simulation-workflow-canvas')!.getBoundingClientRect(); return { right: Math.round(stage.right - box.right), top: Math.round(box.top - stage.top), narrow: box.width < stage.width / 2 }; });
  expect(await beside(page.locator('.canvas-review-dock'))).toMatchObject({ right: 12, narrow: true });
  await expect(page.locator('main')).not.toContainText(W.authorizing);
  await expect(page.getByRole('button', { name: W.authorize, exact: true })).toHaveCount(0);
  // Simulate offers no creation; the stage indicator marks Simulate.
  await expect(addStepMenu).toHaveCount(0);
  // UX-05: the ONE next action of the valid result (navigation only) is the footer's, beside the result's validity.
  const reviewOperation = page.locator('.workflow-control').getByRole('button', { name: W.review, exact: true });
  await expect(reviewOperation).toBeEnabled();
  await expect(page.getByRole('button', { name: W.review, exact: true })).toHaveCount(1);
  // V2 keeps "Simulate workflow" beside it as a second primary button (a product finding against UX-05); neither one authorizes anything.
  await expect(page.locator('.workflow-control button[data-lifecycle-action="review-operation"]')).toHaveCount(1);
  await expect(footer(page).locator('button[data-lifecycle-action]:not([data-lifecycle-action="review-operation"]):not([data-lifecycle-action="workflow-simulate"])')).toHaveCount(0);
  await evidence(page, 'simulate-result');
  expect(methods.filter(method => ASKING.test(method))).toEqual([]);

  // The same result in the conversation: each step has its own row and no other card, its estimate is on that row, and only the network fee is under them.
  await page.locator('[data-canvas-close]').click();
  const plan = page.getByRole('region', { name: /^(PLAN|PLANO) · 3/ });
  await expect(plan.getByRole('listitem')).toHaveCount(3);
  await expect(plan.getByRole('listitem').first()).toContainText(/3 USDC → ≈ [\d.,]+ WETH/);
  await expect(plan.locator('[data-simulation-fact]')).toHaveText([W.fee]);
  await expect(plan).not.toContainText(W.redundant);
  await expect(plan.locator('button.primary:visible')).toHaveText([W.review]);
  await plan.getByRole('listitem').first().getByRole('button', { name: /^(Amount details · Step 1|Detalhes do valor · Etapa 1|Detalhes do valor · Passo 1)$/ }).click();
  await expect(page.locator('.value-details-panel:popover-open')).toContainText(W.details[2]!);
  await evidence(page, 'chat-simulated-details');
  await page.keyboard.press('Escape');
  await evidence(page, 'chat-simulated');

  // Execute (C1): the round button on the step to sign opens the wallet, and nothing of FloFi's stands before it: no dialog, no review to open, no second button.
  await plan.getByRole('button', { name: W.review, exact: true }).click();
  const direct = async () => {
    await expect(runAction(page).getByRole('button', { name: W.authorize, exact: true }).filter({ visible: true })).toHaveCount(1);
    await expect(page.locator('dialog.step-review, dialog[open], [data-confirm-step], .execution-terms, .execution-summary, .execute-workspace .canvas-review-dock')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(W.authorizing);
  };
  await direct();
  await expect(plan.locator('[data-simulation-fact]')).toHaveText([W.fee]);
  await evidence(page, 'chat-execute');
  await page.locator('[data-open-canvas]').click();
  await expectEditorSection(page, 'Execute');
  await direct();
  // The card beside the Canvas has its links and nothing the steps or the details already say.
  const card = page.locator('.execution-navigation');
  await expect(card.getByRole('button')).toHaveText(PT ? ['Voltar ao Canvas', 'Ver no painel'] : ['Back to Canvas', 'View in dashboard']);
  await expect(card).toHaveText(PT ? 'Voltar ao CanvasVer no painel' : 'Back to CanvasView in dashboard');
  expect(await beside(card)).toEqual({ right: 12, top: 12, narrow: true });
  await expect(footer(page)).toContainText(W.validFor);
  await expect(footer(page).getByRole('button').filter({ visible: true })).toHaveCount(0);
  await evidence(page, 'execute-valid');
  // Everything a person may read before signing is beside the button, whole, and reading it signs nothing.
  const { details, close } = await signingDetails(page);
  for (const text of W.details) await expect(details).toContainText(text);
  expect(await details.locator('[data-review-access]').count()).toBeGreaterThan(0);
  await expect(details).toBeInViewport({ ratio: 0.99 });
  await evidence(page, 'execute-details');
  await readable(details.locator('dt, dd, p'));
  await close();
  await readable(card.getByRole('button'));
  await chooseTheme(page, 'dark');
  await direct();
  await readable(card.getByRole('button')); await readable(footer(page).getByText(W.validFor));
  const dark = await signingDetails(page);
  await readable(dark.details.locator('dt, dd, p'));
  await evidence(page, 'execute-details-dark');
  await dark.close();
  await page.setViewportSize({ width: 390, height: 844 });
  await evidence(page, 'execute-valid-mobile');
  await cardAction(page).getByRole('button', { name: W.authorize, exact: true }).scrollIntoViewIfNeeded();
  await expect(cardAction(page).getByRole('button', { name: W.authorize, exact: true })).toBeInViewport();
  const phone = await signingDetails(page);
  await expect(phone.details).toBeInViewport({ ratio: 0.99 });
  await phone.close();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(cardAction(page).getByRole('button', { name: W.authorize, exact: true })).toBeInViewport();

  // C2: the Review's validity passes (client clock only). The client clock is never rewound (the footer never reads an expired Review as valid
  // again), so real time first passes since the server dated this Review; the clock then moves just past its validity (the footer's countdown).
  // The refreshed Review, dated later by the server, is then valid against the client clock for at least that real interval.
  await page.waitForTimeout(Math.max(0, reviewSeenAt + 15_000 - Date.now()));
  const left = /(\d+):(\d\d)/.exec(W.validFor.exec(await footer(page).innerText())?.[0] ?? '');
  expect(left, 'the footer counts the Review validity down').not.toBeNull();
  await page.clock.fastForward((Number(left![1]) * 60 + Number(left![2])) * 1000 + 2_000);
  // Said once, in the card beside the Canvas; the footer, the conversation and its composer do not repeat it.
  await once(page, W.expired);
  await expect(card.getByRole('alert')).toHaveText(W.expired);
  await expect(page.locator('.step-review, .execution-summary, .execute-workspace .canvas-review-dock')).toHaveCount(0);
  await expect(page.getByRole('button', { name: W.authorize, exact: true })).toHaveCount(0);
  await expect(page.locator('.copilot-stage-note')).toHaveCount(0);
  await expect(footer(page)).not.toContainText(/expir/i);
  await expect(page.locator('.simulation-workflow-canvas .composer-card')).toHaveCount(3);
  // The expired financial figures and permissions leave the screen until refreshed.
  await expect(page.locator('[data-simulation-fact], .review-details, .review-panel-rows')).toHaveCount(0);
  await expect(page.locator('[data-confirm-step]')).toHaveCount(0);
  // "Refresh review" is the one primary action on screen.
  await expect(page.locator('main, .summary-bar').locator('button.primary:visible')).toHaveCount(0); await expect(cardAction(page).getByRole('button')).toHaveCount(1);
  await expect(cardAction(page).getByRole('button', { name: W.refresh, exact: true })).toBeEnabled();
  await readable(card.getByRole('alert'));
  await evidence(page, 'execute-expired');
  await page.locator('[data-canvas-close]').click();
  await once(page, W.expired);
  await expect(plan.getByRole('alert')).toHaveText(W.expired); await expect(plan.getByRole('listitem')).toHaveCount(3);
  await expect(runAction(page).getByRole('button', { name: W.refresh, exact: true }).filter({ visible: true })).toHaveCount(1);
  await evidence(page, 'chat-expired');
  await page.locator('[data-open-canvas]').click();
  if (EVIDENCE) {
    await page.setViewportSize({ width: 390, height: 844 });
    await evidence(page, 'execute-expired-mobile');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  expect(methods.filter(method => ASKING.test(method))).toEqual([]);

  // "Refresh review": a fresh read-only Review of the same workflow, in place (no stage change, nothing sent).
  const refresh = cardAction(page).getByRole('button', { name: W.refresh, exact: true });
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect(page.locator('.execute-workspace .canvas-review-dock, .execution-summary')).toHaveCount(0);
  await expect(cardAction(page).getByRole('button', { name: W.authorize, exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(W.expired, { exact: true })).toHaveCount(0);
  await direct();
  await expectEditorSection(page, 'Execute');
  expect(methods.filter(method => ASKING.test(method))).toEqual([]);

  // Back to Create: the same workflow, editable again.
  await editorStep(page, 'Build').click();
  await expectEditorSection(page, 'Build');
  await expect(page.locator('.build-flow-surface .composer-card')).toHaveCount(3);
  await expect(editorSteps(page)).toBeVisible();
  expect(errors).toEqual([]);
  networkGuard.assertClean();
});
