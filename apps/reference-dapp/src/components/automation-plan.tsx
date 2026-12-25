// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P02, P03): the operation or workflow an automation repeats, in the form of the Automations page. It is chosen among the workflows the person saved, which are
 * written and checked on the Canvas: nothing of a route, a market or a recipient is typed again here. What it does is shown step by step, with every address whole, before anything is created.
 */
import { useEffect, useRef, useState } from 'react';
import { savedWorkflowPlan } from '../app/automation-action';
import { listWorkflows } from '../app/workflow-action';
import { planErrorText } from '../automations/explain';
import { planDetails, stepsOf, stepText } from '../automations/plan';
import type { OwnerWorkflow, WorkflowOwner } from '../domain/saved-workflow';
import type { StrategyInput } from '../engine/strategy-spec';
import { useLocale } from '../i18n/locale';

/** What a plan does, one line for each step, and where each payment of it goes. */
export function PlanSummary({ plan }: { plan: StrategyInput }) {
  const { language, t } = useLocale(), steps = stepsOf(plan), payees = planDetails(plan);
  return <>
    {steps.length === 1 ? <p>{stepText(steps[0]!, language)}</p> : <ol className="automation-plan">{steps.map((step, i) => <li key={i}>{stepText(step, language)}</li>)}</ol>}
    {payees.length > 0 && <dl className="automation-facts">{payees.map((payee, i) => <div key={i}><dt>{payee.amount ?? t('Recipient')}</dt><dd><code>{payee.address}</code></dd></div>)}</dl>}
  </>;
}
/** The saved workflows of this wallet, one of them as the plan. A workflow with a step no automation repeats is refused by that step's name, and nothing is chosen. */
export function PlanChoice({ owner, plan, shown = plan, disabled, onChange }: { owner: WorkflowOwner; plan: StrategyInput | null; /** The plan with the amount the form has now. */ shown?: StrategyInput | null; disabled: boolean;
  /** `workflow`: the name of the one that was chosen, for a form without one. It answers after a read, so it is said to the form as it is by then. */ onChange: (plan: StrategyInput | null, workflow: string) => void }) {
  const { t, language } = useLocale(), [saved, setSaved] = useState<readonly OwnerWorkflow[] | 'FAILED' | null>(null), [chosen, setChosen] = useState(''), [reading, setReading] = useState(false), [problem, setProblem] = useState<string | null>(null);
  const key = `${owner.namespace}:${owner.address}`, [attempt, setAttempt] = useState(0), latest = useRef(0), list = saved === 'FAILED' ? null : saved;
  useEffect(() => {
    let live = true;
    // A list that did not come is not an empty one.
    void listWorkflows(owner).then(result => { if (live) setSaved(result.ok ? result.value.items.filter(item => item.saved) : 'FAILED'); }, () => { if (live) setSaved('FAILED'); });
    return () => { live = false; };
  }, [key, attempt]);
  // The answer to a choice that was left behind changes nothing.
  useEffect(() => () => { latest.current = -1; }, []);
  async function choose(workflowId: string) {
    const mine = ++latest.current;
    setChosen(workflowId); setProblem(null); setReading(true); onChange(null, '');
    const read = await savedWorkflowPlan(owner, workflowId).catch(() => null);
    if (mine !== latest.current) return;
    setReading(false);
    if (read?.ok) { onChange(read.value.strategy, list?.find(item => item.workflowId === workflowId)?.name ?? ''); return; }
    // Nothing is chosen, so the same one can be chosen again.
    setChosen(''); setProblem(planErrorText(read?.code ?? 'AUTOMATION_UNAVAILABLE', read?.step, read?.plan ?? null, language));
  }
  const label = t('Saved workflow');
  return <div className="automation-field-wide">
    <label className="automation-field">{label}<select aria-label={label} required={!plan} disabled={disabled || reading || !list?.length} value={chosen} onChange={event => void choose(event.currentTarget.value)}>
      <option value="" disabled>{plan ? t('The workflow you chose') : t('Choose a saved workflow')}</option>{list?.map(item => <option key={item.workflowId} value={item.workflowId}>{item.name ?? item.workflowId}</option>)}</select></label>
    {saved === 'FAILED' && <p role="alert">{t('Your saved workflows could not be loaded.')} <button type="button" className="ux-link" onClick={() => { setSaved(null); setAttempt(n => n + 1); }}>{t('Try again')}</button></p>}
    {list && !list.length && !plan && <p role="status">{t('Build the operation on the Canvas and save it. Then choose it here.')} <a href="/app">{t('Open the Canvas')}</a></p>}
    {reading && <p role="status">{t('Checking the workflow…')}</p>}
    {problem && <p role="alert">{problem}</p>}
    {plan && <PlanSummary plan={shown ?? plan}/>}
  </div>;
}
