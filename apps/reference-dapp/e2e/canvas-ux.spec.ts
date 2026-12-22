// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, installPassiveWallet, assertPassiveWallet, sendChatCommand, openSimulationDetails, readWorkflowIr } from './fixtures';
import type { Page } from '@playwright/test';
import { chooseWorkflowMenuItem, closeWorkflowMenu, continueToBuilder, openBuilder, openEditorSection, openWorkflowMenu, reloadBuilder, useDockedToolbar, useToolbarRail, workflowMenuItem, workflowMoreOptions, addCanvasStep, workflowStepCount, openDiagnosticBuilder } from './build-entry-navigation';
import { setCanvasSwapSourceToUsdc } from './composer-authoring-fixtures';

/** P0 approved UX (board 04): the zoom slider is gone; the navigator's Zoom out (−) steps the same engine zoom down. */
const zoomOut = (graph: import('@playwright/test').Locator) => graph.locator('.canvas-navigator').getByRole('button', { name: 'Zoom out', exact: true }).click();

test.beforeEach(async ({ page }) => { await installPassiveWallet(page); });
test.afterEach(async ({ page }) => { await assertPassiveWallet(page); });

async function settledViewport(page: Page) {
  let last: string | null = null, stable = 0;
  await expect.poll(async () => {
    const current = await page.locator('.build-flow-surface .react-flow__viewport').getAttribute('style');
    stable = current === last ? stable + 1 : 0; last = current;
    return stable;
  }, { intervals: [100] }).toBeGreaterThanOrEqual(3);
}
async function addFromToolbox(page: Page, action: string) {
  const before = await page.locator('.build-flow-surface .react-flow__node').count();
  await addCanvasStep(page, action);
  await expect(page.locator('.build-flow-surface .react-flow__node')).toHaveCount(before + 1);
  const card = page.locator('.build-flow-surface .composer-card').last();
  if (action === 'pool') {
    await card.getByRole('textbox', { name: /^First liquidity amount/ }).fill('0.0001');
    await card.getByRole('textbox', { name: /^Second liquidity amount/ }).fill('1');
    await card.getByRole('button', { name: 'Review', exact: true }).click();
    await card.getByRole('button', { name: 'Apply', exact: true }).click();
  } else {
    if (action === 'swap' && before > 0) await setCanvasSwapSourceToUsdc(card);
    await card.getByRole('textbox', { name: 'Source amount (USDC)', exact: true }).fill('1');
    await card.getByRole('textbox', { name: 'Source amount (USDC)', exact: true }).press('Enter');
  }
  await expect(page.locator('.build-flow-surface .react-flow__node')).toHaveCount(before + 1);
  await settledViewport(page);
  return page.locator('.build-flow-surface .react-flow__node').last();
}
async function connect(page: Page, source: string, target: string) {
  const sourceHandle = page.locator(`.react-flow__node[data-id="${source}"] .react-flow__handle-right`);
  const targetHandle = page.locator(`.react-flow__node[data-id="${target}"] .react-flow__handle-left`);
  await expect(sourceHandle).toHaveClass(/(?:^|\s)connectable(?:\s|$)/);
  await expect(targetHandle).toHaveClass(/(?:^|\s)connectable(?:\s|$)/);
  const from = await sourceHandle.boundingBox();
  const to = await page.locator(`.react-flow__node[data-id="${target}"] .react-flow__handle-left`).boundingBox();
  if (!from || !to) throw new Error('Connection handles missing');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  await page.mouse.up();
}
test('toolbox creates typed actions, selects them, and keeps setup below the canvas', async ({ page }) => {
  for (const action of ['swap', 'bridge', 'pool']) {
    await openBuilder(page);
    await expect(page.getByRole('region', { name: 'Workflow graph' })).toBeVisible();
    await expect(page.getByText('Advanced action setup', { exact: true })).toHaveCount(0);
    await expect(page.locator('.build-grid .library')).toHaveCount(0);
    const node = await addFromToolbox(page, action);
    await expect(node.locator('.composer-card')).toHaveClass(/active/);
    await expect(node).toContainText(action, { ignoreCase: true });
    await expect(node).not.toContainText('Template');
    await expect(node).toContainText(action === 'bridge' ? 'Router' : 'Uniswap');
    await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', '1');
    await expect(page.getByRole('region', { name: 'Workflow graph' })).not.toContainText('BUILD /');
    await expect(page.locator('[data-appv2]')).not.toContainText('Base authoring · mock examples');
  }
});
test('dragging updates stored layout, survives editor changes and Build navigation', async ({ page }) => {
  await openBuilder(page);
  const node = await addFromToolbox(page, 'swap');
  const revisionBeforeDrag = await page.locator('.summary-bar').getAttribute('data-workflow-revision');
  const irBeforeDrag = await readWorkflowIr(page);
  const initialPosition = await node.evaluate(element => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform); return { x: matrix.m41, y: matrix.m42 };
  });
  const viewportBeforeDrag = await page.locator('.build-flow-surface .react-flow__viewport').getAttribute('style');
  const id = await node.getAttribute('data-id');
  const before = await node.boundingBox();
  if (!before || !id) throw new Error('New node missing');
  // P0 approved UX (board 04): the restyled card puts its value boxes where the old grab point was; the card is dragged by its title, as an owner does.
  const grab = (await node.locator('.composer-action-title').boundingBox())!;
  await page.mouse.move(grab.x + 10, grab.y + grab.height / 2);
  await page.mouse.down();
  await page.mouse.move(grab.x + 140, grab.y + grab.height / 2 + 75, { steps: 14 });
  await page.mouse.up();
  const after = await node.boundingBox();
  expect(after!.x).toBeGreaterThan(before.x + 80);
  await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', revisionBeforeDrag!);
  expect(await readWorkflowIr(page)).toBe(irBeforeDrag);
  expect(await page.locator('.build-flow-surface .react-flow__viewport').getAttribute('style')).toBe(viewportBeforeDrag);
  const workflowId = JSON.parse(await readWorkflowIr(page)).workflowId as string;
  const saved = await page.evaluate(({ id, workflowId }) => JSON.parse(localStorage.getItem(`gryloo:canvas:${workflowId}`) ?? '{}')[id], { id, workflowId });
  const movedPosition = await node.evaluate(element => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform); return { x: matrix.m41, y: matrix.m42 };
  });
  // Auto-Fit preserves the card's original world coordinates, which may be negative.
  // Verify the actual move and the exact persisted coordinates, independent of that origin.
  expect(movedPosition.x).toBeGreaterThan(initialPosition.x);
  expect(movedPosition.y).toBeGreaterThan(initialPosition.y);
  expect(saved.x).toBeCloseTo(movedPosition.x, 2);
  expect(saved.y).toBeCloseTo(movedPosition.y, 2);
  await addFromToolbox(page, 'swap');
  await openEditorSection(page, 'Simulate');
  await openEditorSection(page, 'Build');
  const returned = page.locator(`.react-flow__node[data-id="${id}"]`);
  await expect(returned).toBeVisible();
  const position = await returned.evaluate(element => getComputedStyle(element).transform);
  expect(Number(position.match(/matrix\([^,]+,[^,]+,[^,]+,[^,]+, ([^,]+)/)?.[1])).toBeCloseTo(saved.x, 2);
});
/**
 * BUILD AAVE-V3-EXPANSION-001: a step added after another is linked to it automatically. Tests that author or inspect their own links first
 * remove that automatic link through the same edge selection and Delete an owner uses.
 */
async function removeAutoLink(page: Page, source: string, target: string) {
  const edge = page.locator(`.build-flow-surface .react-flow__edge[data-id="${source}-${target}"]`);
  await expect(edge).toBeVisible();
  const point = await edge.locator('.react-flow__edge-interaction').evaluate((path: SVGPathElement) => {
    const at = path.getPointAtLength(path.getTotalLength() / 2), m = path.getScreenCTM()!;
    return { x: at.x * m.a + at.y * m.c + m.e, y: at.x * m.b + at.y * m.d + m.f };
  });
  await page.mouse.click(point.x, point.y); await page.keyboard.press('Delete');
  await expect(edge).toHaveCount(0);
}
test('node and edge selection, deletion, text entry and composition guards', async ({ page }) => {
  await openBuilder(page);
  await addFromToolbox(page, 'swap');
  const second = page.locator('.react-flow__node[data-id="node-002"]');
  // BUILD-SOLANA-MAINNET-001 (intentional change): a Swap card's center arrow is now the From/To switch, so the card is selected by its title.
  await second.locator('.composer-action-title').click();
  await expect(second.locator('.composer-card')).toHaveClass(/active/);
  await page.keyboard.press('Escape');
  await expect(second.locator('.composer-card')).not.toHaveClass(/active/);
  await second.locator('.composer-action-title').click();
  const chat = page.locator('#mock-prompt');
  await chat.focus(); await page.keyboard.press('Delete');
  await expect(second).toBeVisible();
  await page.evaluate(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, isComposing: true })); });
  await expect(second).toBeVisible();
  await second.locator('.composer-action-title').click(); await page.keyboard.press('Backspace');
  await expect(second).toHaveCount(0);
  await expect(page.locator('.build-flow-surface .react-flow__node')).toHaveCount(0);
  const source = await addFromToolbox(page, 'swap');
  const sourceId = await source.getAttribute('data-id');
  if (!sourceId) throw new Error('Source node missing');
  const replacement = await addFromToolbox(page, 'swap');
  const targetId = await replacement.getAttribute('data-id');
  if (!targetId) throw new Error('Replacement node missing');
  await removeAutoLink(page, sourceId, targetId);
  const revision = await page.locator('.summary-bar').getAttribute('data-workflow-revision');
  await connect(page, sourceId, targetId);
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', String(Number(revision) + 1));
  const connected = JSON.parse(await readWorkflowIr(page));
  expect(connected.nodes.find((node: { nodeId: string }) => node.nodeId === targetId).dependencies).toEqual([sourceId]);
  expect(connected.resourceEdges).toEqual([]);
  const connectedIr = await readWorkflowIr(page);
  await connect(page, targetId, sourceId);
  expect(await readWorkflowIr(page)).toBe(connectedIr);
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
});
test('selected action parameters edit shared IR', async ({ page }) => {
  await openBuilder(page);
  await addFromToolbox(page, 'swap');
  const card = page.locator('.build-flow-surface .composer-card');
  await card.getByRole('textbox', { name: 'Source amount (USDC)' }).fill('2.5');
  await card.getByRole('textbox', { name: 'Source amount (USDC)' }).press('Enter');
  await expect(card.getByRole('textbox', { name: 'Source amount (USDC)' })).toHaveValue('2.5');
  const ir = JSON.parse(await readWorkflowIr(page));
  expect(ir.nodes.find((node: { nodeId: string }) => node.nodeId === 'node-002').inputs).toContainEqual(expect.objectContaining({ name: 'amount-in', value: expect.objectContaining({ amount: '2500000' }) }));
  await openEditorSection(page, 'Simulate');
  await expect(page.locator('.simulation-workflow-canvas')).toContainText('2.5');
});

test('toolbox mode is presentation-only and persists across Build navigation', { tag: '@rollback' }, async ({ page }) => {
  await openBuilder(page);
  const graph = page.getByRole('region', { name: 'Workflow graph' });
  const original = await graph.locator('.react-flow__node').count();
  const revisionBeforeSwitch = await page.locator('.summary-bar').getAttribute('data-workflow-revision');
  // BUILD-FLOFI-UX-REFINEMENT-HISTORY-001 (intentional change; approved reference "Criar"): the docked row of named tools is the default; the
  // vertical rail is the owner's remembered choice. P0 approved UX (board 04): the choice is the ··· menu's "Undock toolbar" / "Dock toolbar" item.
  await expect(graph.locator('.floating-toolbox')).toHaveCount(0);
  await expect(page.locator('.canvas-head').getByRole('button', { name: 'Add swap' })).toBeVisible();
  await openWorkflowMenu(page);
  await expect(workflowMenuItem(page, 'Undock toolbar')).toBeVisible();
  await workflowMenuItem(page, 'Undock toolbar').click();
  await expect(graph.locator('.floating-toolbox')).toBeVisible();
  await expect(graph.locator('.floating-toolbox').getByRole('button', { name: 'Add swap' })).toBeVisible();
  await expect(graph.locator('.react-flow__node')).toHaveCount(original);
  await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', revisionBeforeSwitch!);
  await addFromToolbox(page, 'swap');
  await openEditorSection(page, 'Simulate');
  await openEditorSection(page, 'Build');
  await expect(graph.locator('.floating-toolbox')).toBeVisible();
  await openWorkflowMenu(page);
  await expect(workflowMenuItem(page, 'Dock toolbar')).toBeVisible();
  await workflowMenuItem(page, 'Dock toolbar').click();
  await expect(graph.locator('.floating-toolbox')).toHaveCount(0);
  await expect(page.locator('.canvas-head').getByRole('button', { name: 'Add swap' })).toBeVisible();
  // Board 04: Undo and Redo sit in the Canvas header in either layout.
  await expect(page.locator('.build-canvas-head').getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  await expect(page.getByText('Technical workflow details')).toHaveCount(0);
  await expect(page.getByText('Demo assistant')).toHaveCount(0);
  await expect(page.getByText('Demo mode', { exact: true })).toHaveCount(0);
});
test('duplicate selection copies independent swaps in one undoable edit', async ({ page }) => {
  await openBuilder(page);
  await addFromToolbox(page, 'swap');
  await addFromToolbox(page, 'swap');
  await addFromToolbox(page, 'swap');
  await removeAutoLink(page, 'node-003', 'node-004'); await removeAutoLink(page, 'node-002', 'node-003');
  await page.locator('.react-flow__node[data-id="node-002"] .composer-action-title').click();
  await page.locator('.react-flow__node[data-id="node-003"] .composer-action-title').click({ modifiers: ['Shift'] });
  await page.getByRole('button', { name: 'Duplicate selection' }).click();
  await expect(page.getByRole('region', { name: 'Workflow graph' }).locator('.react-flow__node')).toHaveCount(5);
  await expect(page.getByRole('region', { name: 'Workflow graph' }).locator('.react-flow__edge')).toHaveCount(0);
  const copied = await page.getByRole('region', { name: 'Workflow graph' }).locator('.react-flow__node').evaluateAll(nodes => nodes.slice(-2).map(node => node.getAttribute('data-id')));
  expect(copied[0]).not.toBe('node-002');
  expect(copied[1]).not.toBe('node-003');
  for (const id of copied) await expect(page.locator(`.build-flow-surface .react-flow__node[data-id="${id}"]`)).toHaveClass(/selected/);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Workflow graph' }).locator('.react-flow__node')).toHaveCount(3);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Workflow graph' }).locator('.react-flow__node')).toHaveCount(5);
});

test('floating toolbox keeps a clickable gutter from viewport controls', { tag: '@rollback' }, async ({ page }) => {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await openBuilder(page);
    await useToolbarRail(page);
    const graph = page.getByRole('region', { name: 'Workflow graph' });
    const toolbox = await graph.locator('.floating-toolbox').boundingBox();
    const controls = await graph.locator('.canvas-navigator').boundingBox();
    if (!toolbox || !controls) throw new Error('Canvas controls missing');
    expect(controls.x).toBeGreaterThanOrEqual(toolbox.x + toolbox.width + 8);
    await zoomOut(graph);
    await addFromToolbox(page, 'swap');
    await expect(graph.locator('.react-flow__node')).toHaveCount(1);
    await useDockedToolbar(page);
  }
});

test('marquee follows the pointer, stays clipped, and selects exactly the intersecting group', async ({ page }) => {
  await openBuilder(page);
  await addFromToolbox(page, 'swap');
  await addFromToolbox(page, 'swap');
  await addFromToolbox(page, 'swap');
  const graph = page.getByRole('region', { name: 'Workflow graph' });
  await zoomOut(graph);
  const initialSurface = await graph.boundingBox();
  if (!initialSurface) throw new Error('Canvas missing');
  await page.mouse.move(initialSurface.x + initialSurface.width / 2, initialSurface.y + initialSurface.height / 2);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(initialSurface.x + initialSurface.width / 2 + 18, initialSurface.y + initialSurface.height / 2 + 12, { steps: 4 });
  await page.mouse.up({ button: 'middle' });
  const surface = await graph.boundingBox();
  const second = await graph.locator('.react-flow__node[data-id="node-003"]').boundingBox();
  const third = await graph.locator('.react-flow__node[data-id="node-004"]').boundingBox();
  if (!surface || !second || !third) throw new Error('Canvas geometry missing');
  // P0 approved UX (board 04): the action rail sits inside the graph's left edge, so the marquee starts on the empty canvas just right of it.
  // BUILD-FLOFI-UX-REFINEMENT-HISTORY-001: the docked tool row is the default, so the rail is measured only when it is shown.
  const rail = await graph.locator('.floating-toolbox').count() ? await graph.locator('.floating-toolbox').boundingBox() : null;
  const start = { x: Math.max(surface.x + 5, rail ? rail.x + rail.width + 5 : 0), y: surface.y + 5 };
  const end = { x: Math.min(second.x + second.width + 5, third.x - 5), y: second.y + second.height + 5 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 12 });
  const marquee = await graph.locator('.canvas-marquee').boundingBox();
  if (!marquee) throw new Error('Marquee missing');
  expect(marquee.x).toBeCloseTo(start.x, 0);
  expect(marquee.y).toBeCloseTo(start.y, 0);
  expect(marquee.x + marquee.width).toBeLessThanOrEqual(surface.x + surface.width + 1);
  expect(marquee.y + marquee.height).toBeLessThanOrEqual(surface.y + surface.height + 1);
  await page.mouse.up();
  await expect(graph.locator('.react-flow__node.selected')).toHaveCount(2);
  await expect(graph.locator('.react-flow__node[data-id="node-004"]')).not.toHaveClass(/selected/);
  const firstSelected = graph.locator('.react-flow__node[data-id="node-002"]');
  const before = await firstSelected.boundingBox();
  if (!before) throw new Error('Selected node missing');
  // The restyled card is dragged by its title (its value boxes are controls).
  const grab = (await firstSelected.locator('.composer-action-title').boundingBox())!;
  await page.mouse.move(grab.x + 10, grab.y + grab.height / 2);
  await page.mouse.down();
  await page.mouse.move(grab.x + 45, grab.y + grab.height / 2 + 25, { steps: 8 });
  await page.mouse.up();
  const moved = await firstSelected.boundingBox();
  expect(moved!.x).toBeGreaterThan(before.x + 20);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(async () => (await firstSelected.boundingBox())!.x).toBeCloseTo(before.x, 0);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(async () => (await firstSelected.boundingBox())!.x).toBeCloseTo(moved!.x, 0);
});

test('drag keeps node mounted and cyclic connections leave semantic edges unchanged', async ({ page }) => {
  await openBuilder(page);
  await addFromToolbox(page, 'swap');
  await addFromToolbox(page, 'swap');
  await removeAutoLink(page, 'node-002', 'node-003');
  // Move the left card away from its neighbour so both real handles stay reachable.
  const node = page.locator('.react-flow__node[data-id="node-002"]');
  await node.evaluate(element => { (window as unknown as { draggedNode?: Element }).draggedNode = element; });
  const before = await node.boundingBox();
  if (!before) throw new Error('Node missing');
  const title = await node.locator('.composer-action-title').boundingBox();
  if (!title) throw new Error('Drag header missing');
  const irBeforeDrag = await readWorkflowIr(page);
  await page.mouse.move(title.x + 10, title.y + 10);
  await page.mouse.down();
  await page.mouse.move(title.x - 55, title.y + 70, { steps: 25 });
  await page.mouse.up();
  expect(await node.evaluate(element => (window as unknown as { draggedNode?: Element }).draggedNode === element)).toBe(true);
  expect((await node.boundingBox())!.x).toBeLessThan(before.x - 40);
  expect(await readWorkflowIr(page)).toBe(irBeforeDrag);
  const revision = await page.locator('.summary-bar').getAttribute('data-workflow-revision');
  await connect(page, 'node-002', 'node-003');
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', String(Number(revision) + 1));
  const connectedIr = await readWorkflowIr(page);
  await connect(page, 'node-003', 'node-002');
  // A presentation-only change (the Canvas's own zoom) leaves the semantic edges alone.
  await zoomOut(page.getByRole('region', { name: 'Workflow graph' }));
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  expect(await readWorkflowIr(page)).toBe(connectedIr);
  await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', String(Number(revision) + 1));
});
test('text controls guard deletion and approved workflow edges stay protected', async ({ page }) => {
  await openBuilder(page);
  await sendChatCommand(page, 'compose supply 1 USDC to Aave then borrow 0.1 USDC then swap borrowed USDC to WETH on Base Sepolia slippage 50 bps owner 0x1111111111111111111111111111111111111111');
  await expect(page.locator('.build-flow-surface .react-flow__edge')).toHaveCount(2);
  const edge = page.locator('.build-flow-surface .react-flow__edge').first();
  await page.getByRole('button', { name: 'Fit workflow', exact: true }).click();
  const point = await edge.locator('.react-flow__edge-path').evaluate(element => {
    const path = element as SVGPathElement, position = path.getPointAtLength(path.getTotalLength() / 2);
    const matrix = path.getScreenCTM();
    if (!matrix) throw new Error('Edge screen geometry missing');
    return { x: position.x * matrix.a + position.y * matrix.c + matrix.e, y: position.x * matrix.b + position.y * matrix.d + matrix.f };
  });
  await page.mouse.click(point.x, point.y);
  await expect(edge).toHaveClass(/selected/);
  await page.getByLabel('Describe your flow').focus();
  await page.keyboard.press('Backspace');
  await expect(page.locator('.build-flow-surface .react-flow__edge')).toHaveCount(2);
  // Focus leaves the text controls through the footer's step count.
  await workflowStepCount(page).click();
  await page.keyboard.press('Delete');
  await expect(page.getByText('This connection is required by the workflow.')).toBeVisible();
  await expect(page.locator('.build-flow-surface .react-flow__edge')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(edge).not.toHaveClass(/selected/);
  await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', '1');
});


test('the start page is marked ready only once its scripts ran, and its first Canvas action then works on an empty workflow', async ({ page }) => {
  let release!: () => void;
  const scripts = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/_next/static/**/*.js', async route => { await scripts; await route.fallback(); });
  const start = page.locator('[data-appv2][data-area="chat"] main#workspace');
  try {
    await page.goto('/app', { waitUntil: 'commit' });
    await expect(start).toBeVisible();
    await expect(start).not.toHaveAttribute('data-ready');
  } finally { release(); }
  await page.waitForLoadState('load');
  await expect(start).toHaveAttribute('data-ready');
  await continueToBuilder(page);
  await expect(page.getByLabel('Describe your flow')).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Add step', exact: true })).toBeEnabled();
  await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', '0');
  await expect(page.locator('.react-flow__node')).toHaveCount(0);
});

test('the first toolbar action waits for initialization and survives preference restoration', { tag: '@rollback' }, async ({ page }) => {
  let release!: () => void;
  const scripts = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/_next/static/**/*.js', async route => { await scripts; await route.fallback(); });
  const shell = page.locator('.app-shell');
  // P0 approved UX (board 04): the layout choice lives in the Canvas header's ··· (More options) menu.
  const undock = workflowMoreOptions(page);
  try {
    await page.goto('/app', { waitUntil: 'commit' });
    await expect(shell).toHaveAttribute('inert', '');
    // BUILD0-UX-001: a fresh visit is server-rendered on Build 0; until initialization nothing there is actionable either.
    const request = page.locator('#build-entry-request');
    await expect(request).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create workflow', exact: true })).toBeDisabled();
    await request.focus();
    await expect(request).not.toBeFocused();
  } finally { release(); }
  await page.waitForLoadState('load');
  await expect(shell).not.toHaveAttribute('inert', '');
  await continueToBuilder(page);
  await expect(page.getByLabel('Describe your flow')).toBeEnabled();
  await expect(undock).toBeVisible();
  // BUILD-FLOFI-UX-REFINEMENT-HISTORY-001: the docked row is the default; the owner's rail choice is restored after a reload.
  await expect(page.locator('.floating-toolbox')).toHaveCount(0);
  await chooseWorkflowMenuItem(page, 'Undock toolbar');
  await expect(page.locator('.floating-toolbox')).toBeVisible();
  await reloadBuilder(page);
  await expect(page.locator('.floating-toolbox')).toBeVisible();
  await openWorkflowMenu(page);
  await expect(workflowMenuItem(page, 'Dock toolbar')).toBeVisible();
  await closeWorkflowMenu(page);
  await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', '0');
  await expect(page.locator('.react-flow__node')).toHaveCount(0);
});

test('floating toolbox stays inside a narrow editor without page overflow', { tag: '@rollback' }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBuilder(page);
  await useToolbarRail(page);
  const graph = page.getByRole('region', { name: 'Workflow graph' });
  await expect(graph.locator('.floating-toolbox')).toBeVisible();
  // BUILD-FLOFI-BUILDER-UX-002 / P0 approved UX (board 04): the step actions fill the rail (with its show-names chevron); there is no utility
  // toolbar in the graph any more (Undo and Redo are in the header; Duplicate and Delete float above a selected card).
  await expect(graph.locator('.floating-toolbox .canvas-rail-toggle')).toHaveCount(1);
  // The chevron's contract (formerly a unit assertion while the rail was the default): its name, state and the rail it controls.
  const chevron = graph.locator('.floating-toolbox .canvas-rail-toggle');
  await expect(chevron).toHaveAttribute('aria-label', 'Show action names');
  await expect(chevron).toHaveAttribute('aria-expanded', 'false');
  await expect(chevron).toHaveAttribute('aria-controls', (await graph.locator('.floating-toolbox').getAttribute('id'))!);
  await expect(graph.locator('.canvas-utility-dock')).toHaveCount(0);
  for (const box of [await graph.locator('.floating-toolbox').boundingBox()]) {
    const surface = (await graph.boundingBox())!;
    expect(box!.x).toBeGreaterThanOrEqual(surface.x); expect(box!.x + box!.width).toBeLessThanOrEqual(surface.x + surface.width);
    expect(box!.y + box!.height).toBeLessThanOrEqual(surface.y + surface.height);
  }
  await expect(graph.getByRole('button', { name: 'Add send', exact: true })).toBeVisible();
  // Privacy is not offered until it is available (no disabled placeholder).
  await expect(graph.getByRole('button', { name: 'Privacy', exact: true })).toHaveCount(0);
  await expect(graph.getByRole('button', { name: 'Add repay', exact: true })).toBeVisible();
  await expect(graph.getByRole('button', { name: 'Add withdraw', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});


test('dragging a swap preserves current mocked artifacts', async ({ page }) => {
  await openDiagnosticBuilder(page);
  await addFromToolbox(page, 'swap');
  await openEditorSection(page, 'Simulate');
  await openSimulationDetails(page);
  const artifacts = page.locator('.simulation-technical');
  await artifacts.getByRole('button', { name: /^Generate mocked artifacts for revision 1$/ }).click();
  await expect(artifacts.getByText('ARTIFACTS: CURRENT', { exact: true })).toBeVisible();
  await openEditorSection(page, 'Build');
  const card = page.locator('.react-flow__node[data-id="node-002"]');
  const box = await card.boundingBox();
  if (!box) throw new Error('Swap node missing');
  await page.mouse.move(box.x + 65, box.y + 58);
  await page.mouse.down();
  await page.mouse.move(box.x + 95, box.y + 78, { steps: 10 });
  await page.mouse.up();
  await expect(page.locator('.summary-bar')).toHaveAttribute('data-workflow-revision', '1');
  await openEditorSection(page, 'Simulate');
  await openSimulationDetails(page);
  await expect(artifacts.getByText('ARTIFACTS: CURRENT', { exact: true })).toBeVisible();
});
