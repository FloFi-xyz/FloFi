// SPDX-License-Identifier: AGPL-3.0-only
// APPV2: the conversation and the Canvas side by side. Opening and closing is presentation (both stay mounted, one conversation element);
// "Adicionar passo" lists only what the Canvas offers; "Repetir" presses the existing Simulate and nothing else, and never a closed control.
import { readFileSync as readCss } from 'node:fs';
import { useContext } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ShellView } from '../components/app-shell';
import type { CanvasHeadAction } from '../components/workflow-canvas';
import { EditorChromeProvider } from '../components/editor-chrome';
import { CHAT, canvasState, closeCanvas, dragChatTo, editPlan, openCanvas, repeatPlan, repeatRequestedAt, resetCanvasState, setChatCollapsed, setChatWidth } from './canvas-state';
import { CopilotPresentationContext } from '../components/copilot-panel';
import { UnlessCanvasHosts } from '../components/canvas-step-action';
import { EditorArea, menuRows, planValue, pressSimulate, repeatMayPress, repeatTick, shareValue } from './editor';

// A server render reads the store's first state (closed); these tests draw the state the store holds.
vi.mock('./canvas-state', async original => { const actual = await original<typeof import('./canvas-state')>(); return { ...actual, useCanvasState: () => actual.canvasState() }; });

afterEach(resetCanvasState);
const offered = (...ids: string[]): CanvasHeadAction[] => ids.map(action => ({ action, label: action, disabled: false, add: () => undefined }));
const names = (rows: ReturnType<typeof menuRows>) => rows.map(group => `${group.title}: ${group.rows.map(row => row.map(item => item.action).join('+')).join(', ')}`);
const name = (action: string) => ({ swap: 'Trocar', bridge: 'Levar para outra rede', pool: 'Liquidez', supply: 'Emprestar', withdraw: 'Sacar', stocks: 'Ações de empresas' } as Record<string, string>)[action] ?? action;

describe('APPV2 add step menu', () => {
  it('groups the Canvas\'s own actions as the board does, pairing lend with withdraw and borrow with repay', () => {
    expect(names(menuRows(offered('swap', 'bridge', 'transfer', 'batch', 'pool', 'supply', 'withdraw', 'borrow', 'repay', 'stocks'), '', name)))
      .toEqual(['Move: swap, bridge, transfer, batch', 'Yield: pool, supply+withdraw, borrow+repay', 'More: stocks']);
  });
  it('never lists an action the Canvas does not offer', () => {
    expect(names(menuRows(offered('swap', 'supply'), '', name))).toEqual(['Move: swap', 'Yield: supply']);
    expect(menuRows([], '', name)).toEqual([]);
    // BUILD-FLOFI-AUTOMATION-CANVAS-001: the Canvas's Automation card is offered by this application's own "Add step" menu (where the Canvas
    // offers it: automations enabled), under More, and by no row where it does not.
    expect(names(menuRows(offered('swap', 'stocks', 'automation'), '', name))).toEqual(['Move: swap', 'More: stocks, automation']);
    expect(names(menuRows(offered('swap', 'automation'), '', name))).toEqual(['Move: swap', 'More: automation']);
    expect(names(menuRows(offered('swap', 'stocks'), '', name))).toEqual(['Move: swap', 'More: stocks']);
  });
  it('narrows by the shown name, ignoring case and accents', () => {
    expect(names(menuRows(offered('swap', 'bridge', 'pool', 'supply', 'withdraw', 'stocks'), 'acoes', name))).toEqual(['More: stocks']);
    expect(names(menuRows(offered('swap', 'bridge', 'pool', 'supply', 'withdraw'), 'SAC', name))).toEqual(['Yield: withdraw']);
    expect(menuRows(offered('swap'), 'zzz', name)).toEqual([]);
  });
});

describe('APPV2 repeat', () => {
  const footer = (button: { disabled: boolean; click(): void } | null) => ({ querySelector: (selector: string) => {
    expect(selector).toBe('button[data-lifecycle-action="simulate"], button[data-lifecycle-action="workflow-run"]');
    return button;
  } }) as unknown as ParentNode;
  it('presses the footer\'s Simulate once it is enabled', () => {
    const click = vi.fn();
    expect(pressSimulate(footer({ disabled: false, click }))).toBe(true);
    expect(click).toHaveBeenCalledTimes(1);
  });
  it('presses nothing while Simulate is closed or absent', () => {
    const click = vi.fn();
    expect(pressSimulate(footer({ disabled: true, click }))).toBe(false);
    expect(pressSimulate(footer(null))).toBe(false);
    expect(pressSimulate(null)).toBe(false);
    expect(click).not.toHaveBeenCalled();
  });
  it('asks for a simulation only after the plan was restored; a failed read changes nothing', async () => {
    await repeatPlan(async () => false, 'a1');
    expect(canvasState()).toMatchObject({ open: false, repeat: null });
    await editPlan(async () => true, 'a1');
    expect(canvasState()).toMatchObject({ open: true, repeat: null });
    closeCanvas();
    await repeatPlan(async () => true, 'a1');
    // A plan being repeated is followed in the conversation: the Canvas stays closed.
    expect(canvasState()).toMatchObject({ open: false, repeat: 'a1' });
  });
});

describe('APPV2 "Repetir" respects what only the owner starts, what already ran, and the person\'s later choice (final review)', () => {
  it('presses nothing for a simulation only the owner starts (FIX-07), for a plan that ran or may have run, or for a stale request', () => {
    const now = 1_000_000;
    expect(repeatMayPress({ manualSimulation: false, workflowStarted: false }, now - 1_000, now)).toBe(true);
    expect(repeatMayPress({ manualSimulation: true, workflowStarted: false }, now - 1_000, now)).toBe(false);
    // Re-review (flofi-workflow 3, 4): each tick counts the wait from the request itself, and presses nothing once it is over.
    const free = { manualSimulation: false, workflowStarted: false }, press = vi.fn(() => true), offered = vi.fn(() => false);
    expect(repeatTick(free, now - 1_000, now, press)).toBe('pressed');
    expect(repeatTick(free, now - 1_000, now, offered)).toBe('wait');
    // A request 10 s old when the Editor shows it is over 3 s later (not 12 s after the Editor appeared).
    press.mockClear();
    expect(repeatTick(free, now - 10_000, now + 3_000, press)).toBe('settle');
    expect(repeatTick({ ...free, workflowStarted: true }, now - 1_000, now, press)).toBe('settle');
    expect(repeatTick({ ...free, manualSimulation: true }, now - 1_000, now, press)).toBe('settle');
    expect(press).not.toHaveBeenCalled();
    expect(repeatMayPress({ manualSimulation: false, workflowStarted: true }, now - 1_000, now)).toBe(false);
    expect(repeatMayPress({ manualSimulation: false, workflowStarted: false }, now - 13_000, now)).toBe(false);
  });
  it('records when a repeat was asked for, and choosing Editar ends a repeat still pending', async () => {
    const before = Date.now();
    await repeatPlan(async () => true, 'a1');
    expect(repeatRequestedAt()).toBeGreaterThanOrEqual(before);
    await editPlan(async () => true, 'a1');
    expect(canvasState()).toMatchObject({ open: true, repeat: null });
    // Even when the plan's read fails, the person chose to edit: the earlier repeat is not pressed later.
    await repeatPlan(async () => true, 'a1');
    await editPlan(async () => false, 'a1');
    expect(canvasState().repeat).toBeNull();
  });
});

describe('APPV2 conversation column beside the Canvas', () => {
  it('resizes within its range and collapses when dragged past its narrowest; reopening restores the width it had', () => {
    openCanvas();
    dragChatTo(400);
    expect(canvasState()).toMatchObject({ chatWidth: 400, chatCollapsed: false });
    dragChatTo(9999);
    expect(canvasState().chatWidth).toBe(CHAT.max);
    dragChatTo(CHAT.collapseBelow + 1);
    expect(canvasState()).toMatchObject({ chatWidth: CHAT.min, chatCollapsed: false });
    setChatWidth(432);
    // A drag from 432 passes the narrowest width on its way to collapsing: the width kept is the one the drag began from.
    dragChatTo(300, 432); dragChatTo(CHAT.collapseBelow - 1, 432);
    expect(canvasState()).toMatchObject({ chatWidth: 432, chatCollapsed: true });
    setChatCollapsed(false);
    expect(canvasState()).toMatchObject({ chatWidth: 432, chatCollapsed: false });
  });
  it('is presentation only: collapsing or resizing changes neither the Canvas being open nor a repeat in progress', async () => {
    await repeatPlan(async () => true, 'a1');
    openCanvas();
    setChatCollapsed(true); setChatWidth(300);
    expect(canvasState()).toMatchObject({ open: true, repeat: 'a1' });
  });
  it('closing the Canvas returns to the conversation, and the next open shows it beside the Canvas again at its width', () => {
    openCanvas(); setChatWidth(400); setChatCollapsed(true);
    closeCanvas();
    expect(canvasState()).toMatchObject({ open: false, chatCollapsed: false, chatWidth: 400 });
  });
});

/** Stands for the shell's conversation panel: it draws what the presentation adds after its last message, as the panel does. */
function Chat() { const presentation = useContext(CopilotPresentationContext); return <aside className="copilot">conversation-node{presentation?.reviews ? ' reviews-shown' : ''}{presentation?.after}</aside>; }

describe('APPV2 conversation and Canvas', () => {
  const base = { area: 'editor', tab: 'Build', steps: 1, workflowName: 'Weekly ETH', workflow: { workflowId: 'w1' }, saveWorkflow: () => undefined, conversation: { phase: 'READY_TO_REVIEW' },
    plan: [{ nodeId: 'n1', action: 'Swap', provider: 'Uniswap', chain: 'Base (8453)', amount: '0.001 ETH', pair: 'ETH → USDC' }],
    savedPlans: { overview: () => ({ count: 1, steps: [], networks: ['Base'], state: 'configured', attention: [], drafts: 0, invalid: false }) },
    chat: <Chat/>, body: <main>stage-node</main>, footer: <footer className="summary-bar">footer-node</footer>, saveStatus: null };
  const render = (values: object = {}) => renderToStaticMarkup(<EditorChromeProvider value={{ stepper: <nav>stepper-node</nav> }}>
    <EditorArea view={{ ...base, ...values } as unknown as ShellView} title="Weekly ETH"/></EditorChromeProvider>);
  const once = (html: string, ...nodes: string[]) => { for (const node of nodes) expect(html.split(node), node).toHaveLength(2); };
  it('keeps one conversation, one stage and one footer, whether the Canvas is open or closed', () => {
    for (const open of [false, true]) {
      if (open) openCanvas(); else closeCanvas();
      const html = render();
      expect(html).toContain(`data-canvas="${open ? 'open' : 'closed'}"`);
      once(html, 'conversation-node', 'stage-node', 'footer-node', 'stepper-node');
      expect(html).toContain('Open canvas'); expect(html).toContain('aria-label="Close canvas"');
    }
  });
  it('without the Canvas, closes the conversation with the plan: its steps as their cards state them, and the stage\'s existing footer', () => {
    closeCanvas();
    const html = render();
    const plan = html.slice(html.indexOf('conversation-node'), html.indexOf('</aside>'));
    for (const text of ['PLAN', '1 step', 'Base', 'Swap', 'Uniswap · Base', '0.001 ETH → USDC', 'Edit on the canvas', 'footer-node', 'reviews-shown']) expect(plan).toContain(text);
    // The Canvas keeps its place (hidden, inert) while Create is the stage: the plan card does not hold it.
    expect(plan).not.toContain('stage-node');
    expect(html).toMatch(/<section[^>]*aria-label="Plan canvas"[^>]*inert=""/);
  });
  it('without the Canvas, a stage that is not the Canvas (Simulate, Execute) is shown inside the plan, with its own panels and actions', () => {
    closeCanvas();
    for (const tab of ['Simulate', 'Execute']) {
      const html = render({ tab });
      const plan = html.slice(html.indexOf('conversation-node'), html.indexOf('</aside>'));
      expect(plan).toContain('stage-node'); expect(plan).toContain('footer-node');
      once(html, 'stage-node', 'footer-node');
    }
  });
  it('without the Canvas, the footer keeps its action until a row of the plan really shows one', () => {
    closeCanvas();
    const footer = <UnlessCanvasHosts hosted><button type="button">way-on</button></UnlessCanvasHosts>;
    const run = (visual: string) => ({ footer, chatExecution: { active: 'n1', links: new Map(), steps: [], nodes: { n1: { visual, text: { key: 'Waiting', args: [] } } } } });
    // The next request needs a new simulation: no row holds a button, so the footer does.
    expect(render(run('active'))).toContain('way-on');
    const waiting = render(run('wallet'));
    expect(waiting).toContain('chat-step-action'); expect(waiting).not.toContain('way-on');
  });
  it('states an execution status on the plan only from the execution\'s own state', () => {
    closeCanvas();
    expect(render()).not.toContain('planPill');
    expect(render({ conversation: { phase: 'AWAITING_WALLET' } })).toContain('Awaiting signature');
    expect(render({ conversation: { phase: 'COMPLETED' } })).toContain('Completed');
  });
  it('beside the Canvas, the conversation holds no plan card and the footer closes the Canvas column', () => {
    openCanvas();
    const html = render();
    const chat = html.slice(html.indexOf('conversation-node'), html.indexOf('</aside>'));
    for (const absent of ['PLAN', 'footer-node', 'stage-node', 'reviews-shown']) expect(chat).not.toContain(absent);
    expect(html).not.toMatch(/<section[^>]*aria-label="Plan canvas"[^>]*inert=""/);
    expect(html).toMatch(/<div class="[^"]*headActions[^"]*" inert=""/);
  });
  it('collapsed beside the Canvas, the conversation stays mounted (inert) and a control reopens it; the same messages, stage and footer', () => {
    openCanvas(); setChatCollapsed(true);
    const html = render();
    expect(html).toContain('data-chat="collapsed"');
    expect(html).toMatch(/<section[^>]*aria-label="Conversation"[^>]*inert=""/);
    expect(html).toContain('aria-label="Show conversation"'); expect(html).toContain('role="separator"');
    once(html, 'conversation-node', 'stage-node', 'footer-node');
    // Without the Canvas the conversation is the page: never hidden, whatever was chosen beside it.
    closeCanvas();
    const alone = render();
    expect(alone).not.toContain('data-chat="collapsed"'); expect(alone).not.toContain('role="separator"');
    expect(alone).not.toMatch(/<section[^>]*aria-label="Conversation"[^>]*inert=""/);
  });
  it('the edge beside the Canvas states a value within its range, collapsed or not (FRONTEND-UX-14)', () => {
    openCanvas();
    for (const collapsed of [false, true]) {
      setChatCollapsed(collapsed);
      const separator = /<div[^>]*role="separator"[^>]*>/.exec(render())![0];
      const [min, max, now] = ['aria-valuemin', 'aria-valuemax', 'aria-valuenow'].map(name => Number(new RegExp(` ${name}="([^"]*)"`).exec(separator)![1]));
      expect(now, String(collapsed)).toBe(collapsed ? 0 : CHAT.initial);
      expect(now).toBeGreaterThanOrEqual(min!); expect(now).toBeLessThanOrEqual(max!);
    }
  });
  it('BUILD-FLOFI-PRODUCT-FIX-004 (P04): lists the steps the chat drafted after the plan\'s own, each with its amount still to set', () => {
    closeCanvas();
    const drafts = [{ id: 'action-setup-2', action: 'Bridge', provider: '', chain: 'Solana → Base', amount: null, pair: 'USDC → USDC' },
      { id: 'action-setup-3', action: 'Supply', provider: 'Aave V3', chain: 'Base', amount: null, pair: undefined }];
    const html = render({ drafts });
    const plan = html.slice(html.indexOf('conversation-node'), html.indexOf('</aside>'));
    expect(plan).toContain('3 steps');
    expect(plan.split('data-draft=""')).toHaveLength(3);
    expect(plan.split('Amount to set')).toHaveLength(3);
    expect(plan.indexOf('Swap')).toBeLessThan(plan.indexOf('Bridge')); expect(plan.indexOf('Bridge')).toBeLessThan(plan.indexOf('Supply'));
    // Only drafted steps: the card still shows them, in order, and states no amount for any.
    const only = render({ steps: 0, plan: [], savedPlans: { overview: () => ({ count: 0, steps: [], networks: [], state: 'draft', attention: [], drafts: 0, invalid: false }) }, drafts });
    expect(only).toContain('2 steps'); expect(only.split('Amount to set')).toHaveLength(3);
  });
  it('MASTER-003 P10: each step of the plan carries its provider\'s mark; a bridge names its router until a route is selected, then that route, and follows it', () => {
    closeCanvas();
    const steps = (route: string | null) => [{ nodeId: 'n1', action: 'Swap', provider: 'Uniswap', chain: 'Base (8453)', amount: '1 USDC', pair: 'USDC → ETH' },
      { nodeId: 'n2', action: 'Bridge', provider: 'Universal Router', route, chain: 'Base (8453) → Solana', amount: '20 USDC', pair: 'USDC → SOL' },
      { nodeId: 'n3', action: 'Send', provider: 'Wallet send', chain: 'Base (8453)', amount: '1 USDC', pair: undefined }];
    const rows = (route: string | null) => { const html = render({ plan: steps(route), workflow: { workflowId: 'w1', nodes: [] } }); return [...html.matchAll(/<li class="[^"]*planStep[^"]*".*?<\/li>/g)].map(match => match[0]); };
    const waiting = rows(null);
    expect(waiting.map(row => /data-provider="([^"]*)"/.exec(row)?.[1])).toEqual(['Uniswap', 'none', 'none']);
    expect(waiting[0]).toContain('src="/brand/crypto/tokens/uni.svg"'); expect(waiting[1]).toContain('Universal Router · Base → Solana');
    const relay = rows('Relay'), mayan = rows('Mayan');
    expect(relay[1]).toContain('data-provider="Relay"'); expect(relay[1]).toContain('Relay · Base → Solana'); expect(relay[1]).not.toContain('Universal Router');
    expect(mayan[1]).toContain('data-provider="Mayan"'); expect(mayan[1]).toContain('Mayan · Base → Solana'); expect(mayan[1]).not.toContain('Relay');
    // A drafted step states no provider it does not have.
    const draft = render({ steps: 0, plan: [], workflow: { workflowId: 'w1', nodes: [] }, drafts: [{ id: 'd1', action: 'Bridge', provider: '', chain: 'Solana → Base', amount: null, pair: 'USDC → USDC' }],
      savedPlans: { overview: () => ({ count: 0, steps: [], networks: [], state: 'draft', attention: [], drafts: 0, invalid: false }) } });
    expect(draft).toContain('data-provider="none"');
  });
  it('an empty plan shows no plan card', () => {
    closeCanvas();
    const html = render({ steps: 0, plan: [] });
    expect(html).not.toContain('PLAN'); expect(html).not.toContain('footer-node');
  });
  it('writes a step\'s amount and pair as one value', () => {
    expect(planValue('0.001 ETH', 'ETH → USDC')).toBe('0.001 ETH → USDC');
    expect(planValue('2 USDC', undefined)).toBe('2 USDC');
    expect(planValue('—', 'SOL/USDC')).toBe('SOL/USDC');
    expect(planValue('100 USDC', 'Base → Solana')).toBe('100 USDC · Base → Solana');
    // BUILD-FLOFI-UX-POLISH-001 (P02): the amount as it is shown, with the same pair, also where its short form has a unit of its own.
    expect(planValue('0.123456789 ETH', 'ETH → USDC', '0,123457 ETH')).toBe('0,123457 ETH → USDC');
    // A ceiling is never written as less than it is.
    expect(render({ steps: 1, plan: [{ nodeId: 'n1', action: 'Repay', provider: 'Aave', chain: 'Base (8453)', amount: '50.12344 USDC', ceiling: true, pair: undefined }] })).toContain('50.1235 USDC');
    expect(planValue('1234567.89 USDC', 'USDC → ETH', '1,23457 mi USDC')).toBe('1,23457 mi USDC → ETH');
  });
});

// V2-UX-TRANSFERS-002: the action picker's non-interactive group headings (Move · Yield · More) take a muted secondary color distinct from the
// selectable rows, in both themes; the rows keep their colors.
describe('V2-UX-TRANSFERS-002 action picker headings', () => {
  const css = readCss(new URL('./editor.module.css', import.meta.url), 'utf8');
  it('colors the headings (text and icon) apart from the rows, light and dark, and leaves the rows as they were', () => {
    expect(css).toContain('.menuTitle { display: flex; align-items: center; gap: 6px; margin: 8px 12px 2px; font: var(--v2-text-label); color: var(--edge-label); }');
    expect(css).toContain(':global(:root[data-theme="dark"]) .menuTitle { color: color-mix(in srgb, var(--v2-muted) 78%, var(--v2-paper)); }');
    expect(css).toContain('background: transparent; color: var(--v2-ink);');
    expect(css).toMatch(/\.menuIcon \{[^}]*color: var\(--v2-muted\)/);
  });
});

// V2-UX-TRANSFERS-002 (#5): Execute's Workflow progress card — the run panel is the card's content (no frame within the frame, as on Simulate),
// its word facts wrap in the card's sans, and the card's own actions stay in view at its bottom while the steps scroll.
describe('V2-UX-TRANSFERS-002 Workflow progress card', () => {
  const css = readCss(new URL('./editor.module.css', import.meta.url), 'utf8');
  it('drops the nested panel frame, keeps long values inside the card and keeps the card actions reachable', () => {
    expect(css).toContain('.editor .stage :global(.canvas-review-dock > .review-block-host > .editor-workflow-run.panel:not(.editor-review-block)) {\n  margin: 0; padding: 0; border: 0;');
    expect(css).toContain('.editor .stage :global(.canvas-review-dock .editor-workflow-run .editor-run-facts dd) { min-width: 0; font-family: var(--v2-font-sans); overflow-wrap: anywhere; }');
    expect(css).toContain('canvas-review-dock > .review-block-host > .execution-status-actions) {\n  position: sticky; bottom: 0;');
  });
});

describe('BUILD-FLOFI-RELIABILITY-FIX-001 (P06): Execute\'s result panel stays inside its column', () => {
  const css = readCss(new URL('./editor.module.css', import.meta.url), 'utf8');
  it('the run timeline keeps its height, the panel follows it, the stage scrolls inside itself and long values wrap', () => {
    expect(css).toContain('.editor .stage :global(.workflow-workspace) > :global(.execute-workspace):has(> :global(.execution-status-panel)) { overflow: hidden auto; overscroll-behavior: contain; scrollbar-gutter: stable; }');
    expect(css).toContain('.editor .stage :global(.workflow-workspace .execute-workspace):has(> :global(.execution-status-panel)) > :global(.execute-workspace-grid) { flex: none; min-height: auto; }');
    expect(css).toContain(':is(:global(.execution-plan), :global(.execution-status-panel)) { box-sizing: border-box; min-width: 0; max-width: 100%; overflow-wrap: anywhere; }');
    // The rules come after the grid's shrinking rule they correct (same specificity: order decides).
    expect(css.indexOf('> :global(.execute-workspace-grid) { flex: none; min-height: auto; }'))
      .toBeGreaterThan(css.indexOf(':is(:global(.simulate-workspace-grid), :global(.execute-workspace-grid)) { flex: 1; min-height: 0;'));
  });
});

describe('BUILD-FLOFI-PRODUCT-RELIABILITY-001', () => {
  it('writes a part of a delivery once, with its pair, in the page\'s language', () => {
    expect(shareValue(5_000, '0.0005 WETH → USDC', 'WETH → USDC', 'EN')).toBe('50% ≈ 0.0005 WETH → USDC');
    expect(shareValue(1_250, '0,0005 WETH → USDC', 'WETH → USDC', 'PT')).toBe('12,5% ≈ 0,0005 WETH → USDC');
    expect(shareValue(5_000, null, 'WETH → USDC', 'EN')).toBe('50% · WETH → USDC'); expect(shareValue(5_000, null, '', 'EN')).toBe('50%');
  });
});
