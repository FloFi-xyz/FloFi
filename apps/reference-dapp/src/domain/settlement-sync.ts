// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (EXEC-02): after a bridge deposit confirmed at the source, the run settles server-side — the backend
 * worker observes the fill and both chains' safe heads and reconciles the durable record. The browser stopped reading that record once the source
 * attempt confirmed, so the Canvas, Execute, the Assistant and the Dashboard kept showing the state from the moment of the deposit until the owner
 * pressed "Check status".
 *
 * These helpers decide when the browser re-reads the DURABLE record (the `status` read: a database read, no chain RPC, never an observation) and
 * whether a read answer may replace the record already shown. Presentation only: nothing here observes, reconciles, signs or submits.
 */

/** The run phases in which a bridge settles on its own (the deposit confirmed; only the worker's observation moves it). */
export const SETTLING_PHASES: readonly string[] = ['SOURCE_CONFIRMED', 'IN_FLIGHT', 'DESTINATION_OBSERVED', 'RECOVERY_REQUIRED'];
/** Cadence of the durable re-read while a run settles and the page is visible (the worker's own first retries are 15 s apart). */
export const SETTLEMENT_SYNC_MS = 15_000;

/** The fields every bridge record (cross-chain router, universal router) shares that order its settlement. */
export type SettlementRecord = {
  readonly id: string; readonly verdict: string; readonly phase: string;
  /** The run's owner wallet, where the record carries it: a read for another owner is never adopted (defence in depth; reads are owner-scoped). */
  readonly owner?: string;
  /** Router records mark each side `safe` once its block is final; universal records mark each side `final`. */
  readonly source: object | null; readonly destination: object | null;
  /** The run's own wallet requests (approval, unwrap, deposit), in order. */
  readonly attempts?: readonly { readonly state: string }[];
};
/** The states in which a submitted wallet request still settles without its owner: the durable worker keeps observing exactly these. */
export const SETTLING_ATTEMPT_STATES: readonly string[] = ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'];
/** How far one wallet request has come: prepared, handed to the wallet, submitted (whatever is known of it), final. */
const attemptRank = (state: string | undefined): number => state === undefined ? -1 : state === 'PREPARED' ? 0 : state === 'SUBMITTING' ? 1 : SETTLING_ATTEMPT_STATES.includes(state) ? 2 : 3;
/** Whether `after` can follow `before` (the same append-only attempts): never fewer, and the last shared one never moves back. */
const attemptsForward = (before: readonly { readonly state: string }[], after: readonly { readonly state: string }[]): boolean => after.length >= before.length
  && (after.length > before.length || attemptRank(after.at(-1)?.state) >= attemptRank(before.at(-1)?.state));
const flag = (side: object | null, name: 'safe' | 'final'): boolean => Boolean(side && (side as Record<string, unknown>)[name] === true);

/**
 * Whether the run is settling: its durable record can still change without any owner action. BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): also while a
 * wallet request of its own (an approval, an unwrap, the deposit) was submitted and has no final result: the page's follow is bounded, the worker's is not.
 */
export function settlementSyncDue(record: SettlementRecord | null | undefined): boolean {
  return Boolean(record && record.verdict === 'PENDING' && (SETTLING_PHASES.includes(record.phase) || SETTLING_ATTEMPT_STATES.includes(record.attempts?.at(-1)?.state ?? '')));
}

/**
 * The PENDING phases in the order a run can move through them. RECOVERY_REQUIRED (fill deadline passed, refund expected) ranks before
 * DESTINATION_OBSERVED: a fill verified after the deadline legally moves the run on to DESTINATION_OBSERVED (router-service `observeSettlement`).
 * Any other phase ranks last.
 */
const LIFECYCLE = ['PREPARED', 'AUTHORIZED', 'SOURCE_SUBMITTED', 'SOURCE_CONFIRMED', 'IN_FLIGHT', 'RECOVERY_REQUIRED', 'DESTINATION_OBSERVED'];
/** How far a PENDING record has settled: its phase, then the facts it holds (destination observed, each side final). */
function progress(record: SettlementRecord): readonly number[] {
  const phase = LIFECYCLE.indexOf(record.phase);
  return [phase < 0 ? LIFECYCLE.length : phase, record.destination ? 1 : 0, flag(record.source, 'safe') || flag(record.source, 'final') ? 1 : 0,
    flag(record.destination, 'safe') || flag(record.destination, 'final') ? 1 : 0];
}

/**
 * Whether `incoming` (a durable read that may have been answered late) may replace `shown`. Another run is never adopted here. For the same run:
 * a terminal record (reconciled, refunded, divergent, failed) is always adopted — whatever facts it holds, it is the newer truth; a PENDING record
 * is adopted unless it would move the run back (an earlier phase, an observed destination or a final side no longer there), which only a stale
 * answer can do (the record is append-only and never regresses). Nothing replaces a terminal record shown.
 */
export function adoptSettlementRead(shown: SettlementRecord | null | undefined, incoming: SettlementRecord): boolean {
  if (!shown || shown.id !== incoming.id || shown.verdict !== 'PENDING') return false;
  if (shown.owner !== undefined && incoming.owner !== undefined && shown.owner.toLowerCase() !== incoming.owner.toLowerCase()) return false;
  if (incoming.verdict !== 'PENDING') return true;
  const before = progress(shown), after = progress(incoming);
  return after.every((value, index) => value >= before[index]!) && attemptsForward(shown.attempts ?? [], incoming.attempts ?? []);
}

/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): the fields every single-network run shares (swaps on Solana, transfers, lending, liquidity, perpetuals):
 * one or several wallet requests, an append-only journal and append-only observations where the record keeps them, and a verdict.
 */
export type RunRecord = { readonly id: string; readonly verdict: string; readonly notSubmitted?: boolean; readonly attempt?: { readonly state: string } | null;
  readonly attempts?: readonly { readonly state: string }[]; readonly journal?: { readonly entries: readonly unknown[] }; readonly observations?: readonly unknown[] };
const attemptsOf = (record: RunRecord) => record.attempts ?? (record.attempt ? [record.attempt] : []);
/** Whether a submitted request of the run has no final result yet: only then can its durable record change without its owner. */
export function runSyncDue(record: RunRecord | null | undefined): boolean {
  return Boolean(record && record.verdict === 'PENDING' && !record.notSubmitted && attemptsOf(record).some(attempt => SETTLING_ATTEMPT_STATES.includes(attempt.state)));
}
/** The answer to a submit that says nothing about it: FloFi's own server could not be reached, or did not answer in time. Any other code is the run's own refusal. */
export const submissionUnanswered = (code: string): boolean => /^(?:CLOUD_(?:API|RUNTIME)_|IDEMPOTENCY_)/.test(code);
/**
 * BUILD-FLOFI-EXECUTION-CONTINUITY-FIX-001 (P02): the durable record of a run whose submit never answered; null when it cannot be read. A request still
 * PREPARED is observed once, as the lending runs do: the run's own lock puts that after any submit still arriving, so it either follows what that submit
 * recorded or closes the request as never submitted (a later submit is then refused). Reads and closes only: nothing is signed or sent again.
 */
export async function lostSubmission<T>(input: { readonly status: () => Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false }>;
  readonly observe: () => Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false }>; readonly state: (record: T) => string | null | undefined }): Promise<T | null> {
  const read = async (call: typeof input.status) => { const answer = await call().catch(() => null); return answer?.ok ? answer.value : null; };
  const current = await read(input.status);
  return current && input.state(current) !== 'PREPARED' ? current : await read(input.observe) ?? current;
}
/** Whether a durable read (possibly answered late) may replace the run shown: the same run, still unsettled, and never an older record of it. */
export function adoptRunRead(shown: RunRecord | null | undefined, incoming: RunRecord): boolean {
  if (!shown || shown.id !== incoming.id || !runSyncDue(shown)) return false;
  return (incoming.journal?.entries.length ?? 0) >= (shown.journal?.entries.length ?? 0) && (incoming.observations?.length ?? 0) >= (shown.observations?.length ?? 0)
    && attemptsForward(attemptsOf(shown), attemptsOf(incoming));
}
