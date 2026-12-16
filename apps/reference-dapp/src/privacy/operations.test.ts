// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-PRIVACY-003: the operation journal's guarantees (one execution per Review, reserved inputs, reconciliation states,
// retention and deletion) and the planning rules (two-input selection, review digest binding). No network, wallet or relay.
import { describe, expect, it, vi } from 'vitest';
import { bindJournal, JOURNAL_RETENTION_MS, type JournalStore } from './journal';
import { journalCrypto } from './account';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';

vi.mock('../app/cloak-quote-action', () => ({ cloakSwapQuote: vi.fn() }));
vi.mock('./session', () => ({ currentPrivacyScope: vi.fn() }));

function memoryStore(): JournalStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data,
    get: async key => data.get(key) ?? null,
    add: async (key, value) => { if (data.has(key)) throw new Error('exists'); data.set(key, value); },
    put: async (key, value) => { data.set(key, value); },
    delete: async keys => { for (const key of keys) data.delete(key); },
    keys: async prefix => [...data.keys()].filter(key => key.startsWith(prefix)) };
}
async function fixture(now = () => 1_000_000) {
  const encryption = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const lookup = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']);
  const store = memoryStore();
  return { store, journal: bindJournal(store, journalCrypto({ encryption, lookup }, ['account-a']), now) };
}
const id = (n: number) => n.toString(16).padStart(32, '0');
const op = (n: number, inputs: string[] = [], digest = n.toString(16).padStart(64, '0')) =>
  ({ id: id(n), kind: 'withdraw' as const, asset: 'USDC' as const, amount: '1000000', fee: '453000', counterparty: 'EZcZ', digest, inputs });

describe('Cloak operation journal', () => {
  it('claims a reviewed digest once and reserves its inputs across tabs', async () => {
    const { journal } = await fixture();
    await journal.prepare(op(1, ['11', '12']));
    await expect(journal.prepare(op(2, [], op(1).digest))).rejects.toThrow('CLOAK_OPERATION_DUPLICATE');
    await expect(journal.prepare(op(3, ['12']))).rejects.toThrow('CLOAK_INPUT_RESERVED');
    expect(await journal.isReserved(11n)).toBe(true);
    expect(await journal.isReserved(13n)).toBe(false);
  });

  it('releases inputs and the claim only when nothing could have moved', async () => {
    const { journal } = await fixture();
    await journal.prepare(op(1, ['21']));
    await journal.transition(id(1), 'AUTHORIZED');
    await journal.transition(id(1), 'UNCERTAIN', { code: 'CLOAK_OUTCOME_UNKNOWN' });
    expect(await journal.isReserved(21n)).toBe(true);
    expect((await journal.open()).map(r => r.id)).toEqual([id(1)]);
    await journal.transition(id(1), 'FAILED', { code: 'CLOAK_NOT_SETTLED' });
    expect(await journal.isReserved(21n)).toBe(false);
    await journal.prepare(op(2, ['21'], op(1).digest));
  });

  it('keeps a finalized spend reserved and refuses impossible transitions', async () => {
    const { journal } = await fixture();
    await journal.prepare(op(1, ['31']));
    await expect(journal.transition(id(1), 'FINALIZED')).rejects.toThrow('CLOAK_OPERATION_STATE_INVALID');
    await journal.transition(id(1), 'AUTHORIZED');
    await journal.transition(id(1), 'SUBMITTED', { signature: '5'.repeat(88) });
    await journal.transition(id(1), 'FINALIZED');
    await expect(journal.transition(id(1), 'FAILED')).rejects.toThrow('CLOAK_OPERATION_STATE_INVALID');
    expect(await journal.isReserved(31n)).toBe(true);
    await expect(journal.transition(id(1), 'FINALIZED', { signature: 'not-base58' })).rejects.toThrow();
  });

  it('stores no plaintext amounts or counterparties and rejects records it cannot authenticate', async () => {
    const { journal, store } = await fixture();
    await journal.prepare({ ...op(1, ['41']), counterparty: 'Recipient9xQeWvG816bUx9EPfEZyrT4uY5AM4Km' });
    const raw = [...store.data.keys(), ...store.data.values()].join(' ');
    for (const secret of ['1000000', 'Recipient9xQe', '41']) expect(raw).not.toContain(secret);
    const [key] = [...store.data.keys()].filter(k => k.includes(':op:'));
    store.data.set(key!, store.data.get(key!)!.slice(0, -4) + 'AAAA');
    await expect(journal.list()).rejects.toThrow();
  });

  it('prunes finished records after retention and deletes only with confirmation while one is open', async () => {
    let now = 1_000_000;
    const { journal, store } = await fixture(() => now);
    await journal.prepare(op(1));
    await journal.transition(id(1), 'CANCELLED');
    await journal.prepare(op(2, ['51']));
    await journal.transition(id(2), 'AUTHORIZED');
    now += JOURNAL_RETENTION_MS + 1;
    expect(await journal.prune()).toBe(1);
    expect((await journal.list()).map(r => r.id)).toEqual([id(2)]);
    await expect(journal.forget()).rejects.toThrow('CLOAK_OPERATION_OPEN');
    expect(await journal.forget({ includeOpen: true })).toBeGreaterThan(0);
    expect(store.data.size).toBe(0);
  });

  it('keeps accounts apart on one device', async () => {
    const store = memoryStore();
    const keys = async () => ({ encryption: await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
      lookup: await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']) });
    const a = bindJournal(store, journalCrypto(await keys(), ['a'])), b = bindJournal(store, journalCrypto(await keys(), ['b']));
    await a.prepare(op(1, ['61']));
    expect(await b.list()).toEqual([]);
    expect(await b.isReserved(61n)).toBe(false);
    await b.forget();
    expect(await a.list()).toHaveLength(1);
  });
});

describe('Cloak operation planning', () => {
  const usdc = SOLANA_MAINNET_TOKENS.USDC.mint, sol = SOLANA_MAINNET_TOKENS.SOL.mint;
  const note = (amount: bigint, mint = usdc, index = Number(amount)) => ({ amount, mintAddress: mint, index, commitment: BigInt(index + 1000), keypair: {}, blinding: 1n }) as never;

  it('spends at most two notes and prefers one covering note', async () => {
    const { selectInputs, spendableInOne } = await import('./operations');
    const notes = [note(5n), note(20n), note(9n), note(100n, sol)];
    expect(selectInputs(notes, 'USDC', 8n)!.map((n: { amount: bigint }) => n.amount)).toEqual([9n]);
    expect(selectInputs(notes, 'USDC', 25n)!.map((n: { amount: bigint }) => n.amount)).toEqual([9n, 20n]);
    expect(selectInputs(notes, 'USDC', 30n)).toBeNull();
    expect(spendableInOne(notes, 'USDC')).toBe(29n);
    expect(selectInputs(notes, 'SOL', 100n)!.length).toBe(1);
  });

  it('binds the Review to every reviewed field', async () => {
    const { planDigest } = await import('./operations');
    const plan = { id: id(1), kind: 'withdraw' as const, asset: 'USDC' as const, amount: 1_000_000n, gross: 1_456_000n, protocolFee: 456_000n, networkFee: 0n,
      change: 0n, inputs: [note(1_456_000n)], recipient: 'EZcZ7mFpYvAo2dN3cZ5x8Kq1R4u9T6wB2hJ5sL8yP3n', wallet: 'W'.repeat(43), expiresAt: 5 };
    const digest = await planDigest(plan);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    for (const change of [{ amount: 1_000_001n }, { recipient: 'EZcZ7mFpYvAo2dN3cZ5x8Kq1R4u9T6wB2hJ5sL8yP3m' }, { protocolFee: 1n }, { expiresAt: 6 },
      { wallet: 'X'.repeat(43) }, { inputs: [note(1_456_001n)] }])
      expect(await planDigest({ ...plan, ...change })).not.toBe(digest);
  });
});
