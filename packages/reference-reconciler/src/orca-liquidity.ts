// SPDX-License-Identifier: AGPL-3.0-only
import { assessMeteoraLiquidityEffects, isMeteoraReview, liquidityEnginePrefix, METEORA_LIQUIDITY_INNER_PROGRAMS, METEORA_LIQUIDITY_TOP_LEVEL_PROGRAMS, parseMeteoraLiquidityEvents, profileOfLiquidityReview,
  solanaInnerInstructions, summarizeMeteoraLiquidityInstructions, type MeteoraLiquidityEffects, type MeteoraLiquidityEvent, type MeteoraLiquidityReview, type SolanaLiquidityReview, solanaRpcU64, LIGHTHOUSE_PROGRAM, ORCA_LIQUIDITY_INNER_PROGRAMS, ORCA_LIQUIDITY_TOP_LEVEL_PROGRAMS, ORCA_WHIRLPOOLS_DEVNET_LIQUIDITY as program, assertRecordedSolanaWalletGuard,
  assessOrcaLiquidityEffects, base58Encode, orcaLiquidityFeeAuthorization, decompileMessageV0, fromBase64, parseMessageV0, parseTransaction, solanaSwapArtifactHash, solanaSwapHash,
  summarizeOrcaLiquidityInstructions, verifyEd25519, verifySolanaCluster, type OrcaLiquidityBalances, type OrcaLiquidityEvent, type OrcaLiquidityProfile, type OrcaLiquidityReview, type OrcaLiquiditySimulation,
  type SolanaRpc, type SolanaWalletGuard } from '@defi-workflow-engine/reference-compiler';
import { walletGuardLimitation } from './jupiter.js';
import type { MeteoraLiquidityProfile } from '@defi-workflow-engine/action-registry';
import { hashJournalBytes, type EvidenceBundle, type ExecutionJournal } from '@defi-workflow-engine/workflow-contracts';

export type OrcaLiquidityEffects = Omit<OrcaLiquiditySimulation, 'slot' | 'unitsConsumed' | 'logs' | 'pre' | 'post'>;
/** `E` and `V`: the effects and events of the engine that ran it; Orca's unless stated. */
export type OrcaLiquidityObservation<E = OrcaLiquidityEffects, V = OrcaLiquidityEvent> = { verdict: 'RECONCILED' | 'DIVERGENT' | 'INCONCLUSIVE'; reason: string; found: boolean; signature: string | null;
  confirmation: string | null; slot: number | null; blockTime: number | null; feeLamports: string | null; transactionFailed: boolean;
  owner: { lamportsBefore: string; lamportsAfter: string; tokenBBefore: string | null; tokenBAfter: string | null } | null;
  vaults: { aBefore: string; aAfter: string; bBefore: string; bAfter: string } | null;
  positionAuthority: { tokenAccount: string; owner: string; amount: string } | null;
  effects: E | null; events: V[]; instructions: string[]; programs: string[]; innerPrograms: string[]; signers: string[];
  explorer: string | null;
  /** The wallet guard re-verified against the Review for this exact signed transaction (only when the wallet appended one). */
  walletGuard?: SolanaWalletGuard };
/** An observation of a run of either Solana liquidity engine. */
export type SolanaLiquidityObservation = OrcaLiquidityObservation<OrcaLiquidityEffects | MeteoraLiquidityEffects, OrcaLiquidityEvent | MeteoraLiquidityEvent>;
const fail = (code: string): never => { throw new Error(code); };
const record = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : fail('SOLANA_RPC_INVALID');
const lamportList = (v: unknown, n: number): bigint[] => Array.isArray(v) && v.length === n
  ? v.map(value => solanaRpcU64(value)) : fail('SOLANA_RPC_INVALID');
type TokenBalance = { index: number; mint: string; owner: string; amount: bigint; programId: string };
function tokenBalances(v: unknown): TokenBalance[] {
  if (!Array.isArray(v)) fail('SOLANA_RPC_INVALID');
  return (v as unknown[]).map(item => {
    const b = record(item), ui = record(b.uiTokenAmount);
    const programId = b.programId === undefined ? program.programs.token : b.programId;
    if (!Number.isSafeInteger(b.accountIndex) || typeof b.mint !== 'string' || typeof b.owner !== 'string' || typeof ui.amount !== 'string' ||
        !/^(0|[1-9][0-9]{0,19})$/.test(ui.amount) || programId !== program.programs.token && programId !== program.programs.token2022) fail('SOLANA_TOKEN_BALANCE_INVALID');
    return { index: b.accountIndex as number, mint: b.mint as string, owner: b.owner as string, amount: BigInt(ui.amount as string), programId: programId as string };
  });
}
/** The runtime of a Review (cluster and protocol); a Review of neither engine is refused. */
const profileOf = (review: SolanaLiquidityReview) => profileOfLiquidityReview(review) ?? fail('SOLANA_CLUSTER_UNSUPPORTED');
/** The reviewed cluster's explorer link (Devnet links carry `?cluster=devnet`). */
export const orcaLiquidityExplorer = (signature: string, chain: string = program.chain) =>
  (profileOfLiquidityReview({ format: 'gryloo.orca-liquidity-review.v1', chain }) ?? fail('SOLANA_CLUSTER_UNSUPPORTED')).explorerTx(signature);

/**
 * Independent finalized reconciliation of one liquidity operation. RPC success alone never reconciles: the transaction must
 * be byte-identical to the reviewed message with valid signatures from exactly the reviewed signers, invoke only allowlisted
 * programs, emit exactly the planned Orca events, and every owner, vault and position balance must be explained.
 */
type Attempted = { signature: string | null; transaction: string | null; walletGuard?: SolanaWalletGuard };
export function reconcileOrcaLiquidityAttempt(review: OrcaLiquidityReview, attempt: Attempted, rpc: SolanaRpc): Promise<OrcaLiquidityObservation>;
export function reconcileOrcaLiquidityAttempt(review: SolanaLiquidityReview, attempt: Attempted, rpc: SolanaRpc): Promise<SolanaLiquidityObservation>;
export async function reconcileOrcaLiquidityAttempt(review: SolanaLiquidityReview, attempt: Attempted, rpc: SolanaRpc): Promise<SolanaLiquidityObservation> {
  const base: SolanaLiquidityObservation = { verdict: 'INCONCLUSIVE', reason: 'TRANSACTION_NOT_OBSERVED', found: false, signature: attempt.signature, confirmation: null,
    slot: null, blockTime: null, feeLamports: null, transactionFailed: false, owner: null, vaults: null, positionAuthority: null, effects: null, events: [],
    instructions: [], programs: [], innerPrograms: [], signers: review.signers, explorer: attempt.signature ? profileOf(review).explorerTx(attempt.signature) : null,
    ...attempt.walletGuard ? { walletGuard: attempt.walletGuard } : {} };
  if (!attempt.signature || !attempt.transaction) return base;
  try {
    // The Review's own cluster: a Devnet Review is never reconciled against mainnet-beta, nor the reverse.
    const profile = profileOf(review), meteora = isMeteoraReview(review);
    await verifySolanaCluster(rpc, profile.genesisHash);
    const signed = fromBase64(attempt.transaction, 2048), parsedSigned = parseTransaction(signed);
    if (base58Encode(parsedSigned.signatures[0]!) !== attempt.signature) fail('ORCA_LIQUIDITY_SIGNATURE_MISMATCH');
    const statuses = record(await rpc('getSignatureStatuses', [[attempt.signature], { searchTransactionHistory: true }]));
    const status = Array.isArray(statuses.value) ? statuses.value[0] : fail('SOLANA_RPC_INVALID');
    if (!status) return base;
    const s = record(status);
    base.found = true; base.confirmation = typeof s.confirmationStatus === 'string' ? s.confirmationStatus : null;
    if (s.confirmationStatus !== 'finalized') return { ...base, reason: 'AWAITING_FINALITY' };
    const value = await rpc('getTransaction', [attempt.signature, { encoding: 'base64', commitment: 'finalized', maxSupportedTransactionVersion: 0 }]);
    if (!value) return { ...base, reason: 'AWAITING_FINALITY' };
    const tx = record(value), meta = record(tx.meta);
    if (!Array.isArray(tx.transaction) || tx.transaction[1] !== 'base64' || tx.version !== 0 || !Number.isSafeInteger(tx.slot)) fail('SOLANA_RPC_INVALID');
    base.slot = tx.slot as number; base.blockTime = Number.isSafeInteger(tx.blockTime) ? tx.blockTime as number : null;
    // Exact reviewed, fully signed bytes; every reviewed signer's Ed25519 signature re-verified independently.
    const onChain = fromBase64((tx.transaction as unknown[])[0], 2048), parsed = parseTransaction(onChain);
    // The reviewed message, or the recorded wallet guard re-verified against it (HOTFIX-PHANTOM-LIGHTHOUSE-001).
    if (Buffer.from(onChain).toString('base64') !== Buffer.from(signed).toString('base64')) fail('ORCA_LIQUIDITY_TRANSACTION_MISMATCH');
    try { assertRecordedSolanaWalletGuard(fromBase64(review.message), parsed.message, attempt.walletGuard, {}, orcaLiquidityFeeAuthorization(review)); } catch { fail('ORCA_LIQUIDITY_TRANSACTION_MISMATCH'); }
    if (parsed.signatures.length !== review.signers.length || review.signers.some((signer, i) => !verifyEd25519(parsed.signatures[i]!, parsed.message, signer)))
      fail('ORCA_LIQUIDITY_SIGNATURE_MISMATCH');
    if (base.slot < review.simulationResult.slot) fail('ORCA_LIQUIDITY_SLOT_MISMATCH');
    const message = parseMessageV0(parsed.message), keys = message.staticKeys;
    const loaded = record(meta.loadedAddresses);
    if (message.lookups.length || (Array.isArray(loaded.writable) && loaded.writable.length) || (Array.isArray(loaded.readonly) && loaded.readonly.length))
      fail('ORCA_LIQUIDITY_LOOKUP_MISMATCH');
    if (keys[0] !== review.owner) fail('ORCA_LIQUIDITY_OWNER_MISMATCH');
    // The reviewed instructions are an exact prefix; a verified guard only appends Lighthouse assertions after them.
    const all = decompileMessageV0(message, {}), instructions = all.slice(0, all.length - (attempt.walletGuard?.instructions.length ?? 0));
    base.instructions = (meteora ? summarizeMeteoraLiquidityInstructions : summarizeOrcaLiquidityInstructions)(instructions).map(i => i.name);
    if (JSON.stringify(base.instructions) !== JSON.stringify(review.instructionSummary.map(i => i.name))) fail('ORCA_LIQUIDITY_INSTRUCTION_MISMATCH');
    base.programs = [...new Set(all.map(i => i.programId))];
    base.innerPrograms = Array.isArray(meta.innerInstructions) ? [...new Set((meta.innerInstructions as unknown[]).flatMap(group =>
      Array.isArray(record(group).instructions) ? (record(group).instructions as unknown[]).map(i => keys[record(i).programIdIndex as number] ?? fail('SOLANA_RPC_INVALID')) : []))] : [];
    const [topLevel, inside] = meteora ? [METEORA_LIQUIDITY_TOP_LEVEL_PROGRAMS, METEORA_LIQUIDITY_INNER_PROGRAMS] : [ORCA_LIQUIDITY_TOP_LEVEL_PROGRAMS, ORCA_LIQUIDITY_INNER_PROGRAMS];
    if (!base.programs.includes(review.program) || base.programs.some(p => !topLevel.includes(p) && !(attempt.walletGuard && p === LIGHTHOUSE_PROGRAM)) ||
        base.innerPrograms.some(p => !inside.includes(p))) fail('ORCA_LIQUIDITY_UNEXPECTED_PROGRAM');
    const fee = solanaRpcU64(meta.fee);
    base.feeLamports = fee.toString();
    if (meta.err !== null) return { ...base, transactionFailed: true, verdict: 'DIVERGENT', reason: 'ORCA_LIQUIDITY_TRANSACTION_FAILED' };
    // The reviewed fee, or the one the wallet set and the recorded guard proved to be inside the authorized ceiling.
    if (fee > BigInt(attempt.walletGuard?.fee?.lamports ?? review.estimatedFeeLamports)) fail('ORCA_LIQUIDITY_FEE_MISMATCH');
    const pre = lamportList(meta.preBalances, keys.length), post = lamportList(meta.postBalances, keys.length);
    const preTokens = tokenBalances(meta.preTokenBalances), postTokens = tokenBalances(meta.postTokenBalances);
    const at = (account: string) => keys.indexOf(account);
    const tokenAt = (list: TokenBalance[], account: string, owner: string, mint: string): string | null => {
      const entry = list.find(b => b.index === at(account));
      if (!entry) return null;
      if (entry.mint !== mint || entry.owner !== owner) fail('ORCA_LIQUIDITY_TOKEN_ACCOUNT_MISMATCH');
      return entry.amount.toString();
    };
    const lamportsAt = (list: bigint[], account: string) => at(account) < 0 ? 0n : list[at(account)]!;
    if (meteora) return { ...base, ...settleMeteora(review, { keys, pre, post, preTokens, postTokens, tokenAt, lamportsAt, fee, inner: meta.innerInstructions, slot: base.slot }),
      verdict: 'RECONCILED', reason: 'METEORA_LIQUIDITY_TRANSACTION_AND_BALANCES_VERIFIED' };
    const a = review.accounts;
    const balances = (lamports: bigint[], tokens: TokenBalance[]): OrcaLiquidityBalances => ({ slot: base.slot!, ownerLamports: lamports[0]!.toString(),
      tokenA: tokenAt(tokens, a.ownerTokenA, review.owner, review.token0.mint), tokenB: tokenAt(tokens, a.ownerTokenB, review.owner, review.token1.mint), position: null,
      positionLamports: lamportsAt(lamports, a.position).toString(), positionMintLamports: lamportsAt(lamports, a.positionMint).toString(),
      positionTokenLamports: lamportsAt(lamports, a.positionTokenAccount).toString(), tokenBLamports: lamportsAt(lamports, a.ownerTokenB).toString(),
      vaultA: tokenAt(tokens, a.vaultA, profile.pool.address, review.token0.mint) ?? fail('ORCA_LIQUIDITY_VAULT_MISSING'),
      vaultB: tokenAt(tokens, a.vaultB, profile.pool.address, review.token1.mint) ?? fail('ORCA_LIQUIDITY_VAULT_MISSING') });
    const before = balances(pre, preTokens), after = balances(post, postTokens);
    // No unexpected recipient or asset movement: every other token account and every other lamport balance is unchanged.
    const explained = new Set([a.ownerTokenA, a.ownerTokenB, a.positionTokenAccount, a.vaultA, a.vaultB]);
    for (const index of new Set([...preTokens, ...postTokens].map(b => b.index))) {
      if (explained.has(keys[index]!)) continue;
      if ((preTokens.find(b => b.index === index)?.amount ?? 0n) !== (postTokens.find(b => b.index === index)?.amount ?? 0n)) fail('ORCA_LIQUIDITY_UNEXPECTED_TOKEN_MOVEMENT');
    }
    const lamportExplained = new Set([review.owner, a.ownerTokenA, a.ownerTokenB, a.position, a.positionMint, a.positionTokenAccount, a.vaultA]);
    keys.forEach((key, i) => { if (!lamportExplained.has(key) && pre[i] !== post[i]) fail('ORCA_LIQUIDITY_UNEXPECTED_LAMPORT_MOVEMENT'); });
    // Position authority at transaction time: the owner still holds exactly one position token after OPEN, DECREASE_PARTIAL and COLLECT (the position
    // stays open; BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001), or held it until the burn (EXIT).
    const positionToken = (list: TokenBalance[]) => list.find(b => b.index === at(a.positionTokenAccount)) ?? null;
    const closes = review.operation === 'EXIT';
    const authority = closes ? positionToken(preTokens) : positionToken(postTokens);
    if (!authority || authority.programId !== program.programs.token2022 || authority.owner !== review.owner || authority.mint !== a.positionMint || authority.amount !== 1n)
      return fail('ORCA_POSITION_AUTHORITY_MISMATCH');
    if (closes && positionToken(postTokens)) fail('ORCA_POSITION_NOT_CLOSED');
    base.positionAuthority = { tokenAccount: a.positionTokenAccount, owner: authority.owner, amount: authority.amount.toString() };
    base.owner = { lamportsBefore: before.ownerLamports, lamportsAfter: after.ownerLamports, tokenBBefore: before.tokenB, tokenBAfter: after.tokenB };
    base.vaults = { aBefore: before.vaultA, aAfter: after.vaultA, bBefore: before.vaultB, bAfter: after.vaultB };
    const logs = Array.isArray(meta.logMessages) ? (meta.logMessages as unknown[]).filter((l): l is string => typeof l === 'string') : fail('SOLANA_RPC_INVALID');
    const effects = assessOrcaLiquidityEffects({ operation: review.operation, plan: review.operationPlan, accounts: a, pre: before, post: after, logs,
      feeLamports: fee, owner: review.owner, positionState: false, profile: profile as OrcaLiquidityProfile });
    base.effects = effects; base.events = effects.events;
    return { ...base, verdict: 'RECONCILED', reason: 'ORCA_LIQUIDITY_TRANSACTION_AND_BALANCES_VERIFIED' };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : 'ORCA_LIQUIDITY_OBSERVATION_FAILED';
    // Provider failures stay ambiguous; any semantic mismatch fails closed.
    return { ...base, verdict: /MISMATCH|WRONG_CLUSTER|VIOLATED|UNEXPECTED|NOT_CLOSED|EXCEEDED|MISSING|METEORA_EVENT_INVALID|TOO_SMALL_FOR_RANGE/.test(message) ? 'DIVERGENT' : 'INCONCLUSIVE', reason: message };
  }
}

type Settled = { keys: string[]; pre: bigint[]; post: bigint[]; preTokens: TokenBalance[]; postTokens: TokenBalance[]; fee: bigint; inner: unknown; slot: number;
  tokenAt(list: TokenBalance[], account: string, owner: string, mint: string): string | null; lamportsAt(list: bigint[], account: string): bigint };
/** The balance half of a Meteora DLMM reconciliation: every owner, reserve and position balance explained by the program's own events, nothing else moved. */
function settleMeteora(review: MeteoraLiquidityReview, t: Settled): Pick<SolanaLiquidityObservation, 'positionAuthority' | 'owner' | 'vaults' | 'effects' | 'events'> {
  const a = review.accounts, profile = profileOf(review) as MeteoraLiquidityProfile, { keys, pre, post } = t;
  const balances = (lamports: bigint[], tokens: TokenBalance[]) => ({ slot: t.slot, ownerLamports: lamports[0]!.toString(), tokenA: t.tokenAt(tokens, a.ownerTokenA, review.owner, review.token0.mint),
    tokenB: t.tokenAt(tokens, a.ownerTokenB, review.owner, review.token1.mint), tokenBLamports: t.lamportsAt(lamports, a.ownerTokenB).toString(), positionLamports: t.lamportsAt(lamports, a.position).toString(),
    vaultA: t.tokenAt(tokens, a.vaultA, profile.pool.address, review.token0.mint) ?? fail('ORCA_LIQUIDITY_VAULT_MISSING'), vaultB: t.tokenAt(tokens, a.vaultB, profile.pool.address, review.token1.mint) ?? fail('ORCA_LIQUIDITY_VAULT_MISSING'), position: null });
  const before = balances(pre, t.preTokens), after = balances(post, t.postTokens), explained = new Set([a.ownerTokenA, a.ownerTokenB, a.vaultA, a.vaultB]);
  for (const index of new Set([...t.preTokens, ...t.postTokens].map(b => b.index)))
    if (!explained.has(keys[index]!) && (t.preTokens.find(b => b.index === index)?.amount ?? 0n) !== (t.postTokens.find(b => b.index === index)?.amount ?? 0n)) fail('ORCA_LIQUIDITY_UNEXPECTED_TOKEN_MOVEMENT');
  const lamports = new Set([review.owner, a.ownerTokenA, a.ownerTokenB, a.position, a.vaultA]);
  keys.forEach((key, i) => { if (!lamports.has(key) && pre[i] !== post[i]) fail('ORCA_LIQUIDITY_UNEXPECTED_LAMPORT_MOVEMENT'); });
  const events = parseMeteoraLiquidityEvents(solanaInnerInstructions(t.inner, keys));
  const effects = assessMeteoraLiquidityEffects({ operation: review.operation, plan: review.operationPlan, accounts: a, pre: before, post: after, events, feeLamports: t.fee, owner: review.owner, profile, positionState: false });
  // There is no position token: the program acts only for the owner stored in the position, who signed, and every event names that owner (checked above).
  return { positionAuthority: { tokenAccount: a.position, owner: review.owner, amount: '1' }, owner: { lamportsBefore: before.ownerLamports, lamportsAfter: after.ownerLamports, tokenBBefore: before.tokenB, tokenBAfter: after.tokenB },
    vaults: { aBefore: before.vaultA, aAfter: after.vaultA, bBefore: before.vaultB, bAfter: after.vaultB }, effects, events };
}

export type OrcaLiquidityEvidenceClass = 'MOCKED' | 'PUBLIC_READ_ONLY' | 'DEVNET_EXECUTED' | 'PUBLIC_EXECUTED';
export type OrcaLiquidityEvidenceProvenance = 'PUBLIC_DEVNET' | 'PUBLIC_MAINNET' | 'MOCKED';
/**
 * Only an owner-initiated, independently reconciled public run is executed evidence: DEVNET_EXECUTED on Solana Devnet (valueless test tokens),
 * PUBLIC_EXECUTED on Solana mainnet-beta (BUILD-SOLANA-MAINNET-001, real funds). A MOCKED run is never either.
 */
export function classifyOrcaLiquidityEvidence(input: { provenance: OrcaLiquidityEvidenceProvenance; ownerInitiated: boolean; observation: SolanaLiquidityObservation | null }): OrcaLiquidityEvidenceClass {
  if (input.provenance === 'MOCKED') return 'MOCKED';
  if (!input.ownerInitiated || input.observation?.verdict !== 'RECONCILED') return 'PUBLIC_READ_ONLY';
  return input.provenance === 'PUBLIC_MAINNET' ? 'PUBLIC_EXECUTED' : 'DEVNET_EXECUTED';
}
export function buildOrcaLiquidityEvidence(input: { id: string; review: SolanaLiquidityReview; journal: ExecutionJournal; provenance: OrcaLiquidityEvidenceProvenance;
  ownerInitiated: boolean; observation: SolanaLiquidityObservation; lifecycle: unknown }) {
  const o = input.observation, review = input.review, effects = o.effects, profile = profileOf(review), meteora = isMeteoraReview(review), label = meteora ? 'Meteora DLMM' : 'Orca Whirlpools', prefix = liquidityEnginePrefix(review);
  if (o.verdict !== 'RECONCILED' || !effects || !o.owner || !input.ownerInitiated) return fail('ORCA_LIQUIDITY_EVIDENCE_NOT_RECONCILED');
  // A public provenance must match the reviewed cluster: Devnet evidence is never mainnet evidence, nor the reverse.
  if (input.provenance !== 'MOCKED' && input.provenance !== profile.provenance) return fail('ORCA_LIQUIDITY_EVIDENCE_CLUSTER_MISMATCH');
  const evidenceClass = classifyOrcaLiquidityEvidence(input);
  const asset = (t: SolanaLiquidityReview['token0']) => ({ chainId: review.chain, address: t.mint, decimals: t.decimals });
  const publicExecution = { environment: evidenceClass, network: profile.network, cluster: profile.cluster, chain: review.chain, genesisHash: profile.genesisHash,
    provider: `${label} (${profile.network})`, program: review.program, officialSource: profile.officialSource, explorer: o.explorer,
    operation: review.operation, owner: review.owner, pool: review.pool.address, ...isMeteoraReview(review) ? { binStep: review.pool.binStep } : { whirlpoolsConfig: review.whirlpoolsConfig }, token0: review.token0, token1: review.token1,
    positionMint: review.accounts.positionMint, position: review.accounts.position, ...isMeteoraReview(review) ? {} : { positionTokenAccount: review.accounts.positionTokenAccount },
    positionAuthority: o.positionAuthority, tickLower: review.range.tickLower, tickUpper: review.range.tickUpper, lowerPrice: review.range.lowerPrice, upperPrice: review.range.upperPrice,
    reviewedPoolPrice: review.pool.price, reviewedPoolTick: review.pool.tickCurrentIndex, liquidityDelta: review.operationPlan.liquidityDelta,
    tokenBounds: { a: review.operationPlan.tokenA, b: review.operationPlan.tokenB }, slippageBps: review.intent.slippageBps,
    deposited: { a: effects.depositedA, b: effects.depositedB }, withdrawnPrincipal: { a: effects.withdrawnPrincipalA, b: effects.withdrawnPrincipalB },
    collectedFees: { a: effects.collectedFeesA, b: effects.collectedFeesB }, rentPaidLamports: effects.rentPaidLamports, rentRefundedLamports: effects.rentRefundedLamports,
    createdAccounts: effects.createdAccounts, closedAccounts: effects.closedAccounts, events: o.events, signature: o.signature, signers: o.signers, slot: o.slot,
    blockTime: o.blockTime, confirmation: o.confirmation, feeLamports: o.feeLamports, ownerBalances: o.owner, vaults: o.vaults, instructions: o.instructions,
    programs: o.programs, innerPrograms: o.innerPrograms, messageHash: review.messageHash,
    ...o.walletGuard ? { signedMessageHash: o.walletGuard.signedMessageHash, walletGuard: o.walletGuard } : {}, lifecycle: input.lifecycle, verdict: o.verdict, reason: o.reason,
    provenance: input.provenance, evidenceClass, ownerInitiated: input.ownerInitiated, realFunds: profile.realFunds && input.provenance !== 'MOCKED' };
  const head = hashJournalBytes(new TextEncoder().encode(JSON.stringify(input.journal))).at(-1) ?? fail('ORCA_LIQUIDITY_JOURNAL_EMPTY');
  // The frozen v1 environment enum has no Devnet member: Devnet maps to TESTNET_EXECUTED, mainnet-beta to MAINNET_EXECUTED.
  const environment = input.provenance === 'MOCKED' ? 'MOCKED' as const : profile.bundleEnvironment;
  const limitations = [walletGuardLimitation(o.walletGuard) ?? 'Balances are finalized transaction metadata for the exact fully signed reviewed bytes.',
    meteora ? 'Withdrawn principal is taken from Meteora RemoveLiquidity events and collected fees from its ClaimFee2 events; together they equal the outflow of the pool. Principal is never counted as fees.'
      : 'Withdrawn principal is taken from Orca LiquidityDecreased events; collected fees are the remaining vault outflow. Principal is never counted as fees.',
    'Native SOL deltas exclude the network fee and refundable account deposits, which are reported separately.',
    profile.realFunds ? 'Solana mainnet-beta with real funds (Gryloo evidence class PUBLIC_EXECUTED).'
      : 'Solana Devnet with valueless test tokens (Gryloo evidence class DEVNET_EXECUTED). Not mainnet execution and not real funds.',
    // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: stated only on a COLLECT bundle, so every other operation's bundle is unchanged.
    ...review.operation === 'COLLECT' ? [meteora ? 'COLLECT moves no liquidity: the transaction has no Meteora liquidity event, so what left the pool is collected fees and the position stays open.' : 'COLLECT moves no liquidity: the transaction has no Orca liquidity event, so the whole vault outflow is collected fees and the position stays open.'] : []];
  const bundle: EvidenceBundle = { schemaVersion: '1.0.0', evidenceBundleId: input.id, version: 1, supersedes: null,
    semanticWorkflowHash: review.manifest.semanticWorkflowHash, artifactSetHash: review.manifest.artifactSetHash, simulationHash: review.manifest.simulationHash,
    policyHash: review.manifest.policyHash, manifestHash: solanaSwapArtifactHash('strategy-manifest', review.manifest), executionPlanHash: solanaSwapArtifactHash('execution-plan', review.plan),
    journalHeadHash: head, observedAt: new Date().toISOString(), environment, outcome: 'RECONCILED',
    receipts: [{ receiptId: `${prefix}-${review.operation.toLowerCase()}-transaction`, contentHash: solanaSwapHash(o) }], differences: [],
    reconciliation: { balances: [{ asset: asset(review.token1), amount: o.owner.tokenBAfter ?? '0' }], allowances: [], debt: [],
      // The position NFT stays with the owner after every operation but EXIT (COLLECT included).
      positions: review.operation === 'EXIT' ? [] : [{ asset: { chainId: review.chain, address: review.program, decimals: 0 }, amount: '1' }],
      fees: [{ asset: { chainId: review.chain, nativeId: 'SOL', decimals: 9 }, amount: o.feeLamports ?? '0' }], residualAssets: [],
      ownership: [{ chainId: review.chain, address: review.owner }], limitations },
    evidence: [{ evidenceId: `${prefix}-public-observations`, kind: 'EXTERNAL_REFERENCE', contentHash: solanaSwapHash(publicExecution) }] };
  return { bundle, bundleHash: solanaSwapArtifactHash('evidence-bundle', bundle), evidenceClass, publicExecution,
    artifacts: { workflow: review.workflow, artifactSet: review.artifactSet, simulation: review.simulation, policy: review.policy, manifest: review.manifest, plan: review.plan,
      journal: input.journal, review } };
}
