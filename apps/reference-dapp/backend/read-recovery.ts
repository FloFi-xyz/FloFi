// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P03): one more try of a simulation whose reads the network or a quote provider did not answer.
 *
 * A node behind the head it just named, a block that moved or a provider that dropped the request answers a moment later, and the person pressed Simulate a second time for it. Only the
 * methods that read and prepare are tried again, never one that hands over, signs, records or submits. A read that failed saved no run, so nothing is made twice.
 */
const SIMULATES: ReadonlySet<string> = new Set(['simulate', 'prepare']);
/** What a node or a provider answers when it was the one that failed. A refusal of the request itself (funds, liquidity, route, configuration) is never here. */
const UNANSWERED = /^(?:PUBLIC_RPC_HISTORY_UNAVAILABLE|(?:UNISWAP_)?STALE_CHAIN_HEAD|QUOTE_BLOCK_REORG|(?:UNIVERSAL|ROUTER)_STALE_SOURCE_HEAD|UNIVERSAL_PROVIDER_(?:TIMEOUT|UNAVAILABLE))$/;
/** The bridges' transport asks each endpoint once. The swaps' own already waited half a minute for this one. */
const BRIDGES = /^crosschain-(?:universal|router)(?:-|$)/;
/** A first try that took this long is not made again: the page stops waiting at 60 s. */
export const RECOVERY_WINDOW_MS = 25_000;
export const RECOVERY_DELAY_MS = 1_000;

export const recoverable = (flow: string, method: string, code: string): boolean =>
  SIMULATES.has(method) && (UNANSWERED.test(code) || code === 'PUBLIC_RPC_UNAVAILABLE' && BRIDGES.test(flow));

/** `call`, once more when its reads were not answered. Everything is read and quoted anew: nothing of the first try is kept. */
export async function withReadRecovery<T>(flow: string, method: string, call: () => Promise<T>, options: { readonly delayMs?: number; readonly now?: () => number; readonly onRetry?: (code: string) => void } = {}): Promise<T> {
  const now = options.now ?? Date.now, started = now();
  try { return await call(); }
  catch (error) {
    const code = error instanceof Error ? error.message : '';
    if (!recoverable(flow, method, code) || now() - started > RECOVERY_WINDOW_MS) throw error;
    options.onRetry?.(code);
    await new Promise(resolve => setTimeout(resolve, options.delayMs ?? RECOVERY_DELAY_MS));
    return call();
  }
}
