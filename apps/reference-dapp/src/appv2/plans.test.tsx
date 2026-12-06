// SPDX-License-Identifier: AGPL-3.0-only
// APPV2: Saved plans lists only what the person saved and named to run again. It is not the execution history, it keeps the board's shape
// in every state, and before a read answers it states nothing that read would have to say (no step count, summary or schedule is invented).
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { OwnerWorkflow } from '../domain/saved-workflow';
import type { WorkflowNavigation } from '../components/saved-workflows';
import type { ShellView } from '../components/app-shell';
import { EMPTY_EDITOR_OVERVIEW } from '../domain/editor-overview';
import { SavedPlans } from './plans';

vi.mock('../app/workflow-action', () => ({ openWorkflow: vi.fn(() => new Promise(() => undefined)) }));
vi.mock('../app/automation-action', () => ({ automationOverview: vi.fn(() => new Promise(() => undefined)) }));
vi.mock('../app/dashboard-reads', () => ({ dashboardSnapshot: vi.fn(() => new Promise(() => undefined)) }));

const noop = () => undefined;
const item = (workflowId: string, name: string | null, values: Partial<OwnerWorkflow> = {}): OwnerWorkflow => ({ workflowId, name, saved: true, version: 1, updatedAt: '2026-12-01T10:00:00.000Z',
  runCount: 0, lastRunId: null, lastStatus: null, hasEvidence: false, ...values });
const plans: ShellView['savedPlans'] = { items: null, loading: false, open: noop, reopen: async () => false, owner: null, overview: () => EMPTY_EDITOR_OVERVIEW };
const render = (nav: Partial<WorkflowNavigation>) => renderToStaticMarkup(<SavedPlans label="Saved plans" plans={plans} nav={{ busy: false, error: null, open: noop, refresh: noop, create: noop, ...nav }}/>);
const cards = (html: string) => [...html.matchAll(/<h2 class="[^"]*" title="([^"]*)"/g)].map(match => match[1]);
const shaped = (html: string) => { expect(html).toContain('<h1'); expect(html).toContain('type="search"'); expect(html).toContain('New plan'); expect(html).toContain('Save an operation you repeat'); };

describe('APPV2 saved plans', () => {
  it('final review (AUT-2): a rule\'s time zone this browser does not know shows the ISO time instead of failing the page', async () => {
    const { ruleMoment } = await import('./plans');
    expect(ruleMoment('2026-12-07T09:00:00.000Z', 'en-GB', 'Not/A_Zone')).toBe('2026-12-07T09:00:00.000Z');
    expect(ruleMoment('not a time', 'en-GB', 'UTC')).toBe('not a time');
    expect(ruleMoment('2026-12-07T09:00:00.000Z', 'en-GB', 'UTC')).toMatch(/^Monday,? 09:00$/);
  });

  const list = { items: [item('a', 'Weekly ETH'), item('b', 'Team payment', { runCount: 3, lastRunId: 'r1', lastStatus: 'RECONCILED', hasEvidence: true }),
    item('c', 'Bridge', { runCount: 1, lastRunId: 'r2', lastStatus: 'SUBMITTED' }), item('d', null, { saved: false, runCount: 2 })], hasMore: false };
  it('draws one card per saved plan, with Edit and Repeat, and never a workflow that was only executed', () => {
    const html = render({ list });
    expect(cards(html)).toEqual(['Weekly ETH', 'Team payment', 'Bridge']);
    expect(html.match(/aria-label="Edit plan: /g)).toHaveLength(3); expect(html.match(/aria-label="Repeat plan: /g)).toHaveLength(3);
    expect(html).toContain('Not run yet'); expect(html).toContain('Last time: completed'); expect(html).toContain('Last time: execution recorded');
    shaped(html);
  });
  it('is not the execution history: no records, filters or history heading, whatever the page is given', () => {
    const html = render({ list, records: <p>records-node</p> });
    for (const absent of ['records-node', 'Execution history', 'Needs attention']) expect(html).not.toContain(absent);
  });
  it('states no step count, summary, schedule or chat phrase before the plan and the automations were read', () => {
    const html = render({ list });
    for (const absent of [' step', 'Automation', 'Next:', 'In chat']) expect(html).not.toContain(absent);
  });
  it('keeps the page\'s shape in every state, with what stands in the way said in one line', () => {
    const states: readonly (readonly [Partial<WorkflowNavigation>, string])[] = [[{ restoring: true }, 'Restoring wallet…'], [{ connected: false }, 'Connect a wallet to see your saved plans.'],
      [{ loading: true }, 'Loading your saved plans…'], [{ error: 'WORKFLOW_UNAVAILABLE' }, 'Your workflows are temporarily unavailable.'], [{ list: { items: [], hasMore: false } }, 'Save an operation you repeat']];
    for (const [nav, text] of states) {
      const html = render(nav);
      expect(html).toContain(text); shaped(html);
    }
    const unverified = render({ error: 'WALLET_SESSION_REQUIRED', verification: <p>verify-node</p> });
    expect(unverified).toContain('verify-node'); shaped(unverified);
  });
});
