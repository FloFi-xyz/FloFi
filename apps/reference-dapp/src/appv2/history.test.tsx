// SPDX-License-Identifier: AGPL-3.0-only
// APPV2: the execution history is the existing records list, moved into Minha conta whole. This file checks the relocation: the list it is
// given is shown as it is, with the library's executed workflows handed to it, and it asks for a wallet exactly when the page did.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { useContext } from 'react';
import type { OwnerWorkflow } from '../domain/saved-workflow';
import { WorkflowLibraryContext } from '../components/dashboard/dashboard-view';
import { ExecutionHistory } from './history';

const noop = () => undefined;
const item = (workflowId: string, values: Partial<OwnerWorkflow>): OwnerWorkflow => ({ workflowId, name: workflowId, saved: true, version: 1, updatedAt: '2026-12-01T10:00:00.000Z',
  runCount: 0, lastRunId: null, lastStatus: null, hasEvidence: false, ...values });
function Records() {
  const library = useContext(WorkflowLibraryContext);
  return <p>records:{library?.executed.map(entry => entry.workflowId).join(',')}|saved:{library?.saved.length}</p>;
}
describe('APPV2 execution history', () => {
  const list = { items: [item('never-ran', {}), item('ran', { runCount: 2 }), item('ran-unsaved', { saved: false, runCount: 1 })], hasMore: false };
  it('shows the existing records list with the library\'s executed workflows, and no saved plan waiting to run', () => {
    const html = renderToStaticMarkup(<ExecutionHistory nav={{ list, busy: false, error: null, open: noop, refresh: noop, records: <Records/> }}/>);
    expect(html).toContain('records:ran,ran-unsaved|saved:0');
  });
  it('asks for a wallet, or its verification, exactly when the page did', () => {
    expect(renderToStaticMarkup(<ExecutionHistory nav={{ connected: false }}/>)).toContain('Connect a wallet to see its execution history.');
    expect(renderToStaticMarkup(<ExecutionHistory nav={{ restoring: true }}/>)).toContain('Restoring wallet…');
    expect(renderToStaticMarkup(<ExecutionHistory nav={{ error: 'WALLET_SESSION_REQUIRED', verification: <p>verify-node</p>, records: <Records/> }}/>)).toContain('verify-node');
  });
});

// V2-QA-018: the records list's rows keep the panel's inset (their icon and ⋯ menu no longer touch its border), only on this page.
describe('V2-QA-018 execution history row inset', () => {
  const css = readFileSync(new URL('./page.module.css', import.meta.url), 'utf8');
  it('insets the records list by the panel padding and keeps a row\'s actions together, scoped to the history page', () => {
    expect(css).toContain('.history :global(.ux-workflow-rows) { padding: 4px 20px; }');
    expect(css).toContain('.legacy :global(.ux-panel) { margin: 0; padding: 18px 20px;');
    expect(css).toContain('.history :global(.ux-workflow-rows .ux-row-main) { min-width: min(10rem, 100%); }');
    expect(css).toContain('.history :global(.ux-workflow-rows .ux-row-actions) { flex-wrap: nowrap; max-width: 100%; }');
    // Every rule of this fix is scoped to the history section; the shared `.legacy` list rules are unchanged.
    expect(css.match(/^[^/\n]*ux-workflow-rows[^\n]*$/gm)!.every(line => line.startsWith('.history '))).toBe(true);
    expect(css).toContain('.legacy :global(.ux-list) { margin: 0; padding: 0; list-style: none; }');
  });
});

// V2-UX-POLISH-001: a record's name is its details toggle; its `⌄` glyph had no styling in V2 and read as "Bridgeᵥ". The name shows alone.
describe('V2-UX-POLISH-001 record names', () => {
  const css = readFileSync(new URL('./page.module.css', import.meta.url), 'utf8');
  const row = readFileSync(new URL('../components/dashboard/dashboard-view.tsx', import.meta.url), 'utf8');
  it('hides the unstyled disclosure glyph and keeps the toggle', () => {
    expect(css).toContain('.legacy :global(.ux-row-chevron) { display: none; }');
    expect(row).toContain("aria-label={tr(expanded ? 'Hide details for {0}' : 'Show details for {0}', label)}");
    expect(row).toContain('<span aria-hidden="true" className="ux-row-chevron">');
  });
});
