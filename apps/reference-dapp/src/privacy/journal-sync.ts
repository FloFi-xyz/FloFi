// SPDX-License-Identifier: AGPL-3.0-only
import type { JournalStore } from './journal';
import { cloakJournal } from '../app/cloak-journal-action';

/**
 * BUILD-PRIVACY-008 (P03/P07): the account's journal on the server, authoritative after one-time local import. Names and values are already HMAC-named and
 * AES-GCM-sealed with keys from the wallet signature, so every device of the same wallet derives the same names and can read the same records,
 * and the server reads none of them. With the server journal, an exclusive claim is won once across devices (a duplicate deposit started on
 * another device is refused). Only staging can fall back to device storage when the table is missing.
 */
export type JournalMode = 'account' | 'device';
export const journalRemote = (scope: string) => async <T>(request: Parameters<typeof cloakJournal>[0]): Promise<T> => {
  const result = await cloakJournal(request, scope);
  if (!result.ok) throw new Error(result.code);
  return result.value as T;
};

export async function syncedJournalStore(local: JournalStore, remoteCall: ReturnType<typeof journalRemote>): Promise<{ store: JournalStore; mode: JournalMode }> {
  if (await remoteCall<boolean>({ op: 'available' }) === false) return { store: local, mode: 'device' };
  const store: JournalStore = {
    ...local.close ? { close: () => local.close!() } : {},
    // The server is authoritative; a value only this device has is uploaded at unlock (`upload`).
    get: async key => await remoteCall<string | null>({ op: 'get', key }),
    async reserve(entries) { await remoteCall({ op: 'reserve', entries }); },
    async replace(key,previous,value) { return remoteCall<boolean>({ op: 'replace', key, previous, value }); },
    async add(key, value) {
      if (!await remoteCall<boolean>({ op: 'add', key, value })) throw new Error('CLOAK_JOURNAL_EXISTS');
    },
    async put(key, value) { await remoteCall({ op: 'put', key, value }); },
    async delete(keys) {
      for (let at = 0; at < keys.length; at += 1_000) await remoteCall({ op: 'delete', keys: keys.slice(at, at + 1_000) });
    },
    // The server's names only: a record another device deleted must not come back from this device's copy.
    keys: async prefix => remoteCall<string[]>({ op: 'keys', prefix }),
  };
  return { store, mode: 'account' };
}

/**
 * Records this device kept before the account journal existed are added to it once: claims and reservations only where no other device holds
 * that name (a conflict there means another device's operation owns it), operation records where the server has none.
 */
export async function uploadDeviceJournal(local: JournalStore, prefix: string, remoteCall: ReturnType<typeof journalRemote>) {
  // BUILD-FLOFI-PRODUCT-EVOLUTION-001 (P10): nothing kept on this device (every unlock after the first import) needs no server round trip.
  // Server Actions are dispatched one at a time, so each skipped call shortens the unlock by a full request.
  const kept = await local.keys(prefix);
  if (!kept.length) return 0;
  const present = new Set(await remoteCall<string[]>({ op: 'keys', prefix }));
  let uploaded = 0;
  for (const key of kept) {
    if (present.has(key)) { await local.delete([key]); continue; }
    const value = await local.get(key);
    if (value === null) continue;
    if (await remoteCall<boolean>({ op: 'add', key, value })) uploaded++;
    await local.delete([key]);
  }
  return uploaded;
}
