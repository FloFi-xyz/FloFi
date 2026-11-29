// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Kamino Lend / Jupiter Lend reads the web chat makes when FloFi asks for one (`CopilotReply.lendingRead`):
 * the connected Solana owner's positions and the deterministic market comparison, through the existing read-only server actions
 * (`app/solana-lending-action.ts`, which use the shared `server/solana-lending-reads.ts`). Nothing is signed or sent; a read that fails or does not
 * answer within LENDING_READ_TIMEOUT_MS keeps its closed code so FloFi says what it could not read (never an estimate, never zero).
 */
import { lendingQueryKey, type CopilotLendingFacts, type CopilotLendingRead, type LendingComparison, type LendingPositionsRead } from '../domain/solana-lending-copilot';

type Result = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly code: string };
export type LendingReadActions = {
  readonly positions: (owner: string) => Promise<Result>;
  readonly compare: (query: { readonly operation: 'supply' | 'borrow'; readonly mint: string; readonly collateralMint?: string }) => Promise<Result>;
};
/** Reads one message may make before it is answered (positions, then one comparison request of up to three queries). */
export const LENDING_READS_PER_TURN = 2;
export const LENDING_READ_TIMEOUT_MS = 15_000;
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
async function bounded(work: Promise<Result>, timeoutMs: number): Promise<Result> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<Result>(resolve => { timer = setTimeout(() => resolve({ ok: false, code: 'SOLANA_LENDING_READ_TIMEOUT' }), timeoutMs); });
  try { return await Promise.race([work.catch((): Result => ({ ok: false, code: 'SOLANA_LENDING_READ_FAILED' })), deadline]); } finally { clearTimeout(timer); }
}
/**
 * One read FloFi asked for, merged into the facts already read this turn (for the same owner). Positions need the connected Solana owner; a
 * comparison needs none.
 */
export function lendingReader(actions: LendingReadActions, timeoutMs = LENDING_READ_TIMEOUT_MS) {
  return async (read: CopilotLendingRead, owner: string | null, previous?: CopilotLendingFacts): Promise<CopilotLendingFacts> => {
    const base: CopilotLendingFacts = previous && previous.owner === owner ? previous : { owner };
    if (read.kind === 'POSITIONS') {
      if (!owner) return { ...base, positions: { unavailable: 'SOLANA_LENDING_OWNER_REQUIRED' } };
      const result = await bounded(actions.positions(owner), timeoutMs);
      const valid = result.ok && isObject(result.value) && Array.isArray(result.value.positions) && Array.isArray(result.value.notices);
      return { ...base, positions: valid ? result.value as LendingPositionsRead : { unavailable: result.ok ? 'SOLANA_LENDING_READ_INVALID' : result.code } };
    }
    const comparisons = await Promise.all(read.queries.slice(0, 3).map(async query => {
      const result = await bounded(actions.compare(query), timeoutMs);
      const valid = result.ok && isObject(result.value) && Array.isArray(result.value.candidates);
      return { key: lendingQueryKey(query), comparison: valid ? result.value as LendingComparison : null,
        ...valid ? {} : { unavailable: result.ok ? 'SOLANA_LENDING_READ_INVALID' : result.code } };
    }));
    return { ...base, comparisons: [...(base.comparisons ?? []).filter(item => !comparisons.some(next => next.key === item.key)), ...comparisons] };
  };
}
