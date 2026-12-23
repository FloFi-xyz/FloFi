// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, expectAutomationSession } from './fixtures';
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet';
import { installJourneyWallet, walletRequests } from './journey-fixtures';
import { assertAutomationHarness, expectCardTime, query, setPrices } from './automation-fixtures';
import { groundAutomationDraft, type AutomationDraft } from '../src/domain/copilot-automation';
import { validateAutomationInput } from '../src/automations/definition';
import { inTimeZone } from '../src/domain/automation-zone';
import { openV2Canvas, revealCanvas, chooseLanguage } from './app-origin';

// BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: Base Sepolia trades WETH (no native ETH swap there), so the trade requests name the WETH they trade.
const draft: AutomationDraft = { kind: 'SCHEDULED_DCA', asset: 'WETH', side: 'BUY', network: 'BASE_SEPOLIA', amount: '10', spendAsset: 'USDC', time: '09:00', condition: null, threshold: null, percent: null,
  frequency: null, weekday: null, timezone: null };
const cases = [
  ['Buy 10 USDC of WETH every day at 9:00 on Base Sepolia.', draft, 'EN'],
  ['Todo dia às 9:00 compre 10 USDC de WETH na Base Sepolia.', draft, 'PT'],
  ['If ETH falls below $3000, prepare a buy of 50 USDC of WETH on Base Sepolia.', { ...draft, kind: 'PRICE_TRIGGER', amount: '50', time: null, condition: 'PRICE_BELOW', threshold: '3000' }, 'EN'],
  ['If ETH rises above $5000, prepare a sell of 0.1 WETH on Base Sepolia.', { ...draft, kind: 'PRICE_TRIGGER', amount: '0.1', spendAsset: 'WETH', side: 'SELL', time: null, condition: 'PRICE_ABOVE', threshold: '5000' }, 'EN'],
  ['Todos os dias às 8h verifica ETH para mim.', { ...draft, kind: 'DAILY_WATCH', asset: 'ETH', side: null, network: null, amount: null, spendAsset: null, time: '08:00' }, 'PT'],
] as const;
// A device whose own zone is not UTC, so that choosing UTC on the card changes something.
test.use({ timezoneId: 'America/Sao_Paulo' });
test.beforeAll(() => { assertAutomationHarness(); if (process.env.FLOFI_COPILOT !== 'replay') throw Error('REPLAY_REQUIRED'); });
for (const [text, interpretation, language] of cases) test(`explicit chat confirmation persists the workspace rule: ${text}`, async ({ page, networkGuard }) => {
  const owner = createTestWallet();
  await installJourneyWallet(page, [owner], { chain: '0x14a34' });
  await page.goto('/app/automations');
  // BUILD-SOLANA-TRANSFER-UX-001: the proof reuses the wallet already connected in this browser (no selector); it signs the sign-in message.
  await expectAutomationSession(page, page.locator('body'), owner.address);
  // V2-QA-020: the Automations workspace (and its "Create an automation" heading) now opens before the proof; the proof is done only once the
  // server accepts the session, which the workspace states. Leaving earlier would leave the chat's "Create automation" without a session.
  await expect(page.getByRole('region', { name: 'Automations', exact: true })).toContainText('Wallet session verified');
  await expect(page.getByRole('heading', { name: 'Create an automation', exact: true })).toBeVisible();
  // P0 hotfix (locale contract): the language cookie is authoritative (storage alone no longer overrides the suite's English cookie).
  if (language === 'PT') await chooseLanguage(page.context(), 'PT');
  await openV2Canvas(page);
  const beforeAuthoring = (await walletRequests(page)).length;
  const create = language === 'PT' ? 'Criar automação' : 'Create automation';
  async function ask() { await page.locator('#mock-prompt').fill(text); await page.locator('.chat-form button[type=submit]').click(); }
  await ask();
  const proposal = page.locator('.copilot-automation-proposal');
  await expect(proposal).toBeVisible();
  await expect(proposal.getByRole('button', { name: create, exact: true })).toBeEnabled();
  const rows = () => query<{ execution_mode: string; definition: unknown; binding: unknown }>('SELECT execution_mode, definition, action_strategy AS binding FROM automation_rules WHERE owner_account=$1', [owner.address.toLowerCase()]);
  expect(await rows()).toEqual([]);
  // Dismiss is terminal for the draft and never calls the create operation.
  await proposal.getByRole('button', { name: language === 'PT' ? 'Descartar proposta' : 'Dismiss proposal', exact: true }).click();
  expect(await rows()).toEqual([]);
  await ask(); await expect(proposal.getByRole('button', { name: create, exact: true })).toBeEnabled();
  const timezone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const grounded = groundAutomationDraft(interpretation as AutomationDraft, text, timezone, Date.now(), language);
  if (grounded.kind !== 'PROPOSAL') throw Error(grounded.message);
  const utc = text === cases[4][0], normalized = validateAutomationInput(utc ? inTimeZone(grounded.input, 'UTC') : grounded.input, Date.now());
  if (!normalized.ok) throw Error(normalized.code);
  // Hours are on the clock of the device until the person chooses another one on the card. A price alert says no hour, so it offers none.
  const zone = proposal.getByRole('group', { name: language === 'PT' ? 'Fuso horário' : 'Time zone', exact: true });
  await expect(zone).toHaveCount(interpretation.kind === 'PRICE_TRIGGER' ? 0 : 1);
  if (interpretation.kind !== 'PRICE_TRIGGER') { await expect(zone.locator('label')).toHaveText(language === 'PT' ? ['Brasil', 'Lisboa', 'UTC'] : ['Brazil', 'Lisbon', 'UTC']); await expect(zone.getByRole('radio', { name: language === 'PT' ? 'Brasil' : 'Brazil', exact: true })).toBeChecked(); }
  if (utc) { await zone.getByRole('radio', { name: 'UTC', exact: true }).check(); await expect(proposal).toContainText('08:00 (UTC)'); }
  await proposal.getByRole('button', { name: create, exact: true }).click();
  await expect(proposal.getByRole('status')).toContainText(language === 'PT' ? 'Automação criada' : 'Automation created');
  const rules = await rows(); expect(rules).toHaveLength(1);
  expect(rules[0]).toMatchObject({ execution_mode: 'CONFIRM_EACH_TIME', definition: normalized.value.definition });
  expect(Boolean(rules[0]!.binding)).toBe(interpretation.kind !== 'DAILY_WATCH');
  expect(await query('SELECT timezone FROM automation_rules WHERE owner_account=$1', [owner.address.toLowerCase()])).toEqual([{ timezone: utc ? 'UTC' : timezone }]);
  expect(await query('SELECT * FROM execution_runs WHERE owner_account=$1', [owner.address.toLowerCase()])).toEqual([]);
  expect((await walletRequests(page)).slice(beforeAuthoring).filter(method => /sign|send/i.test(method))).toEqual([]);
  await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', '0');
  if (text === cases[0][0]) {
    await page.getByRole('link', { name: 'Automations', exact: true }).click();
    const listed = page.getByRole('article', { name: /^Automation / });
    await expect(listed).toHaveCount(1);
    await listed.getByText('Details and management', { exact: true }).click();
    await listed.getByRole('button', { name: 'Open in Canvas' }).click();
    await revealCanvas(page);
    const card = page.getByRole('group', { name: 'Automation', exact: true });
    await expect(card).toHaveAttribute('data-automation-state', 'ACTIVE');
    await expect(card).toContainText('10 USDC → WETH on Base Sepolia');
    await expectCardTime(card, '09:00');
    expect(await rows()).toEqual(rules);
    expect((await walletRequests(page)).filter(method => /sign|send/i.test(method))).toEqual([]);
  }
  networkGuard.assertClean();
});
// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): a nested condition written in the chat, with no model (nothing of it is in the replay), changed by a message and found whole in Automations.
test('a condition of several parts is written in the chat, changed there and found whole in Automations', async ({ page, networkGuard }) => {
  const owner = createTestWallet();
  await setPrices({ ETH: '3100', BTC: '95000', SOL: '200' });
  await installJourneyWallet(page, [owner], { chain: '0x14a34' });
  await page.goto('/app/automations');
  await expectAutomationSession(page, page.locator('body'), owner.address);
  await expect(page.getByRole('region', { name: 'Automations', exact: true })).toContainText('Wallet session verified');
  await openV2Canvas(page);
  const before = (await walletRequests(page)).length, say = async (text: string) => { await page.locator('#mock-prompt').fill(text); await page.locator('.chat-form button[type=submit]').click(); };
  const rows = () => query<{ definition: { condition: unknown; expression: { root: unknown } }; binding: unknown }>('SELECT definition, action_strategy AS binding FROM automation_rules WHERE owner_account=$1', [owner.address.toLowerCase()]);
  const proposal = page.locator('.copilot-automation-proposal');
  await say('Notify me if ETH falls below $3,000 and BTC below $90,000, or if SOL is not above $100');
  await expect(proposal).toContainText('If (the ETH price is below $3,000 and the BTC price is below $90,000) or not (the SOL price is above $100)');
  await say('make ETH 2,800');
  const whole = 'If (the ETH price is below $2,800 and the BTC price is below $90,000) or not (the SOL price is above $100)';
  await expect(proposal).toContainText(whole);
  await expect(proposal).toContainText('Notify me only');
  // Each value as the engine reads it now; nothing is saved by looking.
  const values = proposal.getByRole('region', { name: 'Values now', exact: true });
  await expect(values.getByRole('listitem')).toHaveCount(3);
  await expect(values).toContainText('$3,100');
  expect(await rows()).toEqual([]);
  await proposal.getByRole('button', { name: 'Create automation', exact: true }).click();
  await expect(proposal.getByRole('status')).toContainText('Automation created');
  const saved = await rows();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ binding: null, definition: { condition: null, expression: { root: { op: 'OR', nodes: [
    { op: 'AND', nodes: [{ metric: 'PRICE', comparison: 'LT', value: '2800', subject: { asset: 'ETH' } }, { metric: 'PRICE', comparison: 'LT', value: '90000', subject: { asset: 'BTC' } }] },
    { op: 'NOT', node: { metric: 'PRICE', comparison: 'GT', value: '100', subject: { asset: 'SOL' } } }] } } } });
  await page.getByRole('link', { name: 'Automations', exact: true }).click();
  const listed = page.getByRole('article', { name: /^Automation / });
  await expect(listed).toHaveCount(1);
  await expect(listed).toContainText(whole);
  expect((await walletRequests(page)).slice(before).filter(method => /sign|send/i.test(method))).toEqual([]);
  networkGuard.assertClean();
});
for (const text of ['Compre ETH todo dia.', 'Buy 10 USDC of ETH every day at 9:00.', 'Buy 10 USDC of BTC every day at 9:00 on Base Sepolia.']) test(`clarification/refusal cannot silently create: ${text}`, async ({ page }) => {
  await openV2Canvas(page); await page.locator('#mock-prompt').fill(text); await page.locator('.chat-form button[type=submit]').click();
  await expect(page.locator('.message.ai')).toHaveCount(1);
  await expect(page.locator('.copilot-automation-proposal')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Create automation', exact: true })).toHaveCount(0);
});
