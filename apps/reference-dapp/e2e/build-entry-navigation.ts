// SPDX-License-Identifier: AGPL-3.0-only
import { expect, type Locator, type Page } from '@playwright/test';
import { EDITOR_WORKFLOW_STORAGE_KEY } from '../src/domain/editor-persistence';
import { addStep, revealCanvas } from './app-origin';
import { ensureProviderLogoReplay } from './asset-logo-replay';

/**
 * Which shell the profile's server draws at /app. V2 unless the runner marked the profile as a rollback one
 * (scripts/guarded-release-browser.mjs sets FLOFI_E2E_ROLLBACK, e2e/app-origin.ts passes the switch to the server).
 * The Canvas, its stepper, stages and footer are the same elements in both; only how they are reached differs.
 */
export const ROLLBACK_SHELL = process.env.FLOFI_E2E_ROLLBACK === '1';
/**
 * Whether the page on screen is V2's, read once: call it after the navigation it follows has loaded. /connections, /mcp/approve and
 * /__engineering keep the previous workspace in every profile, and so does /approve except for an automation proposal's review.
 */
export const onV2 = async (page: Page): Promise<boolean> => !ROLLBACK_SHELL && await page.locator('[data-appv2]').count() > 0;

/**
 * P0 approved UX (board 03b): navigation lives only in the shell's navigation — "New workflow" (the Chat entry, where offered), "Editor",
 * "Dashboard", then Library (Your workflows, Automations) and Access (Credentials, Agents, Passkeys). Nothing is simulated, accepted or signed by
 * this navigation.
 * BUILD UX POLISH 004 (UX-01, intentional change): above 800 px it is a persistent rail (icons until its chevron shows the names), always in view,
 * so there is nothing to open; at 800 px and below it is the ☰ drawer, aria-hidden and inert while closed, so these open it first, exactly as an
 * owner does. The trigger is the header control that reveals navigation: ☰ on a phone, the rail's chevron on a desktop.
 */
export const NAVIGATION_TRIGGER = /^(Open navigation|Abrir navegação|Expand navigation|Expandir navegação|Collapse navigation|Recolher navegação)$/;
/** UX-01: the desktop rail's chevron (names shown or hidden), never present on a phone or on the compact /approve header. */
export const railToggle = (page: Page) => page.getByRole('button', { name: /^(Expand navigation|Expandir navegação|Collapse navigation|Recolher navegação)$/ });
export const navigationTrigger = (page: Page) => page.getByRole('button', { name: NAVIGATION_TRIGGER });
export const navigationDrawer = (page: Page) => page.getByRole('navigation', { name: /^(FloFi navigation|Navegação (da )?FloFi)$/ });
export const NAVIGATION_ITEMS = {
  Chat: /^(New workflow|Novo fluxo)$/, Editor: /^Editor$/, Dashboard: /^(Dashboard|Painel)$/,
  'Your workflows': /^(Your workflows|Seus fluxos)$/, Automations: /^(Automations|Automações)$/, Credentials: /^(Credentials|Credenciais)$/,
  Agents: /^(Agents|Agentes)$/, Passkeys: /^(Passkeys|Chaves de acesso)$/,
} as const;
export type NavigationItem = keyof typeof NAVIGATION_ITEMS;
/** The drawer's link for an item (its name starts with the item's label; a status tag such as "In testing" may follow it). */
export const navigationLink = (page: Page, item: NavigationItem) =>
  navigationDrawer(page).getByRole('link', { name: new RegExp(NAVIGATION_ITEMS[item].source.replace(/\$$/, '')) }).first();
/** Opens the ☰ drawer on a phone (a no-op when it is already open, and on a desktop, where the rail is always in view) and returns its navigation. */
export async function openNavigation(page: Page): Promise<Locator> {
  const drawer = navigationDrawer(page);
  if (!(await drawer.isVisible())) await navigationTrigger(page).click();
  await expect(drawer).toBeVisible();
  return drawer;
}
/** Closes the phone drawer with Escape (as an owner does); a no-op when it is closed. The desktop rail has no overlay to close. */
export async function closeNavigation(page: Page): Promise<void> {
  const overlay = page.locator('.navigation-layer[data-open="true"]');
  if (await overlay.count()) await page.keyboard.press('Escape');
  await expect(overlay).toHaveCount(0);
}
/**
 * P0 approved UX (board 03b): "Log out" lives once, in the drawer's footer (Settings keeps Disconnect only on the compact /approve surface). It
 * calls the same disconnect as the former Settings → Disconnect.
 */
export const logOutButton = (page: Page) => page.locator('.navigation-drawer').getByRole('button', { name: /^(Log out|Sair)$/ });
export async function logOut(page: Page): Promise<void> {
  // V2 keeps the same one "Log out" in the sidebar's wallet menu.
  if (await onV2(page)) {
    await page.getByRole('button', { name: /^(Open wallet menu|Abrir menu da carteira)$/ }).click();
    await page.getByRole('menuitem', { name: /^(Log out|Sair)$/ }).click();
    return;
  }
  await openNavigation(page);
  await logOutButton(page).click();
}
/** Opens the drawer and follows one of its items. */
export async function navigateTo(page: Page, item: NavigationItem): Promise<void> {
  await openNavigation(page);
  await navigationLink(page, item).click();
}
/** Chat (the intent entry) through the drawer's "New workflow". */
export const openChat = (page: Page) => navigateTo(page, 'Chat');
/** The Editor (its Canvas, the Create step) through the drawer. */
export const openEditor = async (page: Page) => await onV2(page) ? revealCanvas(page) : navigateTo(page, 'Editor');
/** The Dashboard through the drawer. */
export const openDashboard = async (page: Page) => {
  // V2 names the same page (/app/dashboard) Portfolio, a link of its sidebar.
  if (await onV2(page)) await page.locator('[data-appv2] aside').getByRole('link', { name: /^(Portfolio|Portfólio)$/ }).click();
  else await navigateTo(page, 'Dashboard');
};
/** The Chat entry is the place in view (its `main` landmark). */
export const chatWorkspace = (page: Page) => page.locator('main.build-entry-workspace');
export const dashboardWorkspace = (page: Page) => page.getByRole('main', { name: /^(Dashboard|Painel)$/ });
/** The Dashboard page is the one shown: the previous shell's `main`, V2's Portfolio heading. */
export async function expectDashboardPage(page: Page): Promise<void> {
  if (await onV2(page)) await expect(page.locator('[data-appv2]').getByRole('heading', { name: /^(Portfolio|Portfólio)$/, level: 1 })).toBeVisible();
  else await expect(dashboardWorkspace(page)).toBeVisible();
}
/** Opens V2's My account on its Execution history, as an owner does (the sidebar's wallet menu); returns the section. Nothing is signed. */
export async function openExecutionHistory(page: Page): Promise<Locator> {
  const history = page.getByRole('tabpanel', { name: /^(Execution history|Histórico de execuções)$/ });
  if (await history.isVisible()) return history;
  const opener = page.getByRole('button', { name: /^(Open wallet menu|Abrir menu da carteira)$/ }), drawer = page.getByRole('button', { name: /^(Open sidebar|Abrir barra lateral)$/ });
  await expect(opener.or(drawer).filter({ visible: true }).first()).toBeVisible();
  if (!await opener.isVisible()) await drawer.click();
  await opener.click();
  await page.getByRole('menuitem', { name: /^(My account|Minha conta)$/ }).click();
  await page.getByRole('tab', { name: /^(Execution history|Histórico de execuções)$/ }).click();
  await expect(history).toBeVisible();
  return history;
}
/** Chooses the theme in V2's wallet menu and closes it. */
export async function chooseTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.getByRole('button', { name: /^(Open wallet menu|Abrir menu da carteira)$/ }).click();
  const choice = page.getByRole('menuitemradio', { name: theme === 'light' ? /^(Light|Claro)$/ : /^(Dark|Escuro)$/ });
  if (await choice.getAttribute('aria-checked') !== 'true') await choice.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.keyboard.press('Escape');
}
/** V2's Portfolio section with the DeFi positions FloFi scanned for the wallet. */
export const portfolioPositions = (page: Page) => page.getByRole('region', { name: /^(DeFi positions|Posições DeFi)$/ });
/**
 * Portfolio's positions once their scan answered, each with its "Details and actions" open (its facts and the actions that only prepare a
 * step). A wallet FloFi has not verified in this browser session is verified first, as an owner does: Execution history's "Verify wallet"
 * (one sign-in message, never a transaction). A verified wallet is not asked again. Details already open stay open while the wallet is scanned again
 * (MASTER-003 P13).
 */
export async function openPortfolioPositions(page: Page): Promise<Locator> {
  const section = portfolioPositions(page), closed = section.getByRole('button', { name: /^(Details and actions|Detalhes e ações)$/ }), opened = section.getByRole('button', { name: /^(Hide details|Ocultar detalhes)$/ });
  const unverified = section.getByText(/^(Verify or link this wallet to scan its DeFi positions\.|Verifique ou vincule esta carteira para consultar suas posições DeFi\.)$/);
  await expect(closed.or(opened).or(unverified).first()).toBeVisible({ timeout: 30_000 });
  if (await unverified.isVisible()) {
    await page.getByRole('button', { name: /^(View execution history|Ver histórico de execuções)$/ }).last().click();
    const verify = page.getByRole('tabpanel').getByRole('button', { name: /^(Verify wallet|Verificar carteira)$/ });
    await verify.click();
    await expect(verify).toHaveCount(0, { timeout: 30_000 });
    await page.keyboard.press('Escape');
    await expect(closed.first()).toBeVisible({ timeout: 30_000 });
  }
  while (await closed.count()) await closed.first().click();
  return section;
}
/**
 * BUILD-FLOFI-PRODUCT-FIX-009 (P01): the next visit of this browser, a page of a tab without a session of its own (the last tab closed). The page shown
 * leaves first, since it writes its tab's storage as it goes; then that storage is gone, and /app is opened by its address, never as a reload.
 * `change` runs in between, on what the browser itself keeps.
 */
export async function newVisit(page: Page, change?: () => void): Promise<void> {
  await page.goto('/flofi-logo.png');
  if (change) await page.evaluate(change);
  await page.evaluate(() => sessionStorage.clear());
  await page.goto('/app');
}
/**
 * Hosts a component harness (the real components with explicit fixtures) on V2's Portfolio page: the page's own content is hidden and an empty
 * container, in the scope the shared component styles expect (`.app-shell .main`), takes its place.
 */
export async function openHarnessHost(page: Page): Promise<void> {
  await page.goto('/app/dashboard');
  await expectDashboardPage(page);
  // Only a hydrated page may be changed from outside (hydration would replace the container): its own menu answers a press only then.
  const menu = page.getByRole('menu', { name: 'Wallet menu', exact: true });
  await expect(async () => {
    if (!await menu.isVisible()) await page.getByRole('button', { name: 'Open wallet menu', exact: true }).click();
    await expect(menu).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await page.evaluate(() => {
    const workspace = document.querySelector<HTMLElement>('[data-appv2] main#workspace')!;
    for (const child of Array.from(workspace.children)) (child as HTMLElement).style.display = 'none';
    const scope = document.createElement('div'), main = document.createElement('div');
    scope.className = 'app-shell'; scope.style.display = 'block'; main.className = 'main'; scope.append(main); workspace.append(scope);
  });
}
/** Chat (the intent entry) is the place in view: its workspace is shown, the Editor stepper is not, and the drawer marks New workflow current. */
export async function expectChatSection(page: Page): Promise<void> {
  await expect(chatWorkspace(page)).toBeVisible();
  await expect(page.getByRole('navigation', { name: /^(Editor steps|Etapas do editor)$/ })).toHaveCount(0);
  await openNavigation(page);
  await expect(navigationLink(page, 'Chat')).toHaveAttribute('aria-current', 'page');
  await closeNavigation(page);
}

/**
 * BUILD0-UX-001: a fresh /app visit opens on Build 0, the intent entry (Chat). Suites that exercise the existing builder (the Editor: Canvas and
 * chat) and the stages after it continue exactly as an owner does — navigation's "Editor" — never by bypassing the entry. A visit whose workflow or run was restored already moved past the entry by itself; then there is nothing to click.
 */
export async function continueToBuilder(page: Page): Promise<void> {
  // V2: the conversation is the entry and the Canvas opens beside it ("Build on the canvas", or "Open canvas" on a restored plan).
  if (await onV2(page)) return revealCanvas(page);
  const shell = page.locator('.app-shell').first(), entry = chatWorkspace(page);
  // The shell is inert until hydrated; the owner's click (and so this one) only counts once it is interactive.
  if (await shell.count()) await expect(shell).not.toHaveAttribute('inert', { timeout: 30_000 });
  if (await entry.count()) {
    try {
      await openNavigation(page);
      // Only while the entry is still in view: a visit that left it on its own (a restored workflow or run) keeps the section it chose.
      if (await entry.count()) await navigationLink(page, 'Editor').click({ timeout: 10_000 });
    } catch (error) {
      // Only a visit that left the entry on its own may skip the click.
      if (await entry.count()) throw error;
    }
  }
  await expect(entry).toHaveCount(0);
}
export async function openBuilder(page: Page, options?: Parameters<Page['goto']>[1]): Promise<void> {
  await ensureProviderLogoReplay(page);
  // P0 hotfix (execution continuity): this browser remembers the Editor's Canvas across visits (`domain/editor-persistence.ts`); opening the
  // builder is a new visit that starts from an empty draft, as in a browser without that remembered Canvas. A reload (`reloadBuilder`) keeps it.
  if (/^https?:/.test(page.url())) await page.evaluate(key => { try { window.localStorage.removeItem(key); } catch { /* storage blocked */ } }, EDITOR_WORKFLOW_STORAGE_KEY);
  await page.goto('/app', options);
  await continueToBuilder(page);
}
/**
 * The connected wallet as the shell states it: the element whose `title` reads "provider · address · network" (the previous header's
 * wallet slot, V2's sidebar wallet card). Absent while no wallet is connected. The previous slot is the EVM wallet's only; V2's card
 * names whichever wallet is active, and only while the sidebar is expanded. For "no wallet" on V2 read `walletSlot`'s `data-state`.
 */
export const walletInfo = (page: Page) => page.locator('.build009-wallet-info, [data-appv2] aside [data-menu-trigger] > span[title]');
/** The shell's wallet slot: the previous header's "Wallet connection" group, V2's sidebar wallet card (status, Connect, identity). */
export const walletSlot = (page: Page) => page.getByRole('group', { name: 'Wallet connection', exact: true }).or(page.locator('[data-appv2] aside [data-state]'));
/** Switches the interface language where the shell offers it: the previous header's Settings switch, V2's wallet menu. Closes the menu. */
export async function switchLanguage(page: Page, to: 'PT' | 'EN'): Promise<void> {
  if (await onV2(page)) {
    await page.getByRole('button', { name: /^(Open wallet menu|Abrir menu da carteira)$/ }).click();
    // Each pair is one toggle: pressing the language already chosen would switch away from it.
    const choice = page.getByRole('menuitemradio', { name: to, exact: true });
    if (await choice.getAttribute('aria-checked') !== 'true') await choice.click();
  } else {
    await page.getByRole('button', { name: /^(Settings|Configurações)$/ }).click();
    await page.getByRole('switch', { name: /^(Language|Idioma)$/ }).click();
  }
  await page.keyboard.press('Escape');
}
/** The connected wallet's provider as the shell names it: the previous header's provider mark, the start of V2's wallet card title. */
export async function expectWalletProvider(page: Page, name: string): Promise<void> {
  if (await onV2(page)) await expect(walletInfo(page)).toHaveAttribute('title', new RegExp(`^${name} · `));
  else await expect(page.locator('.header-wallet-provider')).toHaveAttribute('title', name);
}
/** The shell has hydrated and shows its builder: the previous header's Settings control, or V2's open Canvas. */
export async function expectBuilderReady(page: Page): Promise<void> {
  if (await onV2(page)) await expect(page.locator('[data-appv2] [data-canvas="open"]')).toBeVisible();
  else await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
}
/**
 * Opens Privacy & memory as an owner does: the previous header's Settings links to its page (/app/privacy); V2's wallet menu opens the
 * same controls as a section of its account dialog. Nothing is proven, consented or changed by opening it.
 */
export async function openPrivacyMemory(page: Page): Promise<void> {
  if (await onV2(page)) {
    await page.getByRole('button', { name: /^(Open wallet menu|Abrir menu da carteira)$/ }).click();
    await page.getByRole('menuitem', { name: /^(Privacy & memory|Privacidade e memória)$/ }).click();
    await expect(page.getByRole('tab', { name: /^(Privacy & memory|Privacidade e memória)$/ })).toHaveAttribute('aria-selected', 'true');
    return;
  }
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Privacy & memory', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/privacy$/);
}
/**
 * Types the first request where a fresh /app visit asks for it and sends it: the previous shell's Build 0 entry ("Create workflow"),
 * V2's conversation composer ("Send"). Both commit it through the one conversation; on V2 the Canvas is then opened beside it, so the
 * Editor's stepper, cards and footer the specs go on to read are on screen as they are after the previous entry.
 */
export async function submitEntryRequest(page: Page, text: string): Promise<void> {
  if (await onV2(page)) {
    const start = page.locator('[data-appv2][data-area="chat"]');
    await start.locator('textarea').fill(text);
    await start.getByRole('button', { name: /^(Send|Enviar)$/ }).click();
    await revealCanvas(page);
    return;
  }
  await page.locator('#build-entry-request').fill(text);
  await page.getByRole('button', { name: /^(Create workflow|Criar fluxo)$/ }).click();
}
/**
 * Nothing scrolls sideways around an element. The previous shell lets the document grow, so its width is compared; V2 clips at its root,
 * so there the element must sit inside the viewport and no box around it may hold more width than it shows.
 */
export async function expectNoSidewaysScroll(page: Page, within: Locator): Promise<void> {
  if (!await onV2(page)) { expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0); return; }
  expect(await within.evaluate(element => {
    const box = element.getBoundingClientRect();
    if (box.left < -0.5 || box.right > innerWidth + 0.5) return 'outside the viewport';
    for (let node: Element | null = element; node && node !== document.body; node = node.parentElement)
      if (node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== 'visible') return `${node.tagName.toLowerCase()}.${node.className} holds ${node.scrollWidth}px in ${node.clientWidth}px`;
    return null;
  })).toBeNull();
}
/** V2's Canvas column (its header, the Canvas and the footer), while it is open. */
export const canvasColumn = (page: Page) => page.locator('[data-appv2] [data-canvas="open"]');
/** The workflow's step count as the shell states it ("1 step"): the previous Canvas header's counter, V2's footer under the Canvas. */
export const workflowStepCount = (page: Page) => page.locator('.build-canvas-head .revision, [data-appv2] [data-v2-foot] .summary-bar strong').first();
/** The workflow's name as the shell shows it: the previous Canvas header's title, V2's conversation header beside the Canvas. */
export const workflowNameHeading = (page: Page) => page.locator('.build-canvas-head h2, [data-appv2] section[aria-label] header h2').first();
/** The Canvas's own step actions: the previous toolbar's button, and the same action's row in V2's "Add step" menu. */
const CANVAS_STEPS = { swap: ['Add swap', 'Swap'], bridge: ['Add bridge', 'Bridge to another network'], transfer: ['Add send', 'Send'],
  batch: ['Add batch payment', 'Send to several wallets'], pool: ['Add pool', 'Liquidity'], supply: ['Add supply', 'Lend'],
  withdraw: ['Add withdraw', 'Withdraw'], borrow: ['Add borrow', 'Borrow'], repay: ['Add repay', 'Repay'],
  lending: ['Add Supply → Borrow → Swap', 'Lending'], stocks: ['Stocks', 'Stocks'], automation: ['Add automation', 'Automation'] } as const;
export type CanvasStep = keyof typeof CANVAS_STEPS;
/** The action ids, and the words the previous toolbar used for two of them ("send", "Stocks"). */
const canvasStep = (step: string) => CANVAS_STEPS[(step === 'send' ? 'transfer' : step === 'Stocks' ? 'stocks' : step) as CanvasStep];
/** Adds a step as an owner does on the page shown. Both controls call the Canvas's one add; nothing is simulated or signed. */
export async function addCanvasStep(page: Page, step: CanvasStep | 'send' | 'Stocks' | (string & {})): Promise<void> {
  const names = canvasStep(step);
  if (!names) throw new Error(`Unknown Canvas step: ${step}`);
  if (await onV2(page)) await addStep(page, names[1]);
  else await page.getByRole('button', { name: names[0], exact: true }).click();
}
/**
 * Chooses the action's network in the token picker a card just opened: the previous card's "Action network picker" row, V2's
 * "Choose network" menu of the same picker. The picker stays open, as before.
 */
export async function chooseActionNetwork(page: Page, network: string): Promise<void> {
  if (await onV2(page)) {
    const picker = page.getByRole('dialog', { name: 'Select a token', exact: true });
    await picker.getByRole('button', { name: /^Choose network: / }).click();
    await picker.getByRole('menu', { name: 'Choose network', exact: true }).getByRole('menuitemradio', { name: network, exact: true }).click();
  } else await page.getByRole('region', { name: 'Action network picker', exact: true }).getByRole('button', { name: network, exact: true }).click();
}
/** V2's token selector beside a card, and the Stocks card's own ("Select stock"): the search, the network control, the tiles and the results. */
export const tokenPicker = (page: Page) => page.getByRole('dialog', { name: 'Select a token', exact: true });
export const stockPicker = (page: Page) => page.getByRole('dialog', { name: 'Select stock', exact: true });
/** The networks a V2 selector offers, opened from its network control; returns the menu (one `menuitemradio` per network). */
export async function openPickerNetworks(picker: Locator): Promise<Locator> {
  const control = picker.getByRole('button', { name: /^(Choose network|Source network picker|Destination network picker): / });
  if (await control.getAttribute('aria-expanded') !== 'true') await control.click();
  const menu = picker.getByRole('menu', { name: 'Choose network', exact: true });
  await expect(menu).toBeVisible();
  return menu;
}
/**
 * For a spec that goes on to read engineering diagnostics (`openSimulationDetails`). The previous shell reaches them from /app inside the
 * same workspace. V2 draws none, and leaving /app starts a fresh workspace, so a V2 profile authors on the loopback engineering route.
 */
export async function openDiagnosticBuilder(page: Page, options?: Parameters<Page['goto']>[1]): Promise<void> {
  if (ROLLBACK_SHELL) return openBuilder(page, options);
  await ensureProviderLogoReplay(page);
  if (/^https?:/.test(page.url())) await page.evaluate(key => { try { window.localStorage.removeItem(key); } catch { /* storage blocked */ } }, EDITOR_WORKFLOW_STORAGE_KEY);
  await page.goto('/__engineering', options);
  await continueToBuilder(page);
}
/** A reload starts a new visit: on /app it opens on Build 0 again unless a workflow or run was restored. */
export async function reloadBuilder(page: Page): Promise<void> {
  await page.reload();
  await continueToBuilder(page);
}

/**
 * The Editor's sections (the Canvas, the simulation and Review, the execution) are named by their `main` landmark. BUILD-FLOFI-UX-EDITOR-FINOPS-001
 * (Caio, A2/B2/C2): the Create → Simulate → Execute stage indicator ("Editor steps") sits in the Editor's own header, beside the workflow name —
 * its presence is what marks the Editor as the current place; the global header names the product areas instead. Each step's name is its label;
 * a closed (not yet eligible) step adds ": <reason>".
 */
export const EDITOR_SECTION_WORKSPACES = { Build: 'Workflow workspace', Simulate: 'Simulation workspace', Execute: 'Execution workspace' } as const;
/** The same landmarks in Portuguese (`pt.ts`), so a spec that walks the Editor in PT finds them too. */
const EDITOR_SECTION_WORKSPACES_PT: Readonly<Record<EditorSection, string>> = { Build: 'Área do fluxo', Simulate: 'Área de simulação', Execute: 'Área de execução' };
export type EditorSection = keyof typeof EDITOR_SECTION_WORKSPACES;
const EDITOR_SECTION_STEPS = { Build: /^(Create|Criar)( ?:|$)/, Simulate: /^(Simulate|Simular)( ?:|$)/, Execute: /^(Execute|Executar)( ?:|$)/ } as const;
const exactly = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const editorSectionWorkspace = (page: Page, section: EditorSection) => page.getByRole('main', {
  name: new RegExp(`^(${exactly(EDITOR_SECTION_WORKSPACES[section])}|${exactly(EDITOR_SECTION_WORKSPACES_PT[section])})$`) });
export const editorSteps = (page: Page) => page.getByRole('navigation', { name: /^(Editor steps|Etapas do editor)$/ });
/** The Editor stepper's control for a section (Create, Simulate or Execute). */
export const editorStep = (page: Page, section: EditorSection) => editorSteps(page).getByRole('button', { name: EDITOR_SECTION_STEPS[section] });
/** The Editor stepper's control for Simulate or Execute (closed whenever the shell refuses that section). */
export const editorSectionAction = (page: Page, section: Exclude<EditorSection, 'Build'>) => editorStep(page, section);
/**
 * Opens an Editor section the way an owner does where the former Simulate or Execute tab was clicked: outside the Editor the drawer's "Editor"
 * opens the Canvas; inside it the stepper opens the Canvas, the simulation or the execution section. Nothing is simulated, accepted or signed.
 */
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (E11, P2-04, A10): on a phone-width screen (up to 800 px) the Editor shows its Plan or its
 * Conversation, one at a time, through the Plan / Conversation switch. Selects the named pane when that switch is shown; a no-op on wider screens.
 */
export async function showMobilePane(page: Page, pane: 'plan' | 'conversation'): Promise<void> {
  // V2 on a phone shows the Canvas or the conversation, one at a time: "Close canvas" returns to the conversation (the Canvas stays
  // mounted), "Open canvas" to the plan. On wider screens both are in view and nothing is pressed, as on the previous shell.
  if (await onV2(page)) {
    // A fresh /app visit has no Canvas element until the owner opens it.
    if (pane === 'plan') return revealCanvas(page);
    const canvas = page.locator('[data-appv2] [data-canvas]');
    if (await canvas.getAttribute('data-canvas') === 'open' && !await page.locator('#mock-prompt').isVisible())
      await page.getByRole('button', { name: /^(Close canvas|Fechar canvas)$/ }).click();
    await expect(page.locator('#mock-prompt')).toBeVisible();
    return;
  }
  const tab = page.locator(`.mobile-pane-tabs [role="tab"][data-pane="${pane}"]`).filter({ visible: true });
  if (!(await tab.count())) return;
  if (await tab.first().getAttribute('aria-selected') !== 'true') await tab.first().click();
  await expect(tab.first()).toHaveAttribute('aria-selected', 'true');
}
export async function openEditorSection(page: Page, section: EditorSection): Promise<void> {
  // The stepper is in the Plan's header: on a phone the Plan is shown first.
  await showMobilePane(page, 'plan');
  if (await editorSectionWorkspace(page, section).count()) return;
  if (!(await editorSteps(page).count())) {
    await openEditor(page);
    if (section === 'Build') return;
  }
  await editorStep(page, section).click();
}
/** The Editor is the current place (its stepper is shown, on the named step) and the named section is the one in view. */
export async function expectEditorSection(page: Page, section: EditorSection, options?: { timeout?: number }): Promise<void> {
  await expect(editorStep(page, section)).toHaveAttribute('aria-current', 'step', options);
  await expect(editorSectionWorkspace(page, section)).toBeVisible(options);
}
/** Where a spec walked the former Dashboard / Build / Simulate / Execute tabs: the Dashboard is a drawer item; the others are the Editor's sections. */
export type ProductSection = EditorSection | 'Dashboard';
export async function openProductSection(page: Page, section: ProductSection): Promise<void> {
  if (section === 'Dashboard') await openDashboard(page);
  else await openEditorSection(page, section);
}
export async function expectProductSection(page: Page, section: ProductSection): Promise<void> {
  if (section === 'Dashboard') {
    await expect(dashboardWorkspace(page)).toBeVisible();
    await expect(editorSteps(page)).toHaveCount(0);
  } else await expectEditorSection(page, section);
}

/**
 * P0 hotfix (Simulate layout): the Review panel is an `aside` named "Review" docked INSIDE the Canvas frame at every width (beside the graph on a
 * wide frame, under it otherwise); it is never a column of its own and has no authorize control. V2 UX cleanup 001 (owner-authorized): the public
 * panel has no "Technical details" (the Simulation Summary and the Review & Authorization summary stay on the engineering workspace only).
 */
export const simulationReviewPanel = (page: Page) => page.locator('section.simulate-workspace .simulation-workflow-canvas > .simulate-canvas-body > aside.canvas-review-dock');
/** Shows the Review panel (docked in the Canvas frame); nothing is simulated, accepted or signed. */
export async function openSimulationReviewPanel(page: Page): Promise<Locator> {
  await expect(page.locator('section.simulate-workspace')).toHaveAttribute('data-review-panel', 'open');
  const panel = simulationReviewPanel(page);
  await panel.scrollIntoViewIfNeeded();
  await expect(panel).toBeVisible();
  return panel;
}
/**
 * V2 UX cleanup 001: the public Review panel (shown, nothing simulated, accepted or signed) carries no "Technical details" section nor its expand
 * control, and none of the engineering surfaces it used to hold (the Simulation Summary, the Review & Authorization summary).
 */
export async function openPublicReviewPanel(page: Page): Promise<Locator> {
  const panel = await openSimulationReviewPanel(page);
  await expect(panel.locator('details.review-panel-technical')).toHaveCount(0);
  await expect(panel).not.toContainText('Technical details');
  await expect(page.locator('main .review-authorization-details, main .simulation-technical, main .review-workspace')).toHaveCount(0);
  return panel;
}

/**
 * BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: before a result V2 has nothing to say beside the Canvas, so there is no panel; and none of the engineering surfaces, as with one.
 */
export async function expectNoReviewPanelYet(page: Page): Promise<void> {
  await expect(page.locator('section.simulate-workspace .simulation-workflow-canvas')).toBeVisible();
  await expect(simulationReviewPanel(page)).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('Technical details');
  await expect(page.locator('main .review-authorization-details, main .simulation-technical, main .review-workspace')).toHaveCount(0);
}

/**
 * P0 approved UX (board 04): the Canvas header's ··· (More options) menu holds Save workflow, Automate this workflow (where automations run) and
 * the toolbar layout; each item calls the same handler the former header buttons did. Nothing is saved or scheduled by opening it.
 */
export const workflowMoreOptions = (page: Page) => page.locator('.build-canvas-head .workflow-more-trigger');
export const workflowMenuItem = (page: Page, name: string | RegExp) =>
  page.locator('.build-canvas-head .workflow-more-menu').getByRole('menuitem', typeof name === 'string' ? { name, exact: true } : { name });
export async function openWorkflowMenu(page: Page): Promise<Locator> {
  const menu = page.locator('.build-canvas-head .workflow-more-menu');
  if (!(await menu.isVisible())) await workflowMoreOptions(page).click();
  await expect(menu).toBeVisible();
  return menu;
}
/** Closes the ··· menu with Escape (focus returns to its trigger). */
export async function closeWorkflowMenu(page: Page): Promise<void> {
  const menu = page.locator('.build-canvas-head .workflow-more-menu');
  if (await menu.isVisible()) await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
}
/** Chooses an item of the Canvas header's ··· menu (e.g. "Save workflow"), as an owner does. */
export async function chooseWorkflowMenuItem(page: Page, name: string | RegExp): Promise<void> {
  // V2 draws the same actions in its Canvas header's "More plan actions" menu ("Save workflow" reads "Save plan" there).
  if (await onV2(page)) {
    await page.getByRole('button', { name: /^(More plan actions|Mais ações do plano)$/ }).click();
    const menu = page.getByRole('menu', { name: /^(More plan actions|Mais ações do plano)$/ });
    await menu.getByRole('menuitem', typeof name === 'string' ? { name: name === 'Save workflow' ? 'Save plan' : name, exact: true } : { name }).click();
    return;
  }
  await openWorkflowMenu(page);
  await workflowMenuItem(page, name).click();
}

/**
 * BUILD-FLOFI-UX-REFINEMENT-HISTORY-001 (approved reference "Criar"): the docked row of named tools is the Canvas's default; an owner may choose the
 * vertical rail instead (a remembered layout preference; BUILD-FLOFI-BUILDER-UX-002 had the rail as the default). P0 approved UX (board 04): the layout choice is the "Dock toolbar" / "Undock toolbar" item of the Canvas
 * header's ··· (More options) menu. These put the Canvas in the named layout whatever was remembered (presentation only).
 */
const buildCanvas = (page: Page) => page.locator('section.canvas').filter({ has: page.locator('.build-canvas-head') });
async function toggleToolbarLayout(page: Page): Promise<void> {
  const head = page.locator('.build-canvas-head');
  await head.locator('.workflow-more-trigger').click();
  await head.locator('.workflow-more-menu .toolbox-mode-toggle').click();
}
export async function useToolbarRail(page: Page): Promise<void> {
  // The remembered layout is read after mount: wait for it, then read it from the Canvas itself, and end on a positive check.
  const canvas = buildCanvas(page);
  await expect(canvas).toHaveAttribute('data-toolbox-ready', 'true');
  if ((await canvas.getAttribute('data-toolbox')) !== 'floating') await toggleToolbarLayout(page);
  await expect(canvas).toHaveAttribute('data-toolbox', 'floating');
  await expect(page.locator('.build-flow-surface .floating-toolbox')).toBeVisible();
}
export async function useDockedToolbar(page: Page): Promise<void> {
  const canvas = buildCanvas(page);
  await expect(canvas).toHaveAttribute('data-toolbox-ready', 'true');
  if ((await canvas.getAttribute('data-toolbox')) !== 'top') await toggleToolbarLayout(page);
  await expect(canvas).toHaveAttribute('data-toolbox', 'top');
  await expect(page.locator('.build-flow-surface .floating-toolbox')).toHaveCount(0);
  await expect(page.locator('.build-canvas-head .canvas-toolbar-row')).toBeVisible();
}
