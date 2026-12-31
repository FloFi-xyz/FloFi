// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: a Meteora DLMM position in the Portfolio and the Editor, on the MOCKED loopback copy of the registered SOL/USDC pool (`e2e/solana-devnet-harness.mjs`
 * `/meteora-rpc`), in the profile of the Orca positions. The Portfolio reads the principal and the exact fees apart and offers only what the verified view allows; an action prepares the workflow and
 * nothing else; Simulate runs that operation on the real server actions. The owner's one signature is made by the test through the very runtime those actions use, as in the Orca suite. Nothing is
 * broadcast, no real key exists and none of this is evidence of a mainnet execution.
 */
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { METEORA_DLMM_MAINNET_LIQUIDITY as METEORA } from '@defi-workflow-engine/action-registry';
import { createMockedSolanaWallet } from '@defi-workflow-engine/reference-compiler';
import { METEORA_MAINNET_HARNESS_RPC } from '../src/server/orca-mainnet-harness';
import { createOrcaLiquidityService } from '../src/server/orca-liquidity-service';
import { createSolanaRpc } from '../src/server/solana-rpc';
import { chooseLanguage } from './app-origin';
import { addCanvasStep, chooseActionNetwork, continueToBuilder, expectEditorSection, openBuilder, openDashboard, openPortfolioPositions, portfolioPositions } from './build-entry-navigation';
import { chooseWallet, continueToAuthorization, expect, readWorkflowIr, test } from './fixtures';
import { installSolanaWallet, MOCKED_SOLANA_WALLET, signRequests } from './jupiter-fixtures';

test.skip(process.env.FLOFI_ORCA_POSITIONS_E2E !== 'MOCKED_LOOPBACK_ONLY', 'Runs only in the MOCKED Solana positions profile (FLOFI_ORCA_POSITIONS_E2E=MOCKED_LOOPBACK_ONLY)');
test.setTimeout(180_000);
const RUN_KEY = 'gryloo:build015:orca-liquidity';
const WORDS = {
  EN: { connect: 'Connect Wallet', prove: 'Verify wallet', actions: 'Position actions', collect: 'Collect fees', remove: 'Remove liquidity', close: 'Close position', principal: 'Principal', collectable: 'Collectable now', simulate: 'Simulate workflow', refresh: 'Refresh',
    principalOf: /^0\.\d+ SOL \+ 4[12](?:\.\d+)? USDC$/, fees: '0.0015 SOL + 0.21 USDC' },
  PT: { connect: 'Conectar carteira', prove: 'Verificar carteira', actions: 'Ações da posição', collect: 'Coletar taxas', remove: 'Remover liquidez', close: 'Fechar posição', principal: 'Capital', collectable: 'Coletável agora', simulate: 'Simular fluxo', refresh: 'Atualizar',
    principalOf: /^0,\d+ SOL \+ 4[12](?:,\d+)? USDC$/, fees: '0,0015 SOL + 0,21 USDC' } } as const;
type Language = keyof typeof WORDS;
async function control<T>(body: Record<string, unknown>): Promise<T> {
  const response = await fetch('http://127.0.0.1:8552/meteora-control', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), value = await response.json() as { result?: T; error?: string };
  if (!response.ok || value.error) throw new Error(`MOCK_HARNESS_ERROR ${value.error ?? response.status}`); return value.result as T;
}
function journal(): string { const dir = process.env.GRYLOO_METEORA_MAINNET_JOURNAL; if (!dir?.startsWith(join(tmpdir(), 'gryloo-meteora-mainnet-'))) throw new Error('MOCK_JOURNAL_DENIED'); return dir; }
const position = (page: Page, id: string) => page.locator(`[data-liquidity-position="${id}"]`);
const fact = (page: Page, id: string, term: string) => position(page, id).locator('dl > div').filter({ has: page.locator('dt', { hasText: new RegExp(`^${term}$`) }) }).locator('dd');
const card = (page: Page) => page.locator('.build-flow-surface .composer-card'), short = (id: string) => `${id.slice(0, 4)}…${id.slice(-4)}`;
/** A wallet with one position opened elsewhere, connected and verified by its one sign-in message; any transaction request of the page fails the step that made it. */
async function start(page: Page, language: Language) {
  const W = WORDS[language], wallet = createMockedSolanaWallet(); await rm(journal(), { recursive: true, force: true }); await control({ action: 'reset', owner: wallet.owner });
  const address = await control<string>({ action: 'seed', owner: wallet.owner, amountX: '400000000', amountY: '42000000', feeX: '1500000', feeY: '210000' });
  await installSolanaWallet(page, wallet, { chains: ['solana:mainnet'], signMessage: true, forbidTransactions: true }); if (language === 'PT') await chooseLanguage(page.context(), 'PT');
  await page.goto('/app/workflows'); await page.getByRole('button', { name: W.connect, exact: true }).click(); await chooseWallet(page, MOCKED_SOLANA_WALLET, 'Solana', language);
  const prove = page.getByRole('button', { name: W.prove, exact: true }); await prove.click(); await expect(prove).toHaveCount(0, { timeout: 30_000 });
  await openDashboard(page); await openPortfolioPositions(page); await expect(position(page, address)).toBeVisible({ timeout: 30_000 });
  return { W, wallet, address };
}
/** The operation's own simulation in the MOCKED runtime, then the owner's one signature through that runtime. */
async function manage(page: Page, { W, wallet, address }: Awaited<ReturnType<typeof start>>, button: string, operation: 'COLLECT' | 'EXIT') {
  await position(page, address).getByRole('group', { name: W.actions, exact: true }).getByRole('button', { name: button, exact: true }).click();
  await continueToBuilder(page); await expectEditorSection(page, 'Build'); await expect(card(page)).toHaveCount(1); await expect(card(page)).toHaveAttribute('data-position-operation', operation); await expect(card(page)).toContainText('Meteora'); await expect(card(page)).toContainText(short(address)); expect(await control({ action: 'sent' })).toBe(0);
  await page.locator('.workflow-control').getByRole('button', { name: W.simulate, exact: true }).click(); await expectEditorSection(page, 'Simulate', { timeout: 30_000 });
  const pointer = () => page.evaluate(key => Object.entries(window.localStorage).filter(([name]) => name.startsWith(key)).map(([, value]) => /dlmmlp-[a-f0-9]{32}/.exec(value)?.[0] ?? null).find(Boolean) ?? null, RUN_KEY);
  await expect.poll(pointer, { timeout: 60_000 }).toMatch(/^dlmmlp-/); await expect(continueToAuthorization(page)).toBeEnabled({ timeout: 30_000 }); expect(await signRequests(page)).toBe(0);
  const id = (await pointer())!, runtime = createOrcaLiquidityService({ journalDir: journal(), profile: METEORA, provenance: 'MOCKED', executionEnabled: true, rpc: createSolanaRpc(METEORA_MAINNET_HARNESS_RPC, true) }), run = await runtime.load(id);
  expect(run).toMatchObject({ provenance: 'MOCKED', operation, positionMint: address, authorization: null, attempt: null, review: { provider: 'Meteora DLMM', owner: wallet.owner } });
  await runtime.review(id, run.review.commitment, run.review.workflow); const begun = await runtime.begin(id, wallet.owner, run.review.workflow); await runtime.submit(id, wallet.sign(begun.unsignedTransaction));
  return runtime.observe(id);
}
const again = async (page: Page, W: (typeof WORDS)[Language], check: () => Promise<unknown>) => { await openDashboard(page); await openPortfolioPositions(page); await expect(async () => { await portfolioPositions(page).getByRole('button', { name: W.refresh, exact: true }).click(); await openPortfolioPositions(page); await check(); }).toPass({ timeout: 75_000, intervals: [5_000] }); };

test('Portfolio → Collect fees: the principal and the exact fees apart, one operation simulated as itself, and only the fees paid', async ({ page, networkGuard }) => {
  const setup = await start(page, 'EN'), { W, address } = setup;
  await expect(fact(page, address, W.principal)).toHaveText(W.principalOf); await expect(fact(page, address, W.collectable)).toHaveText(W.fees);
  await expect(position(page, address).getByRole('group', { name: W.actions, exact: true }).getByRole('button')).toHaveText([W.collect, W.remove, W.close]);
  const record = await manage(page, setup, W.collect, 'COLLECT'); expect(record).toMatchObject({ verdict: 'RECONCILED', evidenceClass: 'MOCKED' });
  expect(record.observations.at(-1)!.effects).toMatchObject({ collectedFeesA: '1500000', collectedFeesB: '210000', withdrawnPrincipalA: '0', withdrawnPrincipalB: '0' }); expect(await control({ action: 'sent' })).toBe(1);
  // Read again: the same position with nothing left to collect, so nothing to press for it.
  await again(page, W, () => expect(fact(page, address, W.collectable)).toHaveText('0 SOL + 0 USDC', { timeout: 2_000 })); await expect(position(page, address).getByRole('button', { name: W.collect, exact: true })).toHaveCount(0); networkGuard.assertClean();
});
test('PT-BR no celular: Fechar posição devolve tudo e a posição sai da lista', async ({ page, networkGuard }) => {
  const setup = await start(page, 'PT'), { W, address } = setup;
  await expect(fact(page, address, W.principal)).toHaveText(W.principalOf); await expect(fact(page, address, W.collectable)).toHaveText(W.fees);
  await page.setViewportSize({ width: 390, height: 844 }); await position(page, address).scrollIntoViewIfNeeded(); expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true); await page.setViewportSize({ width: 1280, height: 720 });
  const record = await manage(page, setup, W.close, 'EXIT'); expect(record).toMatchObject({ verdict: 'RECONCILED' }); expect(record.observations.at(-1)!.effects).toMatchObject({ collectedFeesA: '1500000', collectedFeesB: '210000', rentRefundedLamports: '21238600' });
  expect(await control({ action: 'exists', address })).toBe(false); await again(page, W, () => expect(position(page, address)).toHaveCount(0, { timeout: 2_000 })); networkGuard.assertClean();
});
test('Canvas: a new liquidity step on Solana becomes a Meteora one in its settings, and stays one when its amount changes', async ({ page, networkGuard }) => {
  page.setDefaultTimeout(15_000); await start(page, 'EN'); const step = card(page), pools = async () => (JSON.parse(await readWorkflowIr(page)) as { nodes: { actionType: string; adapterConstraints?: { protocols: string[] } }[] }).nodes.filter(node => node.actionType === 'asset.liquidity.concentrated').flatMap(node => node.adapterConstraints?.protocols ?? []);
  await openBuilder(page); await addCanvasStep(page, 'pool'); await expect(step).toHaveCount(1);
  await step.getByRole('button', { name: 'Select source token', exact: true }).click(); await chooseActionNetwork(page, 'Solana'); await page.keyboard.press('Escape');
  const sol = step.getByRole('textbox', { name: 'First liquidity amount (SOL)', exact: true }); await sol.fill('0.01'); await step.getByRole('textbox', { name: 'Second liquidity amount (USDC)', exact: true }).fill('1');
  await step.getByRole('button', { name: 'Action settings', exact: true }).click(); const form = page.getByRole('form', { name: 'Edit Solana liquidity position', exact: true });
  await expect(form).toContainText('Orca Whirlpools · Solana · SOL / USDC'); await form.getByRole('combobox', { name: /^Protocol/ }).click(); await page.getByRole('option', { name: 'Meteora DLMM', exact: true }).click();
  await expect(form).toContainText('Meteora DLMM · Solana · SOL / USDC'); expect(Number(await form.getByLabel('Lower bound', { exact: true }).inputValue())).toBeGreaterThan(50);
  await step.getByRole('button', { name: 'Review', exact: true }).click(); await step.getByRole('button', { name: 'Apply', exact: true }).click(); await expect.poll(pools).toEqual([METEORA.protocol]);
  await sol.fill('0.02'); await expect.poll(async () => JSON.stringify(JSON.parse(await readWorkflowIr(page))).includes('"20000000"'), { timeout: 15_000 }).toBe(true); expect(await pools()).toEqual([METEORA.protocol]);
  await expect(step).toContainText('Meteora · 0.20%'); networkGuard.assertClean();
});
