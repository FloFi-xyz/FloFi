// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-003: the browser-local, encrypted lifecycle of Cloak operations.
 *
 * Disposable: everything here. Notes are always recoverable from the wallet signature that derives the
 * Cloak account and a fresh note-index scan, so deleting this journal never destroys access to funds.
 * What it protects: a reviewed operation is executed at most once from this browser profile, inputs it
 * spends are reserved until settlement, and an interrupted submission is reconciled instead of retried.
 * Nothing in it is a spending secret. Records are AES-GCM sealed under keys derived from the wallet
 * signature, and record names are HMACs, so the store reveals neither amounts nor counterparties.
 */
export type JournalStore = {
  get(key: string): Promise<string | null>;
  /** Fails when the key exists: an exclusive claim across tabs. */
  add(key: string, value: string): Promise<void>;
  put(key: string, value: string): Promise<void>;
  delete(keys: readonly string[]): Promise<void>;
  keys(prefix: string): Promise<string[]>;
  close?(): void;
};
export type JournalCrypto = { seal(name: string, plaintext: string): Promise<string>; open(name: string, sealed: string): Promise<string>; name(...parts: string[]): Promise<string> };

export const OPERATION_KINDS = ['deposit', 'transfer', 'withdraw', 'swap'] as const;
export type OperationKind = typeof OPERATION_KINDS[number];
export const OPERATION_STATES = ['PREPARED', 'AUTHORIZED', 'SUBMITTED', 'FINALIZED', 'FAILED', 'UNCERTAIN', 'CANCELLED', 'REFUNDED'] as const;
export type OperationState = typeof OPERATION_STATES[number];
const TERMINAL: readonly OperationState[] = ['FINALIZED', 'FAILED', 'CANCELLED', 'REFUNDED'];
/** States that may still have moved funds. They block a duplicate and keep their inputs reserved. */
const OPEN: readonly OperationState[] = ['AUTHORIZED', 'SUBMITTED', 'UNCERTAIN'];
const NEXT: Readonly<Record<OperationState, readonly OperationState[]>> = {
  PREPARED: ['AUTHORIZED', 'CANCELLED'],
  AUTHORIZED: ['SUBMITTED', 'FINALIZED', 'FAILED', 'UNCERTAIN', 'REFUNDED'],
  SUBMITTED: ['FINALIZED', 'FAILED', 'UNCERTAIN', 'REFUNDED'],
  UNCERTAIN: ['FINALIZED', 'FAILED', 'REFUNDED'],
  FINALIZED: [], FAILED: [], CANCELLED: [], REFUNDED: [],
};

export type OperationRecord = {
  readonly id: string;
  readonly kind: OperationKind;
  /** Batch membership, so independent outcomes stay grouped in History. */
  readonly batchId?: string;
  readonly asset: 'SOL' | 'USDC' | 'USDT';
  readonly outputAsset?: 'USDC' | 'USDT';
  /** Base units as decimal strings. */
  readonly amount: string;
  readonly fee: string;
  /** Public address, or a shortened Cloak address for a private recipient. */
  readonly counterparty: string | null;
  readonly digest: string;
  readonly state: OperationState;
  readonly inputs: readonly string[];
  /** For deposits: the commitment of the note being created, found by a later scan. */
  readonly expectedCommitment?: string;
  readonly signature?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly code?: string;
};

const DIGEST = /^[0-9a-f]{64}$/, COMMITMENT = /^[1-9][0-9]{0,77}$/, AMOUNT = /^(0|[1-9][0-9]{0,25})$/, ID = /^[0-9a-f]{32}$/;
const fail = (code = 'CLOAK_JOURNAL_UNAVAILABLE'): never => { throw new Error(code); };
/** Finished records older than this are removed on the next unlock. Open ones are never pruned. */
export const JOURNAL_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

function valid(record: OperationRecord): boolean {
  return typeof record === 'object' && record !== null && ID.test(record.id) && OPERATION_KINDS.includes(record.kind) &&
    ['SOL', 'USDC', 'USDT'].includes(record.asset) && (record.outputAsset === undefined || ['USDC', 'USDT'].includes(record.outputAsset)) &&
    AMOUNT.test(record.amount) && AMOUNT.test(record.fee) && DIGEST.test(record.digest) && OPERATION_STATES.includes(record.state) &&
    Array.isArray(record.inputs) && record.inputs.length <= 2 && record.inputs.every(input => COMMITMENT.test(input)) &&
    new Set(record.inputs).size === record.inputs.length &&
    (record.expectedCommitment === undefined || COMMITMENT.test(record.expectedCommitment)) &&
    (record.batchId === undefined || ID.test(record.batchId)) &&
    (record.counterparty === null || typeof record.counterparty === 'string' && record.counterparty.length <= 128) &&
    Number.isSafeInteger(record.createdAt) && Number.isSafeInteger(record.updatedAt) && record.updatedAt >= record.createdAt;
}

export function bindJournal(store: JournalStore, crypto: JournalCrypto, now: () => number = Date.now) {
  const prefix = async () => (await crypto.name('journal')) + ':';
  const recordKey = async (id: string) => (await prefix()) + 'op:' + await crypto.name('op', id);
  const claimKey = async (digest: string) => (await prefix()) + 'claim:' + await crypto.name('claim', digest);
  const reservationKey = async (commitment: string) => (await prefix()) + 'input:' + await crypto.name('input', commitment);

  async function read(key: string): Promise<OperationRecord | null> {
    const sealed = await store.get(key);
    if (sealed === null) return null;
    const record = JSON.parse(await crypto.open(key, sealed)) as OperationRecord;
    if (!valid(record) || await recordKey(record.id) !== key) return fail();
    return record;
  }
  async function write(record: OperationRecord) {
    if (!valid(record)) fail('CLOAK_JOURNAL_RECORD_INVALID');
    const key = await recordKey(record.id);
    await store.put(key, await crypto.seal(key, JSON.stringify(record)));
  }
  async function list(): Promise<OperationRecord[]> {
    const keys = (await store.keys((await prefix()) + 'op:'));
    const records = await Promise.all(keys.map(read));
    return records.filter((record): record is OperationRecord => record !== null).sort((a, b) => b.createdAt - a.createdAt);
  }
  async function reservedBy(commitment: string): Promise<string | null> {
    const key = await reservationKey(commitment), sealed = await store.get(key);
    return sealed === null ? null : crypto.open(key, sealed);
  }

  return Object.freeze({
    list,
    get: async (id: string) => ID.test(id) ? read(await recordKey(id)) : null,
    async isReserved(commitment: bigint) { return await reservedBy(commitment.toString()) !== null; },
    /**
     * Record a reviewed operation. A second operation with the same reviewed digest, or one spending an
     * input another open operation holds, is refused here and in every other tab of this profile.
     */
    async prepare(record: Omit<OperationRecord, 'state' | 'createdAt' | 'updatedAt'>): Promise<OperationRecord> {
      const at = now(), full: OperationRecord = { ...record, state: 'PREPARED', createdAt: at, updatedAt: at };
      if (!valid(full)) fail('CLOAK_JOURNAL_RECORD_INVALID');
      for (const input of full.inputs) if (await reservedBy(input) !== null) fail('CLOAK_INPUT_RESERVED');
      const claim = await claimKey(full.digest);
      try { await store.add(claim, await crypto.seal(claim, full.id)); } catch { fail('CLOAK_OPERATION_DUPLICATE'); }
      const reserved: string[] = [];
      try {
        for (const input of full.inputs) {
          const key = await reservationKey(input);
          await store.add(key, await crypto.seal(key, full.id));
          reserved.push(key);
        }
      } catch {
        await store.delete([claim, ...reserved]);
        fail('CLOAK_INPUT_RESERVED');
      }
      await write(full);
      return full;
    },
    async transition(id: string, state: OperationState, patch: Pick<Partial<OperationRecord>, 'signature' | 'code'> = {}): Promise<OperationRecord> {
      const current = ID.test(id) ? await read(await recordKey(id)) : null;
      if (!current) return fail('CLOAK_OPERATION_UNKNOWN');
      if (!NEXT[current.state].includes(state)) return fail('CLOAK_OPERATION_STATE_INVALID');
      if (patch.signature !== undefined && !/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(patch.signature)) fail('CLOAK_JOURNAL_RECORD_INVALID');
      if (patch.code !== undefined && !/^[A-Z][A-Z0-9_]{2,80}$/.test(patch.code)) fail('CLOAK_JOURNAL_RECORD_INVALID');
      const next: OperationRecord = { ...current, ...patch, state, updatedAt: Math.max(now(), current.updatedAt) };
      await write(next);
      // Settled or abandoned: the inputs are spent or free again, and the same review may be prepared anew.
      if (state === 'FAILED' || state === 'CANCELLED') {
        const keys = await Promise.all(current.inputs.map(reservationKey));
        const owned = (await Promise.all(keys.map(async key => (await store.get(key)) === null ? null : await crypto.open(key, (await store.get(key))!))))
          .map((owner, i) => owner === id ? keys[i]! : null).filter((key): key is string => key !== null);
        await store.delete([...owned, await claimKey(current.digest)]);
      }
      return next;
    },
    /** Operations that may still have moved funds and must be reconciled before anything else spends. */
    async open() { return (await list()).filter(record => OPEN.includes(record.state)); },
    /** Removes finished records past retention. Open operations, their reservations and claims stay. */
    async prune() {
      const cutoff = now() - JOURNAL_RETENTION_MS, stale = (await list()).filter(r => TERMINAL.includes(r.state) && r.updatedAt < cutoff);
      if (stale.length) await store.delete(await Promise.all(stale.map(r => recordKey(r.id))));
      return stale.length;
    },
    /**
     * Deletes this account's journal on this device. Refused while an operation may still have moved
     * funds, unless the person confirms that they understand a later duplicate could then go unnoticed.
     */
    async forget(options: { readonly includeOpen?: boolean } = {}) {
      if (!options.includeOpen && (await list()).some(record => OPEN.includes(record.state))) fail('CLOAK_OPERATION_OPEN');
      const keys = await store.keys(await prefix());
      await store.delete(keys);
      return keys.length;
    },
  });
}
export type Journal = ReturnType<typeof bindJournal>;
export const isTerminal = (state: OperationState) => TERMINAL.includes(state);
export const isOpen = (state: OperationState) => OPEN.includes(state);

/** IndexedDB, separate from the immutable checkpoint store. Strict durability; no persistent-storage request. */
export async function openJournalStore(): Promise<JournalStore> {
  if (typeof indexedDB === 'undefined') fail('CLOAK_STORAGE_UNAVAILABLE');
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('flofi-cloak-journal-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('records');
    request.onsuccess = () => { const db = request.result; db.onversionchange = () => db.close(); resolve(db); };
    request.onerror = () => reject(new Error('CLOAK_STORAGE_UNAVAILABLE'));
    request.onblocked = () => reject(new Error('CLOAK_STORAGE_UNAVAILABLE'));
  });
  const run = <T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void) => new Promise<T>((resolve, reject) => {
    const tx = db.transaction('records', mode, { durability: 'strict' });
    let request: IDBRequest<T> | void;
    tx.oncomplete = () => resolve(request ? request.result : undefined as T);
    tx.onabort = tx.onerror = () => reject(new Error('CLOAK_STORAGE_CONFLICT'));
    try { request = work(tx.objectStore('records')); } catch { tx.abort(); }
  });
  return {
    close: () => db.close(),
    get: async key => { const value = await run<unknown>('readonly', store => store.get(key)); return typeof value === 'string' ? value : null; },
    add: async (key, value) => { await run('readwrite', store => store.add(value, key)); },
    put: async (key, value) => { await run('readwrite', store => store.put(value, key)); },
    delete: async keys => { await run('readwrite', store => { for (const key of keys) store.delete(key); }); },
    keys: async prefix => (await run<IDBValidKey[]>('readonly', store => store.getAllKeys(IDBKeyRange.bound(prefix, prefix + '￿'))))
      .filter((key): key is string => typeof key === 'string'),
  };
}
