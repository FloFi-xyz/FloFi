// SPDX-License-Identifier: AGPL-3.0-only
import { JUPITER_LEND_PROGRAM, KAMINO_LEND_PROGRAM, SOLANA_LENDING_SYSTEM, solanaLendingMarket, solanaLendingProfile, type SolanaLendingMarket } from '@defi-workflow-engine/action-registry';
import { LIGHTHOUSE_PROGRAM, decompileMessageV0, fromBase64, parseMessageV0, parseTransaction, solanaRpcU64, solanaSwapArtifactHash, solanaSwapHash, verifySignedSolanaLending,
  verifySolanaCluster, type SolanaInstruction, type SolanaLendingPositionView, type SolanaLendingReview, type SolanaLendingTokenDelta, type SolanaRpc,
  type SolanaWalletGuard } from '@defi-workflow-engine/reference-compiler';
import { hashJournalBytes, type EvidenceBundle, type ExecutionJournal } from '@defi-workflow-engine/workflow-contracts';
import { validateArtifact } from '@defi-workflow-engine/workflow-contracts/schemas';
import { walletGuardLimitation } from './jupiter.js';

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: independent public-chain reconciliation of one Solana lending operation (Kamino Lend or Jupiter Lend).
 * Success status alone never reconciles: the finalized transaction must be byte-identical to the owner-signed reviewed transaction (or the
 * reviewed bytes plus the recorded, re-verified wallet guard) on mainnet-beta, load exactly the reviewed lookup-table addresses, invoke the
 * protocol's program, only the reviewed top-level instructions and, independently of the Review, only FloFi's frozen top-level instruction kinds
 * and the product's own inner (CPI) programs, cost at most the reviewed fee, and move the owner's assets exactly as reviewed: every reviewed
 * owner token account by its simulated delta (the operation asset within the owner-authorized bounds), no other owner token account, and the
 * owner's SOL only by the fee, the reviewed account deposits and the reviewed wrap / unwrap. The position read after landing, when a reader is
 * given, is a corroboration: a read below the landed slot (or not chain-recomputed) is re-observable lag, never divergent; a chain read at or
 * after landing of the reviewed position either shows the operation's effect or, when interest accrued or the position changed after landing,
 * cannot isolate it — the operation then reconciles on its verified transaction and balances alone, and says so (`positionEffect`).
 */
export type SolanaLendingObservedToken = { account: string; mint: string; role: SolanaLendingTokenDelta['role']; before: string; after: string };
export type SolanaLendingObservation = { verdict: 'RECONCILED' | 'DIVERGENT' | 'INCONCLUSIVE'; reason: string; found: boolean;
  /**
   * True only when the expected cluster returned an explicit null status with history search at a context slot S ≥ the finalized slot F, no
   * finalized transaction, and a finalized block at or below F is past the reviewed `lastValidBlockHeight` (`absenceProof`): it can never land.
   */
  absenceVerified: boolean;
  /** The finalized block that proves (or not yet) the absence: a finalized slot ≤ F ≤ S and its block height. */
  absenceProof?: SolanaLendingAbsenceProof | null; signature: string | null; confirmation: string | null; slot: number | null; blockTime: number | null; feeLamports: string | null;
  /** The transaction landed and failed (`meta.err`): the attempt is REVERTED; only the fee was charged. */
  transactionFailed: boolean;
  owner: { lamportsBefore: string; lamportsAfter: string } | null;
  /** Finalized balances of every reviewed owner token account (raw units). */
  tokens: SolanaLendingObservedToken[];
  /** What the owner actually spent (supply / repay) or received (borrow / withdraw) of the operation asset, raw. */
  assetMoved: string | null; accountCreationLamports: string | null;
  programs: string[]; innerPrograms: string[]; explorer: string | null;
  /** The reviewed position as re-read from chain at or after the landed slot (only when a reader was given and returned such a read). */
  positionAfter: SolanaLendingPositionView | null;
  /**
   * What that read proves: `VERIFIED` it shows the operation's effect against the reviewed before-state; `NOT_ISOLATED` it cannot (interest
   * accrued since Review, or the position changed after landing), so only the transaction and balances are proven; null when not re-read.
   */
  positionEffect: 'VERIFIED' | 'NOT_ISOLATED' | 'RESIDUAL_DEBT' | null;
  /**
   * Repay only: `FULLY_REPAID` (FULL repay, the re-read shows no debt left in the repaid reserve or vault), `RESIDUAL_DEBT` (FULL repay, debt
   * remains: `residualDebt`), `PARTIAL` (EXACT repay), `NOT_CONFIRMED` (FULL repay without a position read able to show the remaining debt).
   * A FULL repay is never reported as fully repaid without that read.
   */
  repayOutcome?: 'FULLY_REPAID' | 'RESIDUAL_DEBT' | 'PARTIAL' | 'NOT_CONFIRMED' | null;
  /** Repay only: the debt still owed in the repaid reserve or vault after landing (raw units of the repaid asset), when re-read. */
  residualDebt?: string | null;
  /** The wallet guard re-verified against the Review for this exact signed transaction (only when the wallet appended one). */
  walletGuard?: SolanaWalletGuard };
/** The block at the finalized slot (finalized commitment) and whether its height is past the reviewed blockhash validity. */
export type SolanaLendingAbsenceProof = { readonly slot: number; readonly blockHeight: number; readonly expired: boolean };
/**
 * Expiry proven at one finalized slot F: the reconciler requires the absence answer's context slot S ≥ F, so the transaction is absent through F,
 * and the finalized block at F (`getBlock`, no transactions, no rewards) gives F's block height — a chain fact whichever node answers — so the
 * absence and the height are about the same finalized chain (a node's own `getBlockHeight` could be a different, further-ahead node). `expired` iff
 * that height is past `lastValidBlockHeight` (the blockhash can then never land at F or later). null when that block is not available at
 * finalized commitment (an RPC failure or a malformed answer): nothing is proven; observe again later.
 */
export async function solanaLendingAbsenceProof(rpc: SolanaRpc, contextSlot: number, lastValidBlockHeight: number): Promise<SolanaLendingAbsenceProof | null> {
  if (!Number.isSafeInteger(contextSlot) || contextSlot < 0 || !Number.isSafeInteger(lastValidBlockHeight)) return null;
  let block: unknown;
  try { block = await rpc('getBlock', [contextSlot, { commitment: 'finalized', transactionDetails: 'none', rewards: false, maxSupportedTransactionVersion: 0 }]); }
  catch { return null; }
  if (!block || typeof block !== 'object' || Array.isArray(block)) return null;
  const blockHeight = (block as Record<string, unknown>).blockHeight;
  if (!Number.isSafeInteger(blockHeight) || (blockHeight as number) < 0) return null;
  return { slot: contextSlot, blockHeight: blockHeight as number, expired: (blockHeight as number) > lastValidBlockHeight };
}
/**
 * The service's decision from one observation: FOUND when the signature was seen; EXPIRED only with a verified absence proof (never from a separately
 * read block height); otherwise WAIT (not yet past validity, or nothing proven yet).
 */
export function solanaLendingAbsenceDecision(observation: Pick<SolanaLendingObservation, 'found' | 'absenceVerified' | 'absenceProof'>, lastValidBlockHeight: number):
  'FOUND' | 'EXPIRED' | 'WAIT' {
  if (observation.found) return 'FOUND';
  const proof = observation.absenceProof;
  return observation.absenceVerified === true && !!proof && proof.expired === true && Number.isSafeInteger(proof.blockHeight) && proof.blockHeight > lastValidBlockHeight
    ? 'EXPIRED' : 'WAIT';
}
export type SolanaLendingChainAttempt = { signature: string | null; transaction: string | null; walletGuard?: SolanaWalletGuard };
export type SolanaLendingReconcileOptions = {
  /** Read-only position read at `minContextSlot` (the landed slot) or later; protocol-specific (Kamino obligation, Jupiter vault position, Earn shares). */
  readPositionAfter?: (rpc: SolanaRpc, review: SolanaLendingReview, minContextSlot: number) => Promise<SolanaLendingPositionView> };

/** A semantic mismatch: the chain shows something other than what the owner reviewed. Everything else (RPC, lag) stays inconclusive. */
class Divergence extends Error {}
const fail = (code: string): never => { throw new Error(code); };
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/, UNITS = /^(0|[1-9][0-9]{0,77})$/;
const TOKEN_PROGRAMS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
/** The program each product's operation must invoke at top level; the other protocol's programs never appear. */
const PROTOCOL_PROGRAM: Readonly<Record<SolanaLendingMarket['product'], string>> = Object.freeze({ KAMINO_RESERVE: KAMINO_LEND_PROGRAM.klend,
  JUPITER_EARN: JUPITER_LEND_PROGRAM.lending, JUPITER_VAULT: JUPITER_LEND_PROGRAM.vaults });
const FOREIGN: Readonly<Record<SolanaLendingReview['protocol'], readonly string[]>> = Object.freeze({
  'kamino-lend': [JUPITER_LEND_PROGRAM.liquidity, JUPITER_LEND_PROGRAM.lending, JUPITER_LEND_PROGRAM.vaults, JUPITER_LEND_PROGRAM.oracle, JUPITER_LEND_PROGRAM.rewardsRateModel],
  'jupiter-lend': [KAMINO_LEND_PROGRAM.klend, KAMINO_LEND_PROGRAM.farms] });
const S = SOLANA_LENDING_SYSTEM, KI = KAMINO_LEND_PROGRAM.instructions, JI = JUPITER_LEND_PROGRAM.instructions;
/**
 * Independent of the Review's own instruction list: the protocol instructions (Anchor discriminators, hex) each product's transaction may carry
 * besides its single operation instruction, and that operation instruction per operation and mode.
 */
const PROTOCOL_INSTRUCTIONS: Readonly<Record<SolanaLendingMarket['product'], { setup: readonly string[]; action: (op: SolanaLendingReview['operation'], full: boolean) => string | null }>> =
  Object.freeze({
    KAMINO_RESERVE: { setup: [KI.initUserMetadata, KI.initObligation, KI.initObligationFarmsForReserve, KI.refreshReserve, KI.refreshObligation],
      action: op => ({ supply: KI.depositV2, borrow: KI.borrowV2, repay: KI.repayV2, withdraw: KI.withdrawV2 })[op] },
    JUPITER_EARN: { setup: [], action: (op, full) => op === 'supply' ? JI.deposit : op === 'withdraw' ? full ? JI.redeem : JI.withdraw : null },
    JUPITER_VAULT: { setup: [JI.initPosition, JI.initTick, JI.initTickIdLiquidation, JI.initBranch], action: () => JI.operate } });
/**
 * Programs the product's instructions (and FloFi's own ATA / wSOL instructions) may invoke internally: the token programs, System and the ATA
 * program, plus the product's protocol programs (KLend and Farms; Lending and Liquidity; Vaults, Liquidity, Oracle and the Metaplex metadata
 * program that `init_position` uses for the position NFT).
 */
const INNER_PROGRAMS: Readonly<Record<SolanaLendingMarket['product'], readonly string[]>> = Object.freeze({
  KAMINO_RESERVE: [S.token, S.token2022, S.system, S.associatedToken, KAMINO_LEND_PROGRAM.klend, KAMINO_LEND_PROGRAM.farms],
  JUPITER_EARN: [S.token, S.token2022, S.system, S.associatedToken, JUPITER_LEND_PROGRAM.lending, JUPITER_LEND_PROGRAM.liquidity],
  JUPITER_VAULT: [S.token, S.token2022, S.system, S.associatedToken, JUPITER_LEND_PROGRAM.vaults, JUPITER_LEND_PROGRAM.liquidity, JUPITER_LEND_PROGRAM.oracle, S.metadata] });
const hex8 = (data: Uint8Array) => data.length >= 8 ? Buffer.from(data.subarray(0, 8)).toString('hex') : null;
/** FloFi's frozen top-level instruction kinds: compute budget, ATA CreateIdempotent, System Transfer (wrap), SyncNative / CloseAccount, the protocol. */
function topLevelAllowed(ix: SolanaInstruction, product: SolanaLendingMarket['product'], action: string | null): boolean {
  const d = ix.data;
  if (ix.programId === S.computeBudget) return d[0] === 2 && d.length === 5 || d[0] === 3 && d.length === 9;
  if (ix.programId === S.associatedToken) return d.length === 1 && d[0] === 1;
  if (ix.programId === S.system) return d.length === 12 && d[0] === 2 && d[1] === 0 && d[2] === 0 && d[3] === 0;
  if (ix.programId === S.token) return d.length === 1 && (d[0] === 17 || d[0] === 9);
  const disc = hex8(d);
  return ix.programId === PROTOCOL_PROGRAM[product] && disc !== null && (disc === action || PROTOCOL_INSTRUCTIONS[product].setup.includes(disc));
}
const record =(v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : fail('SOLANA_RPC_INVALID');
const lamportList = (v: unknown, n: number): bigint[] => Array.isArray(v) && v.length === n ? v.map(value => solanaRpcU64(value)) : fail('SOLANA_RPC_INVALID');
type TokenBalance = { index: number; mint: string; owner: string; amount: bigint; decimals: number };
function tokenBalances(v: unknown): TokenBalance[] {
  if (!Array.isArray(v)) fail('SOLANA_RPC_INVALID');
  const balances = (v as unknown[]).map(item => {
    const b = record(item), ui = record(b.uiTokenAmount);
    if (!Number.isSafeInteger(b.accountIndex) || typeof b.mint !== 'string' || typeof b.owner !== 'string' || typeof ui.amount !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(ui.amount) ||
        !Number.isSafeInteger(ui.decimals) || b.programId !== undefined && !TOKEN_PROGRAMS.includes(b.programId as string)) fail('SOLANA_TOKEN_BALANCE_INVALID');
    return { index: b.accountIndex as number, mint: b.mint as string, owner: b.owner as string, amount: BigInt(ui.amount as string), decimals: ui.decimals as number };
  });
  if (new Set(balances.map(balance => balance.index)).size !== balances.length) fail('SOLANA_TOKEN_BALANCE_INVALID');
  return balances;
}
const codePrefix = (protocol: unknown) => protocol === 'kamino-lend' ? 'KAMINO_LEND' : protocol === 'jupiter-lend' ? 'JUPITER_LEND' : 'SOLANA_LENDING';
const units = (value: unknown): bigint | null => typeof value === 'string' && UNITS.test(value) ? BigInt(value) : null;
const reviewContext = (review: SolanaLendingReview) => {
  const profile = solanaLendingProfile(review?.protocol, review?.chain), market = profile ? solanaLendingMarket(profile, review.market) : null;
  return profile && market && review.format === 'gryloo.solana-lending-review.v1' && market.id === review.marketId && market.product === review.product &&
    market.protocol === review.protocol ? { profile, market } : null;
};

/** The position's own identity must be the reviewed one; anything else is a divergence, not a lag. */
function assertPositionIdentity(review: SolanaLendingReview, market: SolanaLendingMarket, view: SolanaLendingPositionView, diverge: (suffix: string) => never): void {
  if (!view || typeof view !== 'object' || view.model !== review.before.model || view.model !== review.after.model) return diverge('POSITION_MISMATCH');
  if (view.model === 'KAMINO_OBLIGATION') {
    if (market.product !== 'KAMINO_RESERVE' || view.obligation !== review.position.address || view.lendingMarket !== market.lendingMarket || !view.exists) diverge('POSITION_MISMATCH');
  } else if (view.model === 'JUPITER_VAULT') {
    const reviewed = review.after.model === 'JUPITER_VAULT' ? review.after : null;
    if (market.product !== 'JUPITER_VAULT' || view.vaultId !== market.vaultId || view.position !== review.position.address || !view.exists ||
        view.positionMint !== reviewed?.positionMint || view.collateral?.mint !== market.collateral.mint || view.debt?.mint !== market.debt.mint) diverge('POSITION_MISMATCH');
  } else if (market.product !== 'JUPITER_EARN' || view.fTokenMint !== market.fTokenMint || view.underlying?.mint !== market.asset.mint ||
      view.shareAccount !== null && view.shareAccount !== review.position.address) diverge('POSITION_MISMATCH');
}
/**
 * Whether the re-read position shows the operation's effect against the reviewed before-state: supply adds collateral (Kamino cTokens, vault
 * collateral, Earn shares), withdraw removes it (all of it for FULL), borrow adds debt, repay removes it (all of it for FULL). Kamino deposits and
 * Earn shares are compared in units that do not accrue; debt and vault collateral include accrued interest, so a repay or a vault withdraw
 * smaller than the interest accrued since Review cannot show its effect (nor can any operation the owner's later activity undid).
 */
/** The debt (raw units of the repaid asset) the re-read position still owes in the reviewed reserve or vault; null when it cannot be read exactly. */
function residualDebtOf(review: SolanaLendingReview, view: SolanaLendingPositionView): bigint | null {
  if (view.model === 'KAMINO_OBLIGATION') {
    const rows = view.borrows.filter(b => b.reserve === review.market);
    return rows.length > 1 ? null : rows.length === 0 ? 0n : rows[0]!.mint === review.asset.mint ? units(rows[0]!.amount) : null;
  }
  if (view.model === 'JUPITER_VAULT') return view.debt.mint === review.asset.mint ? units(view.debt.amount) : null;
  return null;
}
function positionShowsEffect(review: SolanaLendingReview, view: SolanaLendingPositionView): boolean {
  const op = review.operation, full = review.mode === 'FULL', before = review.before;
  const compare = (b: bigint | null, a: bigint | null): boolean => {
    if (a === null || b === null) return false;
    if (op === 'supply' || op === 'borrow') return a > b;
    return full ? a === 0n : a < b;
  };
  if (view.model === 'KAMINO_OBLIGATION' && before.model === 'KAMINO_OBLIGATION') {
    const deposit = (v: typeof view) => { const d = v.deposits.filter(x => x.reserve === review.market); return d.length > 1 ? null : units(d[0]?.collateralAmount ?? '0'); };
    const borrow = (v: typeof view) => { const d = v.borrows.filter(x => x.reserve === review.market); return d.length > 1 ? null : units(d[0]?.amount ?? '0'); };
    return op === 'supply' || op === 'withdraw' ? compare(deposit(before), deposit(view)) : compare(borrow(before), borrow(view));
  }
  if (view.model === 'JUPITER_VAULT' && before.model === 'JUPITER_VAULT')
    return op === 'supply' || op === 'withdraw' ? compare(units(before.collateral.amount), units(view.collateral.amount)) : compare(units(before.debt.amount), units(view.debt.amount));
  if (view.model === 'JUPITER_EARN' && before.model === 'JUPITER_EARN' && (op === 'supply' || op === 'withdraw')) return compare(units(before.shares), units(view.shares));
  return false;
}

/**
 * Reconcile the run's single attempt. Codes: `<PREFIX>_*` mismatches and `SOLANA_WRONG_CLUSTER` are DIVERGENT (a failed landed transaction is
 * DIVERGENT with `<PREFIX>_TRANSACTION_FAILED`, `transactionFailed: true`); RPC failures, an unsupported transaction version, a stale status
 * index, a transaction answer without inner instructions (`<PREFIX>_INNER_INSTRUCTIONS_UNAVAILABLE`), an absence whose finalized block could not be
 * read (`<PREFIX>_ABSENCE_PROOF_UNAVAILABLE`) and a position read not yet at the landed slot (`POSITION_NOT_YET_VISIBLE`) are INCONCLUSIVE
 * and re-observable. An absent signature is `absenceVerified` only with `absenceProof.expired` (see `solanaLendingAbsenceProof`). RECONCILED reasons:
 * `<PREFIX>_TRANSACTION_AND_BALANCES_VERIFIED` (no reader), `<PREFIX>_TRANSACTION_AND_POSITION_VERIFIED` and `<PREFIX>_POSITION_EFFECT_NOT_ISOLATED`.
 */
export async function reconcileSolanaLendingAttempt(rpc: SolanaRpc, run: { readonly review: SolanaLendingReview; readonly attempt: SolanaLendingChainAttempt | null },
  options: SolanaLendingReconcileOptions = {}): Promise<SolanaLendingObservation> {
  const review = run?.review, attempt: SolanaLendingChainAttempt = run?.attempt ?? { signature: null, transaction: null };
  const X = codePrefix(review?.protocol), context = review ? reviewContext(review) : null;
  const diverge = (suffix: string): never => { throw new Divergence(`${X}_${suffix}`); };
  const base: SolanaLendingObservation = { verdict: 'INCONCLUSIVE', reason: 'TRANSACTION_NOT_OBSERVED', found: false, absenceVerified: false, signature: attempt.signature,
    confirmation: null, slot: null, blockTime: null, feeLamports: null, transactionFailed: false, owner: null, tokens: [], assetMoved: null, accountCreationLamports: null,
    programs: [], innerPrograms: [], explorer: attempt.signature && context ? context.profile.explorerTx(attempt.signature) : null, positionAfter: null, positionEffect: null,
    ...attempt.walletGuard ? { walletGuard: attempt.walletGuard } : {} };
  if (!context) return { ...base, reason: `${X}_REVIEW_INVALID` };
  if (!attempt.signature || !attempt.transaction) return base;
  const { profile, market } = context, signature = attempt.signature;
  const getTransaction = () => rpc('getTransaction', [signature, { encoding: 'base64', commitment: 'finalized', maxSupportedTransactionVersion: 0 }]);
  try {
    await verifySolanaCluster(rpc, profile.genesisHash);
    // The reviewed message, or the recorded wallet guard re-verified against it, with a valid owner signature over exactly these bytes.
    let verified: ReturnType<typeof verifySignedSolanaLending>;
    try { verified = verifySignedSolanaLending(review, attempt.transaction); } catch { return diverge('TRANSACTION_MISMATCH'); }
    if (verified.signature !== signature) diverge('SIGNATURE_MISMATCH');
    if (JSON.stringify(verified.walletGuard) !== JSON.stringify(attempt.walletGuard)) diverge('TRANSACTION_MISMATCH');
    const signed = fromBase64(attempt.transaction, 2048), parsedSigned = parseTransaction(signed);
    const finalizedSlot = await rpc('getSlot', [{ commitment: 'finalized' }]);
    if (!Number.isSafeInteger(finalizedSlot)) fail('SOLANA_RPC_INVALID');
    const statuses = record(await rpc('getSignatureStatuses', [[signature], { searchTransactionHistory: true }]));
    const statusContext = record(statuses.context);
    if (!Number.isSafeInteger(statusContext.slot) || (statusContext.slot as number) < (finalizedSlot as number) || (statusContext.slot as number) < review.simulationResult.slot)
      fail('SOLANA_RPC_STALE_STATUS');
    const status = Array.isArray(statuses.value) && statuses.value.length === 1 ? statuses.value[0] : fail('SOLANA_RPC_INVALID');
    if (status === null) {
      // A history lookup and a finalized transaction lookup must both establish absence; a lagging status index is not a retry grant. Expiry is
      // proven at the finalized slot F read above (its block's height, a chain fact whichever node answers), never from a separately read block
      // height: the status answer comes from a node at slot S ≥ F (checked above), so the transaction is absent through F, and a height at F past
      // lastValidBlockHeight means it can never land. F is used rather than S because an RPC may answer statuses from a processed, not yet
      // finalized slot, whose block a finalized getBlock cannot return yet.
      const transaction = await getTransaction();
      if (transaction !== null) return { ...base, found: true, reason: 'AWAITING_STATUS_INDEX' };
      // A load-balanced RPC node one or two slots behind cannot return F's block yet: any finalized slot F' ≤ F proves the same (the absence covers
      // every slot up to S ≥ F), so a few earlier slots are tried (also skipping a skipped slot) before nothing is proven this time.
      let proof: SolanaLendingAbsenceProof | null = null;
      for (let back = 0; back < 4 && !proof; back++) proof = await solanaLendingAbsenceProof(rpc, (finalizedSlot as number) - back, review.lastValidBlockHeight);
      if (!proof) return { ...base, absenceProof: null, reason: `${X}_ABSENCE_PROOF_UNAVAILABLE` };
      return { ...base, absenceProof: proof, absenceVerified: proof.expired };
    }
    const s = record(status);
    base.found = true; base.confirmation = typeof s.confirmationStatus === 'string' ? s.confirmationStatus : null;
    if (s.confirmationStatus !== 'finalized') return { ...base, reason: 'AWAITING_FINALITY' };
    const value = await getTransaction();
    if (!value) return { ...base, reason: 'AWAITING_FINALITY' };
    const tx = record(value), meta = record(tx.meta);
    if (!Array.isArray(tx.transaction) || tx.transaction[1] !== 'base64' || !Number.isSafeInteger(tx.slot) || meta.err === undefined) fail('SOLANA_RPC_INVALID');
    // FloFi's own transactions are v0; any other reported version for this signature is an RPC inconsistency, never a verdict.
    if (tx.version !== 0) fail(`${X}_TRANSACTION_VERSION_UNSUPPORTED`);
    base.slot = tx.slot as number; base.blockTime = Number.isSafeInteger(tx.blockTime) ? tx.blockTime as number : null;
    if (s.slot !== tx.slot || JSON.stringify(s.err ?? null) !== JSON.stringify(meta.err)) fail(`${X}_RPC_INCONSISTENT`);
    // Exact owner-signed bytes (verified above against the Review), not merely a similar transaction.
    if (Buffer.from(fromBase64((tx.transaction as unknown[])[0], 2048)).toString('base64') !== Buffer.from(signed).toString('base64')) diverge('TRANSACTION_MISMATCH');
    if (base.slot < review.simulationResult.slot) diverge('SLOT_MISMATCH');
    const message = parseMessageV0(parsedSigned.message), tables = review.lookupTables;
    const resolve = (pick: 'writable' | 'readonly') => message.lookups.flatMap(l => l[pick].map(i => tables[l.table]?.[i] ?? diverge('LOOKUP_MISMATCH')));
    const writable = resolve('writable'), readonly = resolve('readonly'), keys = [...message.staticKeys, ...writable, ...readonly];
    // On-chain lookup resolution must equal the reviewed resolution (the table contents read from chain at Simulate). A transaction with lookups
    // whose provider answer omits the resolution proves nothing (inconclusive); only a lookup-free transaction may come without it.
    const loaded = message.lookups.length || meta.loadedAddresses !== undefined && meta.loadedAddresses !== null ? record(meta.loadedAddresses) : { writable: [], readonly: [] };
    if (!Array.isArray(loaded.writable) || !Array.isArray(loaded.readonly)) fail('SOLANA_RPC_INVALID');
    if (JSON.stringify(loaded.writable) !== JSON.stringify(writable) || JSON.stringify(loaded.readonly) !== JSON.stringify(readonly)) diverge('LOOKUP_MISMATCH');
    if (keys[0] !== review.owner) diverge('OWNER_MISMATCH');
    const all = decompileMessageV0(message, tables), guard = attempt.walletGuard?.instructions.length ?? 0;
    const reviewed = all.slice(0, all.length - guard), appended = all.slice(all.length - guard);
    base.programs = [...new Set(all.map(i => i.programId))];
    // Inner (CPI) programs come only from recorded inner instructions. A provider answer without them (not an array, or a group without its
    // instruction list) proves nothing about CPIs: the inner and foreign-program checks never pass vacuously (inconclusive, observe again).
    const inner = Array.isArray(meta.innerInstructions) && (meta.innerInstructions as unknown[]).every(group => Array.isArray(record(group).instructions))
      ? [...new Set((meta.innerInstructions as unknown[]).flatMap(group => (record(group).instructions as unknown[]).map(i =>
        keys[record(i).programIdIndex as number] ?? fail('SOLANA_RPC_INVALID'))))] : null;
    base.innerPrograms = inner ?? [];
    // The reviewed instruction list in order; a verified guard only appends Lighthouse assertions after it.
    if (JSON.stringify(reviewed.map(i => i.programId)) !== JSON.stringify(review.instructions.map(i => i.programId)) || appended.some(i => i.programId !== LIGHTHOUSE_PROGRAM))
      diverge('INSTRUCTION_MISMATCH');
    // Cross-protocol isolation: the product's own program at top level, and no program of the other protocol anywhere (top level or CPI).
    const product = market.product, protocolProgram = PROTOCOL_PROGRAM[product];
    if (!base.programs.includes(protocolProgram) || base.programs.some(p => FOREIGN[review.protocol].includes(p))) diverge('PROGRAM_MISMATCH');
    // Independent of the Review's own list (which could only repeat a builder's omission): FloFi's frozen top-level programs, the product's inner
    // programs, FloFi's frozen top-level instruction kinds, and exactly one operation instruction of the reviewed operation.
    const top = new Set<string>([S.computeBudget, S.associatedToken, S.system, S.token, protocolProgram]);
    if (base.programs.some(p => !top.has(p) && !(guard && p === LIGHTHOUSE_PROGRAM))) diverge('UNEXPECTED_PROGRAM');
    if (inner === null) fail(`${X}_INNER_INSTRUCTIONS_UNAVAILABLE`);
    if (inner!.some(p => FOREIGN[review.protocol].includes(p))) diverge('PROGRAM_MISMATCH');
    if (inner!.some(p => !INNER_PROGRAMS[product].includes(p))) diverge('UNEXPECTED_PROGRAM');
    const action = PROTOCOL_INSTRUCTIONS[product].action(review.operation, review.mode === 'FULL');
    if (action === null || reviewed.some(ix => !topLevelAllowed(ix, product, action)) || reviewed.filter(ix => ix.programId === protocolProgram && hex8(ix.data) === action).length !== 1)
      diverge('UNEXPECTED_INSTRUCTION');
    const fee = solanaRpcU64(meta.fee);
    base.feeLamports = fee.toString();
    if (meta.err !== null) return { ...base, transactionFailed: true, verdict: 'DIVERGENT', reason: `${X}_TRANSACTION_FAILED` };
    if (fee > BigInt(review.estimatedFeeLamports)) diverge('FEE_MISMATCH');
    const pre = lamportList(meta.preBalances, keys.length), post = lamportList(meta.postBalances, keys.length);
    const preTokens = tokenBalances(meta.preTokenBalances), postTokens = tokenBalances(meta.postTokenBalances);
    const at = (account: string) => keys.indexOf(account);
    const rows = review.simulationResult.tokens;
    if (new Set(rows.map(r => r.account)).size !== rows.length || new Set(review.setup.map(s => s.address)).size !== review.setup.length) fail(`${X}_REVIEW_INVALID`);
    const amountIn = (list: TokenBalance[], index: number, row: SolanaLendingTokenDelta) => {
      const entry = index < 0 ? undefined : list.find(b => b.index === index);
      if (!entry) return 0n;
      if (entry.mint !== row.mint || entry.owner !== review.owner || entry.decimals !== row.decimals) diverge('TOKEN_ACCOUNT_MISMATCH');
      return entry.amount;
    };
    const observed = rows.map(row => {
      const index = at(row.account), before = amountIn(preTokens, index, row), after = amountIn(postTokens, index, row);
      const simulated = (units(row.after) ?? fail(`${X}_REVIEW_INVALID`)) - (units(row.before) ?? fail(`${X}_REVIEW_INVALID`));
      return { row, index, before, after, delta: after - before, simulated };
    });
    base.tokens = observed.map(o => ({ account: o.row.account, mint: o.row.mint, role: o.row.role, before: o.before.toString(), after: o.after.toString() }));
    const native = review.asset.native, op = review.operation, spends = op === 'supply' || op === 'repay';
    const assetRows = observed.filter(o => o.row.role === 'ASSET' && o.row.mint === review.asset.mint), wrapped = observed.filter(o => o.row.role === 'WRAPPED_SOL');
    if (native ? assetRows.length !== 0 || wrapped.length !== 1 : assetRows.length !== 1 || wrapped.length > 1) fail(`${X}_REVIEW_INVALID`);
    for (const o of observed) {
      if (assetRows.includes(o)) continue;
      if (o.row.role === 'SHARES') {
        // Earn shares only get dearer between Review and landing: at most the simulated shares are minted (supply) or burned (exact withdraw);
        // a full exit redeems exactly the reviewed share balance.
        const ok = op === 'supply' ? o.delta > 0n && o.delta <= o.simulated : op === 'withdraw' && review.mode === 'EXACT' ? o.delta < 0n && o.delta >= o.simulated
          : o.delta === o.simulated;
        if (!ok) diverge('SHARES_DELTA_MISMATCH');
      } else if (o.row.role === 'POSITION_NFT') {
        if (o.delta !== o.simulated || o.after !== 1n) diverge('POSITION_NFT_MISMATCH');
      } else if (o.delta !== o.simulated) diverge('TOKEN_DELTA_MISMATCH');
    }
    // No unrelated owner asset movement: every other owner token account in the transaction is unchanged.
    const reviewedIndexes = new Set(observed.map(o => o.index).filter(i => i >= 0));
    for (const entry of [...preTokens, ...postTokens].filter(b => b.owner === review.owner && !reviewedIndexes.has(b.index))) {
      const before = preTokens.find(b => b.index === entry.index)?.amount ?? 0n, after = postTokens.find(b => b.index === entry.index)?.amount ?? 0n;
      if (before !== after) diverge('UNRELATED_ASSET_MOVEMENT');
    }
    // Reviewed account deposits (obligation, user metadata, farm state, ATAs, position, ticks): each created exactly at its reviewed rent, or
    // already present (an associated token account anyone may create first). The temporary wrapped-SOL account is accounted below.
    const wrappedAccounts = new Set(wrapped.map(o => o.row.account));
    let created = 0n;
    for (const setup of review.setup) {
      if (wrappedAccounts.has(setup.address)) continue;
      const i = at(setup.address), rent = units(setup.lamports) ?? fail(`${X}_REVIEW_INVALID`);
      if (i < 0) diverge('ACCOUNT_DEPOSIT_MISMATCH');
      const deposit = post[i]! - pre[i]!;
      if (deposit < 0n || deposit > 0n && post[i] !== rent) diverge('ACCOUNT_DEPOSIT_MISMATCH');
      created += deposit;
    }
    if (created > (units(review.accountCreationLamports) ?? fail(`${X}_REVIEW_INVALID`))) diverge('ACCOUNT_DEPOSIT_MISMATCH');
    // The owner's SOL value (its wallet plus its wrapped-SOL account) moves only by the fee, the deposits above and the operation's native leg.
    const ownerPre = pre[0]!, ownerPost = post[0]!;
    base.owner = { lamportsBefore: ownerPre.toString(), lamportsAfter: ownerPost.toString() };
    const wrappedDelta = wrapped.reduce((sum, o) => o.index < 0 ? sum : sum + post[o.index]! - pre[o.index]!, 0n);
    // The native leg is the operation's own SOL, gross of the network fee and the reviewed account deposits (both added back): the same convention
    // as the Jupiter swap's native `outputReceived` / `inputSpent` (post − pre + fee + created), so a SOL amount delivered here and spent by a later
    // step is measured the same way on both sides (the later step pays its own fee and rent from the wallet, and Simulate checks that it can).
    const nativeLeg = ownerPost - ownerPre + fee + created + wrappedDelta;
    base.accountCreationLamports = created.toString();
    if (!native && nativeLeg !== 0n) diverge('UNRELATED_ASSET_MOVEMENT');
    const signedMove = native ? nativeLeg : assetRows[0]!.delta, moved = spends ? -signedMove : signedMove;
    base.assetMoved = moved.toString();
    const simulated = units(review.simulatedAmount), maximumSpend = units(review.maximumSpend), minimumReceive = units(review.minimumReceive);
    if (simulated === null || maximumSpend === null || minimumReceive === null) return fail(`${X}_REVIEW_INVALID`);
    if (moved <= 0n) diverge('DIRECTION_MISMATCH');
    // Exact operations move exactly the simulated amount; a withdrawal must deliver at least the reviewed minimum; a FULL repay may cost up to the
    // owner's ceiling (interest accrues between Review and landing). Two protocol roundings move by the exchange price at landing, and this
    // tolerance exists only here, in reconciliation: it never widens what the owner authorized (maximumSpend, checked below for every spend).
    // A KLend deposit takes ceil(floor(amount·m/T)·T/m) (the simulated amount or one unit less); a Jupiter Lend vault deposit or EXACT payback
    // was asked for amount − 1 and takes amount − 1 or amount (maximumSpend = amount).
    if (op === 'withdraw') { if (moved < minimumReceive) diverge('MINIMUM_RECEIVE_VIOLATED'); }
    else if (op === 'repay' && review.mode === 'FULL') { if (moved > maximumSpend) diverge('MAXIMUM_SPEND_EXCEEDED'); }
    else if (op === 'supply' && review.product === 'KAMINO_RESERVE') { if (moved + 1n < simulated) diverge('AMOUNT_DELTA_MISMATCH'); }
    else if (spends && review.product === 'JUPITER_VAULT') { if (moved + 1n < maximumSpend) diverge('AMOUNT_DELTA_MISMATCH'); }
    else if (moved !== simulated) diverge('AMOUNT_DELTA_MISMATCH');
    if (spends && moved > maximumSpend) diverge('MAXIMUM_SPEND_EXCEEDED');
    if (!spends && moved < minimumReceive) diverge('MINIMUM_RECEIVE_VIOLATED');
    if (!options.readPositionAfter) return { ...base, verdict: 'RECONCILED', reason: `${X}_TRANSACTION_AND_BALANCES_VERIFIED`,
      ...op === 'repay' ? { repayOutcome: review.mode === 'FULL' ? 'NOT_CONFIRMED' as const : 'PARTIAL' as const, residualDebt: null } : {} };
    let view: SolanaLendingPositionView;
    try { view = await options.readPositionAfter(rpc, review, base.slot); } catch { return { ...base, reason: 'POSITION_NOT_YET_VISIBLE' }; }
    // Delayed visibility only: a failed or malformed read, a read below the landed slot, or a view that is not a chain read. Observe again.
    if (!view || typeof view !== 'object' || !Number.isSafeInteger(view.slot) || view.slot < base.slot || view.source !== 'CHAIN_RECOMPUTED')
      return { ...base, reason: 'POSITION_NOT_YET_VISIBLE' };
    assertPositionIdentity(review, market, view, diverge);
    // A repay is reported against the debt that remains in the repaid reserve or vault. A FULL repay whose re-read still shows debt there
    // (interest accrued past the ceiling, or a later borrow) is reconciled as executed and reported with that residual debt: never as fully repaid.
    if (op === 'repay') {
      const residual = residualDebtOf(review, view);
      if (residual === null) return { ...base, positionAfter: view, positionEffect: 'NOT_ISOLATED', verdict: 'RECONCILED', reason: `${X}_POSITION_EFFECT_NOT_ISOLATED`,
        repayOutcome: review.mode === 'FULL' ? 'NOT_CONFIRMED' : 'PARTIAL', residualDebt: null };
      if (review.mode === 'FULL' && residual > 0n) return { ...base, positionAfter: view, positionEffect: 'RESIDUAL_DEBT', verdict: 'RECONCILED',
        reason: `${X}_REPAID_WITH_RESIDUAL_DEBT`, repayOutcome: 'RESIDUAL_DEBT', residualDebt: residual.toString() };
      // Fully repaid needs a VERIFIED effect: a zero read that cannot isolate this operation is NOT_CONFIRMED, never FULLY_REPAID.
      const shown = positionShowsEffect(review, view);
      return { ...base, positionAfter: view, positionEffect: shown ? 'VERIFIED' : 'NOT_ISOLATED', verdict: 'RECONCILED',
        reason: shown ? `${X}_TRANSACTION_AND_POSITION_VERIFIED` : `${X}_POSITION_EFFECT_NOT_ISOLATED`,
        repayOutcome: review.mode === 'FULL' ? shown ? 'FULLY_REPAID' : 'NOT_CONFIRMED' : 'PARTIAL', residualDebt: residual.toString() };
    }
    // A chain read at or after the landed slot already includes this transaction: it is never lag. Without the operation's effect against the
    // reviewed before-state (interest accrued since Review, or the owner's later activity), it cannot isolate this operation, which then rests on
    // its verified transaction and balances alone; the evidence says so.
    return positionShowsEffect(review, view) ? { ...base, positionAfter: view, positionEffect: 'VERIFIED', verdict: 'RECONCILED', reason: `${X}_TRANSACTION_AND_POSITION_VERIFIED` }
      : { ...base, positionAfter: view, positionEffect: 'NOT_ISOLATED', verdict: 'RECONCILED', reason: `${X}_POSITION_EFFECT_NOT_ISOLATED` };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '';
    if (cause instanceof Divergence || message === 'SOLANA_WRONG_CLUSTER') return { ...base, verdict: 'DIVERGENT', reason: message };
    // Provider failures stay ambiguous (and their free text never enters evidence): closed codes only.
    return { ...base, verdict: 'INCONCLUSIVE', reason: CODE.test(message) ? message : /transaction version/i.test(message) ? `${X}_TRANSACTION_VERSION_UNSUPPORTED` : `${X}_RPC_UNAVAILABLE` };
  }
}

export type SolanaLendingEvidenceClass = 'MOCKED' | 'PUBLIC_READ_ONLY' | 'PUBLIC_EXECUTED';
export type SolanaLendingEvidenceProvenance = 'PUBLIC_MAINNET' | 'MOCKED';
/** Honest classification: only an owner-initiated, independently reconciled public mainnet-beta run is executed evidence; MOCKED never is. */
export function classifySolanaLendingEvidence(input: { provenance: SolanaLendingEvidenceProvenance; ownerInitiated: boolean;
  observation: Pick<SolanaLendingObservation, 'verdict'> | null }): SolanaLendingEvidenceClass {
  if (input.provenance === 'MOCKED') return 'MOCKED';
  if (input.provenance !== 'PUBLIC_MAINNET' || input.ownerInitiated !== true || input.observation?.verdict !== 'RECONCILED') return 'PUBLIC_READ_ONLY';
  return 'PUBLIC_EXECUTED';
}
type Quantity = EvidenceBundle['reconciliation']['positions'][number];
/** The re-read position as Evidence Bundle quantities (collateral / deposits / shares, and debt); empty when it was not re-read. */
function positionQuantities(chain: string, view: SolanaLendingPositionView | null): { positions: Quantity[]; debt: Quantity[] } {
  const token = (mint: string, decimals: number, amount: string): Quantity => ({ asset: { chainId: chain, address: mint, decimals }, amount });
  if (!view) return { positions: [], debt: [] };
  if (view.model === 'KAMINO_OBLIGATION') return { positions: view.deposits.map(d => token(d.mint, d.decimals, d.amount)), debt: view.borrows.map(b => token(b.mint, b.decimals, b.amount)) };
  if (view.model === 'JUPITER_VAULT') return { positions: [token(view.collateral.mint, view.collateral.decimals, view.collateral.amount),
    ...view.positionMint ? [token(view.positionMint, 0, '1')] : []], debt: [token(view.debt.mint, view.debt.decimals, view.debt.amount)] };
  return { positions: [token(view.fTokenMint, view.underlying.decimals, view.shares)], debt: [] };
}
export function buildSolanaLendingEvidence(input: { id: string; review: SolanaLendingReview; journal: ExecutionJournal; provenance: SolanaLendingEvidenceProvenance;
  ownerInitiated: boolean; observation: SolanaLendingObservation; now?: number }): { bundle: EvidenceBundle; bundleHash: string; evidenceClass: SolanaLendingEvidenceClass;
  publicExecution: unknown; artifacts: unknown } {
  const o = input.observation, review = input.review, X = codePrefix(review?.protocol), context = review ? reviewContext(review) : null;
  if (!context) return fail(`${X}_REVIEW_INVALID`);
  const { profile, market } = context;
  if (o?.verdict !== 'RECONCILED' || !o.owner || !o.signature || o.slot === null || o.assetMoved === null || input.ownerInitiated !== true) return fail(`${X}_EVIDENCE_NOT_RECONCILED`);
  if (input.provenance !== 'MOCKED' && input.provenance !== profile.provenance) return fail(`${X}_EVIDENCE_PROVENANCE_MISMATCH`);
  if (!new RegExp(`^${profile.idPrefix}-[a-f0-9]{32}$`).test(input.id)) return fail(`${X}_EVIDENCE_ID_INVALID`);
  const now = input.now ?? Date.now();
  if (!Number.isSafeInteger(now) || now < 0 || now > 8_640_000_000_000_000) return fail(`${X}_CLOCK_INVALID`);
  const positionEffect = o.positionAfter ? o.positionEffect : null;
  if (o.positionAfter ? positionEffect !== 'VERIFIED' && positionEffect !== 'NOT_ISOLATED' && positionEffect !== 'RESIDUAL_DEBT'
    : o.positionEffect !== null && o.positionEffect !== undefined) return fail(`${X}_EVIDENCE_NOT_RECONCILED`);
  // A FULL repay is fully repaid only when the re-read shows no debt left; anything else must say so (and RESIDUAL_DEBT only on a FULL repay).
  const repayOutcome = review.operation === 'repay' ? o.repayOutcome ?? (review.mode === 'FULL' ? 'NOT_CONFIRMED' : 'PARTIAL') : null;
  if (review.operation !== 'repay' && (o.repayOutcome || positionEffect === 'RESIDUAL_DEBT') || repayOutcome === 'FULLY_REPAID' && (positionEffect !== 'VERIFIED' || o.residualDebt !== '0') ||
    repayOutcome === 'RESIDUAL_DEBT' && (review.mode !== 'FULL' || positionEffect !== 'RESIDUAL_DEBT' || !/^[1-9][0-9]*$/.test(o.residualDebt ?? ''))) return fail(`${X}_EVIDENCE_NOT_RECONCILED`);
  const evidenceClass = classifySolanaLendingEvidence(input), chain = review.chain, sol = { chainId: chain, nativeId: 'SOL', decimals: 9 };
  const assetRow = o.tokens.find(t => t.role === 'ASSET' && t.mint === review.asset.mint);
  const publicExecution = { environment: evidenceClass, network: profile.network, cluster: review.cluster, chain, genesisHash: profile.genesisHash, protocol: review.protocol,
    adapterId: review.adapterId, providerLabel: review.providerLabel, product: review.product, programs: o.programs, innerPrograms: o.innerPrograms,
    protocolProgram: PROTOCOL_PROGRAM[market.product], officialSources: profile.officialSources, explorer: o.explorer, owner: review.owner, marketId: review.marketId,
    market: review.market, marketLabel: review.marketLabel, operation: review.operation, mode: review.mode, asset: review.asset, requestedAmount: review.amount,
    simulatedAmount: review.simulatedAmount, maximumSpend: review.maximumSpend, minimumReceive: review.minimumReceive, actualAmount: o.assetMoved,
    position: review.position, positionBefore: review.before, positionSimulated: review.after, positionAfter: o.positionAfter, positionEffect, repayOutcome,
    residualDebt: o.residualDebt ?? null, risk: review.risk, setup: review.setup,
    providerApi: review.provider, signature: o.signature, slot: o.slot, blockTime: o.blockTime, confirmation: o.confirmation, feeLamports: o.feeLamports,
    accountCreationLamports: o.accountCreationLamports, ownerBalances: o.owner, tokens: o.tokens, messageHash: review.messageHash,
    ...o.walletGuard ? { signedMessageHash: o.walletGuard.signedMessageHash, walletGuard: o.walletGuard } : {}, verdict: o.verdict, reason: o.reason,
    provenance: input.provenance, evidenceClass, ownerInitiated: input.ownerInitiated, realFunds: profile.realFunds && input.provenance !== 'MOCKED' };
  const head = hashJournalBytes(new TextEncoder().encode(JSON.stringify(input.journal))).at(-1) ?? fail(`${X}_JOURNAL_EMPTY`);
  const environment = input.provenance === 'MOCKED' ? 'MOCKED' as const : profile.bundleEnvironment;
  const { positions, debt } = positionQuantities(chain, o.positionAfter);
  const limitations = [walletGuardLimitation(o.walletGuard) ?? 'Balances are finalized transaction metadata for the exact owner-signed reviewed bytes.',
    review.asset.native ? 'Native SOL movements exclude the network fee and the reviewed account deposits, which are reported separately.'
      : 'Token amounts are the token program\'s own balances; the owner\'s SOL changed only by the network fee and the reviewed account deposits.',
    o.positionAfter ? `Position state read after landing at slot ${o.positionAfter.slot}; amounts and prices are ${review.providerLabel}'s own on-chain values (protocol oracle prices).`
      : 'Position state was not re-read after landing: this evidence proves the transaction and its balance movements only.',
    ...positionEffect === 'NOT_ISOLATED' ? ['That position read does not isolate this operation\'s effect (interest accrued since Review, or the position changed after landing): ' +
      'this evidence proves the transaction and its balance movements only.'] : [],
    ...repayOutcome === 'RESIDUAL_DEBT' ? [`A debt of ${o.residualDebt} base units of ${review.asset.symbol ?? review.asset.mint} remained in this position after landing ` +
      '(interest accrued after Review beyond the authorized ceiling, or a later borrow): the position was not fully repaid.'] : [],
    ...repayOutcome === 'NOT_CONFIRMED' ? ['No position read verified that no debt remained after this full repay: this evidence does not show the position as fully repaid.'] : [],
    ...market.product === 'JUPITER_EARN' ? ['Jupiter Lend Earn shares are not collateral and carry no debt.'] : [],
    ...review.risk.applies ? [`FloFi liquidation margin (debt at most half the protocol liquidation limit) was checked at Review in ${review.providerLabel}'s own terms; ` +
      'the protocol re-checks its own limits on chain. No health factor is derived.'] : [],
    ...input.provenance === 'MOCKED' ? ['MOCKED in-process chain double: not a public transaction and not real funds.'] : []];
  const candidate: EvidenceBundle = { schemaVersion: '1.0.0', evidenceBundleId: input.id, version: 1, supersedes: null,
    semanticWorkflowHash: review.manifest.semanticWorkflowHash, artifactSetHash: review.manifest.artifactSetHash, simulationHash: review.manifest.simulationHash,
    policyHash: review.manifest.policyHash, manifestHash: solanaSwapArtifactHash('strategy-manifest', review.manifest), executionPlanHash: solanaSwapArtifactHash('execution-plan', review.plan),
    journalHeadHash: head, observedAt: new Date(now).toISOString(), environment, outcome: 'RECONCILED',
    receipts: [{ receiptId: `${profile.idPrefix}-transaction`, contentHash: solanaSwapHash(o) }], differences: [],
    reconciliation: { balances: [review.asset.native ? { asset: sol, amount: o.owner.lamportsAfter }
      : { asset: { chainId: chain, address: review.asset.mint, decimals: review.asset.decimals }, amount: assetRow?.after ?? fail(`${X}_EVIDENCE_NOT_RECONCILED`) }],
    allowances: [], debt, positions, fees: [{ asset: sol, amount: o.feeLamports ?? '0' }], residualAssets: [], ownership: [{ chainId: chain, address: review.owner }], limitations },
    evidence: [{ evidenceId: `${profile.idPrefix}-public-observations`, kind: 'EXTERNAL_REFERENCE', contentHash: solanaSwapHash(publicExecution) }] };
  let bundle: EvidenceBundle;
  try { bundle = validateArtifact('evidence-bundle', candidate); } catch { return fail(`${X}_EVIDENCE_INVALID`); }
  return { bundle, bundleHash: solanaSwapArtifactHash('evidence-bundle', bundle), evidenceClass, publicExecution,
    artifacts: { workflow: review.workflow, artifactSet: review.artifactSet, simulation: review.simulation, policy: review.policy, manifest: review.manifest, plan: review.plan,
      journal: input.journal, review } };
}
