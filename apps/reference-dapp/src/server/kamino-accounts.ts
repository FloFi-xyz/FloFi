// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-004 (P03): the Kamino Lend accounts of a wallet, the empty ones too, for the check before a plan that moves money into one is claimed (`workflow-runs/service.ts`), on the web and
 * on the API that claims an automation's occurrence. Read as the Dashboard reads them, through the same gate and budget, and asked again whatever is kept: one opened a moment ago counts. Read-only.
 */
import type { WorkflowRunDeps } from '../workflow-runs/service.ts';

export const kaminoAccounts = (env: Readonly<Record<string, string | undefined>>): WorkflowRunDeps['kaminoAccounts'] => async owner => {
  const [{ forgetSolanaLendingReads, solanaLendingPositionsRead }, { kaminoAccountsRead }] = await Promise.all([import('./solana-lending-reads.ts'), import('../domain/kamino-account.ts')]);
  forgetSolanaLendingReads(owner);
  return kaminoAccountsRead(await solanaLendingPositionsRead(env, owner, ['kamino-lend']));
};
