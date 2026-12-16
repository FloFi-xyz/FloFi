// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-PRIVACY-008 P03/P07: the account journal shared by two devices of one wallet, against an in-memory stand-in for the server table.
import { describe, expect, it, vi } from 'vitest';
import { bindJournal, type JournalStore } from './journal';
import { journalCrypto } from './account';
import { syncedJournalStore, uploadDeviceJournal } from './journal-sync';

vi.mock('../app/cloak-journal-action', () => ({ cloakJournal: vi.fn() }));
vi.mock('./session', () => ({ currentPrivacyScope: vi.fn() }));

const memory = (): JournalStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, get: async k => data.get(k) ?? null, add: async (k, v) => { if (data.has(k)) throw new Error('exists'); data.set(k, v); },
    put: async (k, v) => { data.set(k, v); }, delete: async ks => { for (const k of ks) data.delete(k); },
    keys: async p => [...data.keys()].filter(k => k.startsWith(p)).sort() };
};
/** The server table's semantics: exclusive add, upsert, delete, keys by prefix. */
function server(available = true) {
  const rows = new Map<string, string>();
  const call = async (r: { op: string; entries?: [string,string][]; previous?: string; key?: string; value?: string; keys?: string[]; prefix?: string }) => {
    switch (r.op) {
      case 'reserve':
        if (r.entries!.some(([k]) => rows.has(k))) throw new Error('CLOAK_JOURNAL_EXISTS');
        for (const [k,v] of r.entries!) rows.set(k,v);
        return null;
      case 'replace':
        if (rows.get(r.key!) !== r.previous) return false;
        rows.set(r.key!,r.value!); return true;
      case 'available': return available;
      case 'get': return rows.get(r.key!) ?? null;
      case 'add': if (rows.has(r.key!)) return false; rows.set(r.key!, r.value!); return true;
      case 'put': rows.set(r.key!, r.value!); return null;
      case 'delete': for (const k of r.keys!) rows.delete(k); return null;
      case 'keys': return [...rows.keys()].filter(k => k.startsWith(r.prefix!)).sort();
    }
    throw new Error('op');
  };
  return { rows, call: call as never };
}
const keys = async () => ({ encryption: await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']),
  lookup: await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256', length: 256 }, true, ['sign']) });
const op = (n: number, digest = n.toString(16).padStart(64, '0'), inputs: string[] = []) =>
  ({ id: n.toString(16).padStart(32, '0'), kind: 'deposit' as const, asset: 'USDC' as const, amount: '1000000', fee: '0', counterparty: null, digest, inputs });

describe('BUILD-PRIVACY-008 account journal across devices', () => {
  it('reserves a workflow step once and holds an incomplete batch across devices', async () => {
    const remote = server(), sealing = journalCrypto(await keys(), ['w']);
    const a = bindJournal((await syncedJournalStore(memory(), remote.call)).store,sealing);
    const b = bindJournal((await syncedJournalStore(memory(), remote.call)).store,sealing);
    await a.saveDraft('x','private fields');
    expect((await b.drafts())[0]?.value).toBe('private fields');
    await a.saveBatch({ batchId: 'batch', asset: 'USDC', expiresAt: 0, items: [1,2].map(n => ({ id: op(n).id, recipient: 'private' + n, amount: '100' })) });
    await a.claimStep('x',0,[op(1).id,op(2).id]);
    await expect(b.claimStep('x',0,[op(3).id])).rejects.toThrow('CLOAK_OPERATION_DUPLICATE');
    expect(await b.stepStatus('x',0)).toBe('held');
    await a.prepare({ ...op(1), expectedCommitment: '42' });
    await a.transition(op(1).id,'AUTHORIZED');
    expect(await b.remainingBatch('batch')).toBeNull();
    await a.transition(op(1).id,'FINALIZED');
    expect(await b.remainingBatch('batch')).toEqual([{ id: op(2).id, recipient: 'private2', amount: '100' }]);
    expect(await b.stepStatus('x',0)).toBe('held');
    await a.prepare({ ...op(2), expectedCommitment: '43' });
    await a.transition(op(2).id,'AUTHORIZED');
    await a.transition(op(2).id,'FINALIZED');
    expect(await b.stepStatus('x',0)).toBe('settled');
  });

  it('lets only one device win a claim and shows each device the other one’s records', async () => {
    const remote = server(), wallet = await keys(), sealing = journalCrypto(wallet, ['same-wallet']);
    const a = await syncedJournalStore(memory(), remote.call), b = await syncedJournalStore(memory(), remote.call);
    expect([a.mode, b.mode]).toEqual(['account', 'account']);
    const deviceA = bindJournal(a.store, sealing), deviceB = bindJournal(b.store, sealing);
    await deviceA.prepare(op(1, 'a'.repeat(64), ['77']));
    await expect(deviceB.prepare(op(2, 'a'.repeat(64)))).rejects.toThrow('CLOAK_OPERATION_DUPLICATE');
    await expect(deviceB.prepare(op(3, 'b'.repeat(64), ['77']))).rejects.toThrow('CLOAK_INPUT_RESERVED');
    await deviceA.transition(op(1).id, 'AUTHORIZED');
    expect((await deviceB.open()).map(r => r.id)).toEqual([op(1).id]);
    // The server keeps opaque names and ciphertext only.
    const stored = [...remote.rows.keys(), ...remote.rows.values()].join(' ');
    expect(stored).not.toContain(JSON.stringify(op(1)));
    await expect(deviceB.prepare(op(4))).rejects.toThrow('CLOAK_SIMILAR_OPERATION_OPEN');
  });

  it('keeps the browser journal when the account journal is unavailable, and uploads it once it is', async () => {
    const local = memory(), wallet = await keys(), sealing = journalCrypto(wallet, ['w']);
    const offline = await syncedJournalStore(local, server(false).call);
    expect(offline.mode).toBe('device');
    await bindJournal(offline.store, sealing).prepare(op(1, 'c'.repeat(64), ['88']));
    const remote = server();
    expect(await uploadDeviceJournal(local, (await sealing.name('journal')) + ':', remote.call)).toBe(4);
    const other = bindJournal((await syncedJournalStore(memory(), remote.call)).store, sealing);
    expect((await other.list()).map(r => r.id)).toEqual([op(1).id]);
    expect(await other.isReserved(88n)).toBe(true);
    expect(await uploadDeviceJournal(local, (await sealing.name('journal')) + ':', remote.call)).toBe(0);
  });

  it('deletes records on every device and does not bring them back from a stale copy', async () => {
    const remote = server(), wallet = await keys(), sealing = journalCrypto(wallet, ['w']);
    const local = memory(), a = bindJournal((await syncedJournalStore(local, remote.call)).store, sealing);
    const bStore = await syncedJournalStore(memory(), remote.call), b = bindJournal(bStore.store, sealing);
    await a.prepare(op(1));
    expect(await b.list()).toHaveLength(1);
    await b.forget();
    expect(await uploadDeviceJournal(local, (await sealing.name('journal')) + ':', remote.call)).toBe(0);
    expect(await b.list()).toEqual([]);
    expect(remote.rows.size).toBe(0);
  });
});
