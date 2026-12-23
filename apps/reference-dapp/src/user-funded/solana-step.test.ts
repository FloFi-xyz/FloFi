// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P04): one Solana step FloFi Wallet signs as its own group: what is stored for its confirmation, the proof that the
 * stored bytes are exactly that, and the rule that decides when a declined step may be prepared again (never while the earlier request could still pay).
 * MOCKED transfer cluster, MOCKED Jupiter and the loopback Kora double only: FloFi's logic, never mainnet evidence.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createMockedSolanaJupiter, createMockedSolanaTransferChain, createMockedSolanaWallet, fromBase64, parseMessageV0, serializeMessageV0, sha256Hex, SOLANA_MAINNET_TOKENS,
  toBase64, unsignedTransactionBytes, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { requirementOf } from '../delegation/steps.ts';
import { composeWorkflow } from '../engine/strategy-engine';
import { koraGasFromEnv } from '../gas-abstraction/kora/runtime.ts';
import { startKoraDouble, type KoraDouble } from '../test-utils/kora-double.ts';
import { advanceSolanaSubmission, authorizeGroup, earlierSolanaRequestCode, prepareGroup, reconcileSolanaGroup, settleExpiredSolanaBatch, settlesEarlierSolanaRequest, solanaSubmission,
  type Prepared, type SolanaGroupTx, type UserFundedDeps } from './groups.ts';
import { assertSolanaStepArtifact, isSolanaStepPrepared } from './solana-step.ts';

const SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', T = SOLANA_MAINNET_TOKENS, NOW = new Date('2026-12-20T12:00:00.000Z');
const doubles: KoraDouble[] = [];
afterEach(async () => { while (doubles.length) await doubles.pop()!.close(); });
const RECIPIENT = createMockedSolanaWallet().owner;
const send = (asset: 'SOL' | 'USDC', amount: string, recipient = RECIPIENT) => ({ action: 'transfer', network: 'solana', asset, amount, recipient });
type StepPrepared = Prepared & { transactions: readonly [SolanaGroupTx] };
const txOf = (p: Prepared) => (p as StepPrepared).transactions[0];
async function prepare(deps: UserFundedDeps, owner: string, input: unknown, index = 0, wallet: 'FLOFI_WALLET' | 'INJECTED' = 'FLOFI_WALLET', to = index) {
  const c = composeWorkflow(input);
  if (!c.ok) throw new Error(c.code);
  const r = requirementOf(c);
  if (!r.ok) throw new Error(r.code);
  const p = await prepareGroup(deps, c, r.value, { runId: 'wfr_' + 'k'.repeat(26), groupIndex: index, strategy: 'SOLANA_SIGN_ALL', chain: SOLANA, feePayer: owner, stepFrom: index, stepTo: to, wallet });
  if (!p.ok) throw new Error(p.code);
  return p.value.prepared as Prepared;
}
const depsOf = (solana: SolanaRpc, patch: Partial<UserFundedDeps> = {}): UserFundedDeps => ({ chains: [SOLANA], evm: () => null, bundler: () => null, jupiter: null, solana, now: () => NOW, ...patch });
function transfers(lamports = 10_000_000_000n) {
  const chain = createMockedSolanaTransferChain(), wallet = createMockedSolanaWallet();
  chain.fundWallet(wallet.owner, lamports); chain.createMint(T.USDC.mint, { decimals: 6 }); chain.fundToken(wallet.owner, T.USDC.mint, 100_000_000n);
  return { chain, wallet, deps: depsOf(chain.rpc) };
}
function swaps() {
  const chain = createMockedSolanaJupiter(), wallet = createMockedSolanaWallet();
  chain.fund(wallet.owner, 5_000_000_000n, { USDC: 100_000_000n });
  return { chain, wallet, deps: depsOf(chain.rpc, { jupiter: chain.http as unknown as NonNullable<UserFundedDeps['jupiter']> }) };
}
async function koraTransfers() {
  const chain = createMockedSolanaTransferChain(), wallet = createMockedSolanaWallet();
  chain.createMint(T.USDC.mint, { decimals: 6 }); chain.createMint(T.USDT.mint, { decimals: 6 });
  const double = await startKoraDouble({ rpc: chain.rpc, tokens: [{ mint: T.USDC.mint, decimals: 6 }, { mint: T.USDT.mint, decimals: 6 }] });
  doubles.push(double);
  chain.fundWallet(double.signer, 5_000_000_000n); chain.fundToken(double.payment, T.USDC.mint, 0n); chain.fundToken(double.payment, T.USDT.mint, 0n);
  chain.fundToken(wallet.owner, T.USDC.mint, 50_000_000n);
  const kora = koraGasFromEnv({ FLOFI_KORA_TOKEN_GAS: 'enabled', FLOFI_PIMLICO_KORA_RPC_URL: double.url, FLOFI_KORA_SIGNER: double.signer, FLOFI_KORA_PAYMENT_ADDRESS: double.payment });
  return { chain, wallet, double, deps: depsOf(chain.rpc, { kora }) };
}
/** The same artifact over a message changed byte by byte (what a tampered row with a consistent hash would hold). */
function overMessage(tx: SolanaGroupTx, change: (m: ReturnType<typeof parseMessageV0>) => ReturnType<typeof parseMessageV0>): SolanaGroupTx {
  const message = serializeMessageV0(change(parseMessageV0(fromBase64(tx.message))));
  return { ...tx, message: toBase64(message), messageHash: sha256Hex(message), unsignedTransaction: toBase64(unsignedTransactionBytes(message)) };
}
const lastData = (change: (data: Uint8Array) => void, from = 1) => (m: ReturnType<typeof parseMessageV0>) => ({ ...m, instructions: m.instructions.map((ix, i) => {
  if (i !== m.instructions.length - from) return ix;
  const data = Uint8Array.from(ix.data); change(data);
  return { ...ix, data };
}) });
const CHANGED = 'SOLANA_STEP_TRANSACTION_CHANGED';

describe('P04: a FloFi Wallet step stores what its confirmation states, proven from its own bytes', () => {
  it('a SOL and a USDC transfer: asset, amount and recipient; an external wallet\'s group keeps no such words, only the slot its Review read (MASTER-003 P03)', async () => {
    const s = transfers();
    for (const [asset, amount, units, mint] of [['SOL', '0.5', '500000000', null], ['USDC', '7', '7000000', T.USDC.mint]] as const) {
      const p = await prepare(s.deps, s.wallet.owner, send(asset, amount));
      expect(isSolanaStepPrepared(p)).toBe(true);
      expect(txOf(p)).toMatchObject({ kind: 'TRANSFER', sinceSlot: expect.any(Number), step: { kind: 'TRANSFER', recipient: RECIPIENT, amount: units, asset: { symbol: asset, mint } } });
      expect(assertSolanaStepArtifact(txOf(p), s.wallet.owner)).toEqual(txOf(p).step);
    }
    const two = await prepare(s.deps, s.wallet.owner, { version: 2, steps: [send('SOL', '0.5'), send('USDC', '7')] }, 0, 'INJECTED', 1);
    expect((two.transactions as SolanaGroupTx[]).map(t => [t.step, t.sinceSlot])).toEqual([[undefined, s.chain.state.slot], [undefined, s.chain.state.slot]]);
    // So it is settled from the chain before it is asked for again, like every other Solana preparation.
    expect([isSolanaStepPrepared(two), settlesEarlierSolanaRequest(two)]).toEqual([false, true]);
  });
  it('a Jupiter swap: what is paid, expected and the least received, with its lookup tables', async () => {
    const s = swaps();
    for (const [inputAsset, outputAsset, amount] of [['USDC', 'SOL', '5'], ['SOL', 'USDC', '0.5']] as const) {
      const tx = txOf(await prepare(s.deps, s.wallet.owner, { action: 'swap', network: 'solana', inputAsset, outputAsset, amount }));
      expect(tx).toMatchObject({ kind: 'JUPITER', step: { kind: 'SWAP', input: { symbol: inputAsset }, output: { symbol: outputAsset }, minimumOut: tx.minimumOut!.amount } });
      expect(BigInt(tx.minimumOut!.amount)).toBeGreaterThan(0n);
      expect(assertSolanaStepArtifact(tx, s.wallet.owner)).toEqual(tx.step);
    }
  });
  it('a transfer whose network fee Pimlico\'s Kora fronts: the same facts, behind Kora\'s fee payer and its exact repayment', async () => {
    const s = await koraTransfers(), tx = txOf(await prepare(s.deps, s.wallet.owner, send('USDC', '7')));
    expect(tx).toMatchObject({ gas: { feePayer: s.double.signer }, step: { kind: 'TRANSFER', amount: '7000000', recipient: RECIPIENT } });
    expect(assertSolanaStepArtifact(tx, s.wallet.owner)).toEqual(tx.step);
    // The repayment is part of what is proven: another amount, or no Kora terms, is another transaction.
    expect(() => assertSolanaStepArtifact({ ...tx, gas: { ...tx.gas!, amount: (BigInt(tx.gas!.amount) + 1n).toString() } }, s.wallet.owner)).toThrow(CHANGED);
    const withoutTerms = { ...tx }; delete (withoutTerms as { gas?: unknown }).gas;
    expect(() => assertSolanaStepArtifact(withoutTerms, s.wallet.owner)).toThrow(CHANGED);
  });
  it('words that are not the bytes, bytes that are not the words, another owner or an added instruction: refused', async () => {
    const s = transfers(), other = createMockedSolanaWallet().owner;
    for (const asset of ['SOL', 'USDC'] as const) {
      const tx = txOf(await prepare(s.deps, s.wallet.owner, send(asset, '1'))), step = tx.step as Extract<NonNullable<SolanaGroupTx['step']>, { kind: 'TRANSFER' }>;
      const bare = { ...tx }; delete (bare as { step?: unknown }).step;
      const refused: Record<string, SolanaGroupTx> = {
        recipient: { ...tx, step: { ...step, recipient: other } }, amount: { ...tx, step: { ...step, amount: '1' }, spend: { ...tx.spend, amount: '1' } }, spend: { ...tx, spend: { ...tx.spend, amount: '1' } },
        kind: { ...tx, kind: 'JUPITER' }, facts: bare, hash: { ...tx, messageHash: '0x' + '0'.repeat(64) },
        bytes: overMessage(tx, lastData(data => { data[asset === 'SOL' ? 4 : 1]! ^= 1; })),
        extra: overMessage(tx, m => ({ ...m, instructions: [...m.instructions, m.instructions.at(-1)!] })),
        ...asset === 'USDC' ? { mint: { ...tx, step: { ...step, asset: { ...step.asset, mint: T.USDT.mint } } }, decimals: { ...tx, step: { ...step, asset: { ...step.asset, decimals: 9 } } },
          asSol: { ...tx, step: { ...step, programId: null, asset: { symbol: 'SOL', mint: null, decimals: 9 } } } } : {} };
      for (const [name, forged] of Object.entries(refused)) expect(() => assertSolanaStepArtifact(forged, s.wallet.owner), `${asset} ${name}`).toThrow(CHANGED);
      expect(() => assertSolanaStepArtifact(tx, other)).toThrow(CHANGED);
    }
    const w = swaps(), tx = txOf(await prepare(w.deps, w.wallet.owner, { action: 'swap', network: 'solana', inputAsset: 'USDC', outputAsset: 'SOL', amount: '5' }));
    const step = tx.step as Extract<NonNullable<SolanaGroupTx['step']>, { kind: 'SWAP' }>;
    const swapAt = parseMessageV0(fromBase64(tx.message)).instructions.length - 2;
    for (const [name, forged] of Object.entries({ minimum: { ...tx, step: { ...step, minimumOut: '1' }, minimumOut: { ...tx.minimumOut!, amount: '1' } }, reconciled: { ...tx, minimumOut: { ...tx.minimumOut!, amount: '1' } },
      expected: { ...tx, step: { ...step, expectedOut: (BigInt(step.expectedOut) + 1n).toString() } }, slippage: { ...tx, step: { ...step, slippageBps: step.slippageBps + 1 } },
      output: { ...tx, step: { ...step, output: { ...step.output, mint: T.USDT.mint } } }, tables: { ...tx, lookupTables: {} },
      bytes: overMessage(tx, m => ({ ...m, instructions: m.instructions.map((ix, i) => i === swapAt ? { ...ix, data: Uint8Array.from(ix.data, (b, k) => k === 24 ? b ^ 1 : b) } : ix) })) } as Record<string, SolanaGroupTx>))
      expect(() => assertSolanaStepArtifact(forged, w.wallet.owner), name).toThrow(CHANGED);
  });
});

describe('P04: a step declined in FloFi Wallet is prepared again only once its earlier request can no longer pay', () => {
  it('LIVE while it may still land, ABSENT once it expired unseen: the next request is another message, and only one of them can ever pay', async () => {
    const s = transfers(), first = await prepare(s.deps, s.wallet.owner, send('SOL', '1'));
    expect(await settleExpiredSolanaBatch(s.deps, first)).toEqual({ outcome: 'LIVE' });
    s.chain.advance(150);
    expect(await settleExpiredSolanaBatch(s.deps, first)).toEqual({ outcome: 'LIVE' });
    s.chain.advance(1);
    expect(await settleExpiredSolanaBatch(s.deps, first)).toEqual({ outcome: 'ABSENT' });
    const second = await prepare(s.deps, s.wallet.owner, send('SOL', '1'));
    expect(txOf(second).messageHash).not.toBe(txOf(first).messageHash);
    // The person signs the second; the first one's signature, kept by anyone, is refused by the chain from here on.
    await s.chain.rpc('sendTransaction', [s.wallet.sign(txOf(second).unsignedTransaction), { encoding: 'base64' }]);
    await s.chain.rpc('sendTransaction', [s.wallet.sign(txOf(first).unsignedTransaction), { encoding: 'base64' }]).catch(() => null);
    expect(s.chain.lamports(RECIPIENT)).toBe(1_000_000_000n);
  });
  it('LANDED when that request was signed and sent anyway, also behind Kora\'s fee payer: never asked for again', async () => {
    const s = transfers(), p = await prepare(s.deps, s.wallet.owner, send('USDC', '7'));
    const signature = await s.chain.rpc('sendTransaction', [s.wallet.sign(txOf(p).unsignedTransaction), { encoding: 'base64' }]) as string;
    s.chain.advance(151);
    expect(await settleExpiredSolanaBatch(s.deps, p)).toEqual({ outcome: 'LANDED', signature });
    const k = await koraTransfers(), kp = await prepare(k.deps, k.wallet.owner, send('USDC', '7'));
    const authorized = authorizeGroup(kp, { kind: 'SOLANA_SIGN_ALL', transactions: [k.wallet.sign(txOf(kp).unsignedTransaction)] }, k.wallet.owner, NOW);
    if (!authorized.ok) throw new Error(authorized.code);
    let submission: Readonly<Record<string, unknown>> = solanaSubmission(authorized.value, NOW);
    for (let pass = 0; pass < 8; pass++)
      if ((await advanceSolanaSubmission(k.deps, kp, authorized.value, k.wallet.owner, undefined, submission, async next => { submission = next; return true; })).state === 'DONE') break;
    k.chain.advance(151);
    // The transaction's id is the fee payer's signature, not the owner's: found by its exact message.
    expect(await settleExpiredSolanaBatch(k.deps, kp)).toEqual({ outcome: 'LANDED', signature: (submission.hashes as string[])[0] });
    expect(await reconcileSolanaGroup(k.deps, kp, submission, SOLANA, k.wallet.owner)).toMatchObject({ status: 'RECONCILED', steps: [{ stepIndex: 0 }] });
  });
  it('a chain that cannot be read decides nothing; the codes say what happened, in a step\'s own words', async () => {
    const s = transfers(), p = await prepare(s.deps, s.wallet.owner, send('SOL', '1'));
    expect(await settleExpiredSolanaBatch({ solana: null }, p)).toEqual({ outcome: 'UNKNOWN' });
    expect((['LIVE', 'UNKNOWN', 'LANDED', 'UNPROVABLE'] as const).map(o => earlierSolanaRequestCode(p, o))).toEqual(['SOLANA_STEP_EARLIER_REQUEST_LIVE', 'SOLANA_STEP_EARLIER_REQUEST_UNPROVEN',
      'SOLANA_STEP_EARLIER_REQUEST_LANDED', 'SOLANA_STEP_EARLIER_REQUEST_UNPROVABLE']);
    // A Batch Payment keeps its own four codes.
    const batch = { kind: 'SOLANA_SIGN_ALL', transactions: [{ kind: 'BATCH_PAYMENT' }] };
    expect((['LIVE', 'UNKNOWN', 'LANDED', 'UNPROVABLE'] as const).map(o => earlierSolanaRequestCode(batch, o))).toEqual(['SOLANA_BATCH_PAYMENT_EARLIER_REQUEST_LIVE',
      'BATCH_PAYMENT_EARLIER_REQUEST_UNPROVEN', 'BATCH_PAYMENT_EARLIER_REQUEST_LANDED', 'BATCH_PAYMENT_EARLIER_REQUEST_UNPROVABLE']);
  });
});
