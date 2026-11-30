// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * The FloFi platform fee of one completed execution, read-only. BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (v3): the fee is collected INSIDE the
 * execution the owner signed (its Review showed it and its transaction carried it); there is no separate payment, no Pay action and nothing to sign
 * here. This hook only reads the server's status (`platformFeeStatus`, bound to the verified wallet session) so a completed result can say what was
 * collected, once the execution's own reconciliation proved it. It never signs, submits or opens anything.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { platformFeeStatus, type PlatformFeeStatus } from '../app/platform-fee-action';
import type { PlatformFeeExecution } from '../domain/platform-fee-execution';

export type PlatformFeeSettlement = { readonly status: PlatformFeeStatus | null };
const FINAL = ['COLLECTED', 'COLLECTION_FAILED', 'UNSUPPORTED', 'NOT_APPLICABLE', 'WAIVED'];
/** `options`: the bounded read-only follow until the ledger records the execution (tests shorten it). */
export function usePlatformFeeSettlement(execution: PlatformFeeExecution | null, options: { readonly pollMs?: number; readonly maxPolls?: number } = {}): PlatformFeeSettlement {
  const [status, setStatus] = useState<PlatformFeeStatus | null>(null);
  const mounted = useRef(true);
  const key = execution ? JSON.stringify(execution) : null;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const read = useCallback(async (): Promise<PlatformFeeStatus | null> => {
    if (!key) return null;
    let result = await platformFeeStatus(JSON.parse(key)).catch(() => null);
    // A Solana execution is read as the Solana session (the request's other namespace).
    if (result && !result.ok && result.code === 'PLATFORM_FEE_EXECUTION_NOT_FOUND') result = await platformFeeStatus(JSON.parse(key), 'solana').catch(() => null);
    const value = result?.ok ? result.value : null;
    if (value && mounted.current) setStatus(value);
    return value;
  }, [key]);
  useEffect(() => {
    setStatus(null);
    let cancelled = false;
    void (async () => {
      // The ledger records a completed execution on the worker's next pass: follow it a bounded number of times, then stop (a reload reads again).
      const polls = Math.max(1, options.maxPolls ?? 8);
      for (let i = 0; i < polls && !cancelled && mounted.current; i++) {
        const value = await read();
        if (!value?.authorized || value.ledger && FINAL.includes(value.ledger.state)) break;
        if (i < polls - 1) await new Promise(resolve => setTimeout(resolve, options.pollMs ?? 15_000));
      }
    })();
    return () => { cancelled = true; };
  }, [read, options.maxPolls, options.pollMs]);
  return { status };
}
