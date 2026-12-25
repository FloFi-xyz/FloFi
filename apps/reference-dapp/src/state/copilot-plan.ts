// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001: the plan on the Canvas as an automation would repeat it, for the chat (`RulePlan`). The server reads it from the workflow itself, as it is at this moment, by the
 * rules that create the automation; the browser only sends the workflow and says what came back.
 */
import { canvasPlan } from '../app/automation-action';
import { planErrorText } from '../automations/explain';
import type { RulePlan } from '../domain/automation-rules';
import type { Workflow } from '../domain/initial-workflow';
import type { Language } from '../i18n/language';

export async function planNow(workflow: Workflow, language: Language): Promise<RulePlan> {
  if (!workflow.nodes.some(node => !node.actionType.startsWith('mock-'))) return { ok: false, text: null };
  const read = await canvasPlan(workflow).catch(() => null);
  return read?.ok ? { ok: true, strategy: read.value.strategy } : { ok: false, text: planErrorText(read?.code ?? 'AUTOMATION_UNAVAILABLE', read?.step, read?.plan ?? null, language) };
}
