// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-009 P01/P08: the reported staging failure (two approved signatures, then "private balance unavailable") end to end through
 * the pinned SDK's real `recoverNotesFromIndex`: SDK-encoded note-index pages, a real deposit note sealed to the account's viewing base, and
 * tree accounts that authenticate the index's leaf stream. Every request is answered in process by a test double: no relay, RPC or public
 * network is contacted, and no transaction is built or signed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as sdk from '@cloak.dev/sdk';
import { privacyMint } from './provider';
import type { CloakAccount, IndexCursorStore } from './account';

vi.mock('./session', () => ({ currentPrivacyScope: async () => SCOPE }));
const SCOPE = 'S'.repeat(32);
const ORIGIN = 'https://staging.flofi.test';
const GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const TREE_BYTES = 40 + (32 + 1 + 100) * 32 + 8, ROOT_OFFSET = 40 + 32 * 32, HISTORY_OFFSET = ROOT_OFFSET + 32;
const be32 = (value: bigint) => Uint8Array.from(Buffer.from(value.toString(16).padStart(64, '0'), 'hex'));

async function keys() {
  const signature = crypto.getRandomValues(new Uint8Array(64));
  const owner = await sdk.deriveUtxoKeypairFromSpendKey(sdk.spendKeyFromSignature('solana', signature));
  return { owner, nk: sdk.getNkFromUtxoPrivateKey(owner.privateKey) };
}
/** A shield (deposit) transaction item exactly as the relay's Note Index v1 lists it. */
async function depositItem(account: Awaited<ReturnType<typeof keys>>, amount: bigint, leaf: number) {
  const mint = sdk.toAddress(privacyMint('SOL'));
  const { utxo, noteSalt } = await sdk.createRecoverableDepositUtxo({ amount, viewingKeyNk: account.nk, ownerUtxoKeypair: account.owner, mintAddress: mint });
  const commitment = await sdk.computeUtxoCommitment(utxo);
  const note = await sdk.encryptCompactChainNote(1_766_000_000n, account.nk, commitment.toString(16).padStart(64, '0'), noteSalt);
  const item: sdk.NoteIndexTxItem = { kind: 1, mint: sdk.addressBytes(mint), slot: 480_000_000n + BigInt(leaf), blockPos: 0, ixTag: 0, publicAmount: amount,
    nullifier0: new Uint8Array(32), nullifier1: new Uint8Array(32), comm0: be32(commitment), leaf0: BigInt(leaf), comm1: new Uint8Array(32),
    leaf1: sdk.NOTE_INDEX_NO_LEAF, noteSource: 1, note, signature: new Uint8Array(64).fill(leaf + 1) };
  return { item, commitment };
}
/** A tree account the chain would hold after `leaves`: frontier node of the last leaf's set bits, root and root history. */
async function treeAccount(leaves: readonly bigint[]) {
  const data = new Uint8Array(TREE_BYTES), view = new DataView(data.buffer);
  view.setBigUint64(32, BigInt(leaves.length), true);
  if (leaves.length) {
    const last = leaves.length - 1;
    for (let level = 0; level < 32; level++) {
      if (Math.floor(last / 2 ** level) % 2 !== 1) continue;
      const start = (Math.floor(last / 2 ** level) - 1) * 2 ** level;
      data.set(be32((await sdk.buildMerkleTree(leaves.slice(start, start + 2 ** level), level)).root()), 40 + level * 32);
    }
    const root = be32((await sdk.buildMerkleTree([...leaves], 32)).root());
    data.set(root, ROOT_OFFSET);
    data.set(root, HISTORY_OFFSET);
  }
  return Buffer.from(data).toString('base64');
}

type Fixture = { items: sdk.NoteIndexTxItem[]; solLeaves: bigint[]; rpcStatus?: number; relayStatus?: number };
const requests: string[] = [];
let fixture: Fixture;
function serve() {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.origin === sdk.CLOAK_PRODUCTION_RELAY_URL) {
      requests.push('relay ' + url.pathname);
      if (fixture.relayStatus) return new Response('', { status: fixture.relayStatus });
      if (url.pathname === '/note-index/v1/head') return Response.json({ format: 1, page_size: sdk.NOTE_INDEX_PAGE_SIZE, epoch: '1',
        watermark: fixture.items.length, complete_pages: 0, chain_tip: '00'.repeat(32) });
      if (url.pathname === '/note-index/v1/e/1/pages/0') return new Response(Uint8Array.from(sdk.encodeNoteIndexPage({ epoch: 1n, page: 0n, firstSeq: 0n,
        complete: false, prevChain: new Uint8Array(32), items: fixture.items })).buffer);
      return new Response('', { status: 404 });
    }
    // Everything else must be FloFi's same-origin route: the public RPC refuses browser origins (the root cause).
    expect(url.href).toBe(ORIGIN + '/api/privacy/solana-rpc');
    const { id, method, params } = JSON.parse(String(init?.body));
    if (method === 'flofiReadPass') {
      expect(init?.credentials).toBe('same-origin');
      expect(params).toEqual([]);
      requests.push('pass');
      return Response.json({ jsonrpc: '2.0', id, result: 'x'.repeat(43) });
    }
    expect(init?.credentials).toBe('omit');
    expect(init?.referrerPolicy).toBe('no-referrer');
    expect(new Headers(init?.headers).get('x-flofi-read-pass')).toBe('x'.repeat(43));
    requests.push('rpc ' + method);
    if (fixture.rpcStatus) return Response.json({ jsonrpc: '2.0', id, error: { code: 403, message: 'Access forbidden' } }, { status: fixture.rpcStatus });
    const context = { slot: 483_000_000 };
    if (method === 'getGenesisHash') return Response.json({ jsonrpc: '2.0', id, result: GENESIS });
    if (method === 'getSlot') return Response.json({ jsonrpc: '2.0', id, result: 483_000_000 });
    if (method === 'getMultipleAccounts' && params[1].dataSlice) return Response.json({ jsonrpc: '2.0', id, result: { context,
      value: params[0].map((_: string, i: number) => ({ data: ['', 'base64'], executable: i === 0, lamports: 1, owner: i === 0 ? 'BPFLoaderUpgradeab1e11111111111111111111111' : sdk.CLOAK_PROGRAM_ID, rentEpoch: 0, space: 0 })) } });
    if (method === 'getMultipleAccounts') {
      // Kit omits `commitment: 'finalized'` (the RPC default); the slot floor from the identity read is always sent.
      expect(params[1]).toMatchObject({ encoding: 'base64', minContextSlot: 483_000_000 });
      expect(params[1].commitment ?? 'finalized').toBe('finalized');
      const trees = [await treeAccount(fixture.solLeaves), await treeAccount([]), await treeAccount([]), await treeAccount([])];
      return Response.json({ jsonrpc: '2.0', id, result: { context, value: trees.map(data => ({ data: [data, 'base64'], executable: false, lamports: 1,
        owner: sdk.CLOAK_PROGRAM_ID, rentEpoch: 0, space: TREE_BYTES })) } });
    }
    return Response.json({ jsonrpc: '2.0', id, error: { code: -32601, message: 'unexpected ' + method } });
  }));
}

function account(owner: Awaited<ReturnType<typeof keys>>, cursorStore: IndexCursorStore, reserved = new Set<bigint>()): CloakAccount {
  const expired = new AbortController().signal;
  return { address: 'W'.repeat(43), accountId: SCOPE, expired, check() {}, touch() {}, keys: () => owner, indexCursor: cursorStore,
    journal: { isReserved: async (commitment: bigint) => reserved.has(commitment) },
    vault: { cacheDiscovered: async () => undefined } } as unknown as CloakAccount;
}
function memoryCursor(): IndexCursorStore & { value?: sdk.NoteIndexCursor } {
  const store: IndexCursorStore & { value?: sdk.NoteIndexCursor } = {
    load: async () => store.value && structuredClone(store.value), save: async cursor => { store.value = structuredClone(cursor); },
    clear: async () => { delete store.value; } };
  return store;
}

describe('BUILD-PRIVACY-009 Cloak recovery through the real SDK', () => {
  beforeEach(() => { vi.stubGlobal('location', { origin: ORIGIN }); requests.length = 0; serve(); });
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

  it('keeps exact u64 values and never retries a read with session credentials', async () => {
    const { cloakRpc } = await import('./rpc');
    const seen: RequestCredentials[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_input: unknown, init: RequestInit) => {
      seen.push(init.credentials!);
      if (seen.length === 1) return Response.json({ jsonrpc: '2.0', id: 1, result: 'x'.repeat(43) });
      if (seen.length === 2) return new Response('{"jsonrpc":"2.0","id":1,"result":{"context":{"slot":12},"value":18446744073709551615}}');
      return new Response('', { status: 403 });
    }));
    const rpc = cloakRpc();
    expect(rpc.endpoint).toBe(ORIGIN + '/api/privacy/solana-rpc');
    expect((await rpc.getBalance(sdk.CLOAK_PROGRAM_ID).send()).value).toBe(18_446_744_073_709_551_615n);
    await expect(rpc.getSlot().send()).rejects.toThrow();
    expect(seen).toEqual(['same-origin', 'omit', 'omit']);
  });

  it('shows a funded account whose deposit sits in the newest index pages, then resumes from the sealed cursor', async () => {
    const { scanAccount } = await import('./recovery');
    const [mine, stranger] = [await keys(), await keys()];
    const theirs = await depositItem(stranger, 20_000_000n, 0), ours = await depositItem(mine, 50_000_000n, 1);
    fixture = { items: [theirs.item, ours.item], solLeaves: [theirs.commitment, ours.commitment] };
    const cursor = memoryCursor();
    const scan = await scanAccount(account(mine, cursor));
    expect(scan.amounts).toEqual({ SOL: 50_000_000n, USDC: 0n, USDT: 0n, BRS: 0n });
    expect(scan.notes.map(note => note.commitment)).toEqual([ours.commitment]);
    expect(scan.unspent).toEqual(new Set([ours.commitment.toString()]));
    expect(scan.diagnostics).toMatchObject({ incremental: false, skipped: 0, legacy: 0, items: 2 });
    // Before BUILD-PRIVACY-009 this exact result was refused: the note's leaf (1) lies past the cursor's 8-page-aligned frontier (0).
    expect(scan.notes[0]!.index).toBeGreaterThanOrEqual(cursor.value!.trees[privacyMint('SOL')]!.frontier.nextIndex);
    // Only one tree read and the fixed public identity reads reach Solana; no per-user lookup.
    expect(requests.filter(r => r.startsWith('rpc '))).toEqual(['rpc getGenesisHash', 'rpc getMultipleAccounts', 'rpc getSlot', 'rpc getMultipleAccounts']);
    expect(requests.filter(r => r === 'pass')).toHaveLength(1);
    requests.length = 0;
    const again = await scanAccount(account(mine, cursor, new Set([ours.commitment])));
    expect(again.diagnostics.incremental).toBe(true);
    // A reserved input is counted in flight, never offered again.
    expect(again.amounts.SOL).toBe(0n);
    expect(again.reserved.SOL).toBe(50_000_000n);
    expect(again.notes).toEqual([]);
  });

  // BUILD-FLOFI-SOLANA-PRIVACY-001 (P02): a device whose sealed cursor was written before the BRS pool was admitted (three pools) is not stuck:
  // the SDK refuses a cursor missing a listed pool and re-syncs from page 0, and the cursor saved after it covers BRS too.
  it('re-syncs a cursor saved before BRS was admitted, and then covers the BRS pool', async () => {
    const { scanAccount } = await import('./recovery');
    const mine = await keys(), ours = await depositItem(mine, 50_000_000n, 0);
    fixture = { items: [ours.item], solLeaves: [ours.commitment] };
    const cursor = memoryCursor();
    await scanAccount(account(mine, cursor));
    const brs = privacyMint('BRS');
    expect(cursor.value!.trees[brs]).toBeDefined();
    delete cursor.value!.trees[brs];
    const again = await scanAccount(account(mine, cursor));
    expect(again.diagnostics.incremental).toBe(true);
    expect(again.amounts).toEqual({ SOL: 50_000_000n, USDC: 0n, USDT: 0n, BRS: 0n });
    expect(cursor.value!.trees[brs]).toBeDefined();
  });

  it('shows an empty verified account as a zero balance, not an error', async () => {
    const { scanAccount } = await import('./recovery');
    const stranger = await keys(), theirs = await depositItem(stranger, 20_000_000n, 0);
    fixture = { items: [theirs.item], solLeaves: [theirs.commitment] };
    const scan = await scanAccount(account(await keys(), memoryCursor()));
    expect(scan.amounts).toEqual({ SOL: 0n, USDC: 0n, USDT: 0n, BRS: 0n });
    expect(scan.reserved).toEqual({ SOL: 0n, USDC: 0n, USDT: 0n, BRS: 0n });
    expect(scan.pendingCount).toBe(0);
    expect(scan.notes).toEqual([]);
  });

  it('names the failing stage instead of a generic unavailable balance', async () => {
    const { scanAccount, CloakScanError } = await import('./recovery');
    const stranger = await keys(), theirs = await depositItem(stranger, 20_000_000n, 0);
    // The observed production behavior of the public RPC toward a browser: HTTP 403 for every method.
    fixture = { items: [theirs.item], solLeaves: [theirs.commitment], rpcStatus: 403 };
    const failure = scanAccount(account(await keys(), memoryCursor()));
    await expect(failure).rejects.toBeInstanceOf(CloakScanError);
    await expect(failure).rejects.toThrow('CLOAK_RPC_UNAVAILABLE');
    // A 403 is not transient: no retry storm.
    expect(requests.filter(r => r === 'rpc getGenesisHash')).toHaveLength(1);
    vi.resetModules();
    const fresh = await import('./recovery');
    fixture = { items: [theirs.item], solLeaves: [theirs.commitment], relayStatus: 503 };
    await expect(fresh.scanAccount(account(await keys(), memoryCursor()))).rejects.toThrow('CLOAK_INDEX_UNAVAILABLE');
    // A stream the chain's tree does not authenticate never produces a balance.
    fixture = { items: [theirs.item], solLeaves: [theirs.commitment + 1n] };
    await expect(fresh.scanAccount(account(await keys(), memoryCursor()))).rejects.toThrow('CLOAK_TREE_UNVERIFIED');
  }, 60_000);
});
