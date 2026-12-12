// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-COPILOT-PRESENTATION-001: whether an AI reply's quick action may be offered in the web chat. Pressing one sends its label as the
 * person's next message, so a label the chat's own deterministic reading would take as an answer to one of FloFi's questions (any confirmation
 * or refusal: confirm the workflow, execute, continue to the wallet, accept a new quote, apply or discard a change) or as an Execute or Undo
 * request is never offered: those answers are the person's own, typed or chosen from FloFi's own buttons. The server already refused the
 * plainest ones (`domain/copilot-visuals.ts`); this is the browser's check with the chat's exact rules. Client side only (it reads the
 * conversation lifecycle).
 */
import { classifyAnswer, lifecycleRequest, type PendingQuestion } from './conversation-lifecycle';

const QUESTIONS: readonly PendingQuestion['kind'][] = ['NEXT_STEP', 'CONFIRM_WORKFLOW', 'CONFIRM_EXECUTION', 'CONFIRM_CONTINUE', 'CONFIRM_CONTINUE_REVIEW', 'RESOLVE_EDIT',
  'RESOLVE_PROPOSAL'];
export function quickActionAllowed(label: string): boolean {
  if (QUESTIONS.some(question => classifyAnswer(label, question) !== 'UNCLEAR')) return false;
  const request = lifecycleRequest(label);
  return request !== 'EXECUTE' && request !== 'UNDO';
}
