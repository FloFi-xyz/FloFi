// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-PERFORMANCE-001: how long the page keeps following a submitted transaction by itself, and how often it asks.
 *
 * Every observation is the run's existing read-only `observe` (chain reads and reconciliation of what was already submitted): it never
 * signs, submits, retries a submission or creates an attempt. The first 30 s ask every 2 s, as before, while a confirmation is most likely;
 * the page then keeps following for about four more minutes at 4 s and 10 s instead of stopping after 60 s and waiting for a click. The
 * durable worker keeps reconciling after that, and a page that comes back resumes from the durable record.
 */
/** BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: the bound of one automatic observation (the manual check's own response deadline is 30 s too). */
export const OBSERVATION_TIMEOUT_MS = 30_000;
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): how long a store may follow inside its own operation, where the card's other actions wait: one minute, as before
 * the shared schedule. The durable record is read again after it (state/settlement-sync.ts), without holding the card.
 */
export const HELD_FOLLOW_MS = 60_000;
export const OBSERVATION_DELAYS_MS: readonly number[] = Object.freeze([
  ...Array<number>(15).fill(2_000), ...Array<number>(15).fill(4_000), ...Array<number>(18).fill(10_000),
]);

/**
 * BUILD-V2-002 (a confirmed Base Send stayed "0 of 1 actions completed"), shared by every flow since BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): an
 * observation failure that says nothing about the run itself — a read the network or FloFi did not answer, the run's lease held by the worker's own
 * observation of it, an observation past its bound, or an unclassified browser failure. A page keeps following through it on the same schedule. A
 * classified code of the flow (a mismatch, a missing run) still ends the follow.
 */
export function observationTransient(cause: unknown): boolean {
  const code = cause instanceof Error ? cause.message : '';
  return !/^[A-Z][A-Z0-9_]{2,80}$/.test(code) || ['OBSERVATION_TIMEOUT', 'EXECUTION_LEASE_LOST', 'RPC_READ_ABANDONED', 'PUBLIC_INTERNAL_ERROR'].includes(code)
    || /^(?:PUBLIC|SOLANA)_RPC_|_UNAVAILABLE$|_TIMEOUT$|_RATE_LIMITED$|_BUSY$/.test(code);
}

/**
 * BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: follows a bridge whose deposit is confirmed until its delivery is verified, when another step waits for it: on the same schedule, only while the page is in
 * front, and without holding the card. The durable record is read as before once it ends.
 */
export const followDelivery = <T extends { readonly verdict: string; readonly credit?: unknown }>(observe: () => Promise<T>, active: () => boolean): Promise<unknown> =>
  observeUntilSettled(observe, value => value.verdict !== 'PENDING' || Boolean(value.credit),
    { active: () => active() && (typeof document === 'undefined' || document.visibilityState === 'visible'), timeoutMs: OBSERVATION_TIMEOUT_MS, transient: observationTransient }).catch(() => undefined);

/** Internal: the follow ended (unmounted, replaced run) while it waited; never thrown to a caller. */
const OBSERVATION_INACTIVE = 'OBSERVATION_INACTIVE';
export type ObservationOutcome<T> = { readonly value: T | null; readonly settled: boolean; readonly observations: number };

/**
 * Calls `observe` until `settled` holds, the schedule ends or `active()` turns false (unmounted, replaced run). A failed observation ends the
 * loop with its error, as the stores' loops always did, unless the store classifies it as `transient` (BUILD-V2-002); the person can check
 * again. Returns the last value seen.
 */
export async function observeUntilSettled<T>(observe: () => Promise<T>, settled: (value: T) => boolean, options: {
  readonly delays?: readonly number[]; readonly sleep?: (ms: number) => Promise<void>; readonly active?: () => boolean;
  /**
   * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: the longest one observation may take (milliseconds). An observation still unanswered then ends
   * the follow with `OBSERVATION_TIMEOUT` (an unknown outcome, never "nothing was sent"), so a lost read response never keeps a page following —
   * and its manual check hidden — forever; the person checks again. Absent: no bound (as before).
   */
  readonly timeoutMs?: number;
  /**
   * BUILD-V2-002: failures a store knows to be momentary (a read the network or FloFi did not answer, an observation past its bound). Such a
   * failure does not end the follow: the next observation runs at the schedule's next delay, exactly as after an unsettled answer, so one lost
   * read no longer leaves a submitted transaction "in progress" until the person presses Check status. The follow stays bounded by the same
   * schedule; if its last observation failed, the follow ends with that error (as before). Observation stays read-only: nothing is signed,
   * submitted or retried as a submission. Absent: every failure ends the follow (as before).
   */
  readonly transient?: (cause: unknown) => boolean } = {}): Promise<ObservationOutcome<T>> {
  const delays = options.delays ?? OBSERVATION_DELAYS_MS, active = options.active ?? (() => true);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  // BUILD-FLOFI-AGENTIC-PERFORMANCE-001: an observation past its bound is still running (a server action is never cancelled, and a tab runs its
  // server actions one at a time). The next observation waits for it instead of queueing behind it, so a slow network never piles observations
  // up in front of the person's own actions (Simulate, Review) in the same tab. The wait is inside the same bound: one that is never answered
  // still ends in OBSERVATION_TIMEOUT, and no observation starts after its bound passed or after the follow became inactive.
  let running: Promise<unknown> | null = null;
  const bounded = (): Promise<T> => {
    let expired = false, timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = (async (): Promise<T> => {
      if (running) await running;
      if (expired) throw new Error('OBSERVATION_TIMEOUT');
      if (!active()) throw new Error(OBSERVATION_INACTIVE);
      const call = observe(), done: Promise<unknown> = call.then(() => undefined, () => undefined);
      running = done;
      void done.then(() => { if (running === done) running = null; });
      return call;
    })();
    if (options.timeoutMs === undefined) return attempt;
    return Promise.race([attempt, new Promise<never>((_, reject) => { timer = setTimeout(() => { expired = true; reject(new Error('OBSERVATION_TIMEOUT')); }, options.timeoutMs); })])
      .finally(() => clearTimeout(timer));
  };
  let value: T | null = null, observations = 0;
  for (let i = 0; i <= delays.length; i++) {
    if (!active()) return { value, settled: false, observations };
    try { value = await bounded(); }
    catch (cause) {
      // The follow became inactive while it waited for the previous observation: it ends quietly, as before any observation.
      if (cause instanceof Error && cause.message === OBSERVATION_INACTIVE) return { value, settled: false, observations };
      observations++;
      if (!options.transient?.(cause) || i === delays.length) throw cause;
      await sleep(delays[i]!);
      continue;
    }
    observations++;
    if (settled(value)) return { value, settled: true, observations };
    if (i === delays.length) break;
    await sleep(delays[i]!);
  }
  return { value, settled: false, observations };
}
