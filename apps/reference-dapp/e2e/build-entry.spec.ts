// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD0-UX-001 — Build 0, the intent entry before the existing builder (Build 1). BUILD-FLOFI-CHAT-EDITOR-UX-001: Build 0 is presented as Chat
 * and Build 1 as the Editor (navigation Dashboard | Chat | Editor, unnumbered); Simulate and Execute are the Editor's sections. A fresh /app visit opens on it without a wallet; a request
 * goes through the existing FloFi conversation (exact command grammar here: no Copilot model is configured) and opens Build 1 with the authored
 * workflow and the same conversation; an unsupported request keeps its text and says why; the chips only fill editable text; "Build manually"
 * opens Build 1. No network selector exists, and nothing is simulated, signed or sent.
 * P0 approved UX (board 03 / 03b): navigation lives only in the ☰ drawer (New workflow = Chat, Editor, Dashboard; no stage tabs in the top bar);
 * the entry is a heading, one request field, one "Create workflow" button and five intent chips that fill an editable sentence template. The
 * former "Prefer the editor? Build manually" link and trust block are gone: the Editor is reached through navigation (and, since BUILD UX
 * POLISH 004, the small "Build it manually" link under the suggestions).
 */
import type { Page } from '@playwright/test';
import { test, expect, readWorkflowIr, sendChatCommand } from './fixtures';
import { continueToBuilder, editorSectionAction, editorSteps, expectChatSection, expectEditorSection, navigationDrawer, navigationLink, navigationTrigger, openChat, openEditorSection, openNavigation, addCanvasStep, walletSlot } from './build-entry-navigation';
import { chooseLanguage } from './app-origin';
import { EDITOR_WORKFLOW_STORAGE_KEY } from '../src/domain/editor-persistence';

/** The drawer's first three items: New workflow (Chat), Editor, Dashboard. */
const primaryItems = (page: Page) => navigationDrawer(page).getByRole('link').filter({ hasNotText: /Your workflows|Automations|Credentials|Agents|Passkeys|Seus fluxos|Automações|Credenciais|Agentes|Chaves de acesso/ });
/** Build 0's workspace (by class: its accessible name is translated in Portuguese). */
const entry = (page: Page) => page.locator('main.build-entry-workspace');
const request = (page: Page) => page.locator('#build-entry-request');
const create = (page: Page) => entry(page).getByRole('button', { name: /^(Create workflow|Criar fluxo)$/ });
const chat = (page: Page) => page.locator('.chat-messages[role="log"]');
/** The shell is inert until hydrated: an owner cannot type before then, so neither does the test. */
const open = async (page: Page) => { await page.goto('/app'); await expect(page.locator('.app-shell')).not.toHaveAttribute('inert'); };
const noOverflow = async (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

test.beforeEach(async ({ page }) => {
  await page.route('**/api/build-estimate', route => route.fulfill({ json: { ok: false, code: 'ESTIMATE_UNAVAILABLE' } }));
});

// BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P03, owner decision): a reload of /app with a remembered Canvas opens the home again; the Canvas is
// kept exactly (same workflow) and the Editor shows it when the owner opens it. Before hydration nothing of a half-restored page is shown.
/** V2's start page (the fresh /app visit) and its one request field. */
const start = (page: Page) => page.locator('[data-appv2][data-area="chat"] main#workspace[data-ready]');
const operation = (page: Page) => start(page).getByRole('textbox', { name: 'Describe the operation', exact: true });

test('V2: a fresh visit opens the start page; a request runs the existing interpreter and opens its plan in the same conversation, without a wallet', async ({ page, networkGuard }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/app');
  await expect(start(page)).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Editor steps', exact: true })).toHaveCount(0);
  await operation(page).fill('Swap 1 USDC to WETH on Base slippage 50 bps');
  await operation(page).press('Enter');
  await continueToBuilder(page);
  await expect(page.locator('.build-flow-surface .composer-card')).toHaveCount(1);
  const workflow = JSON.parse(await readWorkflowIr(page)) as { workflowId: string; revision: number; nodes: { actionType: string; chainId: string }[] };
  expect(workflow.revision).toBe(1);
  expect(workflow.nodes.filter(node => node.actionType === 'asset.swap.exact-input').map(node => node.chainId)).toEqual(['eip155:8453']);
  await expect(chat(page).locator('.message.you > p')).toHaveText(['Swap 1 USDC to WETH on Base slippage 50 bps']);
  await expect(chat(page)).toContainText('Swap added to your workflow: 1 USDC');
  await expect(walletSlot(page)).toHaveAttribute('data-state', 'disconnected');
  // New conversation starts a genuinely new workflow: a new identity, an empty Canvas and a fresh conversation (Incident F).
  await page.getByRole('button', { name: 'New conversation', exact: true }).first().click();
  await expect(operation(page)).toHaveValue('');
  await expect(start(page)).not.toContainText('Your workflow already has');
  await start(page).getByRole('button', { name: 'Build on the canvas', exact: true }).click();
  await expectEditorSection(page, 'Build');
  await expect(page.locator('.build-flow-surface .composer-card')).toHaveCount(0);
  await expect(chat(page).locator('.message.you')).toHaveCount(0);
  const fresh = JSON.parse(await readWorkflowIr(page)) as { workflowId: string; revision: number };
  expect(fresh.workflowId).not.toBe(workflow.workflowId); expect(fresh.revision).toBe(0);
  expect(errors).toEqual([]); networkGuard.assertClean();
});

test('V2: an unsupported request keeps its text and says why; Build on the canvas opens the empty Canvas and creates nothing', async ({ page, networkGuard }) => {
  await page.goto('/app');
  const text = 'I want to put 2,000 USDC to work on Solana with low risk.';
  await operation(page).fill(text);
  await start(page).getByRole('button', { name: 'Send', exact: true }).click();
  const alert = start(page).getByRole('alert');
  await expect(alert).toContainText('This request could not be understood. Check the action, amount, asset and chain, then try again.');
  await expect(alert).toContainText('Your text was kept.');
  await expect(operation(page)).toHaveValue(text);
  await expect(operation(page)).toBeFocused();
  await start(page).getByRole('button', { name: 'Build on the canvas', exact: true }).click();
  await expectEditorSection(page, 'Build');
  await expect(page.locator('.build-flow-surface .canvas-empty')).toContainText('Start your workflow');
  expect(JSON.parse(await readWorkflowIr(page)).revision).toBe(0);
  networkGuard.assertClean();
});

test('a remembered Canvas reload opens the home, keeping the Canvas for the Editor', { tag: '@rollback' }, async ({ page, networkGuard }, testInfo) => {
  await open(page);
  await request(page).fill('Swap 1 USDC to WETH on Base slippage 50 bps');
  await request(page).press('Enter');
  await expectEditorSection(page, 'Build');
  const before = await readWorkflowIr(page);
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null')?.workflow?.revision,
    EDITOR_WORKFLOW_STORAGE_KEY)).toBe(1);
  let release!: () => void;
  const hydration = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/_next/static/**', async route => {
    if (route.request().resourceType() === 'script') await hydration;
    await route.continue();
  });
  try {
    await page.reload({ waitUntil: 'commit' });
    await expect(page.locator('.editor-restore-status')).toBeVisible();
    await expect(page.locator('#build-entry-request')).toBeHidden();
    await page.screenshot({ path: testInfo.outputPath('canvas-before-hydration.png') });
  } finally { release(); }
  await expect(page.locator('html')).not.toHaveAttribute('data-editor-restoring');
  await expect(page.locator('#build-entry-request')).toBeVisible();
  await expect(page.getByRole('navigation', { name: /^(Editor steps|Etapas do editor)$/ })).toHaveCount(0);
  await continueToBuilder(page);
  await expectEditorSection(page, 'Build');
  expect(await readWorkflowIr(page)).toBe(before);
  networkGuard.assertClean();
});

for (const width of [1440, 390]) {
  test(`the ${width}px Editor switches its palette in one frame and restores it before hydration`, { tag: '@rollback' }, async ({ page, networkGuard }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await open(page);
    await openEditorSection(page, 'Build');
    await addCanvasStep(page, 'swap');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const toggle = page.getByRole('switch', { name: 'Theme', exact: true });
    await expect(toggle).not.toBeChecked();

    for (const theme of ['dark', 'light', 'dark'] as const) {
      const frames = await toggle.evaluate(control => new Promise<{ theme: string | undefined; mixed: boolean }[]>(resolve => {
        const samples: { theme: string | undefined; mixed: boolean }[] = [];
        control.addEventListener('click', () => {
          function sample() {
            const root = document.documentElement;
            const panelColor = root.dataset.theme === 'dark' ? 'rgb(21, 24, 31)' : 'rgb(255, 255, 255)';
            const panels = document.querySelectorAll('.top-bar, .header-settings-menu, .composer-card');
            samples.push({ theme: root.dataset.theme, mixed: panels.length !== 3 || [...panels].some(panel => getComputedStyle(panel).backgroundColor !== panelColor) });
            if (samples.length < 6) requestAnimationFrame(sample);
            else resolve(samples);
          }
          requestAnimationFrame(sample);
        }, { once: true });
        (control as HTMLButtonElement).click();
      }));
      await testInfo.attach(`theme-frames-${theme}`, { body: JSON.stringify(frames), contentType: 'application/json' });
      expect(frames.every(frame => frame.theme === theme && !frame.mixed)).toBe(true);
      await expect(toggle).toHaveAttribute('aria-checked', String(theme === 'dark'));
      await noOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`theme-${theme}-${width}.png`) });
    }

    // The stylesheet and inline bootstrap still load. With the client bundle blocked,
    // only the document's first theme can affect the page.
    await page.route('**/_next/static/**', route => route.request().resourceType() === 'script' ? route.abort() : route.continue());
    await page.reload();
    await expect(page.locator('.app-shell')).toHaveAttribute('inert', '');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('.top-bar')).toHaveCSS('background-color', 'rgb(21, 24, 31)');
    await page.screenshot({ path: testInfo.outputPath(`before-hydration-${width}.png`) });
    networkGuard.assertClean();
  });
}

test('a fresh visit opens on Build 0 without a wallet, with the reference composition and no network selector', { tag: '@rollback' }, async ({ page, networkGuard }) => {
  await page.setViewportSize({ width: 1240, height: 871 });
  await open(page);
  await expectChatSection(page);
  // P0 approved UX (board 03b): no stage tabs in the top bar; the drawer offers New workflow (Chat), Editor and Dashboard, unnumbered.
  await expect(page.getByRole('navigation', { name: 'Workflow stages' })).toHaveCount(0);
  await openNavigation(page);
  await expect(primaryItems(page)).toHaveText(['New workflow', 'Editor', 'Dashboard']);
  await expect(navigationDrawer(page).locator('.stage-number, [data-build-stage]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('What do you want to do?');
  // Board 03: no subtitle (the placeholder and chips show how to start).
  await expect(entry(page)).not.toContainText('Describe your goal in one sentence.');
  await expect(request(page)).toHaveAttribute('placeholder', 'e.g. swap 10 USDC for ETH on Base');
  await expect(request(page)).toHaveAccessibleName('Describe what you want to do');
  await expect(request(page)).toHaveValue('');
  // The placeholder is not a request: nothing can be created until the owner types one.
  await expect(create(page)).toBeDisabled();
  await expect(entry(page).getByRole('button')).toHaveCount(6);
  await expect(entry(page).getByRole('group', { name: 'Example requests' }).getByRole('button')).toHaveText(['Swap tokens', 'Earn yield', 'Provide liquidity', 'Use as collateral', 'Multi-step workflow']);
  // Board 03: no "Build manually" button and the trust block is gone. BUILD UX POLISH 004 (UX-03, intentional change): the Editor is also one
  // small link under the suggestions ("Prefer the editor? Build it manually", only the action is the link; ux-polish-004.spec.ts follows it),
  // so the entry still has exactly the six buttons counted above.
  await expect(entry(page).getByRole('button', { name: 'Prefer the editor? Build manually', exact: true })).toHaveCount(0);
  await expect(entry(page).getByRole('link', { name: 'Build it manually', exact: true })).toBeVisible();
  await expect(entry(page)).not.toContainText('Nothing executes without your review and authorization.');
  await expect(entry(page).locator('img[src="/brand/flofi-droplet-wave.svg"]')).toBeVisible();
  await expect(page.locator('.wallet-connection')).toHaveText('Wallet not connected');
  // BUILD-FLOFI-MAINNET-PRODUCT-001: the old reference's Network / Mainnet-Testnet selector is not reintroduced.
  await expect(page.locator('.top-bar select, .top-bar [role="combobox"]')).toHaveCount(0);
  await expect(page.locator('.top-bar')).not.toContainText(/Network|Testnet|Devnet|Sepolia/);
  // Build 0 has no Canvas, chat panel or summary bar.
  await expect(page.locator('.canvas, .copilot, .summary-bar')).toHaveCount(0);
  await noOverflow(page);
  await page.screenshot({ path: '.tmp/build0-desktop-light.png' });
  networkGuard.assertClean();
});

test('suggestion chips only fill editable text; nothing is authored until the owner submits', { tag: '@rollback' }, async ({ page, networkGuard }) => {
  await open(page);
  // Board 03: a chip fills an editable sentence template and selects its first bracketed part, so typing replaces it.
  const selection = () => request(page).evaluate(field => { const input = field as HTMLTextAreaElement; return input.value.slice(input.selectionStart, input.selectionEnd); });
  await entry(page).getByRole('button', { name: 'Swap tokens', exact: true }).click();
  await expect(request(page)).toHaveValue('Swap [amount] [token] for [token] on [network]');
  await expect(request(page)).toBeFocused();
  await expect.poll(selection).toBe('[amount]');
  await expect(create(page)).toBeEnabled();
  await entry(page).getByRole('button', { name: 'Earn yield', exact: true }).click();
  await expect(request(page)).toHaveValue('Supply [amount] [token] to Aave on [network]');
  await request(page).fill('Supply 250 USDC to Aave on Base');
  await expect(request(page)).toHaveValue('Supply 250 USDC to Aave on Base');
  // Still Build 0, and the canonical workflow is untouched (Build 1 shows the empty Canvas).
  await expectChatSection(page);
  await openEditorSection(page, 'Build');
  await expect(page.locator('.build-flow-surface .canvas-empty')).toContainText('Start your workflow');
  expect(JSON.parse(await readWorkflowIr(page)).revision).toBe(0);
  // The typed request survives a visit to Build 1.
  await openChat(page);
  await expect(request(page)).toHaveValue('Supply 250 USDC to Aave on Base');
  networkGuard.assertClean();
});

test('CI 2026-11-13 ("Supply Supply 250 USDC … [token] …"): a chip selects its first bracketed part with the text, never a frame later', { tag: '@rollback' }, async ({ page, networkGuard }) => {
  // A loaded runner: every animation frame arrives 400 ms late. A selection applied in a frame could land between a select-all and the typed
  // text (Playwright's fill, or a fast person), so only "[amount]" would be replaced; it must already be in place when the click returns.
  await page.addInitScript(() => {
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => frame(time => { setTimeout(() => callback(time), 400); });
  });
  await open(page);
  const selection = () => request(page).evaluate(field => { const input = field as HTMLTextAreaElement; return input.value.slice(input.selectionStart, input.selectionEnd); });
  for (const [chip, template] of [['Earn yield', 'Supply [amount] [token] to Aave on [network]'], ['Earn yield', 'Supply [amount] [token] to Aave on [network]'],
    ['Swap tokens', 'Swap [amount] [token] for [token] on [network]']] as const) {
    // The caret is moved away first, so a repeated click must select again by itself.
    await request(page).evaluate(field => { const input = field as HTMLTextAreaElement; input.setSelectionRange(input.value.length, input.value.length); });
    await entry(page).getByRole('button', { name: chip, exact: true }).click();
    await expect(request(page)).toHaveValue(template);
    // Read once, without waiting for any frame (the same chip clicked again selects again).
    expect(await selection(), chip).toBe('[amount]');
  }
  await request(page).fill('Supply 250 USDC to Aave on Base');
  // Let any late frame fire (frames run in order), then the typed text is still exactly what was typed.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve(null))));
  await expect(request(page)).toHaveValue('Supply 250 USDC to Aave on Base');
  networkGuard.assertClean();
});

test('the request field grows with its text, has no resize handle, scrolls inside at its limit and still submits', { tag: '@rollback' }, async ({ page, networkGuard }) => {
  for (const width of [1240, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await open(page);
    const field = request(page), form = page.locator('form[aria-busy]');
    const size = () => field.evaluate(node => ({ height: node.getBoundingClientRect().height, scroll: node.scrollHeight, client: node.clientHeight,
      resize: getComputedStyle(node).resize, max: parseFloat(getComputedStyle(node).maxHeight) }));
    const button = () => create(page).boundingBox();
    const empty = await size(), buttonBefore = await button();
    expect(empty.resize).toBe('none');
    // A short request keeps the one-line composer.
    await field.fill('Swap 1 USDC');
    expect((await size()).height).toBe(empty.height);
    // A longer one grows the field line by line, with nothing hidden.
    await field.fill('Swap 1 USDC to WETH on Base slippage 50 bps\nthen supply it to Aave\nand keep the rest');
    const grown = await size();
    expect(grown.height).toBeGreaterThan(empty.height); expect(grown.scroll).toBeLessThanOrEqual(grown.client + 1);
    // The button keeps its size while the field grows.
    expect((await button())!.height).toBeCloseTo(buttonBefore!.height, 0);
    // Past the limit it stops growing and scrolls inside, without breaking the layout.
    await field.fill(Array.from({ length: 14 }, (_, line) => `line ${line + 1} of a long request`).join('\n'));
    const capped = await size();
    expect(capped.height).toBeCloseTo(capped.max, 0); expect(capped.scroll).toBeGreaterThan(capped.client);
    await noOverflow(page);
    await form.screenshot({ path: test.info().outputPath(`build0-request-capped-${width}.png`) });
    // Cleared, it returns to one line.
    await field.fill('');
    expect((await size()).height).toBe(empty.height);
  }
  // Submit is unchanged: Enter sends the request (the conversation answers and Build 1 opens).
  await page.setViewportSize({ width: 1240, height: 871 });
  await request(page).fill('Swap 1 USDC to WETH on Base slippage 50 bps');
  await request(page).press('Enter');
  await expectEditorSection(page, 'Build');
  await expect(chat(page)).toContainText('Swap added to your workflow: 1 USDC');
  networkGuard.assertClean();
});

/** The text currently selected in the request field (what typing replaces). */
const selected = (page: Page) => request(page).evaluate(field => { const input = field as HTMLTextAreaElement; return input.value.slice(input.selectionStart, input.selectionEnd); });

test('PR #254 follow-up: a template is filled part by part in the same field (Enter, Tab, Shift+Tab, a choice, a click), and never submits by itself', { tag: '@rollback' }, async ({ page, networkGuard }) => {
  await open(page);
  await entry(page).getByRole('button', { name: 'Swap tokens', exact: true }).click();
  await expect.poll(() => selected(page)).toBe('[amount]');
  // Typing replaces the part (a decimal amount); nothing advances per keystroke.
  await page.keyboard.type('10.5');
  await expect(request(page)).toHaveValue('Swap 10.5 [token] for [token] on [network]');
  // Enter confirms the part and selects the next one still to fill; an incomplete template is never submitted.
  await page.keyboard.press('Enter');
  await expect.poll(() => selected(page)).toBe('[token]');
  await expectChatSection(page);
  await page.keyboard.type('USDC');
  // Tab moves to the next part too; the choices are the existing supported tokens of the swap's networks (none for an amount).
  await page.keyboard.press('Tab');
  await expect.poll(() => selected(page)).toBe('[token]');
  const choices = entry(page).getByRole('group', { name: 'Token suggestions', exact: true });
  await expect(choices).toBeVisible();
  await choices.getByRole('button', { name: 'ETH', exact: true }).click();
  // A choice fills the part and moves on (the request keeps focus): the network is next, with its own choices (mainnets only).
  await expect(request(page)).toHaveValue('Swap 10.5 USDC for ETH on [network]');
  await expect(request(page)).toBeFocused();
  await expect.poll(() => selected(page)).toBe('[network]');
  const networks = entry(page).getByRole('group', { name: 'Network suggestions', exact: true });
  const offered = await networks.getByRole('button').allTextContents();
  expect(offered).toContain('Base'); expect(offered.filter(name => /Sepolia|Devnet|Testnet/i.test(name))).toEqual([]);
  await networks.getByRole('button', { name: 'Base', exact: true }).click();
  // The completed sentence is ready; filling the last part submitted nothing and authored nothing.
  await expect(request(page)).toHaveValue('Swap 10.5 USDC for ETH on Base');
  await expectChatSection(page);
  // Shift+Tab revisits an earlier part (selected, so typing replaces it); ordinary editing keeps working.
  await page.keyboard.press('Shift+Tab');
  await expect.poll(() => selected(page)).toBe('ETH');
  await page.keyboard.type('WETH');
  await expect(request(page)).toHaveValue('Swap 10.5 USDC for WETH on Base');
  // A click inside a part still to fill selects all of it (no manual selection or deletion).
  await request(page).fill('Swap 2 [token] for USDC on Base, then wait');
  const box = (await request(page).boundingBox())!;
  const offset = await request(page).evaluate(field => {
    // The horizontal position of the middle of "[token]", measured with the field's own font.
    const input = field as HTMLTextAreaElement, style = getComputedStyle(input), canvas = document.createElement('canvas').getContext('2d')!;
    canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return parseFloat(style.paddingLeft) + canvas.measureText('Swap 2 [to').width;
  });
  await page.mouse.click(box.x + offset, box.y + 22);
  await expect.poll(() => selected(page)).toBe('[token]');
  await page.keyboard.type('USDT');
  // The person's own additions are kept.
  await expect(request(page)).toHaveValue('Swap 2 USDT for USDC on Base, then wait');
  // Free text written over a template (no part left) is submitted on Enter, exactly as typed, as before.
  await entry(page).getByRole('button', { name: 'Swap tokens', exact: true }).click();
  await request(page).fill('Swap 1 USDC to WETH on Base slippage 50 bps');
  await request(page).press('Enter');
  await expectEditorSection(page, 'Build');
  await expect(chat(page)).toContainText('Swap added to your workflow: 1 USDC');
  networkGuard.assertClean();
});

test('PR #254 follow-up: Portuguese templates fill part by part too', { tag: '@rollback' }, async ({ page, networkGuard }) => {
  await chooseLanguage(page.context(), 'PT');
  await open(page);
  await entry(page).getByRole('button', { name: 'Trocar moedas', exact: true }).click();
  await expect(request(page)).toHaveValue('Trocar [valor] [token] por [token] na [rede]');
  await expect.poll(() => selected(page)).toBe('[valor]');
  await page.keyboard.type('10'); await page.keyboard.press('Enter');
  await page.keyboard.type('USDC'); await page.keyboard.press('Enter');
  await entry(page).getByRole('group', { name: 'Sugestões de token', exact: true }).getByRole('button', { name: 'ETH', exact: true }).click();
  await entry(page).getByRole('group', { name: 'Sugestões de rede', exact: true }).getByRole('button', { name: 'Base', exact: true }).click();
  await expect(request(page)).toHaveValue('Trocar 10 USDC por ETH na Base');
  await expectChatSection(page);
  await chooseLanguage(page.context(), 'EN');
  networkGuard.assertClean();
});

test('PR #254 follow-up: the Create workflow button is vertically centred in the request field and the editor link sits further below the chips', { tag: '@rollback' }, async ({ page, networkGuard }) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await open(page);
    const composer = page.locator('form[aria-busy]');
    const centres = async () => {
      const form = (await composer.boundingBox())!, button = (await create(page).boundingBox())!;
      return { form: form.y + form.height / 2, button: button.y + button.height / 2, buttonBottom: button.y + button.height, formBottom: form.y + form.height };
    };
    for (const text of ['', 'Swap 1 USDC', 'Swap [amount] [token] for [token] on [network]', 'Swap 1 USDC to WETH on Base\nthen supply it to Aave\nand keep the rest']) {
      await request(page).fill(text);
      const at = await centres();
      // Desktop: centred on the field's middle (within a pixel). Mobile keeps its own arrangement (the button on its own row, inside the field).
      if (width === 1440) expect(Math.abs(at.button - at.form), JSON.stringify(text)).toBeLessThanOrEqual(1);
      else expect(at.buttonBottom).toBeLessThanOrEqual(at.formBottom);
    }
    await request(page).fill('');
    // The "Build it manually" line: at least 28px under the chips (it was 16px), same typography.
    const chips = (await entry(page).getByRole('group', { name: 'Example requests', exact: true }).boundingBox())!;
    const manual = page.locator('[data-build-entry] p').filter({ hasText: 'Prefer the editor?' });
    const line = (await manual.boundingBox())!;
    expect(line.y - (chips.y + chips.height)).toBeGreaterThanOrEqual(28);
    expect(await manual.evaluate(node => getComputedStyle(node).fontSize)).toBe('14px');
    await noOverflow(page);
  }
  networkGuard.assertClean();
});

test('every Build 0 control is reachable with the keyboard and shows its focus', { tag: '@rollback' }, async ({ page, networkGuard }) => {
  await open(page);
  await expect(entry(page)).toBeVisible();
  await request(page).click();
  // The composer carries the field's focus ring.
  expect(await page.locator('form[aria-busy]').evaluate(form => getComputedStyle(form).boxShadow)).toMatch(/0px 0px 0px 4px/);
  await page.keyboard.type('Swap 1 USDC to WETH on Base slippage 50 bps');
  // Board 03: the create button, then the five chips (the former "Build manually" link is gone; the drawer is in the top bar, before the field).
  const order = [create(page), ...['Swap tokens', 'Earn yield', 'Provide liquidity', 'Use as collateral', 'Multi-step workflow'].map(name => entry(page).getByRole('button', { name, exact: true }))];
  for (const control of order) {
    await page.keyboard.press('Tab');
    await expect(control).toBeFocused();
    expect(await control.evaluate(element => getComputedStyle(element).outlineStyle)).toBe('solid');
  }
  // Shift+Enter adds a line; Enter submits.
  await request(page).focus(); await page.keyboard.press('End');
  await page.keyboard.press('Shift+Enter');
  await expect(request(page)).toHaveValue('Swap 1 USDC to WETH on Base slippage 50 bps\n');
  await expect(entry(page)).toBeVisible();
  networkGuard.assertClean();
});

test('Create strategy runs the existing interpreter and opens Build 1 with the workflow and the same conversation, without a wallet', { tag: '@rollback' }, async ({ page, networkGuard }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await open(page);
  await request(page).fill('Swap 1 USDC to WETH on Base slippage 50 bps');
  await request(page).press('Enter');
  await expectEditorSection(page, 'Build');
  await expect(page.locator('.build-flow-surface .composer-card')).toHaveCount(1);
  const workflow = JSON.parse(await readWorkflowIr(page)) as { revision: number; nodes: { actionType: string; chainId: string }[] };
  expect(workflow.revision).toBe(1);
  expect(workflow.nodes.filter(node => node.actionType === 'asset.swap.exact-input').map(node => node.chainId)).toEqual(['eip155:8453']);
  // The request and FloFi's answer are the chat's first exchange: the conversation continues in Build 1.
  await expect(chat(page).locator('.message.you > p')).toHaveText(['Swap 1 USDC to WETH on Base slippage 50 bps']);
  await expect(chat(page)).toContainText('Swap added to your workflow: 1 USDC');
  await expect(page.locator('.wallet-connection')).toHaveText('Wallet not connected');
  // BUILD-P0-MAINNET-EXECUTION-RELIABILITY (Incident F): the drawer's New workflow starts a genuinely new workflow — a new identity, an empty
  // Canvas and a fresh conversation — instead of reopening Chat on the previous Canvas ("A new request is added to it").
  const before = JSON.parse(await readWorkflowIr(page)) as { workflowId: string };
  await openChat(page);
  await expect(request(page)).toHaveValue('');
  await expect(entry(page)).not.toContainText('Your workflow already has');
  await expect(entry(page).getByRole('button', { name: 'Add to workflow', exact: true })).toHaveCount(0);
  const fresh = JSON.parse(await readWorkflowIr(page)) as { workflowId: string; revision: number; nodes: unknown[] };
  expect(fresh.workflowId).not.toBe(before.workflowId); expect(fresh.revision).toBe(0);
  await openEditorSection(page, 'Build');
  await expect(page.locator('.build-flow-surface .composer-card')).toHaveCount(0);
  await expect(chat(page).locator('.message.you')).toHaveCount(0);
  // A second click on an already clean workspace changes nothing (no new identity per click).
  await openChat(page);
  expect((JSON.parse(await readWorkflowIr(page)) as { workflowId: string }).workflowId).toBe(fresh.workflowId);
  expect(errors).toEqual([]); networkGuard.assertClean();
});

test('an unsupported request keeps its text and says why; Build manually opens Build 1', { tag: '@rollback' }, async ({ page, networkGuard }) => {
  await open(page);
  const text = 'I want to put 2,000 USDC to work on Solana with low risk.';
  await request(page).fill(text);
  await create(page).click();
  const alert = entry(page).getByRole('alert');
  await expect(alert).toContainText('This request could not be understood. Check the action, amount, asset and chain, then try again.');
  await expect(alert).toContainText('Your text was kept.');
  await expect(request(page)).toHaveValue(text);
  await expectChatSection(page);
  expect(JSON.parse(await readWorkflowIr(page)).revision).toBe(0);
  await alert.getByRole('button', { name: 'Build manually', exact: true }).click();
  await expectEditorSection(page, 'Build');
  await expect(page.locator('.build-flow-surface .canvas-empty')).toContainText('Start your workflow');
  await expect(page.locator('#mock-prompt')).toBeVisible();
  networkGuard.assertClean();
});

test('Build manually opens Build 1 directly, and the stages keep working from there', { tag: '@rollback' }, async ({ page, networkGuard }) => {
  await open(page);
  await continueToBuilder(page);
  await expect(page.locator('.build-flow-surface .canvas-empty')).toContainText('Start your workflow');
  // BUILD-FLOFI-CHAT-EDITOR-UX-001 / P0 approved UX (board 03b): no Simulate, Execute or numbered Build navigation item; the Editor's stepper in
  // the top bar opens its simulation and execution sections.
  await openNavigation(page);
  await expect(navigationDrawer(page).getByRole('link', { name: /^(Build|Simulate|Execute)$/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(editorSteps(page)).toBeVisible();
  // BUILD-FLOFI-UX-EDITOR-FINOPS-001 (Caio, section 03, intentional change): with nothing on the Canvas the future stages are closed and say why;
  // an action opens Simulate, and Execute waits for a simulation.
  await expect(editorSectionAction(page, 'Simulate')).toHaveAccessibleName(/^Simulate ?: Add an action to your workflow first$/);
  await expect(editorSectionAction(page, 'Execute')).toHaveAccessibleName(/^Execute ?: Simulate the workflow first$/);
  await sendChatCommand(page, 'Swap 2 USDC to WETH on Base Sepolia slippage 50 bps');
  await openEditorSection(page, 'Simulate');
  await expectEditorSection(page, 'Simulate');
  await expect(editorSectionAction(page, 'Execute')).toHaveAttribute('aria-disabled', 'true');
  // A stage visit never sends the owner back to the entry.
  await openEditorSection(page, 'Build');
  await expect(page.locator('.build-flow-surface')).toBeVisible();
  networkGuard.assertClean();
});

test('Portuguese, dark theme and phone widths keep the composition', { tag: '@rollback' }, async ({ page, networkGuard }) => {
  // P0 hotfix (locale contract): the language cookie is authoritative (storage alone no longer overrides the suite's English cookie).
  await chooseLanguage(page.context(), 'PT');
  await page.addInitScript(() => { localStorage.setItem('flofi.theme', 'dark'); });
  await page.setViewportSize({ width: 1240, height: 871 });
  await open(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('O que você quer fazer?');
  // P0 approved UX (board 03b): the drawer's items are translated (New workflow = "Novo fluxo", Dashboard = "Painel").
  await openNavigation(page);
  await expect(primaryItems(page)).toHaveText(['Novo fluxo', 'Editor', 'Painel']);
  await page.keyboard.press('Escape');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(create(page)).toHaveText('Criar fluxo');
  await expect(entry(page).getByRole('group', { name: 'Exemplos de pedidos' }).getByRole('button')).toHaveText(['Trocar moedas', 'Render juros', 'Prover liquidez', 'Usar como garantia', 'Fluxo com vários passos']);
  await page.screenshot({ path: '.tmp/build0-desktop-dark-pt.png' });
  await chooseLanguage(page.context(), 'EN');
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('What do you want to do?');
  await page.screenshot({ path: '.tmp/build0-desktop-dark.png' });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(create(page)).toBeVisible();
    await noOverflow(page);
  }
  await page.setViewportSize({ width: 390, height: 900 });
  await page.screenshot({ path: '.tmp/build0-mobile-dark.png', fullPage: true });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await page.screenshot({ path: '.tmp/build0-mobile-light.png', fullPage: true });
  // P0 approved UX (board 03b): on phones too, the drawer offers New workflow, Editor and Dashboard, without stage numbers.
  await expect(navigationTrigger(page)).toBeVisible();
  await openNavigation(page);
  await expect(primaryItems(page)).toHaveText(['New workflow', 'Editor', 'Dashboard']);
  for (const item of ['Chat', 'Editor'] as const) await expect(navigationLink(page, item)).toBeVisible();
  await expect(navigationDrawer(page).locator('.stage-number, [data-build-stage]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  networkGuard.assertClean();
});
