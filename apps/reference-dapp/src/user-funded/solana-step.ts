// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P04): one Solana step FloFi Wallet signs as a group of its own (a transfer or a Jupiter swap): what the owner
 * reads before confirming it, and the proof that the stored transaction is exactly that.
 *
 * FloFi Wallet (Privy) shows one confirmation per transaction and does not decode it, so FloFi's own words are what the person approves. They are
 * taken from the Review the transaction was built from, stored beside it, and re-derived from the STORED message before they are ever shown
 * (`assertSolanaStepArtifact`): the recipient, asset and amount of a transfer; the amount, assets, slippage and receiving account of a swap; the token
 * repayment to Pimlico's Kora fee payer. Anything that does not agree is never signed.
 */
import { assertKoraMessage, associatedTokenAddress, decodeJupiterSwap, decompileMessageV0, fromBase64, JUPITER_SOLANA_MAINNET, parseMessageV0, sha256Hex, SOLANA_MAINNET_TRANSFER,
  toBase64, unsignedTransactionBytes, type JupiterReview, type SolanaInstruction, type SolanaTransferReview } from '@defi-workflow-engine/reference-compiler';
import type { SolanaGroupTx } from './groups.ts';

export type SolanaStepAsset = { readonly symbol: string; readonly mint: string | null; readonly decimals: number };
export type SolanaStepFacts = { readonly format: typeof SOLANA_STEP_FORMAT } & (
  /** `programId`: the token's own program (classic SPL or Token-2022); null for SOL. */
  | { readonly kind: 'TRANSFER'; readonly asset: SolanaStepAsset; readonly programId: string | null; readonly recipient: string; readonly amount: string }
  | { readonly kind: 'SWAP'; readonly input: SolanaStepAsset; readonly output: SolanaStepAsset; readonly amount: string; readonly expectedOut: string; readonly minimumOut: string;
    readonly slippageBps: number });
const SOLANA_STEP_FORMAT = 'flofi.solana-step-group.v1';
const CHANGED = 'SOLANA_STEP_TRANSACTION_CHANGED';
const changed = (): never => { throw new Error(CHANGED); };

export const transferStepFacts = (review: SolanaTransferReview): SolanaStepFacts => ({ format: SOLANA_STEP_FORMAT, kind: 'TRANSFER',
  asset: { symbol: review.asset.symbol, mint: review.asset.mint, decimals: review.asset.decimals }, programId: review.token?.programId ?? null, recipient: review.recipient, amount: review.amount });
export const swapStepFacts = (review: JupiterReview): SolanaStepFacts => ({ format: SOLANA_STEP_FORMAT, kind: 'SWAP', input: review.input, output: review.output, amount: review.amount,
  expectedOut: review.quote.outAmount, minimumOut: review.quote.otherAmountThreshold, slippageBps: review.slippageBps });

/** Whether a prepared group is one FloFi Wallet step: a sign-all group of exactly ONE transaction that carries its step's facts. */
export const isSolanaStepPrepared = (prepared: Readonly<Record<string, unknown>> | null | undefined): boolean => prepared?.kind === 'SOLANA_SIGN_ALL'
  && Array.isArray(prepared.transactions) && prepared.transactions.length === 1 && (prepared.transactions[0] as Partial<SolanaGroupTx> | null)?.step?.format === SOLANA_STEP_FORMAT;

const u64 = (data: Uint8Array, at: number) => new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(at, true).toString();
/** The step's own instructions: the reviewed compute budget is dropped, and Kora's repayment (checked first) is not one of them. */
function stepInstructions(tx: SolanaGroupTx, owner: string): SolanaInstruction[] {
  const message = parseMessageV0(fromBase64(tx.message)), all = decompileMessageV0(message, tx.lookupTables);
  // The owner pays the fee and is the only signer, or exactly the reviewed Kora fee payer does and the owner repays exactly the reviewed amount, last.
  if (tx.gas) assertKoraMessage(message, tx.lookupTables, owner, tx.gas);
  else if (message.header[0] !== 1 || message.staticKeys[0] !== owner) changed();
  const own = tx.gas ? all.slice(0, -1) : all, budget = JUPITER_SOLANA_MAINNET.programs.computeBudget;
  return own.filter(ix => ix.programId !== budget || ix.accounts.length > 0);
}
function assertTransfer(tx: SolanaGroupTx, step: Extract<SolanaStepFacts, { kind: 'TRANSFER' }>, owner: string): void {
  const P = SOLANA_MAINNET_TRANSFER.programs, ixs = stepInstructions(tx, owner), mint = step.asset.mint;
  if (mint === null) {
    const [ix] = ixs;
    if (ixs.length !== 1 || step.programId !== null || ix!.programId !== P.system || ix!.data.length !== 12 || ix!.data[0] !== 2 || ix!.data[1] || ix!.data[2] || ix!.data[3] || ix!.accounts.length !== 2
      || ix!.accounts[0]!.pubkey !== owner || ix!.accounts[1]!.pubkey !== step.recipient || u64(ix!.data, 4) !== step.amount) changed();
    return;
  }
  // The recipient's own token account, checked or created in the same transaction, then the exact transfer into it. Nothing else.
  const [create, move] = ixs;
  if (ixs.length !== 2 || step.programId !== P.token && step.programId !== P.token2022) changed();
  const account = associatedTokenAddress(step.recipient, mint, step.programId!, P.associatedToken);
  if (create!.programId !== P.associatedToken || create!.accounts[1]?.pubkey !== account || create!.accounts[2]?.pubkey !== step.recipient || create!.accounts[3]?.pubkey !== mint
    || move!.programId !== step.programId || move!.data.length !== 10 || move!.data[0] !== 12 || move!.data[9] !== step.asset.decimals || u64(move!.data, 1) !== step.amount
    || move!.accounts.length !== 4 || move!.accounts[1]!.pubkey !== mint || move!.accounts[2]!.pubkey !== account || move!.accounts[3]!.pubkey !== owner) changed();
}
function assertSwap(tx: SolanaGroupTx, step: Extract<SolanaStepFacts, { kind: 'SWAP' }>, owner: string): void {
  const P = JUPITER_SOLANA_MAINNET.programs, swaps = stepInstructions(tx, owner).filter(ix => ix.programId === P.jupiter), ix = swaps[0];
  if (swaps.length !== 1 || !ix || step.input.mint === null || step.output.mint === null) return changed();
  const args = decodeJupiterSwap(ix.data), shared = args.programAuthorityId !== null, key = (i: number) => ix.accounts[i]?.pubkey;
  // Jupiter's fixed leading accounts (`inspectJupiterInstructions` checked the whole shape when it was built): who swaps, what, and where it lands.
  const [ownerAt, inputAt, outputAt, landsAt] = shared ? [1, 6, 7, 5] : [0, 3, 4, 2];
  if (key(ownerAt!) !== owner || key(inputAt!) !== step.input.mint || key(outputAt!) !== step.output.mint
    || key(landsAt!) !== associatedTokenAddress(owner, step.output.mint, P.token, P.associatedToken) || args.inAmount !== step.amount || args.quotedOutAmount !== step.expectedOut
    || args.slippageBps !== step.slippageBps || args.platformFeeBps !== 0 || args.positiveSlippageBps !== 0) changed();
  // The least the program accepts for that slippage, as the quote stated it and the group reconciles it.
  const expected = BigInt(step.expectedOut), minimum = BigInt(step.minimumOut);
  if (tx.minimumOut?.amount !== step.minimumOut || minimum <= 0n || minimum > expected || minimum < expected * BigInt(10_000 - step.slippageBps) / 10_000n) changed();
}
/**
 * The stored transaction is exactly the step its facts state, for this owner: re-derived from the STORED message. Throws SOLANA_STEP_TRANSACTION_CHANGED
 * for anything else; such an artifact is never handed to the wallet and never signed.
 */
export function assertSolanaStepArtifact(tx: SolanaGroupTx, owner: string): SolanaStepFacts {
  const step = tx.step;
  if (!step || step.format !== SOLANA_STEP_FORMAT || tx.owner !== owner || tx.batch || tx.legs || (tx.kind === 'TRANSFER') !== (step.kind === 'TRANSFER')
    || tx.kind !== 'TRANSFER' && tx.kind !== 'JUPITER' || tx.spend.amount !== step.amount) return changed();
  try {
    const message = fromBase64(tx.message);
    if (sha256Hex(message) !== tx.messageHash || toBase64(unsignedTransactionBytes(message)) !== tx.unsignedTransaction) changed();
    if (step.kind === 'TRANSFER') assertTransfer(tx, step, owner); else assertSwap(tx, step, owner);
  } catch { return changed(); }
  return step;
}
