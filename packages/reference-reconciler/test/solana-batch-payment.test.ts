// SPDX-License-Identifier: AGPL-3.0-only
/**
 * KAN-20 (BUILD-FLOFI-ADMIN-ANALYTICS-AND-SOLANA-BATCH-001 WS02): pure reconciliation of the atomic Solana Batch Payment against the MOCKED cluster's
 * finalized transaction metadata. Landed through the mock's `sendTransaction`; nothing reaches a public network and nothing here is public evidence.
 */
import { describe, expect, it } from 'vitest';
import { createSolanaBatchPaymentNode, createSolanaTransferNode, type SemanticWorkflow, type SolanaBatchPaymentFields } from '@defi-workflow-engine/workflow-contracts';
import { SOLANA_MAINNET_TOKENS, SOLANA_MAINNET_TRANSFER } from '@defi-workflow-engine/action-registry';
import { applyMockedPhantomLighthouseGuards, base58Encode, createMockedSolanaTransferChain, createMockedSolanaWallet, mockedPhantomGuardInstructions, MOCKED_RENT, parseMessageV0,
  serializeMessageV0, serializeTransaction, simulateSolanaBatchPayment, simulateSolanaTransfer, toBase64, fromBase64, verifySignedSolanaBatchPayment,
  verifySignedSolanaTransfer, type SolanaBatchPaymentReview } from '@defi-workflow-engine/reference-compiler';
import { findLandedSolanaBatchPreparation, findLandedSolanaCopies, reconcileSolanaBatchTransaction, solanaBatchExpected } from '../src/solana-batch-payment.js';
import { proveSolanaAbsence } from '../src/solana-absence.js';
import { KORA_RECOVERY_FETCHES, KORA_RECOVERY_PAGE, KORA_RECOVERY_PAGES } from '../src/kora.js';

const CHAIN = SOLANA_MAINNET_TRANSFER.chain, USDC = SOLANA_MAINNET_TOKENS.USDC, NOW = Date.parse('2026-11-27T12:00:00.000Z');
const SPL_USDC = { kind: 'SPL_TOKEN' as const, mint: USDC.mint, decimals: 6, program: 'spl-token' as const };
const workflow = (payments: { recipient: string; amount: string }[], asset: SolanaBatchPaymentFields['asset'] = { kind: 'NATIVE' }): SemanticWorkflow =>
  ({ schemaVersion: '1.0.0', workflowId: 'workflow-batch', revision: 1, resourceEdges: [], nodes: [createSolanaBatchPaymentNode('node-002', { chain: CHAIN, asset, payments })] });
type Meta = { err: unknown; fee: number; preBalances: number[]; postBalances: number[]; preTokenBalances: Record<string, unknown>[]; postTokenBalances: Record<string, unknown>[];
  loadedAddresses: { writable: string[]; readonly: string[] } };
type Landed = { transaction: [string, string]; version: number; meta: Meta };

async function landed(asset: SolanaBatchPaymentFields['asset'], options: { existing?: number; guard?: boolean; enforceComputeLimit?: boolean;
  beforeSend?: (chain: ReturnType<typeof createMockedSolanaTransferChain>, wallets: string[]) => void; sign?: (review: SolanaBatchPaymentReview, sign: (b: string) => string) => string } = {}) {
  const chain = createMockedSolanaTransferChain({ enforceComputeLimit: options.enforceComputeLimit }), owner = createMockedSolanaWallet();
  const wallets = Array.from({ length: 3 }, () => createMockedSolanaWallet().owner);
  chain.fundWallet(owner.owner, 10_000_000_000n); chain.createMint(USDC.mint, { decimals: 6 });
  const source = chain.fundToken(owner.owner, USDC.mint, 10_000_000_000n);
  wallets.slice(0, options.existing ?? 0).forEach(w => asset.kind === 'NATIVE' ? chain.fundWallet(w, 5_000_000n) : chain.fundToken(w, USDC.mint, 11n));
  const review = await simulateSolanaBatchPayment(workflow(wallets.map((recipient, i) => ({ recipient, amount: String((i + 1) * 1_000_000_000) })), asset), owner.owner, chain.rpc, NOW);
  const unsigned = options.guard ? applyMockedPhantomLighthouseGuards(review.unsignedTransaction, { lamportsAtLeast: 1n, ...review.token ? { tokenAccount: source, tokenAmountAtLeast: 0n } : {} })
    : review.unsignedTransaction;
  const signed = options.sign ? options.sign(review, b => owner.sign(b)) : verifySignedSolanaBatchPayment(review, owner.sign(unsigned)).transaction;
  options.beforeSend?.(chain, wallets);
  const signature = await chain.rpc('sendTransaction', [signed, { encoding: 'base64' }]) as string;
  const tx = await chain.rpc('getTransaction', [signature, { encoding: 'base64', commitment: 'finalized', maxSupportedTransactionVersion: 0 }]) as Landed;
  return { chain, owner, wallets, source, review, signature, tx, expected: solanaBatchExpected(review, 2) };
}
const clone = (tx: Landed): Landed => JSON.parse(JSON.stringify(tx)) as Landed;
const keysOf = (tx: Landed) => parseMessageV0(fromBase64(tx.transaction[0], 2048).slice(65)).staticKeys;

describe('KAN-20 Solana batch reconciliation', () => {
  it('reconciles a SOL batch per leg: each recipient exactly its amount, the owner the total plus the fee', async () => {
    const { review, signature, tx, expected } = await landed({ kind: 'NATIVE' }, { existing: 1 });
    const observed = reconcileSolanaBatchTransaction(expected, signature, tx);
    expect(observed).toEqual({ verdict: 'RECONCILED', code: null, fee: BigInt(review.estimatedFeeLamports), walletGuard: null, legs: [
      { stepIndex: 2, amount: '1000000000', received: '1000000000', accountCreationLamports: '0' },
      { stepIndex: 3, amount: '2000000000', received: '2000000000', accountCreationLamports: '0' },
      { stepIndex: 4, amount: '3000000000', received: '3000000000', accountCreationLamports: '0' }] });
  });

  it('reconciles a USDC batch with created ATAs: deposits only where created, each within its reviewed maximum', async () => {
    const { review, signature, tx, expected } = await landed(SPL_USDC, { existing: 1 });
    const observed = reconcileSolanaBatchTransaction(expected, signature, tx);
    expect(observed.verdict).toBe('RECONCILED');
    expect(observed.legs).toEqual([{ stepIndex: 2, amount: '1000000000', received: '1000000000', accountCreationLamports: '0' },
      { stepIndex: 3, amount: '2000000000', received: '2000000000', accountCreationLamports: String(MOCKED_RENT.token) },
      { stepIndex: 4, amount: '3000000000', received: '3000000000', accountCreationLamports: String(MOCKED_RENT.token) }]);
    expect(observed.fee).toBe(BigInt(review.estimatedFeeLamports));
  });

  it('reconciles the transaction Phantom signed with its verified Lighthouse guard, and records the guard', async () => {
    for (const asset of [{ kind: 'NATIVE' as const }, SPL_USDC]) {
      const { signature, tx, expected, review } = await landed(asset, { guard: true });
      const observed = reconcileSolanaBatchTransaction(expected, signature, tx);
      expect(observed.verdict, asset.kind).toBe('RECONCILED');
      expect(observed.walletGuard).toMatchObject({ reviewedMessageHash: review.messageHash, instructions: expect.any(Array) });
      expect(observed.walletGuard!.instructions).toHaveLength(review.token ? 2 : 1);
    }
  });

  it('a transaction that failed on chain (an ATA reassigned after Review) settles no leg: FAILED with the fee only', async () => {
    const other = createMockedSolanaWallet().owner;
    const { chain, owner, signature, tx, expected, wallets } = await landed(SPL_USDC, { beforeSend: (c, w) => { c.fundToken(w[1]!, USDC.mint, 0n, { tokenOwner: other }); } });
    expect(tx.meta.err).toEqual({ InstructionError: [4, 'InvalidOwner'] });
    expect(reconcileSolanaBatchTransaction(expected, signature, tx)).toEqual({ verdict: 'FAILED', code: 'SOLANA_BATCH_PAYMENT_TRANSACTION_FAILED', fee: BigInt(tx.meta.fee),
      walletGuard: null, legs: [] });
    // Atomic: nothing moved but the fee (no recipient ATA received anything, none was created).
    expect(chain.tokenAccount(chain.ata(wallets[0]!, USDC.mint))).toBeNull();
    expect(chain.lamports(owner.owner)).toBe(10_000_000_000n - BigInt(tx.meta.fee));
  });

  it('a wallet guard that exhausts the reviewed compute limit fails the whole batch atomically', async () => {
    const { signature, tx, expected } = await landed({ kind: 'NATIVE' }, { enforceComputeLimit: true, existing: 3, sign: (review, sign) => {
      const parsed = parseMessageV0(fromBase64(review.message)), guard = mockedPhantomGuardInstructions(review.owner, { lamportsAtLeast: 1n })[0]!;
      const guarded = serializeMessageV0({ ...parsed, header: [1, 0, parsed.header[2] + 1], staticKeys: [...parsed.staticKeys, guard.programId],
        instructions: [...parsed.instructions, ...Array.from({ length: 8 }, () => ({ programIdIndex: parsed.staticKeys.length, accounts: [0], data: guard.data }))] });
      return verifySignedSolanaBatchPayment(review, sign(toBase64(serializeTransaction(null, guarded)))).transaction; } });
    expect(JSON.stringify(tx.meta.err)).toContain('ComputationalBudgetExceeded');
    expect(reconcileSolanaBatchTransaction(expected, signature, tx)).toMatchObject({ verdict: 'FAILED', legs: [] });
  });

  it('is DIVERGENT for tampered metadata: a recipient short by one, an extra owner token movement, a deposit above its maximum, lookups, fee, owner delta', async () => {
    const spl = await landed(SPL_USDC, { existing: 1 }), keys = keysOf(spl.tx);
    const destination = keys.indexOf(spl.expected.payments[2]!.destinationAccount!), mintIndex = keys.indexOf(USDC.mint);
    const cases: [string, Landed, string][] = [];
    const short = clone(spl.tx);
    const entry = short.meta.postTokenBalances.find(b => b.accountIndex === destination) as { uiTokenAmount: { amount: string } };
    entry.uiTokenAmount.amount = String(BigInt(entry.uiTokenAmount.amount) - 1n);
    cases.push(['recipient short by one', short, 'RECIPIENT_DELTA_MISMATCH']);
    const moved = clone(spl.tx);
    moved.meta.preTokenBalances.push({ accountIndex: mintIndex, mint: USDC.mint, owner: spl.owner.owner, programId: SOLANA_MAINNET_TRANSFER.programs.token, uiTokenAmount: { amount: '5', decimals: 6 } });
    moved.meta.postTokenBalances.push({ accountIndex: mintIndex, mint: USDC.mint, owner: spl.owner.owner, programId: SOLANA_MAINNET_TRANSFER.programs.token, uiTokenAmount: { amount: '4', decimals: 6 } });
    cases.push(['extra owner token movement', moved, 'UNRELATED_ASSET_MOVEMENT']);
    const deposit = clone(spl.tx);
    deposit.meta.postBalances[destination] = deposit.meta.postBalances[destination]! + 1;
    deposit.meta.postBalances[0] = deposit.meta.postBalances[0]! - 1;
    cases.push(['deposit above its maximum', deposit, 'ACCOUNT_DEPOSIT_MISMATCH']);
    const lookups = clone(spl.tx);
    lookups.meta.loadedAddresses.writable.push(createMockedSolanaWallet().owner);
    cases.push(['loaded addresses', lookups, 'LOOKUP_MISMATCH']);
    const fee = clone(spl.tx);
    fee.meta.fee += 1; fee.meta.postBalances[0] = fee.meta.postBalances[0]! - 1;
    cases.push(['fee above the estimate', fee, 'FEE_MISMATCH']);
    const recipientSol = clone(spl.tx), wallet = keys.indexOf(spl.wallets[0]!);
    recipientSol.meta.postBalances[wallet] = recipientSol.meta.postBalances[wallet]! + 1;
    cases.push(['recipient SOL moved', recipientSol, 'UNRELATED_ASSET_MOVEMENT']);
    const ownerSol = clone(spl.tx);
    ownerSol.meta.postBalances[0] = ownerSol.meta.postBalances[0]! - 1;
    cases.push(['owner SOL beyond fee and deposits', ownerSol, 'UNRELATED_ASSET_MOVEMENT']);
    const sol = await landed({ kind: 'NATIVE' }, { existing: 3 }), solKeys = keysOf(sol.tx);
    const owner = clone(sol.tx);
    owner.meta.postBalances[0] = owner.meta.postBalances[0]! - 1;
    owner.meta.postBalances[solKeys.indexOf(sol.wallets[0]!)] = owner.meta.postBalances[solKeys.indexOf(sol.wallets[0]!)]! + 1;
    const solShort = clone(sol.tx);
    solShort.meta.postBalances[solKeys.indexOf(sol.wallets[1]!)] = solShort.meta.postBalances[solKeys.indexOf(sol.wallets[1]!)]! - 1;
    for (const [label, tx, code] of cases)
      expect(reconcileSolanaBatchTransaction(spl.expected, spl.signature, tx), label).toMatchObject({ verdict: 'DIVERGENT', code: `SOLANA_BATCH_PAYMENT_${code}`, legs: [] });
    expect(reconcileSolanaBatchTransaction(sol.expected, sol.signature, owner)).toMatchObject({ verdict: 'DIVERGENT', code: 'SOLANA_BATCH_PAYMENT_RECIPIENT_DELTA_MISMATCH' });
    expect(reconcileSolanaBatchTransaction(sol.expected, sol.signature, solShort)).toMatchObject({ verdict: 'DIVERGENT', code: 'SOLANA_BATCH_PAYMENT_RECIPIENT_DELTA_MISMATCH' });
    const solOwner = clone(sol.tx);
    solOwner.meta.postBalances[0] = solOwner.meta.postBalances[0]! - 1;
    expect(reconcileSolanaBatchTransaction(sol.expected, sol.signature, solOwner)).toMatchObject({ verdict: 'DIVERGENT', code: 'SOLANA_BATCH_PAYMENT_OWNER_DELTA_MISMATCH' });
    // Untampered, both reconcile.
    expect(reconcileSolanaBatchTransaction(spl.expected, spl.signature, spl.tx).verdict).toBe('RECONCILED');
    expect(reconcileSolanaBatchTransaction(sol.expected, sol.signature, sol.tx).verdict).toBe('RECONCILED');
  });

  it('is DIVERGENT for another transaction: a different signature, other bytes, another owner; malformed RPC data is not a chain fact', async () => {
    const sol = await landed({ kind: 'NATIVE' }, { existing: 3 });
    expect(reconcileSolanaBatchTransaction(sol.expected, sol.signature.slice(0, -1) + (sol.signature.endsWith('1') ? '2' : '1'), sol.tx))
      .toMatchObject({ verdict: 'DIVERGENT', code: 'SOLANA_BATCH_PAYMENT_TRANSACTION_MISMATCH' });
    // A reviewed single transfer from the same owner on the same cluster is not this batch.
    const single = await simulateSolanaTransfer({ schemaVersion: '1.0.0', workflowId: 'w', revision: 1, resourceEdges: [],
      nodes: [createSolanaTransferNode('node-002', { chain: CHAIN, amount: '1000000000', recipient: sol.wallets[0]!, token: null })] }, sol.owner.owner, sol.chain.rpc, NOW);
    const otherSignature = await sol.chain.rpc('sendTransaction', [sol.owner.sign(single.unsignedTransaction), { encoding: 'base64' }]) as string;
    const other = await sol.chain.rpc('getTransaction', [otherSignature, { encoding: 'base64', commitment: 'finalized', maxSupportedTransactionVersion: 0 }]) as Landed;
    expect(reconcileSolanaBatchTransaction(sol.expected, otherSignature, other)).toMatchObject({ verdict: 'DIVERGENT', code: 'SOLANA_BATCH_PAYMENT_TRANSACTION_MISMATCH' });
    expect(reconcileSolanaBatchTransaction({ ...sol.expected, owner: createMockedSolanaWallet().owner }, sol.signature, sol.tx))
      .toMatchObject({ verdict: 'DIVERGENT', code: 'SOLANA_BATCH_PAYMENT_TRANSACTION_MISMATCH' });
    expect(reconcileSolanaBatchTransaction(sol.expected, sol.signature, { ...sol.tx, version: 'legacy' })).toMatchObject({ verdict: 'DIVERGENT', code: 'SOLANA_BATCH_PAYMENT_TRANSACTION_MISMATCH' });
    for (const malformed of [null, 'x', { ...sol.tx, meta: null }, { ...sol.tx, transaction: [sol.tx.transaction[0], 'json'] }, { ...sol.tx, meta: { ...sol.tx.meta, fee: 2 ** 60 } },
      { ...sol.tx, meta: { ...sol.tx.meta, preBalances: [1] } }])
      expect(() => reconcileSolanaBatchTransaction(sol.expected, sol.signature, malformed)).toThrow('SOLANA_RPC_INVALID');
    expect(() => reconcileSolanaBatchTransaction({ ...sol.expected, chain: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1' }, sol.signature, sol.tx)).toThrow('SOLANA_BATCH_PAYMENT_NETWORK_UNSUPPORTED');
  });
});

/** An earlier preparation of a batch group: simulated and signed by the owner's wallet, never handed to FloFi (`send` lands it out of band). */
async function earlier(asset: SolanaBatchPaymentFields['asset'] = { kind: 'NATIVE' }, options: { guard?: boolean } = {}) {
  const chain = createMockedSolanaTransferChain(), owner = createMockedSolanaWallet();
  const wallets = Array.from({ length: 2 }, () => createMockedSolanaWallet().owner);
  chain.fundWallet(owner.owner, 10_000_000_000n); chain.createMint(USDC.mint, { decimals: 6 });
  const source = chain.fundToken(owner.owner, USDC.mint, 10_000_000_000n);
  wallets.forEach(w => chain.fundWallet(w, 5_000_000n));
  const review = await simulateSolanaBatchPayment(workflow(wallets.map((recipient, i) => ({ recipient, amount: String((i + 1) * 1_000_000) })), asset), owner.owner, chain.rpc, NOW);
  const unsigned = options.guard ? applyMockedPhantomLighthouseGuards(review.unsignedTransaction, { lamportsAtLeast: 1n, ...review.token ? { tokenAccount: source, tokenAmountAtLeast: 0n } : {} })
    : review.unsignedTransaction;
  const signed = owner.sign(unsigned);
  const query = { owner: owner.owner, message: review.message, sinceSlot: review.state.slot, lastValidBlockHeight: review.lastValidBlockHeight };
  return { chain, owner, wallets, review, signed, query, send: () => chain.rpc('sendTransaction', [signed, { encoding: 'base64' }]) as Promise<string> };
}

describe('KAN-20 C.4 (H3): did an earlier preparation of a batch group land? (read-only scan of the owner\'s history, MOCKED cluster)', () => {
  it('FOUND: the owner-signed reviewed message landed out of band (exact bytes, or with Phantom\'s verified Lighthouse guard); FloFi sent nothing', async () => {
    for (const guard of [false, true]) {
      const e = await earlier({ kind: 'NATIVE' }, { guard });
      const signature = await e.send();
      e.chain.advance(151);
      expect(await findLandedSolanaBatchPreparation(e.chain.rpc, e.query), `guard ${guard}`).toEqual({ state: 'FOUND', signature, failed: false });
      expect(e.chain.state.sent).toEqual([e.signed]);
    }
  });

  it('FOUND and failed: an atomic batch that landed with an error (an ATA reassigned after Review) paid no recipient', async () => {
    const e = await earlier(SPL_USDC);
    e.chain.fundToken(e.wallets[1]!, USDC.mint, 0n, { tokenOwner: createMockedSolanaWallet().owner });
    const signature = await e.send();
    e.chain.advance(151);
    expect(await findLandedSolanaBatchPreparation(e.chain.rpc, e.query)).toEqual({ state: 'FOUND', signature, failed: true });
  });

  it('a copy that succeeded is reported over an earlier copy of the same message that failed (two signed variants, one blockhash)', async () => {
    const e = await earlier({ kind: 'NATIVE' }, { guard: true });
    const signature = await e.send();
    e.chain.advance(151);
    // The exact-bytes variant the same wallet signed for the same message, listed as landed earlier with an error.
    const exact = e.owner.sign(e.review.unsignedTransaction), exactSignature = verifySignedSolanaBatchPayment(e.review, exact).signature;
    const landedSlot = e.chain.state.transactions.get(signature)!.slot;
    const history = (failedFirst: boolean, succeeded: boolean) => async (m: string, params: readonly unknown[]) => {
      if (m === 'getSignaturesForAddress') return [...succeeded ? [{ signature, slot: landedSlot }] : [], ...failedFirst ? [{ signature: exactSignature, slot: landedSlot - 1 }] : []];
      if (m === 'getTransaction' && params[0] === exactSignature) return { transaction: [exact, 'base64'], meta: { err: { InstructionError: [2, 'Custom'] } } };
      return e.chain.rpc(m, params);
    };
    expect(await findLandedSolanaBatchPreparation(history(true, true), e.query)).toEqual({ state: 'FOUND', signature, failed: false });
    expect(await findLandedSolanaBatchPreparation(history(true, false), e.query)).toEqual({ state: 'FOUND', signature: exactSignature, failed: true });
  });

  it('ABSENT: nothing in the window is that message (the owner\'s other activity, history older than the Review, another preparation)', async () => {
    const e = await earlier();
    // Nothing landed at all.
    e.chain.advance(151);
    expect(await findLandedSolanaBatchPreparation(e.chain.rpc, e.query)).toEqual({ state: 'ABSENT' });
    // The owner's own single transfer in the window is not the batch.
    const single = await simulateSolanaTransfer({ schemaVersion: '1.0.0', workflowId: 'w', revision: 1, resourceEdges: [],
      nodes: [createSolanaTransferNode('node-002', { chain: CHAIN, amount: '1000000', recipient: e.wallets[0]!, token: null })] }, e.owner.owner, e.chain.rpc, NOW);
    await e.chain.rpc('sendTransaction', [e.owner.sign(single.unsignedTransaction), { encoding: 'base64' }]);
    expect(await findLandedSolanaBatchPreparation(e.chain.rpc, e.query)).toEqual({ state: 'ABSENT' });
    // A copy that landed before the window (the query's Review slot is later) is outside what this preparation could be.
    const f = await earlier();
    await f.send();
    f.chain.advance(151);
    expect(await findLandedSolanaBatchPreparation(f.chain.rpc, { ...f.query, sinceSlot: f.chain.state.slot })).toEqual({ state: 'ABSENT' });
    // Another preparation's message (a re-preparation with a new blockhash) is never this one.
    const g = await earlier();
    await g.send();
    g.chain.advance(151);
    const other = await simulateSolanaBatchPayment(g.review.workflow, g.owner.owner, g.chain.rpc, NOW);
    expect(other.message).not.toBe(g.review.message);
    expect(await findLandedSolanaBatchPreparation(g.chain.rpc, { ...g.query, message: other.message })).toEqual({ state: 'ABSENT' });
  });

  it('UNKNOWN: the history cannot be read, an entry is malformed or out of order, a listed transaction cannot be returned', async () => {
    const e = await earlier();
    const signature = await e.send();
    e.chain.advance(151);
    const failing = (method: string, answer?: (params: readonly unknown[]) => unknown) => async (m: string, params: readonly unknown[]) => {
      if (m !== method) return e.chain.rpc(m, params);
      if (!answer) throw new Error('SOLANA_RPC_UNAVAILABLE');
      return answer(params);
    };
    expect(await findLandedSolanaBatchPreparation(failing('getSignaturesForAddress'), e.query)).toEqual({ state: 'UNKNOWN' });
    expect(await findLandedSolanaBatchPreparation(failing('getSignaturesForAddress', () => [{ signature: 'x', slot: 1 }]), e.query)).toEqual({ state: 'UNKNOWN' });
    expect(await findLandedSolanaBatchPreparation(failing('getSignaturesForAddress', () => ({ value: [] })), e.query)).toEqual({ state: 'UNKNOWN' });
    expect(await findLandedSolanaBatchPreparation(failing('getSignaturesForAddress', () => [{ signature, slot: e.query.sinceSlot + 1 }, { signature, slot: e.query.sinceSlot + 2 }]),
      e.query)).toEqual({ state: 'UNKNOWN' });
    expect(await findLandedSolanaBatchPreparation(failing('getTransaction'), e.query)).toEqual({ state: 'UNKNOWN' });
    expect(await findLandedSolanaBatchPreparation(failing('getTransaction', () => null), e.query)).toEqual({ state: 'UNKNOWN' });
    expect(await findLandedSolanaBatchPreparation(failing('getTransaction', () => ({ transaction: [e.signed, 'base64'] })), e.query)).toEqual({ state: 'UNKNOWN' });
    // FloFi's own frozen artifact without a usable window decides nothing either.
    expect(await findLandedSolanaBatchPreparation(e.chain.rpc, { ...e.query, sinceSlot: -1 })).toEqual({ state: 'UNKNOWN' });
    // Untouched, the same chain answers.
    expect(await findLandedSolanaBatchPreparation(e.chain.rpc, e.query)).toEqual({ state: 'FOUND', signature, failed: false });
  });

  it('INCOMPLETE: more history in the window than a scan reads, once the blockhash provably expired; UNKNOWN while it may still be valid', async () => {
    const e = await earlier();
    e.chain.advance(151);
    const fake = (i: number) => base58Encode(new Uint8Array(64).fill(1 + (i % 250)).map((b, j) => j < 4 ? (i >> (8 * j)) & 0xff : b));
    let pages = 0;
    const busy = async (m: string, params: readonly unknown[]) => {
      if (m !== 'getSignaturesForAddress') return e.chain.rpc(m, params);
      pages++;
      // Every page full, every entry inside the window: the scan never reaches the Review's slot.
      return Array.from({ length: KORA_RECOVERY_PAGE }, (_, i) => ({ signature: fake(pages * KORA_RECOVERY_PAGE + i), slot: e.query.sinceSlot + 10_000 - pages }));
    };
    expect(await findLandedSolanaBatchPreparation(busy, e.query)).toEqual({ state: 'INCOMPLETE' });
    expect(pages).toBe(KORA_RECOVERY_PAGES);
    pages = 0;
    expect(await findLandedSolanaBatchPreparation(busy, { ...e.query, lastValidBlockHeight: e.chain.state.blockHeight })).toEqual({ state: 'UNKNOWN' });
  });

  it('more entries than one chunk: absent once the next chunk starts past the blockhash\'s expiry, else the next chunk is read; the oldest entry is the one sought', async () => {
    const e = await earlier();
    const signature = await e.send();
    const landedSlot = e.chain.state.slot;
    e.chain.advance(151);
    const extra = KORA_RECOVERY_FETCHES + 10;
    const fakes = Array.from({ length: extra }, (_, i) => ({ signature: base58Encode(new Uint8Array(64).fill(7).map((b, j) => j === 0 ? i : b)), slot: landedSlot + 1 + i }));
    const other = e.owner.sign((await simulateSolanaTransfer({ schemaVersion: '1.0.0', workflowId: 'w', revision: 1, resourceEdges: [],
      nodes: [createSolanaTransferNode('node-002', { chain: CHAIN, amount: '1000000', recipient: e.wallets[0]!, token: null })] }, e.owner.owner, e.chain.rpc, NOW)).unsignedTransaction);
    const calls: string[] = [];
    const scripted = (height: number | Error, real = true) => async (m: string, params: readonly unknown[]) => {
      calls.push(m);
      if (m === 'getSignaturesForAddress') return [...fakes].reverse().concat(real ? [{ signature, slot: landedSlot }] : []);
      // The chunk's own block (the window's two ends are read at 'finalized', from the chain).
      if (m === 'getBlock' && (params[1] as { commitment: string }).commitment === 'confirmed') { if (height instanceof Error) throw height; return { blockHeight: height }; }
      if (m === 'getTransaction' && fakes.some(f => f.signature === params[0])) return { transaction: [other, 'base64'], meta: { err: null } };
      return e.chain.rpc(m, params);
    };
    // The earlier request is the oldest entry: found in the first chunk, no block read.
    calls.length = 0;
    expect(await findLandedSolanaBatchPreparation(scripted(0), e.query)).toEqual({ state: 'FOUND', signature, failed: false });
    expect(calls).not.toContain('getBlock');
    // Not landed: the second chunk starts past the expiry (ABSENT without reading it), or inside it (read to its end: ABSENT); unreadable: UNKNOWN.
    calls.length = 0;
    expect(await findLandedSolanaBatchPreparation(scripted(e.query.lastValidBlockHeight + 1, false), e.query)).toEqual({ state: 'ABSENT' });
    expect(calls.filter(m => m === 'getTransaction')).toHaveLength(KORA_RECOVERY_FETCHES);
    calls.length = 0;
    expect(await findLandedSolanaBatchPreparation(scripted(e.query.lastValidBlockHeight, false), e.query)).toEqual({ state: 'ABSENT' });
    expect(calls.filter(m => m === 'getTransaction')).toHaveLength(extra);
    expect(await findLandedSolanaBatchPreparation(scripted(new Error('SOLANA_RPC_UNAVAILABLE'), false), e.query)).toEqual({ state: 'UNKNOWN' });
  });
});

describe('MASTER-003 P03: a Solana transaction is absent only when the chain proves it (END, ABSENT, START; MOCKED cluster)', () => {
  type Rpc = (method: string, params: readonly unknown[]) => Promise<unknown>;
  /** The chain, answering some reads otherwise (`undefined`: the chain's own answer). */
  const node = (rpc: Rpc, answers: (method: string, params: readonly unknown[]) => unknown): Rpc => async (m, params) => {
    const answer = answers(m, params);
    if (answer instanceof Error) throw answer;
    return answer === undefined ? rpc(m, params) : answer;
  };
  const refused = () => new Error('SOLANA_RPC_ERROR');
  /** A node that pruned its ledger before `slot`: no block, no history and no transaction from before it, and no error on the last two. */
  const prunedBefore = (e: Awaited<ReturnType<typeof earlier>>, slot: number) => node(e.chain.rpc, (m, params) => {
    if (m === 'getBlock' && (params[0] as number) < slot) return refused();
    if (m === 'getSignaturesForAddress') return [...e.chain.state.transactions.values()].filter(t => t.slot >= slot).reverse().map(t => ({ signature: t.signature, slot: t.slot }));
    if (m === 'getTransaction' && (e.chain.state.transactions.get(params[0] as string)?.slot ?? slot) < slot) return null;
    if (m === 'getSignatureStatuses' && (e.chain.state.transactions.get((params[0] as string[])[0]!)?.slot ?? slot) < slot) return { context: { slot: e.chain.state.slot }, value: [null] };
    return undefined;
  });
  const signatureOf = (e: Awaited<ReturnType<typeof earlier>>) => verifySignedSolanaBatchPayment(e.review, e.signed).signature;

  it('without a signature: an empty history from a pruned or lagging node is never absence, although the earlier request landed', async () => {
    const e = await earlier(), signature = await e.send();
    e.chain.advance(151);
    // The node keeps nothing from the window: its history is empty and complete, exactly like one where nothing ever landed.
    expect(await findLandedSolanaBatchPreparation(prunedBefore(e, e.chain.state.slot - 10), e.query)).toEqual({ state: 'UNKNOWN' });
    // The history comes from a node that has not reached the finalized slot: `minContextSlot` makes it refuse instead of answering "nothing".
    let asked: unknown;
    const lagging = node(e.chain.rpc, (m, params) => {
      if (m !== 'getSignaturesForAddress') return undefined;
      asked = params[1];
      return (asked as { minContextSlot?: number }).minContextSlot === e.chain.state.slot ? refused() : [];
    });
    expect(await findLandedSolanaBatchPreparation(lagging, e.query)).toEqual({ state: 'UNKNOWN' });
    expect(asked).toMatchObject({ minContextSlot: e.chain.state.slot });
    // The finalized slot itself is behind the Review, or its block still inside the blockhash's validity (another node's height read said otherwise).
    expect(await findLandedSolanaBatchPreparation(node(e.chain.rpc, m => m === 'getSlot' ? e.query.sinceSlot - 1 : undefined), e.query)).toEqual({ state: 'UNKNOWN' });
    expect(await findLandedSolanaBatchPreparation(node(e.chain.rpc, m => m === 'getSlot' ? e.query.sinceSlot + 2 : m === 'getSignaturesForAddress' ? [] : undefined), e.query))
      .toEqual({ state: 'UNKNOWN' });
    // The same chain, whole: found.
    expect(await findLandedSolanaBatchPreparation(e.chain.rpc, e.query)).toEqual({ state: 'FOUND', signature, failed: false });
  });

  it('without a signature: an entry from before the window shows the history covers it, even where the window\'s first block is not served', async () => {
    const e = await earlier();
    const first = await e.send();
    e.chain.advance(300);
    const again = await simulateSolanaBatchPayment(e.review.workflow, e.owner.owner, e.chain.rpc, NOW);
    const query = { ...e.query, message: again.message, sinceSlot: again.state.slot, lastValidBlockHeight: again.lastValidBlockHeight };
    e.chain.advance(151);
    const noStart = node(e.chain.rpc, (m, params) => m === 'getBlock' && (params[0] as number) <= query.sinceSlot ? refused() : undefined);
    expect(e.chain.state.transactions.get(first)!.slot).toBeLessThan(query.sinceSlot);
    expect(await findLandedSolanaBatchPreparation(noStart, query)).toEqual({ state: 'ABSENT' });
    expect(await findLandedSolanaBatchPreparation(node(noStart, m => m === 'getSignaturesForAddress' ? [] : undefined), query)).toEqual({ state: 'UNKNOWN' });
  });

  it('several transactions of one preparation are decided together: which landed, which never ran, and nothing when the window is not covered', async () => {
    const e = await earlier();
    const transfer = async (amount: string) => {
      const review = await simulateSolanaTransfer({ schemaVersion: '1.0.0', workflowId: 'w', revision: 1, resourceEdges: [],
        nodes: [createSolanaTransferNode('node-002', { chain: CHAIN, amount, recipient: e.wallets[0]!, token: null })] }, e.owner.owner, e.chain.rpc, NOW);
      return { review, signed: e.owner.sign(applyMockedPhantomLighthouseGuards(review.unsignedTransaction, { lamportsAtLeast: 1n })) };
    };
    const txs = [await transfer('1000000'), await transfer('1000001'), await transfer('1000002')];
    const query = { owner: e.owner.owner, sinceSlot: txs[0]!.review.simulationResult.slot, lastValidBlockHeight: Math.max(...txs.map(t => t.review.lastValidBlockHeight)),
      transactions: txs.map(({ review }) => ({ message: review.message, verify: (wire: string) => verifySignedSolanaTransfer(review, wire) })) };
    const landed = await e.chain.rpc('sendTransaction', [txs[1]!.signed, { encoding: 'base64' }]) as string;
    e.chain.advance(151);
    expect(await findLandedSolanaCopies(e.chain.rpc, query)).toEqual({ state: 'DECIDED', copies: [null, { signature: landed, failed: false }, null] });
    // What landed is known, but a node without the window's start proves nothing about the two it does not list.
    const noStart = node(e.chain.rpc, (m, params) => m === 'getBlock' && (params[0] as number) <= query.sinceSlot ? refused() : undefined);
    expect(await findLandedSolanaCopies(noStart, query)).toEqual({ state: 'UNKNOWN', copies: [null, { signature: landed, failed: false }, null] });
    // Only the exact prepared message counts where no wallet adds a guard: the guarded copy above is not it.
    expect(await findLandedSolanaCopies(e.chain.rpc, { ...query, transactions: txs.map(({ review }) => ({ message: review.message })) })).toEqual({ state: 'DECIDED', copies: [null, null, null] });
  });

  it('with a signature: PROVEN only past the last valid height, from a node at the finalized slot that still serves the window', async () => {
    const e = await earlier(), signature = signatureOf(e), query = { signatures: [signature], sinceSlot: e.query.sinceSlot, lastValidBlockHeight: e.query.lastValidBlockHeight };
    e.chain.advance(150);
    expect(await proveSolanaAbsence(e.chain.rpc, query)).toEqual({ state: 'LIVE' });
    e.chain.advance(1);
    const proven = { state: 'PROVEN', absent: [signature], seen: [], slot: e.chain.state.slot, blockHeight: query.lastValidBlockHeight + 1 };
    expect(await proveSolanaAbsence(e.chain.rpc, query)).toEqual(proven);
    // A finalized slot whose block the node cannot return yet: an earlier one proves the same; none proves nothing.
    e.chain.advance(2);
    expect(await proveSolanaAbsence(node(e.chain.rpc, (m, p) => m === 'getBlock' && (p[0] as number) > e.chain.state.slot - 2 ? refused() : undefined), query)).toEqual(proven);
    for (const [name, answers] of Object.entries<(m: string, p: readonly unknown[]) => unknown>({
      'no finalized slot': m => m === 'getSlot' ? refused() : undefined,
      'finalized slot behind the Review': m => m === 'getSlot' ? query.sinceSlot - 1 : undefined,
      'no finalized block': (m, p) => m === 'getBlock' && (p[0] as number) > query.sinceSlot ? refused() : undefined,
      'status unreadable': m => m === 'getSignatureStatuses' ? refused() : undefined,
      'status without its slot': m => m === 'getSignatureStatuses' ? { value: [null] } : undefined,
      'status from a node behind the finalized slot': m => m === 'getSignatureStatuses' ? { context: { slot: e.chain.state.slot - 1 }, value: [null] } : undefined,
      'status malformed': m => m === 'getSignatureStatuses' ? { context: { slot: e.chain.state.slot }, value: [] } : undefined,
      'transaction unreadable': m => m === 'getTransaction' ? refused() : undefined,
      'window start no longer served': (m, p) => m === 'getBlock' && (p[0] as number) <= query.sinceSlot ? refused() : undefined,
    })) expect(await proveSolanaAbsence(node(e.chain.rpc, answers), query), name).toEqual({ state: 'UNPROVEN' });
    expect(await proveSolanaAbsence(e.chain.rpc, { ...query, signatures: [] })).toEqual({ state: 'UNPROVEN' });
    expect(await proveSolanaAbsence(e.chain.rpc, { ...query, sinceSlot: -1 })).toEqual({ state: 'UNPROVEN' });
  });

  it('with a signature: one the chain knows is seen, never absent (landed late, landed before a node pruned it, or known to the ledger before the status index)', async () => {
    const e = await earlier();
    e.chain.advance(150);
    const signature = await e.send();
    e.chain.advance(5);
    const query = { signatures: [signature], sinceSlot: e.query.sinceSlot, lastValidBlockHeight: e.query.lastValidBlockHeight };
    expect(await proveSolanaAbsence(e.chain.rpc, query)).toMatchObject({ state: 'PROVEN', absent: [], seen: [signature] });
    const lateIndex = node(e.chain.rpc, m => m === 'getSignatureStatuses' ? { context: { slot: e.chain.state.slot }, value: [null] } : undefined);
    expect(await proveSolanaAbsence(lateIndex, query)).toMatchObject({ state: 'PROVEN', absent: [], seen: [signature] });
    // Pruned meanwhile: status and transaction both say null, and only the window's start tells it apart from one that never ran.
    expect(await proveSolanaAbsence(prunedBefore(e, e.chain.state.slot - 2), query)).toEqual({ state: 'UNPROVEN' });
  });

  it('a preparation stored without its Review slot: the window\'s start is found from the chain, or nothing is decided', async () => {
    const e = await earlier(), signature = signatureOf(e), bound = e.query.lastValidBlockHeight;
    const query = { signatures: [signature], lastValidBlockHeight: bound };
    e.chain.advance(400);
    // Every third slot was skipped: more slots than blocks.
    const { slot: tip, blockHeight: height } = e.chain.state;
    const skipping = node(e.chain.rpc, (m, params) => {
      if (m !== 'getBlock') return undefined;
      const back = tip - (params[0] as number);
      return back % 3 === 1 ? refused() : { blockHeight: height - back + Math.floor((back + 1) / 3) };
    });
    expect(await proveSolanaAbsence(e.chain.rpc, query)).toMatchObject({ state: 'PROVEN', absent: [signature] });
    expect(await proveSolanaAbsence(skipping, query)).toMatchObject({ state: 'PROVEN', absent: [signature] });
    // The node keeps nothing from two blockhash lifetimes before the expiry.
    const served: number[] = [], pruned = node(e.chain.rpc, (m, params) => {
      if (m !== 'getBlock') return undefined;
      if (height - (tip - (params[0] as number)) < bound - 150) return refused();
      served.push(params[0] as number);
      return undefined;
    });
    expect(await proveSolanaAbsence(pruned, query)).toEqual({ state: 'UNPROVEN' });
    expect(served.length).toBeGreaterThan(0);
    const copies = { owner: e.owner.owner, lastValidBlockHeight: bound, transactions: [{ message: e.review.message }] };
    expect(await findLandedSolanaCopies(e.chain.rpc, copies)).toEqual({ state: 'DECIDED', copies: [null] });
    expect(await findLandedSolanaCopies(pruned, copies)).toEqual({ state: 'UNKNOWN', copies: [null] });
  });
});
