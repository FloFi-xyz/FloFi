// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, installPassiveWallet, assertPassiveWallet } from './fixtures';
import { configureCanvasAction } from './composer-authoring-fixtures';
import { editorSectionAction, editorSteps, openBuilder, reloadBuilder, addCanvasStep, walletInfo, chooseActionNetwork } from './build-entry-navigation';

test('normal Build keeps capability details internal and authoring requests no financial wallet authority', async ({ page }) => {
  await openBuilder(page);
  await expect(page.getByLabel('Execution environment')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Workflow readiness' })).toHaveCount(0);
  await expect(editorSteps(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect Wallet' })).toBeVisible();
  await expect(page.getByText('Advanced action setup', { exact: true })).toHaveCount(0);
  // Asset selection follows the existing connected-wallet environment policy.
  // Reuse a passive testnet identity; authoring must request no connection, signature or transaction.
  await installPassiveWallet(page, '0x14a34');
  await reloadBuilder(page);
  await expect(walletInfo(page)).toBeVisible();
  await addCanvasStep(page, 'swap');
  await page.locator('.build-flow-surface .composer-card').getByRole('button', { name: 'Select source token', exact: true }).click();
  await chooseActionNetwork(page, 'Base Sepolia');
  await page.getByRole('button', { name: 'Hide token picker', exact: true }).click();
  await configureCanvasAction(page, '2');
  await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', '1');
  await assertPassiveWallet(page);
});

test('an unprepared liquidity workflow cannot authorize or execute', async ({ page }) => {
  await openBuilder(page);
  await addCanvasStep(page, 'pool');
  await expect(page.locator('.build-flow-surface .composer-card')).toHaveCount(1);
  await expect(page.getByRole('region', { name: 'Workflow readiness' })).toHaveCount(0);
  await expect(editorSectionAction(page, 'Simulate')).toBeDisabled();
  await expect(editorSectionAction(page, 'Execute')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Simulate workflow', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Authorize in wallet', exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Mode A execution' })).toHaveCount(0);
  await expect(page.getByRole('main', { name: 'Workflow workspace' })).toBeVisible();
});
