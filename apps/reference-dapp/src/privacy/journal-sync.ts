// SPDX-License-Identifier: AGPL-3.0-only
import type { JournalStore } from './journal';
import { cloakJournal } from '../app/cloak-journal-action';

/**
 * BUILD-PRIVACY-008 (P03/P07): the account's journal on the server, mirrored on this device. Names and values are already HMAC-named and
 * AES-GCM-sealed with keys from the wallet signature, so every device of the same wallet derives the same names and can read the same records,
 * and the server reads none of them. With the server journal, an exclusive claim is won once across devices (a duplicate deposit started on
 * another device is refused). Without it (schema 45 not applied, signed out, not staging), the journal stays on this device, as before.
 */
export type JournalMode = 'account' | 'device';
const remote = async <T>(request: Parameters<typeof cloakJournal>[0]): Promise<T> => {
  const result = await cloakJournal(request);
  if (!result.ok) throw new Error(result.code);
  return result.value as T;
};

export async function syncedJournalStore(local: JournalStore, remoteCall: typeof remote = remote): Promise<{ store: JournalStore; mode: JournalMode }> {
  try { if (await remoteCall<boolean>({ op: 'available' }) !== true) return { store: local, mode: 'device' }; }
  catch { return { store: local, mode: 'device' }; }
  const store: JournalStore = {
    ...local.close ? { close: () => local.close!() } : {},
    // The server is authoritative; a value only this device has is uploaded at unlock (`upload`).
    get: async key => await remoteCall<string | null>({ op: 'get', key }) ?? await local.get(key),
    async add(key, value) {
      if (!await remoteCall<boolean>({ op: 'add', key, value })) throw new Error('CLOAK_JOURNAL_EXISTS');
      await local.put(key, value);
    },
    async put(key, value) { await remoteCall({ op: 'put', key, value }); await local.put(key, value); },
    async delete(keys) {
      for (let at = 0; at < keys.length; at += 1_000) await remoteCall({ op: 'delete', keys: keys.slice(at, at + 1_000) });
      await local.delete(keys);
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
export async function uploadDeviceJournal(local: JournalStore, prefix: string, remoteCall: typeof remote = remote) {
  const present = new Set(await remoteCall<string[]>({ op: 'keys', prefix }));
  let uploaded = 0;
  for (const key of await local.keys(prefix)) {
    if (present.has(key)) continue;
    const value = await local.get(key);
    if (value === null) continue;
    if (await remoteCall<boolean>({ op: 'add', key, value })) uploaded++;
  }
  return uploaded;
}
