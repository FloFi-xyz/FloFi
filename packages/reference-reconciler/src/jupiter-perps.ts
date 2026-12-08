// SPDX-License-Identifier: AGPL-3.0-only
import { JUPITER_PERPS_MAINNET as P } from '@defi-workflow-engine/action-registry';
import { base58Encode, decodeJupiterPerpsPosition, decodeRpcAccount, fromBase64, inspectJupiterPerpsTransaction, jupiterPerpsIntent, parseMessageV0, parseTransaction,
  solanaRpcU64, solanaSwapArtifactHash, solanaSwapHash, toBase64, verifySignedJupiterPerps, verifySolanaCluster, type JupiterPerpsCloseQuote, type JupiterPerpsIntent,
  type JupiterPerpsOpenQuote, type JupiterPerpsPositionState, type JupiterPerpsPrepared, type JupiterPerpsReview, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { hashJournalBytes, type EvidenceBundle, type ExecutionJournal } from '@defi-workflow-engine/workflow-contracts';
import { validateArtifact } from '@defi-workflow-engine/workflow-contracts/schemas';
import { solanaLendingAbsenceProof, type SolanaLendingAbsenceProof } from './solana-lending.js';

/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: independent public-chain reconciliation of one Jupiter Perps operation. Jupiter's answer to the
 * execute call proves nothing here, and a success status alone never reconciles. The finalized transaction must carry exactly the message the
 * owner signed (the prepared message, inspected again from its bytes against the reviewed intent) under the owner's signature, on mainnet-beta,
 * load exactly the prepared lookup-table addresses, succeed, cost at most the prepared fee, and move the owner's USDC as reviewed: exactly the
 * input collateral out for an open, at least the reviewed minimum in for a close. The position account is then read from the chain at or after
 * the landed slot: an open must show the position, a full close must show it gone. A position that changed again after landing (closed
 * elsewhere, liquidated, reopened) cannot show this operation's effect: the operation then rests on its verified transaction and balances,
 * and the observation says so (`positionEffect`).
 *
 * A transaction that is not on chain is proven absent only at a finalized block past the height after which its blockhash cannot land.
 */
export type JupiterPerpsAbsenceProof = SolanaLendingAbsenceProof;
export type JupiterPerpsObservation = { verdict: 'RECONCILED' | 'DIVERGENT' | 'INCONCLUSIVE'; reason: string; found: boolean;
  /** True only with an explicit null status (history searched) at a context slot at or past the finalized slot, no finalized transaction, and a finalized block past `absentAfterBlockHeight`. */
  absenceVerified: boolean; absenceProof?: JupiterPerpsAbsenceProof | null;
  signature: string | null; confirmation: string | null; slot: number | null; blockTime: number | null; feeLamports: string | null;
  /** The transaction landed and failed (`meta.err`): only the network fee was charged. */
  transactionFailed: boolean;
  owner: { lamportsBefore: string; lamportsAfter: string } | null;
  /** The owner's USDC account before and after (finalized transaction metadata, raw units). */
  usdc: { account: string; before: string; after: string } | null;
  /** USDC the owner actually paid (open) or received (close), raw units. */
  usdcMoved: string | null;
  programs: string[]; innerPrograms: string[]; explorer: string | null;
  /** The position account as read from the chain at `positionSlot` (at or after the landed slot); null when it does not exist there. */
  positionAfter: JupiterPerpsPositionState | null; positionSlot: number | null;
  /** `VERIFIED`: that read shows this operation's effect. `NOT_ISOLATED`: the position changed again after landing. null: not read. */
  positionEffect: 'VERIFIED' | 'NOT_ISOLATED' | null };
export type JupiterPerpsChainAttempt = { readonly signature: string | null; readonly transaction: string | null; readonly prepared: JupiterPerpsPrepared };

class Divergence extends Error {}
const X = P.codePrefix, CODE = /^[A-Z][A-Z0-9_]{2,80}$/, WSOL = 'So11111111111111111111111111111111111111112';
const fail = (code: string): never => { throw new Error(code); };
const diverge = (suffix: string): never => { throw new Divergence(`${X}_${suffix}`); };
const record = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : fail('SOLANA_RPC_INVALID');
const lamportList = (v: unknown, n: number): bigint[] => Array.isArray(v) && v.length === n ? v.map(value => solanaRpcU64(value)) : fail('SOLANA_RPC_INVALID');
type TokenBalance = { index: number; mint: string; owner: string; amount: bigint };
function tokenBalances(v: unknown): TokenBalance[] {
  if (!Array.isArray(v)) fail('SOLANA_RPC_INVALID');
  return (v as unknown[]).map(item => {
    const b = record(item), ui = record(b.uiTokenAmount);
    if (!Number.isSafeInteger(b.accountIndex) || typeof b.mint !== 'string' || typeof b.owner !== 'string' || typeof ui.amount !== 'string' ||
        !/^(0|[1-9][0-9]{0,19})$/.test(ui.amount)) fail('SOLANA_TOKEN_BALANCE_INVALID');
    return { index: b.accountIndex as number, mint: b.mint as string, owner: b.owner as string, amount: BigInt(ui.amount as string) };
  });
}
/** The service's decision from one observation: FOUND when the signature was seen; EXPIRED only with a verified absence proof; otherwise WAIT. */
export function jupiterPerpsAbsenceDecision(observation: Pick<JupiterPerpsObservation, 'found' | 'absenceVerified' | 'absenceProof'>, absentAfterBlockHeight: number):
  'FOUND' | 'EXPIRED' | 'WAIT' {
  if (observation.found) return 'FOUND';
  const proof = observation.absenceProof;
  return observation.absenceVerified === true && !!proof && proof.expired === true && Number.isSafeInteger(proof.blockHeight) && proof.blockHeight > absentAfterBlockHeight
    ? 'EXPIRED' : 'WAIT';
}
/** The position account at finalized commitment, at or after `minContextSlot`. */
async function readPositionAfter(rpc: SolanaRpc, intent: JupiterPerpsIntent, minContextSlot: number): Promise<{ slot: number; state: JupiterPerpsPositionState | null }> {
  const answer = record(await rpc('getMultipleAccounts', [[intent.position], { encoding: 'base64', commitment: 'finalized', minContextSlot }]));
  const slot = record(answer.context).slot, values = answer.value;
  if (!Number.isSafeInteger(slot) || (slot as number) < minContextSlot) fail('SOLANA_RPC_STALE');
  if (!Array.isArray(values) || values.length !== 1) return fail('SOLANA_RPC_INVALID');
  const account: unknown = values[0], state = decodeJupiterPerpsPosition(account === null ? null : decodeRpcAccount(account));
  if (state && (state.owner !== intent.owner || state.pool !== P.pool || state.custody !== intent.custody.custody ||
      state.collateralCustody !== intent.collateralCustody.custody || state.side !== intent.side)) fail(`${X}_POSITION_ACCOUNT_INVALID`);
  return { slot: slot as number, state };
}

export async function reconcileJupiterPerpsAttempt(rpc: SolanaRpc, run: { readonly review: JupiterPerpsReview; readonly attempt: JupiterPerpsChainAttempt | null }):
  Promise<JupiterPerpsObservation> {
  const review = run?.review, attempt = run?.attempt ?? null, signature = attempt?.signature ?? null;
  const base: JupiterPerpsObservation = { verdict: 'INCONCLUSIVE', reason: 'TRANSACTION_NOT_OBSERVED', found: false, absenceVerified: false, signature, confirmation: null,
    slot: null, blockTime: null, feeLamports: null, transactionFailed: false, owner: null, usdc: null, usdcMoved: null, programs: [], innerPrograms: [],
    explorer: signature ? P.explorerTx(signature) : null, positionAfter: null, positionSlot: null, positionEffect: null };
  let intent: JupiterPerpsIntent;
  try {
    if (review?.format !== 'flofi.jupiter-perps-review.v1') throw new Error('format');
    intent = jupiterPerpsIntent(review.workflow, review.owner);
    if (intent.position !== review.position || intent.fields.operation !== review.operation) throw new Error('intent');
  } catch { return { ...base, reason: `${X}_REVIEW_INVALID` }; }
  if (!attempt || !signature || !attempt.transaction) return base;
  const prepared = attempt.prepared, f = intent.fields;
  const getTransaction = () => rpc('getTransaction', [signature, { encoding: 'base64', commitment: 'finalized', maxSupportedTransactionVersion: 0 }]);
  try {
    await verifySolanaCluster(rpc, P.genesisHash);
    // The recorded bytes: the prepared message under a valid owner signature, with the API signature untouched.
    if (prepared?.reviewCommitment !== review.commitment) diverge('TRANSACTION_MISMATCH');
    let message: Uint8Array;
    try {
      const verified = verifySignedJupiterPerps(prepared, review.owner, attempt.transaction);
      if (verified.signature !== signature) diverge('SIGNATURE_MISMATCH');
      message = fromBase64(prepared.message, 2048);
    } catch (cause) { if (cause instanceof Divergence) throw cause; return diverge('TRANSACTION_MISMATCH'); }
    // Independent of what Prepare recorded about it: the signed message itself, decoded again against the reviewed intent and the pinned registry.
    const quote = prepared.quote;
    try {
      const parsedApi = parseTransaction(fromBase64(attempt.transaction, 2048)).signatures[2]!;
      const inspection = inspectJupiterPerpsTransaction(intent, { signatures: [new Uint8Array(64), new Uint8Array(64), parsedApi], message, blockhash: prepared.blockhash },
        prepared.lookupTables, { sizeUsdDelta: f.operation === 'open' ? (quote as JupiterPerpsOpenQuote).sizeUsdDelta : null, referencePriceUsd: prepared.priceLimitUsd,
          now: Date.parse(prepared.preparedAt) });
      if (inspection.priceLimitUsd !== prepared.priceLimitUsd || inspection.feeLamports !== prepared.feeLamports) throw new Error('inspection');
    } catch { diverge('TRANSACTION_MISMATCH'); }
    const finalizedSlot = await rpc('getSlot', [{ commitment: 'finalized' }]);
    if (!Number.isSafeInteger(finalizedSlot)) fail('SOLANA_RPC_INVALID');
    const statuses = record(await rpc('getSignatureStatuses', [[signature], { searchTransactionHistory: true }]));
    const statusSlot = record(statuses.context).slot;
    if (!Number.isSafeInteger(statusSlot) || (statusSlot as number) < (finalizedSlot as number)) fail('SOLANA_RPC_STALE_STATUS');
    const status = Array.isArray(statuses.value) && statuses.value.length === 1 ? statuses.value[0] : fail('SOLANA_RPC_INVALID');
    if (status === null) {
      // A history lookup and a finalized transaction lookup must both establish absence; expiry is proven at a finalized block at or below the
      // finalized slot read above (the status answer covers every slot up to its own context slot), never from a separately read height.
      if (await getTransaction() !== null) return { ...base, found: true, reason: 'AWAITING_STATUS_INDEX' };
      let proof: JupiterPerpsAbsenceProof | null = null;
      for (let back = 0; back < 4 && !proof; back++) proof = await solanaLendingAbsenceProof(rpc, (finalizedSlot as number) - back, prepared.absentAfterBlockHeight);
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
    if (tx.version !== 0) fail(`${X}_TRANSACTION_VERSION_UNSUPPORTED`);
    base.slot = tx.slot as number; base.blockTime = Number.isSafeInteger(tx.blockTime) ? tx.blockTime as number : null;
    if (s.slot !== tx.slot || JSON.stringify(s.err ?? null) !== JSON.stringify(meta.err)) fail(`${X}_RPC_INCONSISTENT`);
    // The landed transaction is the owner-signed one: the same message, the owner's signature, the API signer's signature (the keeper's is Jupiter's).
    const landed = parseTransaction(fromBase64((tx.transaction as unknown[])[0], 2048));
    if (toBase64(landed.message) !== prepared.message || landed.signatures.length !== P.signatures || base58Encode(landed.signatures[0]!) !== signature ||
        base58Encode(landed.signatures[2]!) !== prepared.apiSignature) diverge('TRANSACTION_MISMATCH');
    const parsed = parseMessageV0(message), tables = prepared.lookupTables;
    const resolve = (pick: 'writable' | 'readonly') => parsed.lookups.flatMap(l => l[pick].map(i => tables[l.table]?.[i] ?? diverge('LOOKUP_MISMATCH')));
    const writable = resolve('writable'), readonly = resolve('readonly'), keys = [...parsed.staticKeys, ...writable, ...readonly];
    // A transaction with lookups whose provider answer omits the resolution proves nothing (inconclusive).
    const loaded = parsed.lookups.length || meta.loadedAddresses !== undefined && meta.loadedAddresses !== null ? record(meta.loadedAddresses) : { writable: [], readonly: [] };
    if (!Array.isArray(loaded.writable) || !Array.isArray(loaded.readonly)) fail('SOLANA_RPC_INVALID');
    if (JSON.stringify(loaded.writable) !== JSON.stringify(writable) || JSON.stringify(loaded.readonly) !== JSON.stringify(readonly)) diverge('LOOKUP_MISMATCH');
    if (keys[0] !== review.owner) diverge('OWNER_MISMATCH');
    base.programs = [...new Set(parsed.instructions.map(i => keys[i.programIdIndex] ?? fail('SOLANA_RPC_INVALID')))];
    base.innerPrograms = Array.isArray(meta.innerInstructions) ? [...new Set((meta.innerInstructions as unknown[]).flatMap(group => {
      const list = record(group).instructions;
      return Array.isArray(list) ? list.map(i => keys[record(i).programIdIndex as number] ?? fail('SOLANA_RPC_INVALID')) : [];
    }))] : [];
    const fee = solanaRpcU64(meta.fee);
    base.feeLamports = fee.toString();
    const pre = lamportList(meta.preBalances, keys.length), post = lamportList(meta.postBalances, keys.length);
    base.owner = { lamportsBefore: pre[0]!.toString(), lamportsAfter: post[0]!.toString() };
    if (meta.err !== null) return { ...base, transactionFailed: true, verdict: 'DIVERGENT', reason: `${X}_TRANSACTION_FAILED` };
    if (fee > BigInt(prepared.feeLamports)) diverge('FEE_MISMATCH');
    // The owner's SOL pays only the fee and bounded account rent.
    if (post[0]! + fee + BigInt(P.maximumAccountRentLamports) < pre[0]!) diverge('SOL_SPENT_ABOVE_LIMIT');
    const preTokens = tokenBalances(meta.preTokenBalances), postTokens = tokenBalances(meta.postTokenBalances);
    const usdcIndex = keys.indexOf(intent.ownerUsdcAccount);
    if (usdcIndex < 0) diverge('TOKEN_ACCOUNT_MISMATCH');
    const usdcIn = (list: TokenBalance[]) => {
      const entry = list.find(b => b.index === usdcIndex);
      if (entry && (entry.mint !== P.collateral.mint || entry.owner !== review.owner)) diverge('TOKEN_ACCOUNT_MISMATCH');
      return entry?.amount ?? 0n;
    };
    const usdcBefore = usdcIn(preTokens), usdcAfter = usdcIn(postTokens);
    base.usdc = { account: intent.ownerUsdcAccount, before: usdcBefore.toString(), after: usdcAfter.toString() };
    // No other asset of the owner may fall. The temporary wrapped-SOL account of a SOL long is SOL value, bounded above with the owner's lamports.
    for (const entry of [...preTokens, ...postTokens].filter(b => b.owner === review.owner && b.index !== usdcIndex && b.mint !== WSOL)) {
      const before = preTokens.find(b => b.index === entry.index)?.amount ?? 0n, after = postTokens.find(b => b.index === entry.index)?.amount ?? 0n;
      if (after < before) diverge('UNRELATED_ASSET_MOVEMENT');
    }
    if (f.operation === 'open') {
      const spent = usdcBefore - usdcAfter;
      base.usdcMoved = spent.toString();
      if (spent !== BigInt(f.collateral.amount)) diverge('AMOUNT_DELTA_MISMATCH');
    } else {
      const received = usdcAfter - usdcBefore, minimum = review.close?.minimumReceive;
      base.usdcMoved = received.toString();
      if (typeof minimum !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(minimum) || prepared.minimumReceive !== minimum) return fail(`${X}_REVIEW_INVALID`);
      if (received < BigInt(minimum)) diverge('MINIMUM_RECEIVE_VIOLATED');
    }
    // The protocol's own position state, read from the chain at or after the landed slot.
    let read: Awaited<ReturnType<typeof readPositionAfter>>;
    try { read = await readPositionAfter(rpc, intent, base.slot); }
    catch (cause) { return { ...base, reason: cause instanceof Error && cause.message === `${X}_POSITION_ACCOUNT_INVALID` ? cause.message : 'POSITION_NOT_YET_VISIBLE' }; }
    base.positionAfter = read.state; base.positionSlot = read.slot;
    const state = read.state, size = BigInt(state?.sizeUsd ?? '0');
    if (f.operation === 'open') {
      const expected = BigInt(prepared.simulationResult.positionBefore?.sizeUsd ?? '0') + BigInt((quote as JupiterPerpsOpenQuote).sizeUsdDelta);
      // A smaller or missing position after a successful increase was changed again after landing (closed elsewhere, reduced or liquidated).
      return size >= expected && size > 0n ? { ...base, positionEffect: 'VERIFIED', verdict: 'RECONCILED', reason: `${X}_TRANSACTION_AND_POSITION_VERIFIED` }
        : { ...base, positionEffect: 'NOT_ISOLATED', verdict: 'RECONCILED', reason: `${X}_POSITION_CHANGED_AFTER_EXECUTION` };
    }
    if (size === 0n) return { ...base, positionEffect: 'VERIFIED', verdict: 'RECONCILED', reason: `${X}_TRANSACTION_AND_POSITION_VERIFIED` };
    // A position still open after a successful full close is either a new one opened after it, or a contradiction.
    if (base.blockTime === null) fail('SOLANA_RPC_INVALID');
    if (state!.openTime > base.blockTime!) return { ...base, positionEffect: 'NOT_ISOLATED', verdict: 'RECONCILED', reason: `${X}_POSITION_CHANGED_AFTER_EXECUTION` };
    return diverge('POSITION_STILL_OPEN');
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '';
    if (cause instanceof Divergence || message === 'SOLANA_WRONG_CLUSTER') return { ...base, verdict: 'DIVERGENT', reason: message };
    // Provider failures stay ambiguous (and their free text never enters evidence): closed codes only.
    return { ...base, verdict: 'INCONCLUSIVE', reason: CODE.test(message) ? message : `${X}_RPC_UNAVAILABLE` };
  }
}

export type JupiterPerpsEvidenceClass = 'MOCKED' | 'PUBLIC_READ_ONLY' | 'PUBLIC_EXECUTED';
export type JupiterPerpsEvidenceProvenance = 'PUBLIC_MAINNET' | 'MOCKED';
/** Honest classification: only an owner-initiated, independently reconciled public mainnet-beta run is executed evidence; MOCKED never is. */
export function classifyJupiterPerpsEvidence(input: { provenance: JupiterPerpsEvidenceProvenance; ownerInitiated: boolean;
  observation: Pick<JupiterPerpsObservation, 'verdict'> | null }): JupiterPerpsEvidenceClass {
  if (input.provenance === 'MOCKED') return 'MOCKED';
  if (input.provenance !== 'PUBLIC_MAINNET' || input.ownerInitiated !== true || input.observation?.verdict !== 'RECONCILED') return 'PUBLIC_READ_ONLY';
  return 'PUBLIC_EXECUTED';
}
export function buildJupiterPerpsEvidence(input: { id: string; review: JupiterPerpsReview; prepared: JupiterPerpsPrepared; journal: ExecutionJournal;
  provenance: JupiterPerpsEvidenceProvenance; ownerInitiated: boolean; observation: JupiterPerpsObservation; now?: number }): { bundle: EvidenceBundle; bundleHash: string;
  evidenceClass: JupiterPerpsEvidenceClass; publicExecution: unknown; artifacts: unknown } {
  const o = input.observation, review = input.review, prepared = input.prepared;
  if (review?.format !== 'flofi.jupiter-perps-review.v1' || prepared?.reviewCommitment !== review.commitment) return fail(`${X}_REVIEW_INVALID`);
  if (o?.verdict !== 'RECONCILED' || !o.owner || !o.usdc || !o.signature || o.slot === null || o.usdcMoved === null || o.positionSlot === null ||
      o.positionEffect !== 'VERIFIED' && o.positionEffect !== 'NOT_ISOLATED' || input.ownerInitiated !== true) return fail(`${X}_EVIDENCE_NOT_RECONCILED`);
  if (input.provenance !== 'MOCKED' && input.provenance !== P.provenance) return fail(`${X}_EVIDENCE_PROVENANCE_MISMATCH`);
  if (!new RegExp(`^${P.idPrefix}-[a-f0-9]{32}$`).test(input.id)) return fail(`${X}_EVIDENCE_ID_INVALID`);
  const now = input.now ?? Date.now();
  if (!Number.isSafeInteger(now) || now < 0 || now > 8_640_000_000_000_000) return fail(`${X}_CLOCK_INVALID`);
  const evidenceClass = classifyJupiterPerpsEvidence(input), chain = review.chain, sol = { chainId: chain, nativeId: 'SOL', decimals: 9 };
  const usdc = { chainId: chain, address: P.collateral.mint, decimals: P.collateral.decimals }, open = review.operation === 'open';
  const publicExecution = { environment: evidenceClass, network: P.network, cluster: review.cluster, chain, genesisHash: P.genesisHash, protocol: review.protocol,
    adapterId: review.adapterId, providerLabel: review.providerLabel, protocolProgram: P.programs.perps, programs: o.programs, innerPrograms: o.innerPrograms,
    officialSources: P.officialSources, explorer: o.explorer, owner: review.owner, operation: review.operation, market: review.market, marketLabel: review.marketLabel,
    side: review.side, position: review.position, positionExplorer: P.explorerAccount(review.position), slippageBps: review.slippageBps, reviewed: review.open ?? review.close,
    quoteAtSign: prepared.quote as JupiterPerpsOpenQuote | JupiterPerpsCloseQuote, priceLimitUsd: prepared.priceLimitUsd, minimumReceive: open ? null : prepared.minimumReceive,
    usdcMoved: o.usdcMoved, usdc: o.usdc, positionBefore: prepared.simulationResult.positionBefore, positionAfter: o.positionAfter, positionSlot: o.positionSlot,
    positionEffect: o.positionEffect, signature: o.signature, slot: o.slot, blockTime: o.blockTime, confirmation: o.confirmation, feeLamports: o.feeLamports,
    ownerBalances: o.owner, messageHash: prepared.messageHash, keeper: prepared.keeper, apiSigner: P.apiSigner, verdict: o.verdict, reason: o.reason,
    provenance: input.provenance, evidenceClass, ownerInitiated: input.ownerInitiated, realFunds: P.realFunds && input.provenance !== 'MOCKED' };
  const head = hashJournalBytes(new TextEncoder().encode(JSON.stringify(input.journal))).at(-1) ?? fail(`${X}_JOURNAL_EMPTY`);
  const limitations = ['Balances are finalized transaction metadata for the exact message the owner signed; Jupiter\'s keeper co-signed and broadcast it.',
    `Position state is the protocol's own on-chain account, read at slot ${o.positionSlot} (at or after the transaction's slot); USD values are the protocol's, with 6 decimals.`,
    ...o.positionEffect === 'NOT_ISOLATED' ? ['That read does not show this operation\'s effect because the position changed again after the transaction landed: ' +
      'this evidence proves the transaction and its balance movements only.'] : [],
    open ? 'Entry price, liquidation price and fees in the Review were estimates; the position\'s current values are the protocol\'s and change with the market and with borrow fees.'
      : 'PnL and fees in the Review were estimates; the USDC actually received is the finalized balance change reported here.',
    ...input.provenance === 'MOCKED' ? ['MOCKED in-process chain double: not a public transaction and not real funds.'] : []];
  const candidate: EvidenceBundle = { schemaVersion: '1.0.0', evidenceBundleId: input.id, version: 1, supersedes: null,
    semanticWorkflowHash: review.manifest.semanticWorkflowHash, artifactSetHash: review.manifest.artifactSetHash, simulationHash: review.manifest.simulationHash,
    policyHash: review.manifest.policyHash, manifestHash: solanaSwapArtifactHash('strategy-manifest', review.manifest), executionPlanHash: solanaSwapArtifactHash('execution-plan', review.plan),
    journalHeadHash: head, observedAt: new Date(now).toISOString(), environment: input.provenance === 'MOCKED' ? 'MOCKED' : P.bundleEnvironment, outcome: 'RECONCILED',
    receipts: [{ receiptId: `${P.idPrefix}-transaction`, contentHash: solanaSwapHash(o) }], differences: [],
    reconciliation: { balances: [{ asset: usdc, amount: o.usdc.after }], allowances: [], debt: [], positions: [], fees: [{ asset: sol, amount: o.feeLamports ?? '0' }],
      residualAssets: [], ownership: [{ chainId: chain, address: review.owner }], limitations },
    evidence: [{ evidenceId: `${P.idPrefix}-public-observations`, kind: 'EXTERNAL_REFERENCE', contentHash: solanaSwapHash(publicExecution) }] };
  let bundle: EvidenceBundle;
  try { bundle = validateArtifact('evidence-bundle', candidate); } catch { return fail(`${X}_EVIDENCE_INVALID`); }
  return { bundle, bundleHash: solanaSwapArtifactHash('evidence-bundle', bundle), evidenceClass, publicExecution,
    artifacts: { workflow: review.workflow, artifactSet: review.artifactSet, simulation: review.simulation, policy: review.policy, manifest: review.manifest, plan: review.plan,
      journal: input.journal, review, prepared } };
}
