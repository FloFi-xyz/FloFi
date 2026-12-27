// SPDX-License-Identifier: AGPL-3.0-only
// KAN-146: the Chat and the Canvas opened from an automation's proposal say, in one line, which automation, date and operation it is and where it stands.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ShellView } from '../components/app-shell';
import type { ApprovalOrigin } from '../platform/approve';
import { EditorChromeProvider } from '../components/editor-chrome';
import { AutomationOriginContext, occurrenceDate } from './automation-reference';
import { closeCanvas, openCanvas, resetCanvasState } from './canvas-state';
import { EditorArea } from './editor';
import { portugueseAppV2 } from '../i18n/pt-appv2';

const f = vi.hoisted(() => ({ language: 'PT' as 'EN' | 'PT' }));
vi.mock('../i18n/locale', async original => {
  const actual = await original<typeof import('../i18n/locale')>();
  return { ...actual, useLocale: () => ({ language: f.language, t: (text: string, ...values: (string | number)[]) => f.language === 'PT' && portugueseAppV2[text] || actual.translate(f.language, text, ...values) }) };
});
vi.mock('./canvas-state', async original => { const actual = await original<typeof import('./canvas-state')>(); return { ...actual, useCanvasState: () => actual.canvasState() }; });
afterEach(() => { f.language = 'PT'; resetCanvasState(); });

const origin: ApprovalOrigin = { name: 'Compra recorrente de cbBTC', dueAt: '2026-12-27T15:00:00.000Z', timezone: 'America/Sao_Paulo' };
const view = (phase: string, plan = [{ nodeId: 'n1', action: 'Swap', provider: 'Uniswap', chain: 'Base (8453)', amount: '1 USDC', pair: 'USDC → cbBTC' }]) => ({ area: 'editor', tab: 'Build', steps: plan.length, workflowName: '', workflow: { workflowId: 'w1' },
  saveWorkflow: () => undefined, conversation: { phase }, plan, savedPlans: { overview: () => ({ count: plan.length, steps: [], networks: ['Base'], state: 'configured', attention: [], drafts: 0, invalid: false }) },
  chat: null, body: <main>stage</main>, footer: <footer>footer</footer>, saveStatus: null }) as unknown as ShellView;
const render = (from: ApprovalOrigin | null, shown: ShellView) => renderToStaticMarkup(<AutomationOriginContext.Provider value={from}><EditorChromeProvider value={{ stepper: null }}><EditorArea view={shown} title="Plano"/></EditorChromeProvider></AutomationOriginContext.Provider>);
/** The two places of the line, as plain text. */
const lines = (html: string) => Object.fromEntries([...html.matchAll(/<p [^>]*data-automation-reference="(\w+)"[^>]*>(.*?)<\/p>/g)].map(([, place, inner]) => [place, inner!.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|')]));

describe('KAN-146 where the opened proposal came from', () => {
  it('names the automation, network, operation and date on both sides, with one state beside the Canvas', () => {
    openCanvas();
    const shown = lines(render(origin, view('AWAITING_EXECUTION_CONFIRMATION')));
    expect(shown.canvas).toBe(shown.chat); expect(shown.chat).toBe('|Compra recorrente de cbBTC|Base · 1 USDC → cbBTC|27/12 12:00|Pronto para autorizar|');
  });
  it('keeps it after returning to the conversation, where the plan card already says the state', () => {
    openCanvas(); closeCanvas();
    expect(lines(render(origin, view('EXECUTING'))).chat).toBe('|Compra recorrente de cbBTC|Base · 1 USDC → cbBTC|27/12 12:00|');
  });
  it.each([['REVIEW_AVAILABLE', 'Waiting for your review', 'Aguardando sua revisão'], ['AWAITING_WALLET', 'Awaiting signature', 'Aguardando assinatura'], ['UNCERTAIN', 'Checking status', 'Verificando o status'], ['COMPLETED', 'Completed', 'Concluído'], ['FAILED', 'Failed', 'Falhou']])('says %s in both languages', (phase, label, portuguese) => {
    openCanvas();
    for (const [language, text] of [['EN', label], ['PT', portuguese]] as const) { f.language = language; expect(lines(render(origin, view(phase))).canvas).toContain(`|${text}|`); }
  });
  it.each(['READY_TO_REVIEW', 'AUTHORING'])('names no state while there is no Review to look at (%s)', phase => { openCanvas(); expect(lines(render(origin, view(phase))).canvas).toBe('|Compra recorrente de cbBTC|Base · 1 USDC → cbBTC|27/12 12:00|'); });
  it('says nothing for a workflow that came from no automation', () => { openCanvas(); expect(lines(render(null, view('REVIEW_AVAILABLE')))).toEqual({}); });
  it('reads the date on the clock of the automation, and an unknown zone never hides it', () => {
    expect(occurrenceDate({ dueAt: '2026-12-28T01:30:00.000Z', timezone: 'America/Sao_Paulo' }, 'EN')).toBe('27 Dec 22:30');
    expect(occurrenceDate({ dueAt: '2026-12-28T01:30:00.000Z', timezone: 'Nowhere/None' }, 'PT')).toBe('2026-12-28 01:30');
  });
});
