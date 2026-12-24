// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P06): one run as every surface reads it, from the same stored rows and each surface's own code: the owner's view (Editor and /approve), the
 * requester's progress (the copilot's status tools, MCP and the channels share it), the MCP panel, Telegram's notices, the chat's confirmation, the Canvas, Automations' open commitments and
 * Admin's incidents. For tests only.
 */
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import { discoverIncidents } from '../admin/support/incidents.ts';
import { commitmentsOf } from '../automations/commitments.ts';
import { plannedNotifications } from '../channels/core/status.ts';
import { runNodeExecution } from '../domain/canvas-execution.ts';
import { runConfirmation, runOutcome } from '../domain/run-confirmation.ts';
import { panelPresentation } from '../mcp/app/panel.ts';
import { approvalProgress, workflowRunStatus } from '../platform/index.ts';
import { approvalState } from '../platform/conversation-state.ts';
import type { workflowRunHarness } from './workflow-run.test-harness.ts';

type Harness = Awaited<ReturnType<typeof workflowRunHarness>>;
export async function surfacesOf(db: Database, h: Harness, approvalId: string) {
  const wallets = [h.evm, h.sol], origin = 'http://localhost:3999', now = h.d.now();
  const { run } = (await workflowRunStatus(h.surface, approvalId, wallets)).view.workflowRun!;
  const handoff = (await h.handoffs.forRunOwner(approvalId, h.evm))!, progress = await approvalProgress(handoff, h.flows.runtime, h.handoffs, origin, h.store);
  const conversation = approvalState({ ...progress, executionPlan: 'SEQUENTIAL', claimed: true } as never);
  const panel = panelPresentation({ status: progress.status, progress: { ...progress, conversationState: conversation }, action: null, language: 'EN' });
  const outcome = runOutcome(run), said = runConfirmation(run, outcome, 'EN');
  const incidents = (await discoverIncidents(db, h.d.tenantId, now)).incidents.filter(i => i.id === `wfr:${run.workflowRunId}`);
  const committed = await commitmentsOf(db, h.d.tenantId, { namespace: 'eip155', address: h.evm.address } as never, now);
  return { owner: { state: run.state, note: run.note, steps: run.steps.map(s => s.state) }, conversation: { state: conversation.state, reason: conversation.reason, final: conversation.final }, panel: panel.phase,
    telegram: plannedNotifications('EN', handoff, progress, origin, now).due.map(n => n.text).join('\n'), chat: { outcome, text: [said?.text, ...said?.notes ?? []].join('\n') },
    canvas: run.steps.map(step => runNodeExecution(run as never, step as never).visual), incidents: incidents.map(i => ({ lifecycle: i.lifecycle, outcome: i.outcome })),
    committed: committed.ok ? [...committed.byAsset.values()].filter(c => c.units > 0n).length : committed.code };
}
