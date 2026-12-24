// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: how long one turn of a chat may take. With an agent a turn is the model's time, FloFi's own reads (one after another, up to one for each thing the message asked for), the
 * approval, its preview and the first messages sent. Each of them had a bound of its own and their sum had none, so a turn could outlive the platform's function or the conversation's lease. A turn cut
 * there is worse than a slow one: nothing is said, its approval may have no link left, and its event is given up on after three attempts. So whoever runs turns says when it has to be done (`until`), and what is
 * left decides:
 *
 *   to start     no turn starts without `TURN_MS.start` left: its event waits for the next holder (the scheduled dispatch, or the person's next message) and no attempt is counted
 *   to decide    the model's time is the configured one or less, a read that is late fails as that read does, and past it all the person is told that FloFi did not answer in time
 *   to propose   the preview has what is left, or is left out: FloFi simulates when the person opens the link
 *   to send      a message not sent yet waits for the next sweep, which sends it
 *
 * It only ever shortens: no platform limit, lease or provider timeout is raised. Pure but for the timer. The reads themselves are in `turn-reads.ts`.
 */
/** What a request may use of its function, from its start: under `maxDuration` of `/api/channels/telegram` and `/api/channels/whatsapp` (300 s) and of `/api/channels/dispatch` (60 s), with room to answer. */
export const CHANNEL_RUN_MS = Object.freeze({ webhook: 285_000, dispatch: 55_000 });
export const TURN_MS = Object.freeze({
  /** What a turn needs to be worth starting: the dispatcher's own agent turn, its reads, and what comes after them. */ start: 42_000,
  /** FloFi's reads beyond the model's time, all of them together. */ reads: 30_000,
  /** Kept from the model for the reads its answer asks for. */ reading: 5_000,
  /**
   * Kept from the decision, and from the preview too, for the commit and the first two messages at a provider's slowest: an approval link is sent by the turn that made it or by nobody, and what the
   * message asked before it is said first. A preview is shown when there is time for it.
   */ after: 17_000,
  /** No send starts with less than this left: with the margin after `until`, one that takes its whole timeout still ends before the function does. */ last: 5_000,
  /** Between a read that is late and the end of the decision: the answer is still written. */ answer: 1_000 });

const LATE = 'CHANNEL_TURN_LATE';
export const isLate = (cause: unknown): boolean => cause instanceof Error && cause.message === LATE;
/** `work`, or a rejection (`isLate`) once `ms` have passed. What is abandoned still has its own timeout; nothing waits for it. */
export async function within<T>(work: () => Promise<T>, ms: number): Promise<T> {
  if (!(ms > 0)) throw new Error(LATE);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(LATE)), Math.min(ms, 2 ** 31 - 1)); });
  try { return await Promise.race([work(), late]); } finally { clearTimeout(timer); }
}
/** How a turn that starts with `left` ms shares them. `model`: the time one message's agent turn is configured to take. */
export const turnShares = (left: number, model: number): { readonly decideMs: number; readonly modelMs: number } => {
  const decideMs = Math.max(0, Math.min(left - TURN_MS.after, model + TURN_MS.reads));
  return { decideMs, modelMs: Math.max(0, Math.min(model, decideMs - TURN_MS.reading)) };
};
