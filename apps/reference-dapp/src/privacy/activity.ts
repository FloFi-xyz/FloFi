// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-010: whether a private operation is executing in this tab (a wallet prompt, a proof, a submission or its settlement).
 * The chat asks before it replaces or removes a private card, so a correction or "exit" never takes away the card of an operation that is
 * still moving funds. Deliberately free of the Cloak SDK and of every other import: the conversation state of every build reads it.
 */
let running = 0;
export const privateOperationRunning = (): boolean => running > 0;
export async function trackPrivateOperation<T>(run: () => Promise<T>): Promise<T> {
  running++;
  try { return await run(); } finally { running--; }
}
