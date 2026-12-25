// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-010 (P02): how the account that keeps everything signs in, for the page that asks for it. The server named the kinds when it found that account
 * (`ACCOUNT_EXISTS_FOR_EMAIL`); they are kept in this tab until the move ends. Kinds only ("google"), never an address or an identity; display only.
 */
type Tab = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const KEY = 'flofi.move-target', KINDS = ['google', 'apple', 'email', 'eip155', 'solana'];
/** As long as the move itself (`ACCOUNT_MOVE_MS`). */
const KEPT_MS = 15 * 60_000;

export function keepMoveTarget(tab: Tab, kinds: readonly string[], now = Date.now()): void {
  try { tab.setItem(KEY, JSON.stringify({ kinds: kinds.filter(kind => KINDS.includes(kind)), at: now })); } catch { /* the page then asks for the account without naming its methods */ }
}
export function readMoveTarget(tab: Tab, now = Date.now()): readonly string[] | null {
  try {
    const kept = JSON.parse(tab.getItem(KEY) ?? 'null') as { readonly kinds?: unknown; readonly at?: unknown } | null;
    if (!kept || !Array.isArray(kept.kinds) || typeof kept.at !== 'number' || now - kept.at > KEPT_MS || now < kept.at) return null;
    const kinds = kept.kinds.filter((kind): kind is string => typeof kind === 'string' && KINDS.includes(kind));
    return kinds.length ? kinds : null;
  } catch { return null; }
}
export function forgetMoveTarget(tab: Tab): void { try { tab.removeItem(KEY); } catch { /* nothing kept */ } }
