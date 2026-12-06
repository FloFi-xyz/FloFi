// SPDX-License-Identifier: AGPL-3.0-only
// APPV2: the execution history is the existing records list, moved into Minha conta whole. This file checks the relocation: the list it is
// given is shown as it is, with the library's executed workflows handed to it, and it asks for a wallet exactly when the page did.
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
