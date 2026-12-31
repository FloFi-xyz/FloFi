// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-004 (P03, UFA-008): the Canvas run step by step. A Kamino Lend deposit that waits for a bridge or a swap has the account it enters before the first of them is simulated: the
 * same rule a workflow run is created with (`kamino-account.ts`). Read-only, and asked only while such a deposit waits and a Solana wallet is connected.
 */
import { useEffect, useState } from 'react';
import { solanaLendingDetails } from '../domain/solana-lending-authoring';
import { kaminoAccountsRead, kaminoDestination, kaminoRefusal, type KaminoDiscovery, type KaminoRefusal } from '../domain/kamino-account';
import type { SequenceStep } from '../domain/workflow-sequence';

/** The accounts the waiting deposits say they enter (`''`: the wallet's one account), or null when none waits. */
export function waitingDeposits(sequence: { readonly steps: readonly Pick<SequenceStep, 'projection'>[]; readonly cursor: number; readonly finished: boolean } | null): string | null {
  const waiting = !sequence || sequence.finished ? [] : sequence.steps.slice(sequence.cursor + 1).flatMap(step => step.projection.nodes.flatMap(node => { const lent = solanaLendingDetails(node);
    return lent?.protocol === 'kamino-lend' && lent.action === 'supply' ? [lent.position === 'DEFAULT' ? '' : lent.position] : []; }));
  return waiting.length ? [...new Set(waiting)].sort().join(',') : null;
}
export type DepositAccountIssue = KaminoRefusal | 'CHECKING' | null;
export function useDepositAccountIssue(deposits: string | null, owner: string | null, read: (owner: string) => Promise<{ readonly ok: boolean; readonly value?: unknown }>): DepositAccountIssue {
  const key = deposits !== null && owner ? `${owner} ${deposits}` : null, [known, setKnown] = useState<{ readonly key: string; readonly issue: KaminoRefusal | null } | null>(null);
  useEffect(() => {
    if (key === null || !owner || deposits === null) return;
    let live = true;
    void read(owner).catch(() => ({ ok: false as const, value: undefined })).then(({ ok, value }) => {
      if (!live) return;
      const { accounts, complete } = ok ? kaminoAccountsRead(value as KaminoDiscovery) : { accounts: [], complete: false };
      setKnown({ key, issue: deposits.split(',').map(named => kaminoRefusal(kaminoDestination(accounts, complete, named || null))).find(Boolean) ?? null });
    });
    return () => { live = false; };
  }, [key]); // The key has the owner and the deposits; the reader never changes.
  return key === null ? null : known?.key === key ? known.issue : 'CHECKING';
}
