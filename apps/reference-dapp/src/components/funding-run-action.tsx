// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-UFA-004: the one action of a plan that several balances pay for. It starts the plan's workflow run, and from then on it follows that run here: how far it is, and the way back to it. The same plan
 * is not offered again while its run is open, half done or completed, so nobody pays twice by pressing it again; only when the server finds that nothing of it was done is it offered anew.
 *
 * BUILD-FLOFI-UFA-006: the press carries the terms of the plan as the conversation gave them (`domain/authorization-terms.ts`), and the server binds the run to those very ones.
 *
 * It signs, sends and decides nothing. This browser keeps the run's public id by workflow, never the link's secret, and the server answers a status only to the wallets the run belongs to.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { workflowRunStatusHandoff } from '../app/approve-action';
import { editorWorkflowMayRunAgain } from '../app/editor-run-action';
import { authorizationTerms, limitHolds, termsText, type TermWallets } from '../domain/authorization-terms';
import { AUTHORIZATION_REFUSAL_TEXT, type EditorRunReadiness } from '../domain/editor-run';
import type { Workflow } from '../domain/initial-workflow';
import { useLocale } from '../i18n/locale';
import { planReview } from '../state/plan-costs';
import { useVisiblePoll } from '../state/settlement-sync';
import type { RunView } from '../workflow-runs/service';
import { EditorRunAction } from './editor-run-action';

const KEPT = 'flofi.funding-runs.v1', MOST = 20, APPROVAL = /^apr_[a-z2-7]{26}$/;
type Kept = Readonly<Record<string, string>>;
function kept(): Kept {
  try { const value: unknown = JSON.parse(localStorage.getItem(KEPT) ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && APPROVAL.test(entry[1]))) : {}; } catch { return {}; }
}
function keep(workflowId: string, approvalId: string): void {
  const { [workflowId]: _before, ...rest } = kept(); void _before;
  try { localStorage.setItem(KEPT, JSON.stringify(Object.fromEntries([...Object.entries(rest), [workflowId, approvalId] as const].slice(-MOST)))); } catch { /* the run is in the history all the same */ }
}
const LABEL: Readonly<Record<string, string>> = { PENDING: 'Choose how to authorize', RUNNING: 'Running', ATTENTION: 'Needs attention', HALTED: 'Partially completed', COMPLETED: 'Completed', FAILED: 'Failed', CANCELLED: 'Ended', EXPIRED: 'Expired' };
const OPEN: readonly string[] = ['PENDING', 'RUNNING', 'ATTENTION', 'HALTED'];

/** The terms of a plan as they are now: its figures while they are not old, and the limit its person gave. */
function usePlanTerms(workflow: Workflow, { evm, solana }: TermWallets) {
  const [now, setNow] = useState(0), plan = useMemo(() => { void now; const wallets = { evm, solana }, { shown, limit, until } = planReview(workflow, wallets); let terms = null;
    try { terms = authorizationTerms(workflow, wallets, shown, limit); } catch { /* nothing a person could agree to */ } return { terms, shown, limit, wallets, until }; }, [workflow, evm, solana, now]);
  useEffect(() => { if (plan.until === null) return; const timer = setTimeout(() => setNow(value => value + 1), Math.max(0, plan.until - Date.now()) + 50); return () => clearTimeout(timer); }, [plan]);
  return plan;
}

/** Whether only a wallet is missing for these terms. Otherwise it is a step they cannot say, such as a Batch Payment added on the Canvas. */
function named(workflow: Workflow, { evm, solana }: TermWallets, shown: Parameters<typeof authorizationTerms>[2], limit: Parameters<typeof authorizationTerms>[3]): boolean {
  try { return authorizationTerms(workflow, { evm: evm ?? 'evm', solana: solana ?? 'solana' }, shown, limit) !== null; } catch { return false; }
}

export function FundingRunAction({ workflow, wallets, readiness, steps, pageWide }: { workflow: Workflow; wallets: TermWallets; readiness: EditorRunReadiness; steps: number; pageWide?: boolean | undefined }) {
  const { t } = useLocale(), { workflowId } = workflow, { terms, shown: figures, limit, wallets: who } = usePlanTerms(workflow, wallets);
  const [approvalId, setApprovalId] = useState<string | null>(null), [run, setRun] = useState<RunView | null>(null), [again, setAgain] = useState(false), shown = useRef(workflowId);
  shown.current = workflowId;
  const read = useCallback(async (id: string, of: string) => {
    const result = await workflowRunStatusHandoff(id).catch(() => null), current = result?.ok ? result.value.view.workflowRun?.run ?? null : null;
    if (shown.current !== of) return;
    if (current) setRun(current);
    // No run answers for this wallet now, or it ended. A wallet whose sign-in ended reads as one that has no run, so the account's own records say whether the plan may run again, and any doubt is a no.
    if (!result || current && (OPEN.includes(current.state) || current.state === 'COMPLETED')) return;
    const may = await editorWorkflowMayRunAgain(id).catch(() => null);
    if (shown.current === of) setAgain(may === true);
  }, []);
  useEffect(() => { const id = kept()[workflowId] ?? null; setApprovalId(id); setRun(null); setAgain(false); if (id) void read(id, workflowId); }, [workflowId, read]);
  useVisiblePoll({ due: Boolean(run && OPEN.includes(run.state)), id: approvalId, everyMs: 5_000, read: async () => { if (approvalId) await read(approvalId, workflowId); } });
  if (approvalId && !again) return <>
    {run && <p role="status" data-funding-run={run.state}>{t(LABEL[run.state] ?? 'Running')} · {t('{0} of {1}', run.steps.filter(step => step.state === 'RECONCILED').length, run.stepCount)}</p>}
    <a className={run?.state === 'COMPLETED' ? 'secondary' : 'primary editor-run-action'} href={`/approve#${approvalId}`}>{t('Open workflow progress')}</a>
  </>;
  const held = !terms ? named(workflow, who, figures, limit) ? 'Connect the wallets this plan uses.' : 'One of its steps cannot run in this plan.' : !limitHolds(terms) ? AUTHORIZATION_REFUSAL_TEXT.AUTHORIZATION_LIMIT_UNPROVEN! : null, ready = held ? { offered: true, ready: false, reason: held } : readiness;
  return <EditorRunAction compact workflow={workflow} readiness={ready} steps={steps} pageWide={pageWide} before={approvalId} onStarted={id => keep(workflowId, id)} review={terms && { terms: termsText(terms), wallets: who, shown: figures, limit }}/>;
}
