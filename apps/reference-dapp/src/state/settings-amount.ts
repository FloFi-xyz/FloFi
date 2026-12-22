// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-PRODUCT-FIX-006 (P03, flofi-frontend-ux review): the amount of an Aave step's settings form.
 *
 * While the form names the step as it is, its amount is the card's one draft and applies as it is typed. Once something else is changed in the form
 * (`moved`: another network, asset or beneficiary), what is typed belongs to that change: it stays in the form and applies with it, never to the step
 * as it still is. An amount typed for one asset is not kept for another one, as on the card.
 */
import { useEffect, useState } from 'react';
import { useWorkflow } from './workflow-store';

export function useSettingsAmount({ nodeId, live, applied, initial, moved }: { nodeId: string | undefined; live: boolean; applied: string | undefined; initial: string; moved: boolean }) {
  const { amountInputs = {}, editCanvasAmount, cancelCanvasAmount } = useWorkflow(), [local, setLocal] = useState<string | null>(null);
  const drafted = nodeId === undefined ? undefined : amountInputs[nodeId], shown = drafted ?? applied ?? initial;
  const shared = live && nodeId !== undefined && !moved, amount = shared ? shown : local ?? (live ? shown : applied ?? initial);
  useEffect(() => {
    if (!live || nodeId === undefined) return;
    if (!moved) { setLocal(null); return; }
    // The change starts from the amount on screen, and that amount is not the card's draft any more.
    if (drafted !== undefined) { setLocal(current => current ?? drafted); cancelCanvasAmount(nodeId); }
  }, [live, moved, drafted]);
  return { amount,
    setAmount: (value: string) => { if (shared) editCanvasAmount(nodeId, value); else setLocal(value); },
    /** The form is about to name `asset` instead of `from`. */
    rename: (from: string, asset: string) => { if (live) setLocal(from === asset ? amount : ''); },
    reset: () => setLocal(null) };
}
