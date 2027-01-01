// SPDX-License-Identifier: AGPL-3.0-only
/**
 * KAN-122, KAN-163: what one completed step did, in the chat's own sentence, from its reconciled record only ("Supply completed. You supplied 0.00005 WETH to
 * Aave on Arbitrum One."). Null when the record does not prove the amounts the sentence names: the caller then says the execution's status, as before. The
 * whole-workflow run has the same sentences (`run-confirmation.ts`). Pure: presentation only.
 */
import type { ExecutionLifecycle } from './execution-lifecycle';
import { projectLiveExecutionResult } from './execution-receipt';
import { displayAmountText } from './token-amount-display';
import { runReconciled } from './workflow-progress';
import { translate } from '../i18n/translate';
import type { ConversationLanguage } from './conversation-lifecycle';

/** The record's label of the amount each action moved, and its sentence: {0} the amount, {1} the network. */
const AAVE: Readonly<Record<string, readonly [label: string, sentence: string]>> = {
  Supply: ['You supplied', 'Supply completed. You supplied {0} to Aave on {1}.'],
  Withdraw: ['Actual withdrawn', 'Withdrawal completed. You withdrew {0} from Aave on {1}.'],
  Borrow: ['You borrowed', 'Borrow completed. You borrowed {0} from Aave on {1}.'],
  Repay: ['Actual repaid', 'Repayment completed. You repaid {0} to Aave on {1}.'],
};

/** The sentence after "… completed.", for a message that has just said so of the whole workflow. */
export const executionEffect = (live: ExecutionLifecycle | null | undefined, language: ConversationLanguage): string | null => {
  const said = executionConfirmation(live, language);
  // Both catalogues open these sentences with a fixed one that names no amount.
  return said && said.slice(said.indexOf('. ') + 2);
};
export function executionConfirmation(live: ExecutionLifecycle | null | undefined, language: ConversationLanguage): string | null {
  const step = live?.steps.length === 1 && live.state === 'complete' && !live.local && runReconciled(live) ? live.steps[0]! : null;
  if (!live || !step) return null;
  const result = projectLiveExecutionResult(live), network = translate(language, result.transaction?.network ?? '');
  const amount = (label: string) => { const row = result.values.find(value => value.observed && value.label === label); return row ? displayAmountText(row.value, { language })?.text ?? null : null; };
  if (!network) return null;
  const aave = /^Aave\b/.test(step.provider ?? '') ? AAVE[step.action] : undefined, moved = aave && amount(aave[0]);
  if (aave && moved) return translate(language, aave[1], moved, network);
  // A withdrawal or a collection records a deposit of zero: only two amounts that moved are a deposit.
  const [one, two] = ['Actual liquidity deposited · Token 1', 'Actual liquidity deposited · Token 2'].map(label => result.values.some(value => value.label === label && /[1-9]/.test(value.value.split(' ')[0]!)) ? amount(label) : null);
  return one && two ? translate(language, 'Liquidity added. You deposited {0} and {1} on {2}.', one, two, network) : null;
}
