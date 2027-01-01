// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-004 (P03, UFA-008): the Canvas run step by step. A Kamino Lend deposit or repayment that waits for a bridge or a swap has the account it enters before the first of them is simulated: the
 * same rule a workflow run is created with (`kamino-account.ts`). Read-only, and asked only while such a deposit waits, of the Solana wallet connected here or, before one is, of the
 * one a bridge would deliver to.
 */
import { useEffect, useState } from 'react';
import { solanaLendingDetails } from '../domain/solana-lending-authoring';
import { ENTERS_ACCOUNT, kaminoAccountsRead, kaminoDestination, kaminoRefusal, type KaminoDiscovery, type KaminoRefusal } from '../domain/kamino-account';
import { universalBridgeOfWorkflow } from '../domain/universal-bridge-authoring';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import type { SequenceStep } from '../domain/workflow-sequence';

/** The steps that wait and the account each says it enters (`3:`: step 3, the wallet's one account; `3r:`: a repayment), or null when none waits. */
export function waitingDeposits(sequence: { readonly steps: readonly Pick<SequenceStep, 'projection'>[]; readonly cursor: number; readonly finished: boolean } | null): string | null {
  const waiting = !sequence || sequence.finished ? [] : sequence.steps.flatMap((step, at) => at <= sequence.cursor ? [] : step.projection.nodes.flatMap(node => { const lent = solanaLendingDetails(node);
    return lent?.protocol === 'kamino-lend' && ENTERS_ACCOUNT.has(lent.action) ? [`${at + 1}${lent.action === 'repay' ? 'r' : ''}:${lent.position === 'DEFAULT' ? '' : lent.position}`] : []; }));
  return waiting.length ? waiting.join(',') : null;
}
/** The Solana address written on the bridge that brings the money of the first of them, or null when it goes to the owner's own wallet: that one's accounts are the ones that matter. */
export function depositRecipient(sequence: Parameters<typeof waitingDeposits>[0]): string | null {
  const first = Number.parseInt(waitingDeposits(sequence) ?? '', 10);
  return !sequence || Number.isNaN(first) ? null : sequence.steps.slice(sequence.cursor, first - 1).reduce<string | null>((to, step) => { const bridge = universalBridgeOfWorkflow(step.projection as unknown as SemanticWorkflow); return bridge?.destination === 'solana' ? bridge.recipient || null : to; }, null);
}
const REREAD_MS = 15_000, READ_MS = 20_000;
/** `step`: the first one it is about, as people count them. */
export type DepositAccountIssue = { readonly why: KaminoRefusal | 'CHECKING'; readonly step: number } | null;
/** What the Canvas says of it, where the step is not the one on screen and nothing there asks again. */
export const WAITING_ACCOUNT_TEXT: Readonly<Record<KaminoRefusal | 'CHECKING', string>> = Object.freeze({
  CHECKING: 'Checking your Kamino Lend accounts…',
  FUNDING_ACCOUNT_SEVERAL: 'Step {0}: choose the Kamino Lend account on its card. You have more than one.',
  FUNDING_ACCOUNT_NONE: 'Step {0}: this wallet has no Kamino Lend account to repay.',
  FUNDING_ACCOUNT_UNSUPPORTED: 'Step {0}: FloFi cannot use this Kamino Lend account. Choose another market.',
  FUNDING_ACCOUNT_UNREAD: 'Step {0}: FloFi could not check your Kamino Lend accounts. It will check again shortly.',
});
export function useDepositAccountIssue(deposits: string | null, owner: string | null, ask: (owner: string) => Promise<{ readonly ok: boolean; readonly value?: unknown }>): DepositAccountIssue {
  const key = deposits !== null && owner ? `${owner} ${deposits}` : null, [known, setKnown] = useState<{ readonly key: string; readonly issue: DepositAccountIssue } | null>(null), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (key === null || !owner || deposits === null) return;
    let live = true, again: ReturnType<typeof setTimeout> | undefined;
    let late: ReturnType<typeof setTimeout> | undefined;
    void Promise.race([ask(owner), new Promise<never>((_, reject) => { late = setTimeout(() => reject(new Error('late')), READ_MS); })]).catch(() => ({ ok: false as const, value: undefined })).finally(() => clearTimeout(late)).then(({ ok, value }) => {
      if (!live) return;
      const read = ok ? kaminoAccountsRead(value as KaminoDiscovery) : { accounts: [], complete: false, opens: false };
      const issue = deposits.split(',').flatMap(entry => { const [step, named] = entry.split(':'), why = kaminoRefusal(kaminoDestination(read, named || null, !step!.endsWith('r'))); return why ? [{ why, step: Number.parseInt(step!, 10) }] : []; })[0] ?? null;
      setKnown({ key, issue });
      // A read that failed is asked again by itself: the step it holds has no button of its own for that.
      if (issue?.why === 'FUNDING_ACCOUNT_UNREAD') again = setTimeout(() => setAttempt(count => count + 1), REREAD_MS);
    });
    return () => { live = false; clearTimeout(again); };
  }, [key, attempt]); // The key has the owner and the deposits; the reader never changes.
  return key === null ? null : known?.key === key ? known.issue : { why: 'CHECKING', step: Number.parseInt(deposits!, 10) };
}
