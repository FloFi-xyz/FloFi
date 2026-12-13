// SPDX-License-Identifier: AGPL-3.0-only
// APPV2: accessibility corrections of the 2026-12-06 review, none of them visible. The privacy switch is named by its row's label; a radio group
// is one Tab stop and its arrow keys choose; closing Minha conta returns focus to what opened it; Escape belongs to a layer opened over the phone
// drawer, never to the drawer behind it; the skip link reaches a main column every area has (focusable from the link, never a Tab stop); the
// sidebar's separator states a value within its range when collapsed; the saved-plans control is a disclosure of the plans after it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '../i18n/locale';
import { AppV2Locale } from './locale';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ShellView } from '../components/app-shell';
import { EditorChromeProvider } from '../components/editor-chrome';
import type { HistoryStatus } from './recents';

const h = vi.hoisted(() => ({ status: null as HistoryStatus | null, collapsed: false }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('../app/account-action', () => ({ accountState: vi.fn(() => new Promise(() => undefined)), privySignIn: vi.fn() }));
// Nothing here reads or writes the account's history: the writer is a set of doubles.
vi.mock('./conversation-sync', () => Object.fromEntries(['bindConversationScope', 'chooseHistory', 'deleteAllKept', 'deleteRecent', 'downloadKept', 'dropStashedVisit',
  'expireStashedVisit', 'keepVisit', 'loadMoreConversations', 'pinRecent', 'readKept', 'refreshHistory', 'renameRecent', 'searchKept', 'stashedVisit', 'stashVisitForSignIn',
  'syncConversation', 'visitItems'].map(name => [name, vi.fn(() => (name === 'visitItems' || name === 'stashedVisit' ? [] : Promise.resolve(true)))])));
// A server render reads the stores' first state; these tests draw the state they set.
vi.mock('./recents', async original => {
  const actual = await original<typeof import('./recents')>();
  return { ...actual, useConversations: () => ({ ...actual.conversationsState(), status: h.status ?? actual.conversationsState().status }) };
});
vi.mock('./sidebar-state', async original => {
  const actual = await original<typeof import('./sidebar-state')>();
  return { ...actual, useSidebarState: () => ({ collapsed: h.collapsed, width: actual.SIDEBAR.initial }) };
});

const { ConversationHistory, Segmented, arrowChoice } = await import('./settings');
const { drawerLeavesEscape, SIDEBAR } = await import('./sidebar-state');
const { AppV2Shell } = await import('./shell');
const { ChatStart } = await import('./start');
const { closeAccount, openAccount, returnFromAccount } = await import('./account-dialog');

afterEach(() => { h.status = null; h.collapsed = false; vi.unstubAllGlobals(); });
const tag = (html: string, pattern: RegExp) => { const found = pattern.exec(html); expect(found, String(pattern)).not.toBeNull(); return found![0]; };
const attribute = (element: string, name: string) => new RegExp(` ${name}="([^"]*)"`).exec(element)?.[1] ?? null;

describe('APPV2 "Keep my conversations" (FRONTEND-UX-1)', () => {
  it('the switch is named by its row\'s own label, in every state that shows it', () => {
    for (const enabled of [false, true]) {
      h.status = { available: true, erasable: true, signedIn: true, enabled, kept: 1 };
      const html = renderToStaticMarkup(<ConversationHistory/>);
      const label = attribute(tag(html, /<button[^>]*role="switch"[^>]*>/), 'aria-labelledby');
      expect(label).toBeTruthy();
      expect(html).toContain(`id="${label}">Keep my conversations</span>`);
    }
  });
});

describe('APPV2 radio groups in Minha conta (FRONTEND-UX-7)', () => {
  const options = [{ value: 'light', text: 'Light' }, { value: 'dark', text: 'Dark' }] as const;
  it('are one Tab stop: the checked choice', () => {
    const html = renderToStaticMarkup(<Segmented label="Theme" value="dark" options={options} onChange={() => undefined}/>);
    expect(attribute(tag(html, /<button[^>]*>Light</), 'tabindex')).toBe('-1');
    expect(attribute(tag(html, /<button[^>]*>Dark</), 'tabindex')).toBe('0');
  });
  it('move with the arrow keys to the next or the previous choice, wrapping; no other key chooses', () => {
    const values = ['PT', 'EN'];
    expect(arrowChoice(values, 'PT', 'ArrowRight')).toBe('EN');
    expect(arrowChoice(values, 'PT', 'ArrowDown')).toBe('EN');
    expect(arrowChoice(values, 'PT', 'ArrowLeft')).toBe('EN');
    expect(arrowChoice(values, 'EN', 'ArrowRight')).toBe('PT');
    expect(arrowChoice(values, 'EN', 'ArrowUp')).toBe('PT');
    for (const key of ['Enter', ' ', 'Tab', 'Home', 'a']) expect(arrowChoice(values, 'PT', key)).toBeNull();
  });
});

describe('APPV2 Minha conta returns focus to what opened it (FRONTEND-UX-6f)', () => {
  /** A page of controls: the one focused, the page's body; a frame runs at once. */
  class Control { isConnected = true; readonly focus = vi.fn(); }
  const page = (focused: Control | null) => {
    const body = new Control(), view = { body, activeElement: focused ?? body as Control };
    vi.stubGlobal('HTMLElement', Control); vi.stubGlobal('document', view); vi.stubGlobal('requestAnimationFrame', (run: () => void) => { run(); return 0; });
    return view;
  };
  const close = (view: { body: Control; activeElement: Control }, trigger: Control, moved: Control | null = null) => {
    // The dialog had focus and is gone: focus is nowhere, unless the person moved it.
    view.activeElement = moved ?? view.body;
    closeAccount(); returnFromAccount(trigger as unknown as HTMLElement);
  };
  it('to the Portfolio\'s "View execution history" that opened it, not the wallet menu\'s button (nor a section chosen inside it)', () => {
    const link = new Control(), tab = new Control(), trigger = new Control(), view = page(link);
    openAccount('history');
    view.activeElement = tab; openAccount('wallets');
    close(view, trigger);
    expect(tab.focus).not.toHaveBeenCalled();
    expect(link.focus).toHaveBeenCalledWith({ preventScroll: true }); expect(trigger.focus).not.toHaveBeenCalled();
  });
  it('to the wallet menu\'s button when what opened it is gone (the menu\'s own item)', () => {
    const item = new Control(), trigger = new Control(), view = page(item);
    openAccount('general'); item.isConnected = false;
    close(view, trigger);
    expect(trigger.focus).toHaveBeenCalledWith({ preventScroll: true });
  });
  it('never pulls focus back from where the person moved it', () => {
    const link = new Control(), trigger = new Control(), elsewhere = new Control(), view = page(link);
    openAccount('history');
    close(view, trigger, elsewhere);
    expect(link.focus).not.toHaveBeenCalled(); expect(trigger.focus).not.toHaveBeenCalled();
  });
});

describe('APPV2 phone drawer (FRONTEND-UX-2)', () => {
  const page = (layer: boolean) => ({ querySelector: (selector: string) => (layer && selector === '[data-appv2-layer]' ? {} : null) });
  const inside = (dialog: boolean) => ({ closest: (selector: string) => (dialog && selector === 'dialog[open]' ? {} : null) }) as unknown as EventTarget;
  it('leaves Escape to the wallet menu or Minha conta opened over it, wherever the key comes from', () => {
    expect(drawerLeavesEscape(inside(false), page(true))).toBe(true);
    expect(drawerLeavesEscape(null, page(true))).toBe(true);
  });
  it('leaves Escape to an open dialog the key comes from', () => expect(drawerLeavesEscape(inside(true), page(false))).toBe(true));
  it('closes on Escape when nothing is open over it', () => {
    expect(drawerLeavesEscape(inside(false), page(false))).toBe(false);
    expect(drawerLeavesEscape(null, page(false))).toBe(false);
  });
});

/** A shell's view, as much of it as these areas draw (every action is inert). */
const noop = () => undefined;
const workflow = { workflowId: 'w1', revision: 0, nodes: [], resourceEdges: [] };
const view = (area: string, pathname: string) => ({ area, pathname, interactive: true, tab: 'Build', workflowName: 'Your Workflow', steps: 0, plan: [], workflow, proposal: null,
  draft: '', setDraft: noop, setTab: noop, newConversation: noop, openConversation: noop, forgetConversation: noop, saveWorkflow: noop, saveStatus: null,
  conversation: { threadId: 'cnv_a', messages: [], clarification: () => null, busy: false, question: null, automation: null, phase: null, submit: async () => undefined },
  savedPlans: { items: null, loading: false, open: noop, reopen: async () => false, owner: null, overview: () => ({ count: 0, steps: [], networks: [], state: 'empty', attention: [], drafts: 0, invalid: false }) },
  topBar: () => null, notices: null, chat: <aside className="copilot">conversation</aside>, body: <main id="workspace">stage</main>, footer: null, mobilePane: undefined,
  wallets: { evm: null, solana: null }, page: () => null, portfolio: null, walletNetwork: null, manualSimulation: false, workflowStarted: false }) as unknown as ShellView;
const shell = (area: string, pathname: string) => renderToStaticMarkup(<EditorChromeProvider value={{ stepper: null }}><AppV2Shell view={view(area, pathname)}/></EditorChromeProvider>);

describe('APPV2 skip link and main column (FRONTEND-UX-4)', () => {
  it('in every area, "Skip to workspace" leads to the main column, which takes focus from it and is no Tab stop', () => {
    for (const [area, pathname] of [['chat', '/app'], ['editor', '/app'], ['secondary', '/app/automations']] as const) {
      const html = shell(area, pathname);
      expect(attribute(tag(html, /<a[^>]*>Skip to workspace<\/a>/), 'href'), area).toBe('#appv2-main');
      expect(html.match(/ id="appv2-main"/g), area).toHaveLength(1);
      expect(attribute(tag(html, /<div id="appv2-main"[^>]*>/), 'tabindex'), area).toBe('-1');
    }
  });
});

describe('APPV2 sidebar separator (FRONTEND-UX-14)', () => {
  it('states a value within its range, beside the page and collapsed to the rail', () => {
    for (const collapsed of [false, true]) {
      h.collapsed = collapsed;
      const separator = tag(shell('secondary', '/app/automations'), /<div[^>]*role="separator"[^>]*>/);
      const [min, max, now] = ['aria-valuemin', 'aria-valuemax', 'aria-valuenow'].map(name => Number(attribute(separator, name)));
      expect(now, String(collapsed)).toBe(collapsed ? SIDEBAR.rail : SIDEBAR.initial);
      expect(now).toBeGreaterThanOrEqual(min!); expect(now).toBeLessThanOrEqual(max!);
    }
  });
});

describe('APPV2 saved plans at the start of a conversation (FRONTEND-UX-14)', () => {
  it('its control discloses the plans that follow it: expanded or not, and no menu announced', () => {
    const control = tag(renderToStaticMarkup(<ChatStart view={view('chat', '/app')}/>), /<button[^>]*aria-label="Use a saved plan"[^>]*>/);
    expect(attribute(control, 'aria-expanded')).toBe('false');
    expect(control).not.toContain('aria-haspopup');
  });
});

describe('APPV2 card settings keep keyboard focus only (FRONTEND-UX-3, final review)', () => {
  it('a pointer press outside the held control lets it go; a press inside keeps it', async () => {
    const { heldAfterPointer } = await import('./settings-select');
    const inner = {} as Node, outer = {} as Node;
    const held = { element: { contains: (other: Node | null) => other === inner }, setting: 'INPUT:Recipient' };
    expect(heldAfterPointer(held, inner as unknown as EventTarget)).toBe(held);
    expect(heldAfterPointer(held, outer as unknown as EventTarget)).toBeNull();
    expect(heldAfterPointer(held, null)).toBeNull();
    expect(heldAfterPointer(null, inner as unknown as EventTarget)).toBeNull();
  });
});

describe('V2 signature shortcuts', () => {
  for (const language of ['EN', 'PT'] as const) it('shares one count and links to the existing Automations run list in ' + language, () => {
    for (const pendingSignatures of [0, 1, 2]) {
      const current = { ...view('chat', '/app'), pendingSignatures };
      const html = renderToStaticMarkup(<LocaleProvider initialLanguage={language}><AppV2Locale><EditorChromeProvider value={{ stepper: null }}>
        <AppV2Shell view={current}/></EditorChromeProvider></AppV2Locale></LocaleProvider>);
      const label = language === 'PT' ? ['1 assinatura pendente', '2 assinaturas pendentes'] : ['1 pending signature', '2 pending signatures'];
      const href = 'href="/app/automations?pending=signatures"';
      if (pendingSignatures === 0) { expect(html).not.toContain(href); expect(html).not.toContain(label[0]); continue; }
      expect(html.split(href)).toHaveLength(3);
      expect(html).toContain('aria-label="' + label[pendingSignatures - 1] + '">' + pendingSignatures + '</span>');
      expect(html).toContain('>' + label[pendingSignatures - 1] + '</a>');
    }
  });
});
