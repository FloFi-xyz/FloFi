// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-PRIVACY-003: the operation journal's guarantees (one execution per Review, reserved inputs, reconciliation states,
// retention and deletion) and the planning rules (two-input selection, review digest binding). No network, wallet or relay.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { bindJournal, JOURNAL_RETENTION_MS, type JournalStore } from './journal';
import { journalCrypto } from './account';
import { batchDestination, batchLines, batchRows, parseBatchLines } from '../appv2/private-balance';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';

vi.mock('../app/cloak-quote-action', () => ({ cloakSwapQuote: vi.fn() }));
vi.mock('./session', () => ({ currentPrivacyScope: vi.fn() }));
vi.mock('../state/jupiter-store', () => ({ useJupiter: vi.fn() }));
const gate = vi.hoisted(() => ({ result: { ok: true } as { ok: true } | { ok: false; code: string } }));
// BUILD-FLOFI-CLOAK-FINAL-POLISH-001 (P01): the prover-artifact check is observed; every other SDK export is the real one.
const circuits = vi.hoisted(() => ({ check: vi.fn(async (...base: [string | null]) => void base) }));
// BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): a FloFi Wallet deposit's submission, server review and Privy signer are doubles; its note, bytes and journal are real.
const managed = vi.hoisted(() => ({ transact: vi.fn(), review: vi.fn(), sign: vi.fn() }));
vi.mock('@cloak.dev/sdk', async importOriginal => ({ ...await importOriginal<typeof import('@cloak.dev/sdk')>(), assertTransactionCircuitIntegrity: circuits.check, transact: managed.transact }));
vi.mock('../app/cloak-execution-action', () => ({ cloakExecutionGate: async () => gate.result }));
vi.mock('../app/flofi-wallet-action', async importOriginal => ({ ...await importOriginal<object>(), floFiDepositReview: managed.review }));
vi.mock('../wallet/flofi-privy-signer', async importOriginal => ({ ...await importOriginal<object>(), signReviewedDeposit: managed.sign }));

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
    await journal.prepare({ ...op(1, ['41234567890123456789']), counterparty: 'Recipient9xQeWvG816bUx9EPfEZyrT4uY5AM4Km' });
    const raw = [...store.data.keys(), ...store.data.values()].join(' ');
    for (const secret of ['1000000', 'Recipient9xQe', '41234567890123456789']) expect(raw).not.toContain(secret);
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

  it('applies shortcuts to the two largest unreserved notes, rounding down to base units beyond JS safe integer precision', async () => {
    const { operationRange, percentageUnits } = await import('./operations');
    const signal = new AbortController().signal;
    const account = { check() {}, expired: signal } as never;
    const scan = { notes: [note(9_007_199_254_740_993n, usdc, 0), note(6n), note(2n), note(20n, sol)],
      reserved: { USDC: 100n }, amounts: { USDC: 9_007_199_254_741_001n } } as never;
    const range = await operationRange(account, scan, 'transfer', 'USDC', signal);
    expect(([25,50,75,100] as const).map(share => percentageUnits(range, share))).toEqual([
      2_251_799_813_685_249n, 4_503_599_627_370_499n, 6_755_399_441_055_749n, 9_007_199_254_740_999n,
    ]);
    await expect(operationRange(account, scan, 'swap', 'USDC', signal)).rejects.toThrow('CLOAK_SWAP_PAIR_UNSUPPORTED');
    expect(percentageUnits({ minimum: 1n, maximum: 3n }, 25)).toBeNull();
  });

  it('binds the SOL maximum to the public owner, rent and fees and rejects a new balance at Review', async () => {
    const { operationRange, percentageUnits, prepareOperation } = await import('./operations');
    const signal = new AbortController().signal, address = SOLANA_MAINNET_TOKENS.USDC.mint;
    const account = { address, check() {}, expired: signal } as never;
    const scan = { notes: [note(5n, sol)] } as never;
    const mode = vi.spyOn(await import('./vault'), 'privacyWalletMode').mockReturnValue('full');
    let lamports = 1_000_000_000;
    const getBalance = vi.fn(() => ({ send: async () => ({ value: BigInt(lamports) }) }));
    const rpc = vi.spyOn(await import('./rpc'), 'cloakRpc').mockReturnValue({
      getBalance, getMinimumBalanceForRentExemption: (size: bigint) => ({ send: async () => (128n + size) * 2_575n }),
    } as never);
    try {
      const range = await operationRange(account, scan, 'deposit', 'SOL', signal);
      expect(getBalance).toHaveBeenCalledWith(address, { commitment: 'confirmed' });
      expect(range).toEqual({ minimum: 10_000_000n, maximum: 998_546_450n });
      expect(percentageUnits(range, 50)).toBe(499_273_225n);
      lamports++;
      await expect(prepareOperation(account, scan, { kind: 'deposit', asset: 'SOL', amount: range.maximum }, range.maximum))
        .rejects.toThrow('CLOAK_REVIEW_CHANGED');
      lamports = 100;
      await expect(operationRange(account, scan, 'deposit', 'SOL', signal)).rejects.toThrow('CLOAK_NETWORK_FEE_UNAVAILABLE');
    } finally { mode.mockRestore(); rpc.mockRestore(); }
  });

  it('only counts the active owner’s initialized USDC source ATA and reserves separate SOL for SPL fees', async () => {
    const { operationRange } = await import('./operations');
    const signal = new AbortController().signal;
    const owner = '11111111111111111111111111111111', ata = 'HJt8Tjdsc9ms9i4WCZEzhzr4oyf3ANcdzXrNdLPFqm3M';
    const account = { address: owner, check() {}, expired: signal } as never;
    const scan = { notes: [note(123n)] } as never;
    const info = { mint: usdc, owner, state: 'initialized', tokenAmount: { amount: '9876543210', decimals: 6 } };
    const mode = vi.spyOn(await import('./vault'), 'privacyWalletMode').mockReturnValue('full');
    let lamports = 1_000_000_000n;
    const rpc = vi.spyOn(await import('./rpc'), 'cloakRpc').mockReturnValue({
      getBalance: () => ({ send: async () => ({ value: lamports }) }),
      getTokenAccountsByOwner: () => ({ send: async () => ({ value: [ata, usdc].map(pubkey => ({ pubkey, account: { data: { parsed: { info } } } })) }) }),
      getMinimumBalanceForRentExemption: (size: bigint) => ({ send: async () => (128n + size) * 2_575n }),
    } as never);
    try {
      const read = () => operationRange(account, scan, 'deposit', 'USDC', signal);
      expect(await read()).toEqual({ minimum: 1_000_000n, maximum: 9_876_543_210n });
      lamports = 2_000_000n;
      await expect(read()).rejects.toThrow('CLOAK_NETWORK_FEE_UNAVAILABLE');
      info.state = 'frozen';
      await expect(read()).rejects.toThrow('CLOAK_PUBLIC_BALANCE_UNAVAILABLE');
      info.state = 'initialized'; info.owner = usdc;
      await expect(read()).rejects.toThrow('CLOAK_PUBLIC_BALANCE_UNAVAILABLE');
    } finally { mode.mockRestore(); rpc.mockRestore(); }
  });

  it('withdraws net of fees, but swaps gross SOL and refuses a fee change before a percentage withdrawal', async () => {
    const { operationRange, percentageUnits, prepareOperation } = await import('./operations');
    const signal = new AbortController().signal, address = SOLANA_MAINNET_TOKENS.USDC.mint;
    const account = { address, check() {}, expired: signal } as never;
    const scan = { notes: [note(125_000_000n, sol), note(25_000_000n, sol)] } as never;
    const pool = Buffer.alloc(27);
    pool[0] = 1;
    pool.writeBigUInt64LE(5_000_000n, 2);
    pool.writeBigUInt64LE(100n, 18);
    vi.stubGlobal('location', { origin: 'https://fees.flofi.test' });
    vi.stubGlobal('fetch', vi.fn(async (_input: unknown, init?: RequestInit) => {
      const { id, method } = JSON.parse(String(init?.body));
      const result = method === 'flofiReadPass' ? 'a'.repeat(43) : { context: { slot: 1 }, value: {
        data: [pool.toString('base64'), 'base64'], executable: false, lamports: 1,
        owner: (await import('@cloak.dev/sdk')).CLOAK_PROGRAM_ID, rentEpoch: 0, space: pool.length,
      } };
      return Response.json({ jsonrpc: '2.0', id, result });
    }));
    try {
      const range = await operationRange(account, scan, 'withdraw', 'SOL', signal);
      expect(range.maximum).toBe(145_000_000n);
      expect(percentageUnits(range, 50)).toBe(72_500_000n);
      expect(await operationRange(account, scan, 'swap', 'SOL', signal)).toEqual({ minimum: 5_000_001n, maximum: 150_000_000n });
      pool.writeBigUInt64LE(6_000_000n, 2);
      await expect(prepareOperation(account, scan, { kind: 'withdraw', asset: 'SOL', amount: 'max', recipient: address }, range.maximum))
        .rejects.toThrow('CLOAK_REVIEW_CHANGED');
    } finally { vi.unstubAllGlobals(); }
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

describe('BUILD-PRIVACY-005 private batch payments', () => {
  const usdc = SOLANA_MAINNET_TOKENS.USDC.mint;
  const note = (amount: bigint, index: number) => ({ amount, mintAddress: usdc, index, commitment: BigInt(5000 + index), keypair: {}, blinding: 1n }) as never;
  const account = { address: 'W'.repeat(43), expired: new AbortController().signal, check() {}, touch() {}, keys: () => ({ owner: { publicKey: 1n }, nk: new Uint8Array(32) }) } as never;
  const cloakAddress = async (n: number) => (await import('@cloak.dev/sdk')).encodeCloakAddress({ version: 2, utxoPubkey: BigInt(1000 + n), viewingPubkey: new Uint8Array(32).fill(n) });

  it('gives every payment its own notes and never pays a payee twice', async () => {
    const { prepareBatch } = await import('./operations');
    const scan = { amounts: { SOL: 0n, USDC: 60n, USDT: 0n }, reserved: { SOL: 0n, USDC: 0n, USDT: 0n }, pendingCount: 0, unspent: new Set<string>(),
      notes: [note(10n, 1), note(20n, 2), note(30n, 3)] } as never;
    const [a, b] = [await cloakAddress(1), await cloakAddress(2)];
    const batch = await prepareBatch(account, scan, 'USDC', [{ recipient: a, amount: 25n }, { recipient: b, amount: 15n }]);
    const inputs = batch.plans.flatMap(plan => plan.inputs.map(input => input.index));
    expect(new Set(inputs).size).toBe(inputs.length);
    expect(batch.principal).toBe(40n);
    expect(batch.plans.every(plan => plan.kind === 'transfer' && plan.protocolFee === 0n)).toBe(true);
    expect(new Set(batch.plans.map(plan => plan.digest)).size).toBe(2);
    await expect(prepareBatch(account, scan, 'USDC', [{ recipient: a, amount: 1n }, { recipient: a, amount: 2n }])).rejects.toThrow('CLOAK_BATCH_DUPLICATE_RECIPIENT');
    await expect(prepareBatch(account, scan, 'USDC', [{ recipient: a, amount: 31n }, { recipient: b, amount: 25n }])).rejects.toThrow();
  });

  it('reads payee lines with their own amounts or one amount for everyone', async () => {
    const a = await cloakAddress(3), wallet = 'EZcZ7mFpYvAo2dN3cZ5x8Kq1R4u9T6wB2hJ5sL8yP3n';
    expect(parseBatchLines(`${a} 12.5\n${wallet}, 3`, '', 6)).toEqual([{ recipient: a, amount: 12_500_000n }, { recipient: wallet, amount: 3_000_000n }]);
    expect(parseBatchLines(`${a}\n${wallet}`, '2', 6).map(item => item.amount)).toEqual([2_000_000n, 2_000_000n]);
    expect(parseBatchLines(`${a} 1,50`, '', 6)[0]?.amount).toBe(1_500_000n);
    for (const bad of [`${a} ${wallet} 10`, `${a} 2 3`, `${a} 2,3,4`]) expect(() => parseBatchLines(bad, '', 6)).toThrow();
    expect(() => parseBatchLines(`${a} 2`, '3', 6)).toThrow();
    expect(() => parseBatchLines('not an address 5', '', 6)).toThrow('CLOAK_BATCH_LINE_INVALID');
  });
});

/**
 * BUILD-FLOFI-SOLANA-PRIVACY-001 (P02): Nora's BRS in the Cloak pool the admitted SDK names (`CLOAK_TOKENS.BRS`): the canonical mint, six decimals,
 * the SPL minimum deposit, its own notes and the same 25/50/75/100% shortcuts. No swap: the SDK's private swap sells SOL only.
 */
describe('BUILD-FLOFI-SOLANA-PRIVACY-001 BRS in the private balance', () => {
  const brs = 'BRSxQRUaGswjLs7ewcH7uXj3r7SgmfKSSLLXyCKHZtUo', usdc = SOLANA_MAINNET_TOKENS.USDC.mint;
  const note = (amount: bigint, mint = brs, index = Number(amount % 100_000n)) => ({ amount, mintAddress: mint, index, commitment: BigInt(index + 7000), keypair: {}, blinding: 1n }) as never;
  const signal = new AbortController().signal;
  it('uses the canonical BRS mint with six decimals and spends only BRS notes for BRS', async () => {
    const { privacyMint } = await import('./provider');
    const { selectInputs, spendableInOne } = await import('./operations');
    expect(privacyMint('BRS')).toBe(brs);
    expect(SOLANA_MAINNET_TOKENS.BRS).toMatchObject({ mint: brs, decimals: 6 });
    const notes = [note(40_000_000n), note(25_000_000n), note(90_000_000n, usdc)];
    expect(spendableInOne(notes, 'BRS')).toBe(65_000_000n);
    expect(selectInputs(notes, 'BRS', 30_000_000n)!.map((n: { amount: bigint }) => n.amount)).toEqual([40_000_000n]);
    expect(selectInputs(notes, 'BRS', 70_000_000n)).toBeNull();
  });
  it('derives BRS shares from the spendable private BRS and refuses a BRS swap', async () => {
    const { operationRange, percentageUnits } = await import('./operations');
    const account = { check() {}, expired: signal } as never;
    const scan = { notes: [note(100_000_001n), note(3n), note(50_000_000n, usdc)] } as never;
    const range = await operationRange(account, scan, 'transfer', 'BRS', signal);
    expect(range).toEqual({ minimum: 1n, maximum: 100_000_004n });
    expect(([25, 50, 75, 100] as const).map(share => percentageUnits(range, share))).toEqual([25_000_001n, 50_000_002n, 75_000_003n, 100_000_004n]);
    await expect(operationRange(account, scan, 'swap', 'BRS', signal)).rejects.toThrow('CLOAK_SWAP_PAIR_UNSUPPORTED');
  });
  it('refuses a BRS deposit below one BRS before reading anything', async () => {
    const { prepareOperation } = await import('./operations');
    const account = { address: 'W'.repeat(43), check() {}, expired: signal } as never;
    await expect(prepareOperation(account, { notes: [] } as never, { kind: 'deposit', asset: 'BRS', amount: 999_999n })).rejects.toThrow('CLOAK_DEPOSIT_BELOW_MINIMUM');
  });
  it('reads a BRS batch in exact six-decimal base units, each payee private or public', async () => {
    const a = (await import('@cloak.dev/sdk')).encodeCloakAddress({ version: 2, utxoPubkey: 4242n, viewingPubkey: new Uint8Array(32).fill(4) });
    const wallet = 'EZcZ7mFpYvAo2dN3cZ5x8Kq1R4u9T6wB2hJ5sL8yP3n';
    expect(parseBatchLines(batchLines([{ recipient: a, amount: '100.000001' }, { recipient: wallet, amount: '0,5' }]), '', 6))
      .toEqual([{ recipient: a, amount: 100_000_001n }, { recipient: wallet, amount: 500_000n }]);
    expect([batchDestination(a), batchDestination(wallet), batchDestination('0x' + 'a'.repeat(40)), batchDestination(' ')]).toEqual(['private', 'public', 'invalid', null]);
  });
});

describe('BUILD-FLOFI-SOLANA-PRIVACY-001 structured batch rows', () => {
  const a = 'cloak_' + '2'.repeat(60), wallet = 'EZcZ7mFpYvAo2dN3cZ5x8Kq1R4u9T6wB2hJ5sL8yP3n';
  it('opens stored lines and an amount for everyone as rows, and stores every row with its own amount', () => {
    expect(batchRows(`${a} 12.5\n${wallet}, 3`, '')).toEqual([{ recipient: a, amount: '12.5' }, { recipient: wallet, amount: '3' }]);
    expect(batchRows(`${a}\n${wallet}`, '2')).toEqual([{ recipient: a, amount: '2' }, { recipient: wallet, amount: '2' }]);
    expect(batchRows('', '')).toEqual([{ recipient: '', amount: '' }]);
    expect(batchRows(batchLines([{ recipient: a, amount: '2' }, { recipient: '', amount: '5,5' }]), '')).toEqual([{ recipient: a, amount: '2' }, { recipient: '', amount: '5,5' }]);
    expect(batchRows(`${a} 3\n${wallet}`, '2')).toEqual([{ recipient: a, amount: '' }, { recipient: wallet, amount: '' }]);
    // A decimal comma survives a reopen (a saved draft, a schedule, the old one-line-per-payee text), whatever the separator.
    for (const line of [`${a} 1500,75`, `${a}, 1500,75`, `${a},1500,75`]) expect(batchRows(line, '')).toEqual([{ recipient: a, amount: '1500,75' }]);
    expect(parseBatchLines(batchLines(batchRows(`${a} 0,5\n${wallet}, 1,25`, '')), '', 6).map(item => item.amount)).toEqual([500_000n, 1_250_000n]);
    expect(batchLines([{ recipient: a, amount: '2' }, { recipient: '', amount: '' }, { recipient: wallet, amount: '' }])).toBe(`${a} 2\n${wallet}`);
  });
});

describe('BUILD-PRIVACY-009 reconciliation and execution gate', () => {
  const key = async () => {
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const { cacheKeys } = await import('./account');
    return journalCrypto(await cacheKeys(raw, 'scope'), ['test']);
  };
  const base = { kind: 'withdraw' as const, asset: 'USDC' as const, amount: '1000000', fee: '0', counterparty: 'EZcZ7mFpYvAo2dN3cZ5x8Kq1R4u9T6wB2hJ5sL8yP3n', inputs: ['5001'] };
  async function signedRecord() {
    const journal = bindJournal(memoryStore(), await key());
    const record = await journal.prepare({ ...base, id: 'a'.repeat(32), digest: 'b'.repeat(64) });
    await journal.transition(record.id, 'AUTHORIZED');
    const submitted = await journal.transition(record.id, 'SUBMITTED', { signature: '5'.repeat(88) });
    return { journal, submitted };
  }
  const rpcReplies = (status: unknown) => vi.stubGlobal('fetch', vi.fn(async (_input: unknown, init?: RequestInit) => {
    const { id, method } = JSON.parse(String(init?.body));
    if (method === 'flofiReadPass') return Response.json({ jsonrpc: '2.0', id, result: 'a'.repeat(43) });
    return Response.json({ jsonrpc: '2.0', id, result: { context: { slot: 1 }, value: [status] } });
  }));
  const account = (journal: ReturnType<typeof bindJournal>) => ({ address: 'W'.repeat(43), expired: new AbortController().signal, check() {}, touch() {}, journal,
    keys: () => ({ owner: { publicKey: 1n }, nk: new Uint8Array(32) }) }) as never;

  it('reconciles an open operation with one status read at unlock, keeping it UNCERTAIN and its inputs reserved', async () => {
    vi.stubGlobal('location', { origin: 'https://staging.flofi.test' });
    rpcReplies(null);
    const { reconcileOpen } = await import('./operations');
    const { journal } = await signedRecord();
    const started = Date.now();
    const [result] = await reconcileOpen(account(journal), { unspent: new Set<string>() } as never);
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(result).toMatchObject({ state: 'UNCERTAIN', code: 'CLOAK_FINALITY_PENDING' });
    expect(await journal.isReserved(5001n)).toBe(true);
    expect(vi.mocked(fetch).mock.calls.map(([,init]) => JSON.parse(String(init?.body)).method)).toEqual(['flofiReadPass','getSignatureStatuses']);
    vi.unstubAllGlobals();
  });

  it('returns the stored outcome when another reconciler moved the record first', async () => {
    vi.stubGlobal('location', { origin: 'https://staging.flofi.test' });
    rpcReplies({ confirmationStatus: 'finalized', err: null, slot: 1, confirmations: null });
    const { reconcileOperation } = await import('./operations');
    const { journal, submitted } = await signedRecord();
    await journal.transition(submitted.id, 'FINALIZED');
    // A stale copy still says SUBMITTED; the second FINALIZED transition is invalid and must not surface as an error.
    expect(await reconcileOperation(account(journal), submitted, undefined, 1)).toMatchObject({ state: 'FINALIZED' });
    vi.unstubAllGlobals();
  });

  it('ends a deposit FAILED only while no signed deposit left the signer, and a spend only when the wallet refused first', async () => {
    const { failedBeforeSubmission } = await import('./operations');
    // Nothing signed: whatever stopped the run, nothing can have been sent.
    for (const message of ['CLOAK_WALLET_DEPOSIT_UNSUPPORTED', 'User rejected the request.', 'proof generation failed', ''])
      expect(failedBeforeSubmission('deposit', false, message)).toBe(true);
    // A signed deposit went to the SDK: a later refusal or a declined second prompt proves nothing about the first.
    for (const message of ['CLOAK_WALLET_DEPOSIT_UNSUPPORTED', 'User rejected the request.', 'CLOAK_OUTCOME_UNKNOWN'])
      expect(failedBeforeSubmission('deposit', true, message)).toBe(false);
    // A spend is sent by the relay only once a message signature authenticates it: before one left the signer, nothing was sent.
    for (const message of ['User rejected the request.', 'relay timed out', 'CLOAK_REVIEW_EXPIRED', 'proof generation failed'])
      expect(failedBeforeSubmission('withdraw', false, message)).toBe(true);
    // After one did, only the wallet's own refusal of a later prompt is known to have sent nothing.
    expect(failedBeforeSubmission('transfer', true, 'User rejected the request.')).toBe(false);
    expect(failedBeforeSubmission('withdraw', true, 'relay timed out')).toBe(false);
    expect(failedBeforeSubmission('swap', true, 'CLOAK_REVIEW_EXPIRED')).toBe(false);
  });

  // BUILD-FLOFI-PRODUCT-POLISH-006 (P10): a run that stopped before anything was signed says why, so the person knows what to do next.
  it('names a refusal before any signature: declined in the wallet, Cloak unreachable, or refused', async () => {
    const { preSignatureCode } = await import('./operations');
    // The SDK rethrows what a deposit's signer threw inside its own sentence: FloFi Wallet's cancel is still a cancel there.
    const { classifyRelayError } = await import('@cloak.dev/sdk'), rethrown = classifyRelayError('FLOFI_WALLET_REJECTED');
    expect(rethrown.message).toBe('Relay returned an error: FLOFI_WALLET_REJECTED');
    for (const cause of [new Error('User rejected the request'), new Error('FLOFI_WALLET_REJECTED'), rethrown, new Error('User cancelled the request'), 'user denied message signature'])
      expect(preSignatureCode(cause)).toBe('CLOAK_SIGNATURE_REJECTED');
    for (const code of ['FLOFI_WALLET_SIGNATURE_UNKNOWN', 'FLOFI_WALLET_REJECTED_ELSEWHERE']) expect(preSignatureCode(classifyRelayError(code))).toBe('CLOAK_OPERATION_REFUSED');
    for (const cause of [new TypeError('Failed to fetch'), new TypeError('Load failed'), new Error('NetworkError when attempting to fetch resource.')])
      expect(preSignatureCode(cause)).toBe('CLOAK_RELAY_UNREACHABLE');
    // Anything else keeps the generic refusal (never a guess at the cause).
    for (const cause of [new Error('Relay returned an unsafe viewing-key challenge'), new Error('proof generation failed'), new Error('Proof cancelled'),
      new TypeError("Cannot read properties of undefined (reading 'network')"), undefined, null])
      expect(preSignatureCode(cause)).toBe('CLOAK_OPERATION_REFUSED');
    // Once the wallet signed a message (a deposit's viewing-key registration), a failed fetch is never told as "nothing was signed".
    expect(preSignatureCode(new TypeError('Failed to fetch'), true)).toBe('CLOAK_OPERATION_REFUSED');
    expect(preSignatureCode(new Error('User rejected the request'), true)).toBe('CLOAK_SIGNATURE_REJECTED');
  });

  // BUILD-FLOFI-PRODUCT-POLISH-006 (P08): one validation state at a time, from the verified range only.
  it('tells below the minimum from more than is available, and allows a Review only for an amount in range', async () => {
    const { amountValidity } = await import('../appv2/private-balance');
    const usdc = { minimum: 1_000_000n, maximum: 522_336n };
    // The owner-reported case: 1.1 USDC with 0.522336 USDC in the wallet is insufficient, not "below the minimum".
    expect(amountValidity('deposit', 1_100_000n, usdc)).toBe('insufficient');
    expect(amountValidity('deposit', 500_000n, { minimum: 1_000_000n, maximum: 5_000_000n })).toBe('below-minimum');
    expect(amountValidity('deposit', 1_000_000n, { minimum: 1_000_000n, maximum: 5_000_000n })).toBe('ready');
    expect(amountValidity('deposit', 5_000_000n, { minimum: 1_000_000n, maximum: 5_000_000n })).toBe('ready');
    expect(amountValidity('deposit', 10_000_000n, { minimum: 10_000_000n, maximum: 998_546_450n })).toBe('ready');
    expect(amountValidity('deposit', 9_999_999n, { minimum: 10_000_000n, maximum: 998_546_450n })).toBe('below-minimum');
    expect(amountValidity('deposit', null, usdc)).toBe('empty');
    expect(amountValidity('deposit', undefined, usdc)).toBe('invalid');
    expect(amountValidity('deposit', 0n, usdc)).toBe('invalid');
    // No verified range yet (reading, or unreadable): no state, so nothing can be reviewed.
    expect(amountValidity('deposit', 1_000_000n, null)).toBeNull();
    // A spend under its minimum is not a valid amount (the minimum wording is a deposit's).
    expect(amountValidity('withdraw', 1n, { minimum: 10n, maximum: 100n })).toBe('invalid');
    expect(amountValidity('transfer', 101n, { minimum: 10n, maximum: 100n })).toBe('insufficient');
  });

  it('records a deposit signature again when its wallet re-signs, and settles it from the note when that signature never appears', async () => {
    vi.stubGlobal('location', { origin: 'https://staging.flofi.test' });
    rpcReplies(null);
    const { reconcileOperation } = await import('./operations');
    const journal = bindJournal(memoryStore(), await key());
    const record = await journal.prepare({ kind: 'deposit', asset: 'SOL', amount: '10000000', fee: '0', counterparty: null, inputs: [],
      id: 'c'.repeat(32), digest: 'd'.repeat(64), expectedCommitment: '777' });
    await journal.transition(record.id, 'AUTHORIZED');
    await journal.transition(record.id, 'SUBMITTED', { signature: '5'.repeat(88) });
    const resigned = await journal.transition(record.id, 'SUBMITTED', { signature: '6'.repeat(88) });
    expect(resigned).toMatchObject({ state: 'SUBMITTED', signature: '6'.repeat(88) });
    // Only a deposit, only with a new signature: every other repeated transition stays invalid.
    await expect(journal.transition(record.id, 'SUBMITTED')).rejects.toThrow('CLOAK_OPERATION_STATE_INVALID');
    const { submitted } = await signedRecord();
    void submitted;
    // The journal itself marks a deposit whose signature changed, and no later explanation removes the mark.
    expect(resigned.resigned).toBe(true);
    expect(await reconcileOperation(account(journal), resigned, { unspent: new Set<string>(), at: Date.now() } as never, 1)).toMatchObject({ state: 'UNCERTAIN', code: 'CLOAK_DEPOSIT_RESIGNED', resigned: true });
    const pending = (await journal.list()).find(entry => entry.id === record.id)!;
    expect(await reconcileOperation(account(journal), pending, { unspent: new Set(['777']), at: Date.now() } as never, 1))
      .toMatchObject({ state: 'FINALIZED', code: 'CLOAK_SETTLED_FROM_NOTE', resigned: true });
    vi.unstubAllGlobals();
  });

  /** Replies per method: a status for getSignatureStatuses, a height for getBlockHeight. */
  const chain = (status: unknown, height = 0) => vi.stubGlobal('fetch', vi.fn(async (_input: unknown, init?: RequestInit) => {
    const { id, method } = JSON.parse(String(init?.body));
    if (method === 'flofiReadPass') return Response.json({ jsonrpc: '2.0', id, result: 'a'.repeat(43) });
    if (method === 'getEpochInfo') return Response.json({ jsonrpc: '2.0', id, result: { absoluteSlot: 11, blockHeight: height } });
    if (method === 'getMultipleAccounts') return Response.json({ jsonrpc: '2.0', id, result: { context: { slot: 12 }, value: [null, null] } });
    if (method === 'isBlockhashValid') return Response.json({ jsonrpc: '2.0', id, result: { context: { slot: 13 }, value: false } });
    if (method === 'getBlockHeight') return Response.json({ jsonrpc: '2.0', id, result: height });
    return Response.json({ jsonrpc: '2.0', id, result: { context: { slot: 1 }, value: [status] } });
  }));
  const deposit = { kind: 'deposit' as const, asset: 'SOL' as const, amount: '10000000', fee: '0', counterparty: null, inputs: [], id: 'c'.repeat(32), digest: 'd'.repeat(64), expectedCommitment: '777' };
  const failedOnChain = { confirmationStatus: 'finalized', err: { InstructionError: [4, { Custom: 1 }] }, slot: 1, confirmations: null };

  it('never ends a re-signed deposit FAILED from one signature, and a stale snapshot cannot write over a newer signature', async () => {
    vi.stubGlobal('location', { origin: 'https://staging.flofi.test' });
    chain(failedOnChain);
    const { reconcileOperation } = await import('./operations');
    const journal = bindJournal(memoryStore(), await key());
    const record = await journal.prepare(deposit);
    await journal.transition(record.id, 'AUTHORIZED');
    const first = await journal.transition(record.id, 'SUBMITTED', { signature: '5'.repeat(88), validUntil: 1_000 });
    // Another tab read the record here, then the wallet signed the same deposit again.
    const second = await journal.transition(record.id, 'SUBMITTED', { signature: '6'.repeat(88), code: 'CLOAK_DEPOSIT_RESIGNED' });
    expect(second).toMatchObject({ resigned: true, signature: '6'.repeat(88) });
    // The earlier transaction's bound says nothing about the new one.
    expect(second.validUntil).toBeUndefined();
    // The stale reader sees its signature fail on chain. It decided from a signature the record no longer holds: nothing is written.
    expect(await reconcileOperation(account(journal), first, { unspent: new Set<string>(), at: Date.now() } as never, 1)).toMatchObject({ state: 'SUBMITTED', signature: '6'.repeat(88), resigned: true });
    // The current record's own signature failing is what an earlier one landing looks like: it stays open, whatever its code says.
    const noted = await journal.transition(record.id, 'UNCERTAIN', { code: 'CLOAK_FINALITY_PENDING' });
    expect(await reconcileOperation(account(journal), noted, { unspent: new Set<string>(), at: Date.now() } as never, 1)).toMatchObject({ state: 'UNCERTAIN', code: 'CLOAK_DEPOSIT_RESIGNED' });
    // The executing tab can still record a further signature after a reconciler called the outcome unknown; a terminal state is never reopened.
    expect(await journal.transition(record.id, 'SUBMITTED', { signature: '7'.repeat(88) })).toMatchObject({ state: 'SUBMITTED', resigned: true });
    await journal.transition(record.id, 'FINALIZED');
    await expect(journal.transition(record.id, 'SUBMITTED', { signature: '8'.repeat(88) })).rejects.toThrow('CLOAK_OPERATION_STATE_INVALID');
    vi.unstubAllGlobals();
  });

  it('ends a deposit signed once "Not executed" only after its transaction expired unseen and a later verified scan still lacks its note', async () => {
    vi.stubGlobal('location', { origin: 'https://staging.flofi.test' });
    const { reconcileOperation } = await import('./operations');
    let clock = 1_000_000;
    const journal = bindJournal(memoryStore(), await key(), () => clock);
    const record = await journal.prepare(deposit);
    await journal.transition(record.id, 'AUTHORIZED');
    const submitted = await journal.transition(record.id, 'SUBMITTED', { signature: '5'.repeat(88), validUntil: 1_000,
      depositEvidence: { markers: ['11111111111111111111111111111111', 'So11111111111111111111111111111111111111112'], blockhash: '1'.repeat(32) } });
    const empty = (at: number) => ({ unspent: new Set<string>(), at }) as never;
    // The finalized chain has not passed the bound: nothing is concluded.
    chain(null, 1_000);
    const pending = await reconcileOperation(account(journal), submitted, empty(clock), 1);
    expect(pending).toMatchObject({ state: 'UNCERTAIN', code: 'CLOAK_FINALITY_PENDING' });
    // Past the bound and unknown to the chain: marked, not concluded.
    chain(null, 1_001);
    clock += 60_000;
    const expiring = await reconcileOperation(account(journal), pending, empty(clock), 1);
    expect(expiring).toMatchObject({ state: 'UNCERTAIN', code: 'CLOAK_DEPOSIT_EXPIRING' });
    // A scan that started before the mark (or right at it) proves nothing about a note that landed just before the bound.
    expect(await reconcileOperation(account(journal), expiring, empty(expiring.updatedAt + 1_000), 1)).toMatchObject({ state: 'UNCERTAIN', code: 'CLOAK_DEPOSIT_EXPIRING' });
    // No scan at all (the executing tab's own wait): nothing either.
    expect(await reconcileOperation(account(journal), expiring, undefined, 1)).toMatchObject({ state: 'UNCERTAIN', code: 'CLOAK_DEPOSIT_EXPIRING' });
    // A legacy entry without public proof markers must never be released merely because time passed.
    const legacy = { ...expiring };
    delete (legacy as Partial<{ depositEvidence: unknown }>).depositEvidence;
    expect(await reconcileOperation(account(journal), legacy, empty(expiring.updatedAt + 120_000), 1)).toMatchObject({ state: 'UNCERTAIN' });
    // The note is there after all: settled, and never called expired.
    const other = bindJournal(memoryStore(), await key(), () => clock);
    await other.prepare(deposit); await other.transition(record.id, 'AUTHORIZED');
    await other.transition(record.id, 'SUBMITTED', { signature: '5'.repeat(88), validUntil: 1_000 });
    const marked = await other.transition(record.id, 'UNCERTAIN', { code: 'CLOAK_DEPOSIT_EXPIRING' });
    expect(await reconcileOperation(account(other), marked, { unspent: new Set(['777']), at: marked.updatedAt + 120_000 } as never, 1)).toMatchObject({ state: 'FINALIZED' });
    // A transaction the chain knows after all is followed by its status, not by the mark.
    chain({ confirmationStatus: 'confirmed', err: null, slot: 1, confirmations: 3 }, 1_001);
    expect(await reconcileOperation(account(journal), expiring, empty(expiring.updatedAt + 120_000), 1)).toMatchObject({ state: 'UNCERTAIN', code: 'CLOAK_FINALITY_PENDING' });
    // Still unknown in a scan started well after the mark: "Not executed", and the same deposit can be made again.
    chain(null, 1_001);
    const again = (await journal.list()).find(entry => entry.id === record.id)!;
    const marked2 = await reconcileOperation(account(journal), again, empty(clock), 1);
    expect(marked2).toMatchObject({ state: 'UNCERTAIN', code: 'CLOAK_DEPOSIT_EXPIRING' });
    expect(await reconcileOperation(account(journal), marked2, empty(marked2.updatedAt + 120_000), 1)).toMatchObject({ state: 'FAILED', code: 'CLOAK_DEPOSIT_EXPIRED' });
    expect(await journal.open()).toEqual([]);
    vi.unstubAllGlobals();
  });

  it('ends an abandoned, never-signed record "Not executed" after its Review deadline, and leaves every other one alone', async () => {
    vi.stubGlobal('location', { origin: 'https://staging.flofi.test' });
    chain(null);
    const { reconcileOpen, REVIEW_TTL_MS } = await import('./operations');
    let clock = Date.now();
    const store = memoryStore(), journal = bindJournal(store, await key(), () => clock);
    const scan = () => ({ unspent: new Set<string>(), at: Date.now() }) as never;
    // A reload during proving or at the wallet prompt: AUTHORIZED, nothing signed.
    const record = await journal.prepare({ ...base, id: 'a'.repeat(32), digest: 'b'.repeat(64) });
    expect(record.guarded).toBe(true);
    await journal.transition(record.id, 'AUTHORIZED');
    // Within the deadline and its margin another tab may still be at the wallet prompt.
    expect((await reconcileOpen(account(journal), scan()))[0]).toMatchObject({ state: 'AUTHORIZED' });
    expect(await journal.isReserved(5001n)).toBe(true);
    const later = vi.spyOn(Date, 'now').mockReturnValue(clock + REVIEW_TTL_MS + 5 * 60_000 + 1);
    try {
      clock = Date.now();
      expect((await reconcileOpen(account(journal), scan()))[0]).toMatchObject({ state: 'FAILED', code: 'CLOAK_NOT_SIGNED' });
      expect(await journal.isReserved(5001n)).toBe(false);
      // A spend the wallet authenticated is SUBMITTED without a signature: its outcome is unknown, never "Not executed".
      const sent = await journal.prepare({ ...base, id: 'e'.repeat(32), digest: 'f'.repeat(64) });
      await journal.transition(sent.id, 'AUTHORIZED');
      await journal.transition(sent.id, 'SUBMITTED');
      // Just authenticated: left to the tab that runs it.
      expect((await reconcileOpen(account(journal), scan()))[0]).toMatchObject({ state: 'SUBMITTED' });
      later.mockReturnValue(clock + 5 * 60_000 + 1);
      expect((await reconcileOpen(account(journal), scan()))[0]).toMatchObject({ state: 'UNCERTAIN', code: 'CLOAK_OUTCOME_UNKNOWN' });
      // The relay's transaction, reported late to the tab that ran it, is still recorded.
      expect(await journal.transition(sent.id, 'SUBMITTED', { signature: '5'.repeat(88) })).toMatchObject({ state: 'SUBMITTED', signature: '5'.repeat(88) });
    } finally { later.mockRestore(); }
    vi.unstubAllGlobals();
  });

  it('only exposes fixed SDK stage names and restores the risk quote stage after a message signature', async () => {
    const { sdkStage, walletSigner } = await import('./operations');
    expect(sdkStage('Generating ZK proof...')).toBe('proving');
    expect(sdkStage('Requesting supplemental lookup table from relay...')).toBe('building');
    expect(sdkStage('Fetching risk quote from backend...')).toBe('quote');
    expect(sdkStage('Confirming transaction...')).toBe('confirming');
    expect(sdkStage('Transaction confirmed: sensitive')).toBeUndefined();
    expect(sdkStage('Relay failed: sensitive')).toBeUndefined();
    const progress = vi.fn(), signMessage = async () => [{ signature: new Uint8Array(64) }];
    const owner = { address: base.counterparty, accountId: 'scope', check() {},
      session: { account: {}, wallet: { features: { 'solana:signMessage': { signMessage } } } } };
    const state = { deposit: false, table: false, message: false, onDeposit: vi.fn(), onMessage: vi.fn(), progress, messageStage: 'quote' as const };
    const signer = walletSigner(owner as never, Date.now() + 60_000, state);
    await signer.signMessage(new Uint8Array());
    expect(progress.mock.calls).toEqual([['message'], ['quote']]);
    expect(state.message).toBe(true);
    expect(state.deposit).toBe(false);
    expect(state.onDeposit).not.toHaveBeenCalled();
  });

  it('does not re-prompt on an SDK transport retry after a wallet timeout or after deposit handoff', async () => {
    const { walletSigner } = await import('./operations');
    const signTransaction = vi.fn().mockRejectedValue(new Error('request timeout')), signMessage = vi.fn();
    const owner = { address: base.counterparty, accountId: 'scope', check() {},
      session: { account: {}, wallet: { features: { 'solana:signTransaction': { signTransaction }, 'solana:signMessage': { signMessage } } } } };
    const tx = { signatures: { [owner.address]: null }, messageBytes: new Uint8Array([1, 0, 0]) } as never;
    for (const deposit of [false, true]) {
      const state = { deposit, table: false, message: true, onDeposit: vi.fn(), onMessage: vi.fn() };
      const { signer, signMessage: message } = walletSigner(owner as never, Date.now() + 60_000, state);
      if (!deposit) await expect(signer.modifyAndSignTransactions([tx])).rejects.toThrow('request timeout');
      await expect(signer.modifyAndSignTransactions([tx])).rejects.toThrow('CLOAK_OUTCOME_UNKNOWN');
      await expect(message(new Uint8Array())).rejects.toThrow('CLOAK_OUTCOME_UNKNOWN');
      expect(state.onDeposit).not.toHaveBeenCalled();
    }
    expect(signTransaction).toHaveBeenCalledTimes(1);
    expect(signMessage).not.toHaveBeenCalled();
  });

  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): what FloFi Wallet refuses before Privy is asked keeps its meaning; a cancel and an unknown outcome stay the wallet's.
  it('keeps FloFi Wallet\'s own refusal of a message as the reason, and leaves a cancel and an unknown outcome as they were', async () => {
    const { walletSigner } = await import('./operations');
    const signMessage = vi.fn(), owner = { address: base.counterparty, accountId: 'scope', check() {}, session: { account: {}, wallet: { features: { 'solana:signMessage': { signMessage } } } } };
    for (const [code, refusal] of [['FLOFI_WALLET_NOT_READY', 'FLOFI_WALLET_NOT_READY'], ['FLOFI_WALLET_SIGN_IN_REQUIRED', 'FLOFI_WALLET_SIGN_IN_REQUIRED'], ['FLOFI_WALLET_ACCOUNT_MISMATCH', 'FLOFI_WALLET_ACCOUNT_MISMATCH'],
      ['FLOFI_WALLET_REJECTED', undefined], ['FLOFI_WALLET_SIGNATURE_UNKNOWN', undefined], ['User rejected the request.', undefined]] as const) {
      const state: Parameters<typeof walletSigner>[2] = { deposit: false, table: false, message: false, onDeposit: vi.fn(), onMessage: vi.fn() };
      signMessage.mockRejectedValueOnce(new Error(code));
      await expect(walletSigner(owner as never, Date.now() + 60_000, state).signMessage(new Uint8Array())).rejects.toThrow(code);
      expect(state.refusal).toBe(refusal);
      expect(state.message).toBe(false);
      expect(state.onMessage).not.toHaveBeenCalled();
    }
  });

  it('withholds relay credentials if the operator pauses during a prompt', async () => {
    const { walletSigner } = await import('./operations');
    const onMessage = vi.fn(), signMessage = vi.fn(async () => {
      gate.result = { ok: false, code: 'EXECUTION_PAUSED' };
      return [{ signature: new Uint8Array(64) }];
    });
    const owner = { address: 'EZcZ7mFpYvAo2dN3cZ5x8Kq1R4u9T6wB2hJ5sL8yP3n', accountId: 'scope', check() {},
      session: { account: {}, wallet: { features: { 'solana:signMessage': { signMessage } } } } };
    const signer = walletSigner(owner as never, Date.now() + 60_000, { deposit: false, table: false, message: false, onDeposit: vi.fn(), onMessage });
    try {
      await expect(signer.signMessage(new Uint8Array())).rejects.toThrow('EXECUTION_PAUSED');
      await expect(signer.signMessage(new Uint8Array())).rejects.toThrow('EXECUTION_PAUSED');
      expect(signMessage).toHaveBeenCalledTimes(1);
      expect(onMessage).not.toHaveBeenCalled();
    } finally { gate.result = { ok: true }; }
  });

  it('P01: fetches the prover artifacts once per page while a Review is read, through the pinned base, and forgets a failed fetch', async () => {
    vi.resetModules();
    const { warmCircuits } = await import('./operations'), { DEFAULT_TRANSACTION_CIRCUITS_URL } = await import('@cloak.dev/sdk');
    circuits.check.mockClear();
    circuits.check.mockRejectedValueOnce(new Error('offline'));
    warmCircuits(); warmCircuits();
    await vi.waitFor(() => expect(circuits.check).toHaveBeenCalledTimes(1));
    expect(circuits.check).toHaveBeenCalledWith(DEFAULT_TRANSACTION_CIRCUITS_URL);
    // The failure is forgotten (proving would fetch them itself): the next Review tries again, and a verified fetch is kept.
    await vi.waitFor(() => { warmCircuits(); expect(circuits.check).toHaveBeenCalledTimes(2); });
    await new Promise(resolve => setTimeout(resolve, 0));
    warmCircuits();
    expect(circuits.check).toHaveBeenCalledTimes(2);
  });

  it('P01: records nothing while the Review\'s artifact fetch finishes, and a lock during it refuses before the journal', async () => {
    const plan = { id: 'd'.repeat(32), kind: 'withdraw' as const, asset: 'USDC' as const, amount: 1n, gross: 1n, protocolFee: 0n, networkFee: 0n, change: 0n,
      inputs: [], recipient: base.counterparty, wallet: 'W'.repeat(43), expiresAt: Date.now() + 60_000 };
    // The execution path builds its (lazy) RPC client from the page origin; nothing is fetched before the journal in this test.
    vi.stubGlobal('location', { origin: 'https://flofi.test' });
    try { for (const lock of [false, true]) {
      vi.resetModules();
      const { executeOperation, planDigest, warmCircuits } = await import('./operations');
      let finish!: () => void;
      circuits.check.mockImplementationOnce(() => new Promise<undefined>(resolve => { finish = () => resolve(undefined); }));
      warmCircuits();
      const inner = bindJournal(memoryStore(), await key());
      const prepare = vi.fn(async () => { throw new Error('PREPARED'); });
      const lifetime = new AbortController();
      let locked = false;
      const owner = { address: 'W'.repeat(43), expired: lifetime.signal, touch() {}, journal: { ...inner, prepare },
        check() { if (locked) throw new Error('CLOAK_ACCOUNT_LOCKED'); }, keys: () => ({ owner: { publicKey: 1n }, nk: new Uint8Array(32) }),
        session: { account: {}, chain: 'solana:mainnet', wallet: { features: {} } } } as never;
      const stages: string[] = [];
      const run = executeOperation(owner, { ...plan, digest: await planDigest(plan) }, stage => stages.push(stage));
      await vi.waitFor(() => expect(stages).toContain('proving'));
      expect(prepare).not.toHaveBeenCalled();
      if (lock) { locked = true; lifetime.abort(); await expect(run).rejects.toThrow('CLOAK_ACCOUNT_LOCKED'); expect(prepare).not.toHaveBeenCalled(); }
      else { finish(); await expect(run).rejects.toThrow('PREPARED'); expect(prepare).toHaveBeenCalledTimes(1); }
    } } finally { vi.unstubAllGlobals(); }
  });

  it('refuses before recording anything or prompting the wallet while the operator pause is on', async () => {
    const { executeOperation, planDigest } = await import('./operations');
    const inner = bindJournal(memoryStore(), await key()), prepare = vi.fn(inner.prepare);
    const journal = { ...inner, prepare } as typeof inner;
    const plan = { id: 'c'.repeat(32), kind: 'withdraw' as const, asset: 'USDC' as const, amount: 1n, gross: 1n, protocolFee: 0n, networkFee: 0n, change: 0n,
      inputs: [], recipient: base.counterparty, wallet: 'W'.repeat(43), expiresAt: Date.now() + 60_000 };
    gate.result = { ok: false, code: 'EXECUTION_PAUSED' };
    try {
      await expect(executeOperation(account(journal), { ...plan, digest: await planDigest(plan) })).rejects.toThrow('EXECUTION_PAUSED');
      expect(prepare).not.toHaveBeenCalled();
      expect(await journal.list()).toEqual([]);
    } finally { gate.result = { ok: true }; }
  });
});

/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): a FloFi Wallet deposit from its Review to its record. The rent is the cheaper one of the tests above, so the amounts are
 * 1,123,950 lamports for the deposit, 4,166,080 for the fallback (the pool's token account, the table and its fee) and 329,600 the wallet must keep.
 */
describe('FloFi Wallet deposits', () => {
  const DEPOSIT = 1_123_950n, FALLBACK = 4_166_080n, KEEP = 329_600n;
  // A module of its own: the artifact fetch an earlier test leaves unfinished would hold every execution here.
  beforeAll(() => { vi.resetModules(); });
  async function wallet(lamports = 1_000_000_000n) {
    const sdk = await import('@cloak.dev/sdk'), { createMockedSolanaWallet, associatedTokenAddress, TOKEN_PROGRAM } = await import('@defi-workflow-engine/reference-compiler');
    const signer = createMockedSolanaWallet(), usdc = SOLANA_MAINNET_TOKENS.USDC.mint, funds = { lamports };
    const owner = await sdk.deriveUtxoKeypairFromSpendKey(sdk.spendKeyFromSignature('solana', crypto.getRandomValues(new Uint8Array(64))));
    const raw = crypto.getRandomValues(new Uint8Array(32)), { cacheKeys } = await import('./account');
    const journal = bindJournal(memoryStore(), journalCrypto(await cacheKeys(raw, 'scope'), ['test']));
    const account = { address: signer.owner, accountId: 'scope', session: { account: {}, wallet: { features: {} } }, expired: new AbortController().signal, check() {}, touch() {}, journal,
      keys: () => ({ owner, nk: sdk.getNkFromUtxoPrivateKey(owner.privateKey) }) } as never;
    vi.stubGlobal('location', { origin: 'https://flofi.test' });
    vi.spyOn(await import('./vault'), 'privacyWalletMode').mockReturnValue('messages');
    vi.spyOn(await import('./rpc'), 'cloakRpc').mockReturnValue({
      getBalance: () => ({ send: async () => ({ value: funds.lamports }) }), getBlockHeight: () => ({ send: async () => 100n }),
      getMinimumBalanceForRentExemption: (size: bigint) => ({ send: async () => (128n + size) * 2_575n }),
      getTokenAccountsByOwner: () => ({ send: async () => ({ value: [{ pubkey: associatedTokenAddress(signer.owner, usdc, TOKEN_PROGRAM, 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'),
        account: { data: { parsed: { info: { mint: usdc, owner: signer.owner, state: 'initialized', tokenAmount: { amount: '50000000', decimals: 6 } } } } } }] }) }),
    } as never);
    managed.review.mockResolvedValue('receipt');
    const { prepareOperation, executeOperation } = await import('./operations');
    const review = (asset: 'SOL' | 'USDC' = 'USDC', amount = 10_000_000n) => prepareOperation(account, { notes: [] } as never, { kind: 'deposit', asset, amount });
    /** The transactions the pinned SDK asks its signer for: its own lookup tables first, then the deposit with the recovery note. It rethrows a signer's error in its own words. */
    type Options = { chainNoteViewingKeyNk: Uint8Array; chainNoteSalt: bigint; signer: { modifyAndSignTransactions(input: unknown[]): Promise<unknown> } };
    const submit = (tables = 0) => managed.transact.mockImplementation(async (params: { outputUtxos: Parameters<typeof sdk.computeUtxoCommitment>[0][] }, options: Options) => {
      const { compileMessageV0, serializeMessageV0, serializeTransaction } = await import('@defi-workflow-engine/reference-compiler'), { solanaWire } = await import('../test-utils/solana-wire');
      const commitment = (await sdk.computeUtxoCommitment(params.outputUtxos[0]!)).toString(16).padStart(64, '0'), data = new Uint8Array(581);
      data.set([1], 392); data.set([2], 424);
      data.set(await sdk.encryptCompactChainNote(1_766_000_000n, options.chainNoteViewingKeyNk, commitment, options.chainNoteSalt), 524);
      const deposit = serializeTransaction(null, serializeMessageV0(compileMessageV0(signer.owner, [{ programId: sdk.CLOAK_PROGRAM_ID, accounts: [], data }], '1'.repeat(32), {})));
      try {
        for (const wire of [...Array.from({ length: tables }, (_, i) => solanaWire([signer.owner], { version: 'legacy', memo: 'table ' + i }).wire), deposit])
          await options.signer.modifyAndSignTransactions([sdk.transactionFromBytes(wire)]);
      } catch (cause) { throw sdk.classifyRelayError((cause as Error).message); }
      throw new Error('socket hang up');
    });
    /** Privy's signature on exactly the bytes asked for, after the server gate and the prompt. */
    const approve = async (_review: unknown, _receipt: unknown, transaction: Uint8Array, _check: unknown, prompting: () => void) => {
      prompting();
      const signed = transaction.slice();
      signed.set(signer.signMessage(transaction.slice(65)), 1);
      return signed;
    };
    return { account, funds, review, submit, approve, async run(plan: Awaited<ReturnType<typeof review>>) {
      const stages: string[] = [], record = await executeOperation(account, plan, stage => stages.push(stage));
      return { record, stages };
    } };
  }
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); for (const mock of Object.values(managed)) mock.mockReset(); gate.result = { ok: true }; });

  it('counts the lookup table and the pool\'s token account only when the wallet can pay them, never for SOL, and keeps the deposit\'s own ceiling', async () => {
    const { funds, review } = await wallet();
    const bound = () => managed.review.mock.lastCall![0] as { feeLimit: string; setup?: true };
    expect((await review()).networkFee).toBe(DEPOSIT + FALLBACK);
    expect(bound()).toMatchObject({ feeLimit: String(DEPOSIT), setup: true });
    funds.lamports = DEPOSIT + FALLBACK + KEEP;
    expect((await review()).networkFee).toBe(DEPOSIT + FALLBACK);
    // One lamport less: the ordinary route only, as before this fallback existed.
    funds.lamports--;
    expect((await review()).networkFee).toBe(DEPOSIT);
    expect(bound()).toMatchObject({ feeLimit: String(DEPOSIT) });
    expect(bound()).not.toHaveProperty('setup');
    funds.lamports = DEPOSIT + KEEP;
    expect((await review()).networkFee).toBe(DEPOSIT);
    funds.lamports--;
    await expect(review()).rejects.toThrow('CLOAK_NETWORK_FEE_UNAVAILABLE');
    funds.lamports = 1_000_000_000n;
    expect((await review('SOL')).networkFee).toBe(DEPOSIT);
    expect(bound()).not.toHaveProperty('setup');
  });

  it('says why no deposit can be reviewed: a pause or an ended session by its own code, anything else as a validation failure', async () => {
    const { review } = await wallet();
    managed.review.mockResolvedValue(null);
    await expect(review()).rejects.toThrow('CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
    for (const code of ['EXECUTION_PAUSED', 'CLOAK_SESSION_CHANGED']) {
      gate.result = { ok: false, code };
      await expect(review()).rejects.toThrow(code);
    }
  });

  it('ends a cancelled or refused deposit "Not executed" with its own reason, and says the wallet is asked only when it is', async () => {
    const { review, submit, approve, run } = await wallet();
    submit();
    for (const [thrown, code, asked] of [['FLOFI_WALLET_REJECTED', 'CLOAK_SIGNATURE_REJECTED', true], ['FLOFI_WALLET_SIGNATURE_UNKNOWN', 'CLOAK_SIGNATURE_FAILED', true],
      ['CLOAK_SIMULATION_FAILED', 'CLOAK_SIMULATION_FAILED', false], ['CLOAK_RPC_UNAVAILABLE', 'CLOAK_RPC_UNAVAILABLE', false], ['EXECUTION_PAUSED', 'EXECUTION_PAUSED', false],
      ['FLOFI_WALLET_RATE_LIMITED', 'FLOFI_WALLET_RATE_LIMITED', false], ['CLOAK_OPERATION_DUPLICATE', 'CLOAK_OPERATION_DUPLICATE', false], ['unexpected: detail', 'CLOAK_WALLET_DEPOSIT_UNSUPPORTED', false]] as const) {
      managed.sign.mockImplementationOnce(async (...args: Parameters<typeof approve>) => { if (asked) args[4](); throw new Error(thrown); });
      const { record, stages } = await run(await review());
      expect(record).toMatchObject({ state: 'FAILED', code });
      expect(record.signature).toBeUndefined();
      expect(stages.slice(stages.indexOf('validating'))).toEqual(asked ? ['validating', 'signing'] : ['validating']);
    }
    // Once signed bytes left the signer nothing proves that nothing was sent: the outcome is confirmed, never refused.
    managed.sign.mockImplementationOnce(approve);
    const { record, stages } = await run(await review());
    expect(record).toMatchObject({ state: 'UNCERTAIN', code: 'CLOAK_OUTCOME_UNKNOWN' });
    expect(record.signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/);
    expect(stages.slice(stages.indexOf('validating'))).toEqual(['validating', 'signing', 'signed', 'submitting']);
  });

  it('signs the SDK\'s one lookup table when the Review counted it, then the deposit, and never a second table', async () => {
    const { review, submit, approve, run } = await wallet();
    managed.sign.mockImplementation(approve);
    submit(1);
    const { record, stages } = await run(await review());
    expect(managed.sign.mock.calls.map(call => call[5])).toEqual([true, false]);
    expect(managed.sign.mock.calls.every(call => call[0].setup === true && call[1] === 'receipt')).toBe(true);
    expect(stages.slice(stages.indexOf('validating'))).toEqual(['validating', 'table', 'signed', 'setup', 'validating', 'signing', 'signed', 'submitting']);
    expect(record).toMatchObject({ state: 'UNCERTAIN' });
    // The deposit is declined, or the SDK asks for another table: the setup already moved SOL, and the record says so.
    for (const [tables, calls] of [[1, 2], [2, 1]] as const) {
      submit(tables);
      managed.sign.mockReset().mockImplementationOnce(approve).mockRejectedValueOnce(new Error('FLOFI_WALLET_REJECTED'));
      expect((await run(await review('USDC', 20_000_000n))).record).toMatchObject({ state: 'FAILED', code: 'CLOAK_TABLE_SIGNED_DEPOSIT_NOT_SENT' });
      expect(managed.sign).toHaveBeenCalledTimes(calls);
    }
  });

  it('refuses the lookup table without asking the wallet when the Review did not count it, as before', async () => {
    const { funds, review, submit, run } = await wallet();
    funds.lamports = DEPOSIT + KEEP;
    submit(1);
    expect((await run(await review())).record).toMatchObject({ state: 'FAILED', code: 'CLOAK_LOOKUP_TABLE_REQUIRED' });
    expect(managed.sign).not.toHaveBeenCalled();
  });
});
