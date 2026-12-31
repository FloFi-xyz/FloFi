// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-V2-CHAT-EXECUTION-UX-004: the FloFi chat's confirmation of a whole-workflow run's outcome ("Transfer completed. You sent 0.1 USDC
 * to Alrimar on Base."), written deterministically from the run's own durable record (`RunView`) — never from a submission or a signature alone,
 * and never by a model. Pure: presentation only, never authority. Nothing here signs, submits, retries or decides that funds moved.
 *
 * Completion is claimed only for a run the server marked COMPLETED whose every step is RECONCILED; amounts are the reconciled ones where the
 * step's record has them (else what the prepared request signed for that step), received amounts only as reconciled.
 */
import type { RunView } from '../workflow-runs/service';
import { WALLET_BATCH_OUTCOME_UNKNOWN } from '../workflow-runs/state-machine';
import { networkLabel } from '../workflow-runs/run-step-phase';
import { translate } from '../i18n/translate';
import type { ConversationLanguage } from './conversation-lifecycle';

/**
 * What the record proves now. OPEN: nothing to say yet (being prepared, signed or confirmed). PENDING: submitted with no final outcome yet, or
 * confirmed at the source while a bridge delivery is awaited. REJECTED: the owner declined the first request in the wallet (nothing of the run
 * was sent). NOT_SENT: the record proves nothing reached a network. PARTIAL: some steps reconciled, the run stopped. FAILED: it ended or
 * stopped with no step reconciled. UNKNOWN: it stopped with a request the wallet was given and FloFi never learned the outcome of (it may have
 * executed): not knowing is never a failure. COMPLETED: every step reconciled. ENDED: the owner ended it (said by the owner's own action, not here).
 */
export type RunOutcome = 'OPEN' | 'PENDING' | 'REJECTED' | 'NOT_SENT' | 'PARTIAL' | 'FAILED' | 'UNKNOWN' | 'COMPLETED' | 'ENDED';
/** The outcomes the chat says once each, unasked. */
export const REPORTED_RUN_OUTCOMES: readonly RunOutcome[] = ['PENDING', 'REJECTED', 'NOT_SENT', 'PARTIAL', 'FAILED', 'UNKNOWN', 'COMPLETED'];
/** The run hook's phases that only an owner action in this tab starts (authorize, resume, a due group, a wallet check). */
export const OWNER_ACTIVE_RUN_PHASES: readonly string[] = ['authorizing', 'proving', 'wallet', 'confirming'];

type Run = Pick<RunView, 'state' | 'steps' | 'groups' | 'halted' | 'code'>;
const reconciled = (run: Run) => run.steps.filter(step => step.state === 'RECONCILED').length;
export const sentAny = (run: Run) => run.groups.some(g => g.signed || ['SUBMITTED', 'UNCERTAIN', 'RECONCILED', 'FAILED'].includes(g.state))
  || run.steps.some(step => ['RECONCILED', 'UNCERTAIN', 'FAILED'].includes(step.state));
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P06): a step whose wallet request may have executed without FloFi learning it, by its own code or its group's: the rule
 * of the run's own note (`workflow-runs/service.ts`), the panels, the channels and MCP.
 */
const mayHaveExecuted = (run: Run, step: Run['steps'][number]) => {
  const group = run.groups.find(g => g.steps[0] <= step.index && step.index <= g.steps[1]);
  return ['BLOCKED', 'SKIPPED'].includes(step.state) && (step.code === WALLET_BATCH_OUTCOME_UNKNOWN || group?.code === WALLET_BATCH_OUTCOME_UNKNOWN || group?.mayHaveExecuted === true);
};

/** The run's outcome from its record; `error` is the run panel's last action error (a wallet refusal is never recorded on the run). */
export function runOutcome(run: Run, error: string | null = null): RunOutcome {
  const done = reconciled(run), total = run.steps.length;
  if (run.state === 'COMPLETED') return total > 0 && done === total ? 'COMPLETED' : done > 0 ? 'PARTIAL' : 'OPEN';
  if (run.state === 'CANCELLED' && !done && run.steps.some(step => mayHaveExecuted(run, step))) return 'UNKNOWN';
  if (run.state === 'CANCELLED' && run.code === 'WALLET_REQUEST_REJECTED' && !sentAny(run)) return 'REJECTED';
  if (run.state === 'CANCELLED') return done > 0 ? 'PARTIAL' : 'ENDED';
  if (done === 0 && ['HALTED', 'FAILED', 'EXPIRED'].includes(run.state) && run.steps.some(step => mayHaveExecuted(run, step))) return 'UNKNOWN';
  if (run.state === 'HALTED') return run.halted === 'PARTIAL' || done > 0 ? 'PARTIAL' : run.halted === 'NOTHING_SENT' ? 'NOT_SENT' : 'FAILED';
  if (run.state === 'FAILED' || run.state === 'EXPIRED') return done > 0 ? 'PARTIAL' : run.code === 'EIP5792_BATCH_NOT_SENT' && !sentAny(run) ? 'NOT_SENT' : 'FAILED';
  if (run.state === 'ATTENTION') return 'PENDING';
  if (run.groups.some(g => g.delivery?.state === 'AWAITING_DESTINATION' && (g.state === 'SUBMITTED' || g.state === 'UNCERTAIN'))) return 'PENDING';
  if (error === 'WALLET_REQUEST_REJECTED' && !sentAny(run)) return 'REJECTED';
  return 'OPEN';
}

type Amount = { readonly asset: string; readonly decimals: number; readonly symbol: string; readonly text: string };
type Planned = { readonly spend: Amount | null; readonly expected: Amount | null; readonly recipient: string | null };
/** Units of `asset` in the step's own units when one of `refs` names it; null otherwise (never guessed). */
function unitsText(fact: { readonly asset: string; readonly amount: string }, refs: readonly (Amount | null | undefined)[]): string | null {
  const ref = refs.find(r => r && r.asset.toLowerCase() === fact.asset.toLowerCase());
  if (!ref || !/^[0-9]+$/.test(fact.amount)) return null;
  const d = ref.decimals, padded = fact.amount.padStart(d + 1, '0'), frac = d ? padded.slice(-d).replace(/0+$/, '') : '';
  return `${d ? padded.slice(0, -d) : fact.amount}${frac ? `.${frac}` : ''} ${ref.symbol}`;
}
/** A decimal amount as the language writes it (a comma in Portuguese); the symbol is unchanged. */
const shown = (value: string, language: ConversationLanguage) => language === 'PT' ? value.replace(/^(\d+)\.(\d+)/, '$1,$2') : value;
const shortAddress = (value: string) => value.length > 14 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;
const sameAddress = (a: string, b: string) => a === b || /^0x/i.test(a) && a.toLowerCase() === b.toLowerCase();

export type ConfirmationRecipient = { readonly label: string; readonly address: string };
export type RunConfirmation = { readonly text: string; readonly notes: readonly string[]; readonly explorer: readonly { readonly url: string; readonly label: string }[] };

type StepFacts = { readonly number: number; readonly action: string; readonly state: string; readonly network: string; readonly destination: string | null;
  readonly spent: string | null; readonly received: string | null; readonly recipient: string | null; readonly explorer: string | null; readonly unknown: boolean };
function stepFacts(run: Run, step: RunView['steps'][number], language: ConversationLanguage, names: readonly ConfirmationRecipient[], owner: string | null): StepFacts {
  const group = run.groups.find(g => g.steps[0] <= step.index && step.index <= g.steps[1]) ?? null;
  const planned = (group?.planned?.steps.find(s => s.index === step.index) ?? null) as Planned | null;
  const refs = [planned?.spend, planned?.expected];
  const spentFact = step.outcome?.spent.map(fact => unitsText(fact, refs)).find(Boolean) ?? null;
  const receivedFact = step.outcome?.received.map(fact => unitsText(fact, refs)).find(Boolean) ?? null;
  const spent = spentFact ?? planned?.spend?.text ?? null, received = receivedFact;
  const to = planned?.recipient ?? null;
  const recipient = !to ? null : owner && sameAddress(to, owner) ? translate(language, 'your wallet')
    : names.find(name => sameAddress(name.address, to))?.label ?? shortAddress(to);
  const https = (url: string | null | undefined) => url && /^https:\/\//.test(url) ? url : null;
  const explorer = step.outcome?.submissions.map(tx => https(tx.explorerUrl)).find(Boolean) ?? group?.submissions.map(tx => https(tx.explorerUrl)).find(Boolean) ?? null;
  const delivery = group?.delivery && group.delivery.step === step.index ? group.delivery.chain : null;
  return { number: step.index + 1, action: step.action, state: step.state, network: group ? networkLabel(group.chain) : '', destination: delivery ? networkLabel(delivery) : null,
    spent: spent && shown(spent, language), received: received && shown(received, language), recipient, explorer, unknown: mayHaveExecuted(run, step) };
}

/** One completed step in plain words: what it did, with the amounts its record proves, and where. */
function completedSentence(f: StepFacts, language: ConversationLanguage): string {
  const t = (key: string, ...args: string[]) => translate(language, key, ...args), on = t(f.network);
  if (f.action === 'transfer' && f.spent && f.recipient) return t('Transfer completed. You sent {0} to {1} on {2}.', f.spent, f.recipient, on);
  if (f.action === 'swap' && f.spent) return f.received ? t('Swap completed. You swapped {0} for {1} on {2}.', f.spent, f.received, on) : t('Swap completed. You swapped {0} on {1}.', f.spent, on);
  if (f.action === 'bridge' && f.spent) return f.received && f.destination ? t('Bridge completed. You bridged {0} from {1} and received {2} on {3}.', f.spent, on, f.received, t(f.destination))
    : f.destination ? t('Bridge completed. You bridged {0} from {1} to {2}.', f.spent, on, t(f.destination)) : t('Bridge completed. You bridged {0} from {1}.', f.spent, on);
  if (f.action === 'supply' && f.spent) return t('Supply completed. You supplied {0} to Aave on {1}.', f.spent, on);
  if (f.action === 'repay' && f.spent) return t('Repayment completed. You repaid {0} to Aave on {1}.', f.spent, on);
  if (f.action === 'borrow' && f.received) return t('Borrow completed. You borrowed {0} from Aave on {1}.', f.received, on);
  if (f.action === 'withdraw' && f.received) return t('Withdrawal completed. You withdrew {0} from Aave on {1}.', f.received, on);
  return t('Operation completed: {0} on {1}.', t(ACTION[f.action] ?? f.action), on);
}
const ACTION: Readonly<Record<string, string>> = { swap: 'Swap', bridge: 'Bridge', supply: 'Supply', borrow: 'Borrow', repay: 'Repay', withdraw: 'Withdraw',
  add_liquidity: 'Add liquidity', transfer: 'Transfer' };
const STEP_WORDS: Readonly<Record<string, string>> = { FAILED: 'Failed', SKIPPED: 'Not run', BLOCKED: 'Stopped before submission', UNCERTAIN: 'Outcome pending' };
const otherSentence = (f: StepFacts, language: ConversationLanguage) =>
  translate(language, '{0} on {1}: {2}', translate(language, ACTION[f.action] ?? f.action), translate(language, f.network), translate(language, f.unknown ? 'Outcome unknown' : STEP_WORDS[f.state] ?? 'Not completed'));
const MAY_HAVE_EXECUTED = 'A batch was handed to your wallet and FloFi never recorded an answer for it: it may have executed before it expired. Check your wallet\'s activity.';

/**
 * The chat's confirmation of `outcome` for this run, in `language`; null for an outcome the chat does not say (OPEN, ENDED). `names`: the
 * account's saved recipients (a recipient is named by its saved label, else its shortened address); `owner`: the run's wallet ("your wallet").
 */
export function runConfirmation(run: Run, outcome: RunOutcome, language: ConversationLanguage, names: readonly ConfirmationRecipient[] = [], owner: string | null = null): RunConfirmation | null {
  if (!REPORTED_RUN_OUTCOMES.includes(outcome) || !run.steps.length) return null;
  const t = (key: string, ...args: string[]) => translate(language, key, ...args);
  const steps = [...run.steps].sort((a, b) => a.index - b.index).map(step => stepFacts(run, step, language, names, owner));
  const single = steps.length === 1 ? steps[0]! : null;
  const links = (only: readonly StepFacts[]) => {
    const unique = only.filter((f, at) => f.explorer && only.findIndex(o => o.explorer === f.explorer) === at);
    return unique.map(f => ({ url: f.explorer!, label: unique.length === 1 ? t('View transaction') : t('View step {0} transaction', String(f.number)) }));
  };
  const done = steps.filter(f => f.state === 'RECONCILED');
  const perStep = (f: StepFacts) => t('Step {0}: {1}', String(f.number), f.state === 'RECONCILED' ? completedSentence(f, language) : otherSentence(f, language));
  const where = [...new Set(steps.map(f => t(f.network)).filter(Boolean))].join(', ');
  switch (outcome) {
    case 'COMPLETED':
      return single ? { text: completedSentence(single, language), notes: [], explorer: links(steps) }
        : { text: t('Workflow completed. All {0} steps completed.', String(steps.length)), notes: steps.map(perStep), explorer: links(steps) };
    case 'PARTIAL':
      return { text: t('Workflow partially completed: {0} of {1} steps completed. Workflow progress shows the step that stopped and what you can do next.', String(done.length), String(steps.length)),
        notes: [...steps.map(perStep), ...steps.some(f => f.unknown) ? [t(MAY_HAVE_EXECUTED)] : []], explorer: links(steps) };
    case 'UNKNOWN':
      return { text: t(MAY_HAVE_EXECUTED), notes: single ? [] : steps.map(perStep), explorer: links(steps) };
    case 'FAILED':
      return { text: t('Execution did not complete on {0}. Workflow progress shows what happened and what you can do next.', where), notes: single ? [] : steps.map(perStep), explorer: links(steps) };
    case 'NOT_SENT':
      return { text: t('Not sent: nothing of this workflow reached the network, and your funds stay in your wallet.'), notes: [], explorer: [] };
    case 'REJECTED':
      return { text: run.state === 'CANCELLED' ? t('You declined the request in your wallet. Nothing was sent.')
        : t('You declined the request in your wallet. Nothing was sent. You can authorize again; the workflow can be ended once the prepared request expires.'), notes: [], explorer: [] };
    case 'PENDING': {
      const awaited = run.groups.find(g => g.delivery?.state === 'AWAITING_DESTINATION' && (g.state === 'SUBMITTED' || g.state === 'UNCERTAIN'));
      return awaited?.delivery && run.state !== 'ATTENTION'
        ? { text: t('Confirmed on {0}. FloFi is waiting for the delivery on {1} and confirms here once it arrives; nothing is sent again.', t(networkLabel(awaited.chain)), t(networkLabel(awaited.delivery.chain))), notes: [], explorer: links(steps) }
        : { text: t('Sent to the network on {0}, with no final outcome yet. FloFi keeps checking and confirms here once it is known; nothing is sent again.', where), notes: [], explorer: links(steps) };
    }
    default: return null;
  }
}
