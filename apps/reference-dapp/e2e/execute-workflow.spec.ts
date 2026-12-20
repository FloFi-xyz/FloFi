// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, assertNoFinancialCanvasAction, sendChatCommand } from './fixtures';
import type { Locator } from '@playwright/test';
import { openBuilder, openEditorSection, onV2 } from './build-entry-navigation';

test('Execute shows the shared authored workflow without authorizing or inventing execution', async ({ page }) => {
  await openBuilder(page);
  // V2 names the plan once, in the conversation's header beside the Canvas, and draws the stepper in the Canvas header; the previous
  // shell repeats the name and the stepper inside each stage.
  const v2 = await onV2(page), nameIn = (stage: Locator) => v2 ? page.getByRole('heading', { name: 'Rename workflow: ESPARTACUS', exact: true }) : stage.getByRole('heading', { name: /ESPARTACUS$/ });
  await page.getByRole('button', { name: /^Rename workflow: / }).click();
  await page.getByRole('textbox', { name: 'Workflow name', exact: true }).fill('ESPARTACUS');
  await page.getByRole('textbox', { name: 'Workflow name', exact: true }).press('Enter');
  await sendChatCommand(page, 'swap 2.25 USDC to WETH on Base slippage 50 bps');
  await page.getByRole('button', { name: 'Simulate workflow', exact: true }).click();
  await expect(page.locator('.simulate-canvas')).toBeVisible();
  await expect(nameIn(page.locator('.simulate-canvas'))).toBeVisible();
  await openEditorSection(page, 'Execute');
  const execution = page.getByRole('main', { name: 'Execution workspace', exact: true });
  const graph = execution.getByRole('region', { name: 'Execution workflow graph', exact: true });
  await expect(execution.locator(':scope > :first-child')).toHaveAttribute('aria-label', 'Workflow execution workspace');
  await expect(nameIn(execution)).toBeVisible();
  await expect(execution.locator('.stage-empty, .unavailable')).toHaveCount(0);
  await expect(graph.locator('.composer-card')).toHaveCount(1);
  await expect(graph.locator('.composer-card')).toContainText('USDC');
  await expect(graph.locator('.composer-card')).toContainText('WETH');
  await expect(graph.locator('.composer-amount')).toHaveText('2.25 USDC');
  await expect(graph.locator('.composer-card')).toContainText('Base');
  await expect(execution.locator('form, input:not([type=range]), [data-mocked-value]')).toHaveCount(0);
  // BUILD-FLOFI-UX-EDITOR-FINOPS-001 (A3): the stage indicator now sits in the Editor header inside this workspace; its current "Execute" step is
  // navigation (aria-current), not an action. Every other control of the workspace is checked.
  await expect((v2 ? page : execution).getByRole('navigation', { name: 'Editor steps', exact: true }).getByRole('button', { name: 'Execute', exact: true })).toHaveAttribute('aria-current', 'step');
  await expect(execution.getByRole('button', { name: /^(Return to the Canvas|Execute|Execute swap|Authorize|Authorize workflow|Execute workflow|Accept review)$/ })
    .and(page.locator('button:not(.editor-stepper button)'))).toHaveCount(0);
  await assertNoFinancialCanvasAction(page);
  await expect(execution.getByRole('link', { name: /Download.*Evidence Bundle/ })).toHaveCount(0);
  expect(await execution.innerText()).not.toMatch(/EXECUTE \/ UNAVAILABLE|Prepare for execution|Mocked|Running|Confirmed|Completed/);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(graph).toHaveAttribute('data-viewport', 'fitted');
    await expect(graph.locator('.composer-card')).toBeInViewport();
    const graphBox = (await graph.boundingBox())!, controlsBox = (await graph.locator('.canvas-navigator').boundingBox())!;
    if (v2) {
      // V2 keeps the navigator at the Canvas's bottom-right corner on every stage (editor.module.css), inside the Canvas column.
      const canvas = (await page.getByRole('region', { name: 'Plan canvas', exact: true }).boundingBox())!, gap = canvas.x + canvas.width - (controlsBox.x + controlsBox.width);
      expect(gap).toBeGreaterThanOrEqual(0); expect(gap).toBeLessThanOrEqual(24);
      expect(controlsBox.x).toBeGreaterThanOrEqual(canvas.x);
      expect(controlsBox.y).toBeGreaterThanOrEqual(canvas.y);
      expect(controlsBox.y + controlsBox.height).toBeLessThanOrEqual(canvas.y + canvas.height);
    } else {
      expect(controlsBox.x + controlsBox.width / 2).toBeCloseTo(graphBox.x + graphBox.width / 2, 1);
      expect(controlsBox.y).toBeGreaterThanOrEqual(graphBox.y);
      expect(controlsBox.y + controlsBox.height).toBeLessThanOrEqual(graphBox.y + graphBox.height);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  }
  // On a phone V2 shows the Canvas or the conversation, one at a time; the plan's name is in the conversation's header.
  if (v2) await page.setViewportSize({ width: 1440, height: 900 });
  await openEditorSection(page, 'Build');
  await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', '1');
  // P0 approved UX (board 04): the Canvas header's name is its rename control ("Rename workflow: <name>").
  await expect(page.getByRole('heading', { name: 'Rename workflow: ESPARTACUS', exact: true })).toBeVisible();
  await expect(page.locator('.build-flow-surface .composer-card')).toHaveCount(1);
  await expect(page.getByRole('textbox', { name: 'Source amount (USDC)', exact: true })).toHaveValue('2.25');
  await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', '1');
});
