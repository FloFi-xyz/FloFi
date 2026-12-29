// SPDX-License-Identifier: AGPL-3.0-only
import type { Request } from '@playwright/test';
import { createTestWallet } from '../../../packages/reference-reconciler/test/test-wallet';
import { decideTurn, freshState } from '../src/channels/core/conversation';
import { test, expect, expectAutomationSession, readWorkflowIr } from './fixtures';
import { installJourneyWallet, switchAccount, walletRequests } from './journey-fixtures';
import { addStep, openV2Canvas } from './app-origin';
import { chooseTheme, portfolioPositions } from './build-entry-navigation';
import { assertAutomationHarness, query } from './automation-fixtures';

test.beforeAll(() => {
  assertAutomationHarness();
  if (process.env.FLOFI_E2E_NETWORK_SCOPE !== 'PUBLIC_MAINNET' || process.env.GRYLOO_BASE_MAINNET_E2E !== 'MOCKED_LOOPBACK_ONLY')
    throw Error('V2 requires the public network scope and loopback Base fixtures');
});

test('V2 sidebar, portfolio, history, Telegram, privacy and saved preferences', async ({ page }) => {
  await page.goto('/app');
  const app = page.locator('[data-appv2]');
  await expect(app.locator('textarea')).toBeVisible();
  await app.getByRole('link', { name: 'Portfolio' }).click();
  await expect(page).toHaveURL(/\/app\/dashboard$/);
  await expect(app.getByRole('heading', { name: 'Portfolio', exact: true })).toBeVisible();
  const menu = app.getByRole('button', { name: 'Open wallet menu' });
  await menu.click();
  await page.getByRole('menuitem', { name: 'Privacy & memory' }).click();
  const panel = page.getByRole('tabpanel');
  await expect(panel).toContainText('Conversation history');
  await expect(panel).toContainText('Keep my conversations');
  await page.getByRole('tab', { name: 'Notifications' }).click();
  await expect(panel.getByRole('button', { name: 'Connect Telegram' })).toBeDisabled();
  const history = page.getByRole('tab', { name: 'Execution history' });
  await history.click();
  await expect(history).toHaveAttribute('aria-selected', 'true');
  await expect(panel).toContainText('Connect a wallet to see its execution history.');
  await page.keyboard.press('Escape');
  await menu.click();
  await page.getByRole('menuitemradio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('menuitemradio', { name: 'PT' }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.setViewportSize({ width: 390, height: 844 });
  await app.getByRole('button', { name: /Abrir barra lateral/ }).click();
  await app.getByRole('link', { name: 'Automações' }).click();
  await expect(page).toHaveURL(/\/app\/automations$/);
  const automations = app.getByRole('region', { name: 'Automações', exact: true });
  await expect(automations).toBeVisible();
  // V2 clips at its root, so the document never grows: the page fits when the region is inside the viewport and neither it nor
  // any box around it holds more width than it shows.
  expect(await automations.evaluate(region => {
    const box = region.getBoundingClientRect();
    if (box.left < 0 || box.right > innerWidth + 0.5) return 'region outside the viewport';
    for (let node: Element | null = region; node && node !== document.body; node = node.parentElement)
      if (node.scrollWidth > node.clientWidth + 1) return `${node.tagName.toLowerCase()} holds ${node.scrollWidth}px in ${node.clientWidth}px`;
    return null;
  })).toBeNull();
});

/**
 * MASTER-003 P13: moving inside the app. One document and one shell for the whole visit (the same frame, sidebar, wallet card and column on every crossing
 * between the conversation, the Canvas and the pages, on a phone too); a page appears without waiting for the server (each is fetched ahead: from then on
 * this test answers no page request); a page visited again shows what it last showed while it is read again; and a page load queues few Server Actions:
 * Next.js runs a client's actions one at a time, so each one added there delays the wallet and the page the person goes to next. A read belongs in
 * `/api/app/reads` or its own GET route instead.
 */
test('moving between the conversation, the Canvas and the pages keeps one shell, waits for no round trip and queues few Server Actions', async ({ page }) => {
  test.setTimeout(60_000);
  const parts = ['[data-appv2]', '[data-appv2] > aside', '[data-appv2] [data-tour="wallets"] > *', '#appv2-main'];
  const actions: string[] = [], reads: string[] = [], documents: string[] = [], fetched = new Set<string>(), fetching = { open: 0, last: 0 }, opening = { open: 0, last: 0 };
  const isOpening = (request: Request) => Boolean(request.headers()['next-action']) || new URL(request.url()).pathname === '/api/app/reads';
  page.on('request', request => {
    const url = new URL(request.url());
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(url.pathname);
    if (request.headers()['next-action']) actions.push(request.headers()['next-action']!);
    if (url.pathname === '/api/app/reads') reads.push(url.searchParams.get('read')!);
    if (request.headers().rsc) { fetching.open++; fetching.last = Date.now(); }
    if (isOpening(request)) { opening.open++; opening.last = Date.now(); }
  });
  const answered = (request: Request) => {
    if (request.headers().rsc) { fetching.open--; fetching.last = Date.now(); }
    if (isOpening(request)) { opening.open--; opening.last = Date.now(); }
  };
  page.on('requestfailed', answered);
  page.on('requestfinished', answered);
  // Fetched ahead: the server answered it. Next.js stops reading once it has what it needs, which one build of the browser reports as finished and another as aborted.
  page.on('response', response => { if (response.request().headers().rsc && response.ok()) fetched.add(new URL(response.url()).pathname); });
  await page.goto('/app');
  const app = page.locator('[data-appv2]'), nav = app.getByRole('navigation', { name: 'Main' });
  const heading = (name: string) => app.getByRole('heading', { name, exact: true, level: 1 });
  await app.locator('main#workspace[data-ready]').waitFor();
  // Until every read and action of the page itself has ended. Not until the network is idle: the market figures come from another service, which never answers here.
  await expect.poll(() => reads.length > 0 && opening.open === 0 && Date.now() - opening.last > 1_000).toBe(true);
  // The opening reads went out together over GET; what stays an action needs an argument, a token or the page's own path.
  expect(new Set(reads)).toEqual(new Set(['capabilities', 'conversations', 'copilot', 'editor-execution', 'learning', 'solana-session', 'wallet-session', ...reads.filter(name => name === 'flofi-wallet' || name === 'account')]));
  expect(actions.length, 'Server Actions queued by one page load').toBeLessThanOrEqual(4);

  // A page is fetched ahead in two requests (its route, then its content): every one of them has ended before the server stops answering.
  await expect.poll(() => ['/app/workflows', '/app/automations', '/app/agents', '/app/dashboard', '/app/credentials'].filter(path => !fetched.has(path))).toEqual([]);
  await expect.poll(() => fetching.open === 0 && Date.now() - fetching.last > 500).toBe(true);
  await page.route(url => url.pathname.startsWith('/app'), route => route.request().headers().rsc ? undefined : route.fallback());
  await page.evaluate(parts => { (window as unknown as { shell: (Element | null)[] }).shell = parts.map(part => document.querySelector(part)); }, parts);
  const sameShell = async (where: string) => expect(await page.evaluate(parts => (window as unknown as { shell?: (Element | null)[] }).shell?.map((node, index) =>
    node !== null && node === document.querySelector(parts[index]!)) ?? 'another document', parts), where).toEqual(parts.map(() => true));
  const historyReads = () => reads.filter(name => name === 'conversations').length, opened = historyReads();
  // The frame stays; the column inside it is each screen's own: a page opened from a scrolled start is at its top (and so is the start, from a scrolled page).
  const scrolled = (to?: number) => page.evaluate(to => {
    let column = document.querySelector('#appv2-main #workspace')?.parentElement ?? null;
    while (column && (column.scrollHeight <= column.clientHeight + 1 || getComputedStyle(column).overflowY !== 'auto')) column = column.parentElement;
    if (column && to !== undefined) column.scrollTop = to;
    return column?.scrollTop ?? 0;
  }, to);
  await page.setViewportSize({ width: 390, height: 500 });
  await expect.poll(() => scrolled(200)).toBeGreaterThan(0);
  await app.getByRole('button', { name: 'Open sidebar' }).click();
  await nav.getByRole('link', { name: 'Credentials' }).click();
  await expect(heading('Credentials')).toBeVisible(); expect(await scrolled()).toBe(0); await sameShell('the start to a page');
  await expect.poll(() => scrolled(200)).toBeGreaterThan(0);
  await page.goBack();
  await expect(app.locator('main#workspace[data-ready]')).toBeVisible(); expect(await scrolled()).toBe(0); await sameShell('back to the start');
  await page.setViewportSize({ width: 1440, height: 900 });
  await app.getByRole('button', { name: 'Build on the canvas' }).click();
  await expect(app.locator('[data-canvas="open"]')).toBeVisible(); await sameShell('conversation to Canvas');
  await nav.getByRole('link', { name: 'Saved plans' }).click();
  await expect(heading('Saved plans')).toBeVisible(); await expect(page).toHaveURL(/\/app\/workflows$/); await sameShell('Canvas to a page');
  await page.goBack();
  // The Canvas the person left open is open again, as they left it.
  await expect(app.locator('[data-canvas="open"]')).toBeVisible(); await sameShell('back to the Canvas');
  await app.locator('aside').getByRole('link', { name: 'FloFi — go to the conversation' }).click();
  await expect(app.locator('main#workspace[data-ready]')).toBeVisible(); await sameShell('Canvas to conversation');
  await nav.getByRole('link', { name: 'Agents' }).click();
  await expect(heading('Agents')).toBeVisible();
  const answer = app.getByText('Agent connections are not enabled on this deployment.');
  await expect(answer).toBeVisible();
  await nav.getByRole('link', { name: 'Credentials' }).click();
  await expect(heading('Credentials')).toBeVisible(); await sameShell('page to page');
  // Visited again while its reads get no answer: what it last showed, never its loading state.
  await page.route('**/api/app/reads?read=*', () => undefined);
  await nav.getByRole('link', { name: 'Agents' }).click();
  await expect(answer).toBeVisible(); await expect(app.getByText('Checking your assistant connection…')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await app.getByRole('button', { name: 'Open sidebar' }).click();
  await expect(app).toHaveAttribute('data-drawer', 'true');
  await nav.getByRole('link', { name: 'Portfolio' }).click();
  await expect(heading('Portfolio')).toBeVisible(); await expect(app).not.toHaveAttribute('data-drawer', 'true'); await sameShell('a page from the phone drawer');
  expect(documents).toEqual(['/app']);
  expect(historyReads(), 'Recents read again only when its list is old').toBe(opened);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

/**
 * BUILD-FLOFI-ONBOARDING-RESPONSIVE-001 (P02): representative V2 screens on the reference phone, tablet and desktop widths — no page wider than
 * its window; on the Canvas at phone width the Create · Simulate · Execute names stay and "Add step" opens inside the screen; a phone held sideways
 * keeps room for the Canvas; /app declares the resize-on-keyboard viewport (headless Chromium has no on-screen keyboard: the contract only).
 */
test('V2 fits phone, tablet and desktop widths: pages, Canvas menu and stages, landscape Canvas and the keyboard viewport contract', async ({ page }) => {
  // Twenty page loads at five widths, then the Canvas at three sizes: more than the default per-test budget.
  test.setTimeout(180_000);
  const app = page.locator('[data-appv2]');
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && (document.querySelector('[data-appv2]')?.scrollWidth ?? 0) <= innerWidth);
  await page.goto('/app');
  expect(await page.locator('meta[name="viewport"]').getAttribute('content')).toContain('interactive-widget=resizes-content');
  for (const [width, height] of [[320, 640], [390, 844], [768, 1024], [1280, 800], [1920, 1080]] as const) {
    await page.setViewportSize({ width, height });
    for (const path of ['/app', '/app/dashboard', '/app/automations', '/app/workflows']) {
      await page.goto(path);
      await expect(app).toBeVisible();
      expect(await fits(), `${path} at ${width}px`).toBe(true);
    }
  }
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 740 });
    await openV2Canvas(page);
    // Every stage keeps its name (V2 draws no stage numbers in their place).
    const names = await app.locator('.editor-stepper .editor-stepper-label').evaluateAll(labels => labels.map(label => label.getBoundingClientRect().width));
    expect(names).toHaveLength(3);
    for (const name of names) expect(name).toBeGreaterThan(20);
    await app.getByRole('button', { name: 'Add step', exact: true }).click();
    const menu = app.getByRole('menu', { name: 'Add step' });
    await expect(menu.getByRole('menuitem', { name: 'Swap' })).toBeVisible();
    const box = (await menu.locator('..').boundingBox())!;
    expect(box.x, `Add step menu at ${width}px`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    // Its last row is reached by its own scroll, never cut by the Canvas's edge.
    expect(await menu.locator('..').evaluate(element => {
      element.scrollTop = element.scrollHeight;
      const items = element.querySelectorAll('[role="menuitem"]'), last = items[items.length - 1]!, row = last.getBoundingClientRect();
      return last.contains(document.elementFromPoint(row.left + 12, row.top + row.height / 2));
    }), `last Add step row at ${width}px`).toBe(true);
    expect(await fits()).toBe(true);
    await page.keyboard.press('Escape');
  }
  await page.setViewportSize({ width: 667, height: 375 });
  await openV2Canvas(page);
  const graph = (await app.locator('.react-flow').first().boundingBox())!;
  expect(graph.height, 'the Canvas keeps room on a phone held sideways').toBeGreaterThanOrEqual(100);
  expect(await fits()).toBe(true);
});

/**
 * BUILD-FLOFI-UX-POLISH-001: on a touch phone, typing in a Canvas field (here a Swap card's amount) gives the Canvas the room the on-screen keyboard
 * leaves — the top bar, the stage header and the footer step aside until the field is left, and the risk line stays; Minha conta's Account and
 * sign-in keeps its last row whole in a short window.
 */
test.describe('V2 on a touch phone', () => {
  test.use({ touchPhone: true });
  test('typing in a Canvas field with the keyboard open gives the Canvas the room above it; a hidden keyboard or leaving the field restores the frame', async ({ page }) => {
    await openV2Canvas(page);
    await addStep(page, 'Swap');
    const app = page.locator('[data-appv2]'), flow = app.locator('.react-flow').first();
    const add = app.getByRole('button', { name: 'Add step', exact: true });
    const amount = app.locator('.react-flow input').first();
    await amount.tap();
    // Focus alone changes nothing: the frame steps aside only once the on-screen keyboard takes the room (simulated: the page resizes for it).
    await page.waitForTimeout(300);
    await expect(app).not.toHaveAttribute('data-typing');
    await page.setViewportSize({ width: 390, height: 480 });
    await expect(app).toHaveAttribute('data-typing');
    await expect(add).toBeHidden();
    await expect(app.getByText(/FloFi Beta Mainnet/)).toBeVisible();
    const typed = (await flow.boundingBox())!.height;
    expect(typed).toBeGreaterThan(240);
    // The keyboard hidden with the field still focused (the system's back gesture): the frame is back.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(app).not.toHaveAttribute('data-typing');
    await expect(add).toBeVisible();
    await page.setViewportSize({ width: 390, height: 480 });
    await expect(app).toHaveAttribute('data-typing');
    await amount.blur();
    await expect(app).not.toHaveAttribute('data-typing');
    await expect(add).toBeVisible();
  });
});
/**
 * BUILD-FLOFI-PRODUCT-FIX-006 (P03): every numeric field of a card reaches the workflow as it is typed, on desktop and on a touch phone. Nothing in this
 * test presses Enter, leaves a field or uses a card's own Apply before Simulate.
 */
for (const touchPhone of [false, true]) test.describe(`P03 on ${touchPhone ? 'a touch phone' : 'desktop'}`, () => {
  test.use({ touchPhone });
  const quantity = async (page: import('@playwright/test').Page) => (JSON.parse(await readWorkflowIr(page)) as { nodes: { actionType: string; inputs: { kind: string; value: { amount?: string } }[] }[] }).nodes
    .filter(node => !node.actionType.startsWith('mock-')).map(node => node.inputs.filter(input => input.kind === 'QUANTITY').map(input => input.value.amount));
  test('a typed amount enables Simulate with no Enter; Simulate runs exactly what is on screen; a saved step follows the typing', async ({ page, networkGuard }) => {
    await installJourneyWallet(page, [createTestWallet()], { chain: '0x2105' });
    await openV2Canvas(page);
    await addStep(page, 'Swap');
    const app = page.locator('[data-appv2]'), card = page.locator('.react-flow__node-workflow').first();
    const amount = card.getByRole('textbox', { name: /^Source amount/ }), simulate = app.getByRole('button', { name: 'Simulate workflow', exact: true });
    // An empty, zero or unfinished amount keeps Simulate closed.
    for (const unfinished of ['0', '0.']) {
      await amount.fill(unfinished);
      await expect(simulate.and(page.locator(':enabled'))).toHaveCount(0);
    }
    await amount.fill('');
    await amount.pressSequentially('1.50');
    await expect(simulate).toBeEnabled();
    // The text stays exactly as typed, the field keeps the focus, and nothing asks for Enter.
    await expect(amount).toHaveValue('1.50');
    await expect(amount).toBeFocused();
    await expect(card.locator('.composer-amount-hint')).toHaveCount(0);
    expect(await quantity(page)).toEqual([]);
    // One click: the typed amount becomes the step, Simulate opens on it and the simulation of exactly that amount runs, with no second click. Its
    // requests wait here, so the running simulation is seen.
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/app', async route => { if (route.request().method() === 'POST' && route.request().postData()?.includes('1500000')) await held; await route.fallback(); });
    await simulate.click();
    await expect(app.locator('.editor-stepper [aria-current="step"]')).toContainText('Simulate');
    await expect.poll(() => quantity(page)).toEqual([['1500000']]);
    await expect(app.locator('[data-lifecycle-action="processing"]')).toHaveAccessibleName('Simulating workflow…');
    release();
    await expect(app.locator('[data-lifecycle-action="processing"]')).toHaveCount(0);
    // The saved step: typing alone changes it, and Simulate stays available. How the first simulation ended words the action (a result that expired on a
    // slow run says "Simulate again"), so the one Simulate action is asserted by either name: present, closed while empty, open once typed.
    await app.locator('.editor-stepper button').first().click();
    const simulateSaved = app.getByRole('button', { name: /^Simulate (?:workflow|again)$/ });
    await amount.fill('');
    await expect(simulateSaved).toHaveCount(1);
    await expect(simulateSaved).toBeDisabled();
    await amount.pressSequentially('2.25');
    await expect.poll(() => quantity(page)).toEqual([['2250000']]);
    await expect(amount).toBeFocused();
    await expect(amount).toHaveValue('2.25');
    await expect(simulateSaved).toBeEnabled();
    expect((await walletRequests(page)).filter(method => /send|sign/i.test(method))).toEqual([]);
    networkGuard.assertClean();
  });
  test('Simulate pressed while the page still checks the network says so, and simulates as soon as it knows', async ({ page, networkGuard }) => {
    await installJourneyWallet(page, [createTestWallet()], { chain: '0x2105' });
    // The page's first question to its server (what this deployment can do) waits here, as on a slow connection.
    let known!: () => void, release!: () => void;
    const checked = new Promise<void>(resolve => { known = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/app', async route => {
      const body = route.request().method() === 'POST' ? route.request().postData() ?? '' : '';
      if (body === '[]') await checked; else if (body.includes('1500000')) await held;
      await route.fallback();
    });
    await openV2Canvas(page);
    await addStep(page, 'Swap');
    const app = page.locator('[data-appv2]'), amount = page.locator('.react-flow__node-workflow').first().getByRole('textbox', { name: /^Source amount/ });
    const processing = app.locator('[data-lifecycle-action="processing"]');
    await amount.fill('');
    await amount.pressSequentially('1.50');
    await app.getByRole('button', { name: 'Simulate workflow', exact: true }).click();
    await expect(processing).toHaveAccessibleName('Simulating workflow…');
    // Longer than any other wait of that press: it is still this simulation's turn.
    await page.waitForTimeout(6_000);
    await expect(processing).toHaveAccessibleName('Simulating workflow…');
    const simulated = page.waitForRequest(request => request.method() === 'POST' && Boolean(request.postData()?.includes('1500000')) && new URL(request.url()).pathname === '/app');
    known();
    await simulated;
    await expect(processing).toHaveAccessibleName('Simulating workflow…');
    release();
    await expect(processing).toHaveCount(0);
    expect((await walletRequests(page)).filter(method => /send|sign/i.test(method))).toEqual([]);
    networkGuard.assertClean();
  });
  test('the cards of a plan drafted by the chat open one after another as their amounts are typed', async ({ page, networkGuard }) => {
    await installJourneyWallet(page, [createTestWallet()], { chain: '0x2105' });
    await openV2Canvas(page);
    // What this tab keeps of such a plan: two swaps on Base whose amounts the person sets.
    await page.evaluate(() => {
      const key = 'flofi:editor-workflow:v1', storage = [sessionStorage, localStorage].find(store => store.getItem(key))!;
      const swap = (from: string, to: string) => ({ action: 'swap', amount: '0', cryptoSelection: { action: 'swap', network: 'Base', from, to } });
      storage.setItem(key, JSON.stringify({ ...JSON.parse(storage.getItem(key)!), workflow: null, drafts: [swap('USDC', 'ETH'), swap('ETH', 'USDC')] }));
    });
    await page.reload();
    const app = page.locator('[data-appv2]'), cards = page.locator('.react-flow__node-workflow'), amount = (index: number) => cards.nth(index).getByRole('textbox', { name: /^Source amount/ });
    const simulate = app.getByRole('button', { name: 'Simulate workflow', exact: true });
    await app.getByRole('button', { name: 'Open canvas', exact: true }).click();
    await expect(cards).toHaveCount(2);
    await expect(amount(1)).toHaveCount(0);
    // "1", a pause that applies it, then ".5" in the instant the card is drawn again as a step: those keys are kept, so the step has 1.5, never 15.
    await amount(0).click();
    await page.evaluate(() => {
      const field = document.activeElement!, seen = new MutationObserver(() => {
        if (field.isConnected) return;
        seen.disconnect();
        for (const key of ['.', '5']) (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      });
      seen.observe(document.body, { childList: true, subtree: true });
    });
    await page.keyboard.type('1');
    await expect.poll(() => quantity(page)).toEqual([['1500000']]);
    // The typing goes on in the same card.
    await expect(amount(0)).toBeFocused();
    await page.keyboard.type('5');
    await expect.poll(() => quantity(page)).toEqual([['1550000']]);
    await expect(amount(0)).toHaveValue('1.55');
    // The next card is open now. A decimal comma, as a Portuguese keypad types it, is the decimal separator.
    await expect(simulate.and(page.locator(':enabled'))).toHaveCount(0);
    await amount(1).click();
    await page.keyboard.type('0,01');
    await expect(amount(1)).toHaveValue('0.01');
    await expect(simulate).toBeEnabled();
    await expect(page.getByText(/Press Enter/)).toHaveCount(0);
    expect((await walletRequests(page)).filter(method => /send|sign/i.test(method))).toEqual([]);
    networkGuard.assertClean();
  });
});

/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P09): the wallet whose DeFi positions are scanned is chosen in FloFi's own dropdown. The two wallets and their
 * empty scans are stubbed here; what the page asks for, and with which wallet, is its own.
 */
test('Portfolio: the wallet to scan is chosen by keyboard or pointer, asks for exactly that wallet and moves nothing, in both themes and on a phone', async ({ page, networkGuard }) => {
  const owner = createTestWallet(), evm = owner.address.toLowerCase(), solana = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
  const scanned: string[] = [];
  const gate: { held?: Promise<void>; release: () => void } = { release: () => {} };
  let directories = 0;
  await installJourneyWallet(page, [owner], { chain: '0x2105' });
  await page.route('**/api/dashboard/positions', async route => {
    const account = route.request().headers()['x-flofi-account'];
    if (account) scanned.push(account); else { directories++; await gate.held; }
    await route.fulfill({ json: { ok: true, value: account ? [] : [{ namespace: 'eip155', address: evm }, { namespace: 'solana', address: solana }] } });
  });
  await page.goto('/app/dashboard');
  const section = portfolioPositions(page), list = section.getByRole('listbox', { name: 'Wallet to scan', exact: true }), refresh = section.getByRole('button', { name: 'Refresh', exact: true });
  const chosen = section.getByRole('combobox', { name: /^Wallet to scan: / }), settled = () => expect(section).toHaveAttribute('aria-busy', 'false');
  // Each control's place inside the section: what is above it (the balances) may still be loading.
  const places = async () => {
    const [frame, ...controls] = await Promise.all([section, chosen, refresh].map(async locator => (await locator.boundingBox())!));
    return controls.map(box => ({ x: box.x - frame!.x, y: box.y - frame!.y, width: box.width, height: box.height }));
  };
  // The connected wallet is the one scanned first. No native menu is left.
  await expect(chosen).toHaveText(`EVM · ${evm.slice(0, 6)}…${evm.slice(-4)}`);
  await expect(section.locator('select')).toHaveCount(0);
  await settled();
  expect(scanned.at(-1)).toBe(evm);
  const before = await places();
  expect(before[0]!.height).toBe(before[1]!.height);
  // Keyboard: the arrow opens the list on the current wallet, Escape leaves it as it was, Enter chooses.
  await chosen.focus();
  await page.keyboard.press('ArrowDown');
  await expect(list.getByRole('option')).toHaveText([/^EVM · /, 'Solana · 7xKX…gAsU']);
  await expect(list.getByRole('option', { selected: true })).toHaveText(/^EVM · /);
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0); await expect(chosen).toBeFocused();
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  await expect(chosen).toHaveText('Solana · 7xKX…gAsU'); await expect(chosen).toBeFocused();
  await expect.poll(() => scanned.at(-1)).toBe(solana);
  await settled();
  expect(await places()).toEqual(before);
  // Refresh asks again for the same wallet.
  const asked = scanned.length, asking = directories;
  gate.held = new Promise(resolve => { gate.release = resolve; });
  await refresh.click();
  // While the wallets themselves are read again, the selector and the button stay where they are.
  await expect.poll(() => directories).toBe(asking + 1);
  await expect.poll(() => scanned.slice(asked)).toContain(solana);
  await expect(chosen).toHaveText('Solana · 7xKX…gAsU');
  expect(await places()).toEqual(before);
  gate.release();
  await expect.poll(() => scanned.slice(asked)).toContain(solana);
  await expect(chosen).toHaveText('Solana · 7xKX…gAsU');
  await settled();
  // Dark, on a phone, by pointer: the list is whole on the screen, on the product's own surface, and a choice closes it for good.
  await chooseTheme(page, 'dark');
  await page.setViewportSize({ width: 320, height: 740 });
  await chosen.click();
  const surface = (locator: import('@playwright/test').Locator) => locator.evaluate(element => getComputedStyle(element).backgroundColor);
  expect(await surface(list)).toBe(await surface(refresh));
  const box = (await list.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(320);
  for (const option of await list.getByRole('option').all()) expect(await option.evaluate(element => {
    const at = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2));
  })).toBe(true);
  await list.getByRole('option', { name: /^EVM · / }).click();
  await expect(list).toHaveCount(0);
  await expect(chosen).toHaveText(/^EVM · /);
  await expect.poll(() => scanned.at(-1)).toBe(evm);
  expect((await walletRequests(page)).filter(method => /send|sign/i.test(method))).toEqual([]);
  networkGuard.assertClean();
});

test('Account and sign-in keeps its last row whole in a short window', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 560 });
  await page.goto('/app');
  await page.getByRole('button', { name: 'Open wallet menu' }).click();
  await page.getByRole('menuitem', { name: 'My account' }).click();
  await page.getByRole('tab', { name: 'Account and sign-in' }).click();
  const panel = page.getByRole('tabpanel'), last = panel.getByRole('button', { name: /^(Log out|Disconnect)$/ });
  await expect(last).toBeVisible();
  // Scrolled to its end, the panel shows its last row whole: what is under that row's button is the button itself.
  expect(await last.evaluate(button => {
    const scroller = button.closest('[role="tabpanel"]') as HTMLElement;
    scroller.scrollTop = scroller.scrollHeight;
    const box = button.getBoundingClientRect(), row = button.parentElement!.getBoundingClientRect(), group = button.parentElement!.parentElement!.getBoundingClientRect();
    return row.bottom <= group.bottom + 1 && button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  })).toBe(true);
});

test('Base recurring purchase links a Swap, creates once and stays with its wallet', async ({ page, networkGuard }) => {
  const owner = createTestWallet(), other = createTestWallet();
  await installJourneyWallet(page, [owner, other], { chain: '0x2105' });
  await page.goto('/app/automations');
  const workspace = page.getByRole('region', { name: 'Automations', exact: true });
  await expectAutomationSession(page, workspace, owner.address);
  await expect(workspace).toContainText('Wallet session verified');
  await page.route('**/api/build-estimate', route => route.fulfill({ json: { ok: false, code: 'ESTIMATE_UNAVAILABLE' } }));
  const signatures = async () => (await walletRequests(page)).filter(m => /send|sign/i.test(m));
  expect(await signatures()).toEqual(['personal_sign']);
  await openV2Canvas(page);
  await addStep(page, 'Swap');
  const swap = page.locator('.react-flow__node-workflow').first();
  const amount = swap.getByRole('textbox', { name: /^Source amount/ });
  await amount.fill('10');
  await amount.press('Enter');
  await expect.poll(async () => JSON.parse(await readWorkflowIr(page)).nodes).toMatchObject([{ chainId: 'eip155:8453', actionType: 'asset.swap.exact-input' }]);
  await addStep(page, 'Automation');
  const card = page.getByRole('group', { name: 'Automation', exact: true });
  await card.getByLabel('Name', { exact: true }).fill('Base purchase');
  // A drop while the server is still checking the route is refused. Retry the gesture until linked.
  await expect(async () => {
    const link = page.locator('.react-flow__edge.automation-link');
    if (!await link.count()) await page.locator('.react-flow__node-automation .react-flow__handle.source').dragTo(swap.locator('.composer-action-title'));
    expect(await link.count()).toBe(1);
  }).toPass({ timeout: 10_000 });
  await expect(card).toContainText('10 USDC');
  await expect(card).toContainText('Base');
  const create = page.getByRole('button', { name: 'Create automation', exact: true });
  await expect(create).toBeEnabled();
  await create.dblclick();
  await expect(card).toHaveAttribute('data-automation-state', 'ACTIVE');
  const rows = () => query('SELECT rule_id, owner_account, kind, execution_mode, state, definition FROM automation_rules WHERE owner_account = ANY($1)',
    [[owner.address.toLowerCase(), other.address.toLowerCase()]]);
  // Exactly one rule after the double click; every later read must return this same row, unchanged.
  const expected = await rows();
  expect(expected).toMatchObject([{ owner_account: owner.address.toLowerCase(), kind: 'SCHEDULED_DCA', execution_mode: 'CONFIRM_EACH_TIME', state: 'ACTIVE' }]);
  expect(expected).toHaveLength(1);
  // Telegram returns a management link. It has no create or spending authority.
  expect(await signatures()).toEqual([]);
  const turn = await decideTurn({ content: { kind: 'TEXT', text: 'Which automations do I have?' },
    state: { ...freshState('EN'), greeted: true }, optedOut: false, surface: 'TELEGRAM',
    support: 'support@flofi.test', privacy: 'https://flofi.test/privacy',
    interpret: async () => ({ ok: true, intent: { version: '2', language: 'EN', kind: 'AUTOMATION_MANAGE', operation: 'LIST' } }) });
  const reply = turn.replies[0]!;
  expect(reply.link).toEqual({ label: 'Automations', url: '/app/automations' });
  await page.goto(reply.link!.url);
  const listed = workspace.getByRole('article', { name: 'Automation Base purchase' });
  await listed.getByText('Details and management', { exact: true }).click();
  await listed.getByRole('button', { name: 'Open in Canvas' }).click();
  // MASTER-003 P13: this page was loaded with the Canvas closed; the button opens it itself.
  await expect(page.locator('[data-appv2] [data-canvas="open"]')).toBeVisible();
  await expect(card).toHaveAttribute('data-automation-state', 'ACTIVE');
  await expect(card).toContainText('Base purchase');
  expect(await rows()).toEqual(expected);
  // The owner can manage the rule from its card; the other wallet is offered no such control.
  await expect(card.getByRole('button', { name: 'Cancel automation', exact: true })).toHaveCount(1);
  await switchAccount(page, other.address);
  await expect(page.locator('[data-menu-trigger]')).toContainText(new RegExp(other.address, 'i'));
  await expect(page.getByRole('button', { name: 'Cancel automation' })).toHaveCount(0);
  expect(await signatures()).toEqual([]);
  await page.getByRole('link', { name: 'Automations', exact: true }).click();
  await expectAutomationSession(page, workspace, other.address);
  await expect(workspace).toContainText('Wallet session verified');
  // Its own list has loaded (and is empty) before the owner's rule is looked for.
  await expect(workspace).toContainText('No automations yet. Choose a routine above.');
  await expect(workspace.getByRole('article', { name: /^Automation / })).toHaveCount(0);
  await expect(workspace).not.toContainText('Base purchase');
  expect(await rows()).toEqual(expected);
  expect(await signatures()).toEqual(['personal_sign']);
  networkGuard.assertClean();
});
