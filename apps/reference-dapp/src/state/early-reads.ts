// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PERFORMANCE-CORE-001 (owner request: Agents, Automations and the Portfolio opened empty and filled in later): a page's own read, started a moment
 * before the page is opened (the pointer or the keyboard reached its link, or the app was idle), and handed to that page as its first read.
 *
 * It is the page's read made earlier, nothing else: the same request, checked by the server against the session's cookies. Memory only, given once, for at most
 * EARLY_MS after it was asked, and only under exactly the key it was asked for, which names the person and the wallets. A wallet proof, an operation that settled and
 * coming back to this tab make it unusable (`portfolioGeneration`), for the reason a later question joins no read from before them. A read that failed is not an answer:
 * the page then asks for itself, as if nothing had been asked. It grants nothing: what a person approves is simulated and checked again where it always was.
 */
import { portfolioGeneration } from './portfolio-changes';

/** Older than this it is no longer the page's own read: the page draws what was remembered of it and reads again, as on any later visit. */
export const EARLY_MS = 5_000;
const early = new Map<string, { readonly at: number; readonly generation: number; readonly read: Promise<unknown> }>();
/** How many times something changed what each page shows (`dropEarly`): the first part of a key names the page. */
const changes = new Map<string, number>(), changesOf = (key: string) => (changes.get(key.slice(0, key.indexOf(':'))) ?? 0) + (changes.get('') ?? 0);
const usable = (key: string) => {
  const entry = early.get(key);
  if (entry && Date.now() - entry.at <= EARLY_MS && entry.generation === portfolioGeneration()) return entry;
  early.delete(key);
  return null;
};
/**
 * Starts `read` for the page that will ask for `key`, unless one that page can still use is there. Resolves with its answer when it may also be remembered for a
 * later visit (`page-memory.ts`), and with null when there is none or something changed while it was read.
 */
export function readEarly<T>(key: string, read: () => Promise<T>): Promise<T | null> {
  if (usable(key)) return Promise.resolve(null);
  const before = changesOf(key), entry = { at: Date.now(), generation: portfolioGeneration(), read: read() };
  early.set(key, entry);
  return entry.read.then(value => before === changesOf(key) && entry.generation === portfolioGeneration() ? value : null, () => { if (early.get(key) === entry) early.delete(key); return null; });
}
/** The answer already being read for `key`, once, or the page's own `read`: when there is none, or it failed. `key` null: the page does not know yet who it is for. */
export function earlyOr<T>(key: string | null, read: () => Promise<T>): Promise<T> {
  const held = key === null ? null : usable(key);
  if (!held) return read();
  early.delete(key!);
  return (held.read as Promise<T>).catch(read);
}
/** Something changed what `page` shows (`forgetPage`; without one, every page: `forgetPages`): what was read for it before that, or is still being read, is not handed over or, when a page already took it, remembered. */
export function dropEarly(page = ''): void {
  changes.set(page, (changes.get(page) ?? 0) + 1);
  for (const key of early.keys()) if (!page || key.startsWith(`${page}:`)) early.delete(key);
}
/** Only for tests. */
export const forgetEarlyReads = () => early.clear();

/** Who a page of the account reads for: this document's account and the one Privy sees now; null while Privy still restores it. */
export const sessionIdentity = (conversationScope: string | null, privy: { readonly ready: boolean; readonly userId: string | null } | null): string | null =>
  privy && !privy.ready ? null : JSON.stringify([conversationScope, privy?.userId ?? null]);
/** Who the Automations page reads for: the account, the wallet and whether it was proven here. */
export const automationsIdentity = (owner: { readonly namespace: string; readonly address: string } | null, proof: { readonly accountKey?: string | null; readonly proven?: string | null } | null | undefined): string | null =>
  owner ? JSON.stringify([proof?.accountKey ?? null, `${owner.namespace}:${owner.address}`, Boolean(proof?.proven === owner.address)]) : null;
