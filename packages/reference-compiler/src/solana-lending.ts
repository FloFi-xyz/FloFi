// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the protocol-neutral core of Solana lending (Kamino Lend and Jupiter Lend). It reads the isolated
 * canonical node against the pinned registry, defines the one Review envelope both adapters produce, builds the frozen v1 artifact chain,
 * and guards the Review and the owner's signed bytes. Protocol specifics (account layouts, instructions, risk math) live in
 * `kamino-lend.ts` and `jupiter-lend.ts`; neither imports the other, so the adapters stay independent.
 *
 * Nothing here signs or sends. Simulation is read-only (`simulateTransaction`, sigVerify false); the owner's wallet signs the exact reviewed
 * bytes (or the reviewed bytes plus verified Lighthouse assertions) and FloFi broadcasts once.
 */
import { solanaLendingAssetOf, solanaLendingMarket, solanaLendingProfile, SOLANA_LENDING_SYSTEM, type SolanaLendingAsset, type SolanaLendingMarket,
  type SolanaLendingProfile } from '@defi-workflow-engine/action-registry';
import { isSolanaLendingNode, readSolanaLendingNode, SOLANA_LENDING_DEFAULT_POSITION, type ArtifactSet, type AuthorizationPolicy, type ExecutionPlan,
  type SemanticWorkflow, type SimulationBundle, type SolanaLendingFields, type StrategyManifest } from '@defi-workflow-engine/workflow-contracts';
import { associatedTokenAddress, compileMessageV0, fromBase64, serializeMessageV0, sha256Hex, solanaAddress, toBase64, u64Bytes, type LookupTables,
  type SolanaInstruction } from './solana.js';
import { solanaSwapArtifactHash, solanaSwapHash, verifySignedSolanaSwap, verifySolanaCluster, type SignedSolanaTransaction, type SolanaRpc } from './solana-swap.js';
import { unsignedTransactionBytes } from './kora.js';
import type { KaminoObligationRewards } from './kamino-farms.js';

export const SOLANA_LENDING_CODE = 'SOLANA_LENDING';
const fail = (code: string, cause?: unknown): never => { throw new Error(`${SOLANA_LENDING_CODE}_${code}`, cause === undefined ? undefined : { cause }); };
/** Bytes kept free for a wallet's appended Lighthouse assertions (Phantom appends about 93–96; the batch compiler reserves 96). */
export const SOLANA_LENDING_WALLET_HEADROOM_BYTES = 96;
const PACKET = 1232;

/**
 * The cluster check every lending adapter read starts with. Only a genesis hash that differs is another cluster (`<prefix>_WRONG_CLUSTER`); an RPC
 * that could not answer (rate limited, refused, timed out, unreachable) is unavailability (`<prefix>_RPC_UNAVAILABLE`). Both fail closed.
 */
export async function verifySolanaLendingCluster(rpc: SolanaRpc, genesisHash: string, prefix: string): Promise<void> {
  try { await verifySolanaCluster(rpc, genesisHash); }
  catch (cause) { throw new Error(`${prefix}_${cause instanceof Error && cause.message === 'SOLANA_WRONG_CLUSTER' ? 'WRONG_CLUSTER' : 'RPC_UNAVAILABLE'}`, { cause }); }
}

export type SolanaLendingIntent = { readonly nodeId: string; readonly profile: SolanaLendingProfile; readonly market: SolanaLendingMarket;
  readonly fields: SolanaLendingFields; readonly asset: SolanaLendingAsset; readonly owner: string; readonly amount: bigint;
  /** null = the owner's single position in this market, resolved at Simulate. */
  readonly position: string | null };
/** The isolated canonical Solana lending node, resolved against its protocol's pinned registry. Nothing is guessed. */
export function solanaLendingIntent(workflow: SemanticWorkflow, ownerInput: string): SolanaLendingIntent {
  const nodes = workflow.nodes.filter(isSolanaLendingNode);
  if (nodes.length !== 1 || workflow.nodes.some(n => n !== nodes[0] && !n.actionType.startsWith('mock-')) || workflow.resourceEdges.length ||
      workflow.nodes.some(n => n.dependencies.length)) fail('ISOLATED_ONLY');
  let fields: SolanaLendingFields;
  try { fields = readSolanaLendingNode(nodes[0]!); } catch (cause) { return fail('DECLARATION_INVALID', cause); }
  const profile = solanaLendingProfile(fields.protocol, fields.chain) ?? fail('NETWORK_UNSUPPORTED');
  const market = solanaLendingMarket(profile, fields.market) ?? fail('MARKET_UNSUPPORTED');
  const asset = solanaLendingAssetOf(market, fields.operation) ?? fail('OPERATION_UNSUPPORTED');
  // Asset identity is the exact mint, decimals and token program of the registry market; a symbol never selects.
  if (asset.mint !== fields.asset.mint || asset.decimals !== fields.asset.decimals || asset.program !== fields.asset.program) fail('ASSET_MISMATCH');
  let owner: string;
  try { owner = solanaAddress(ownerInput); } catch { return fail('OWNER_REQUIRED'); }
  let position: string | null = null;
  if (fields.position !== SOLANA_LENDING_DEFAULT_POSITION) {
    if (market.product === 'JUPITER_EARN') fail('POSITION_INVALID');
    try { position = solanaAddress(fields.position); } catch { return fail('POSITION_INVALID'); }
  }
  // u64::MAX is both protocols' "everything" sentinel: FloFi derives it only for a FULL withdraw, never from an authored amount.
  const amount = BigInt(fields.amount);
  if (amount >= (1n << 64n) - 1n) fail('AMOUNT_OUT_OF_RANGE');
  return { nodeId: nodes[0]!.nodeId, profile, market, fields, asset, owner, amount, position };
}

// ---------------------------------------------------------------------------------------------------------------- Review envelope
export type SolanaLendingTokenAmount = { readonly mint: string; readonly symbol: string | null; readonly decimals: number; readonly amount: string };
/** Kamino obligation, decoded and recomputed from refreshed reserve state. USD values are decimal strings (protocol oracle prices). */
export type KaminoObligationView = { readonly model: 'KAMINO_OBLIGATION'; readonly obligation: string; readonly exists: boolean; readonly lendingMarket: string;
  readonly tag: number; readonly elevationGroup: number;
  /** `priceValidUntil` (discovery only): the Unix second its own reserve lets the price behind these values be used until. */
  readonly deposits: readonly (SolanaLendingTokenAmount & { readonly reserve: string; readonly collateralAmount: string; readonly valueUsd: string | null; readonly priceValidUntil?: number })[];
  readonly borrows: readonly (SolanaLendingTokenAmount & { readonly reserve: string; readonly valueUsd: string | null; readonly priceValidUntil?: number })[];
  readonly depositedValueUsd: string; readonly debtValueUsd: string; readonly adjustedDebtValueUsd: string;
  readonly borrowLimitUsd: string; readonly liquidationLimitUsd: string;
  /** Borrow-factor-adjusted debt / deposits; max LTV = borrow limit / deposits; liquidation LTV = liquidation limit / deposits (bps; null without deposits). */
  readonly ltvBps: number | null; readonly maxLtvBps: number | null; readonly liquidationLtvBps: number | null;
  /** What Kamino's own farms program owes this obligation (discovery only; `kamino-farms.ts`): apart from its deposits, whose interest is in the amounts above. */ readonly rewards?: KaminoObligationRewards;
  readonly slot: number; readonly source: 'SIMULATED' | 'CHAIN_RECOMPUTED' };
/** Jupiter Lend Borrow vault position (NFT). Amounts are native units including accrued interest; prices are the vault oracle's. */
export type JupiterVaultPositionView = { readonly model: 'JUPITER_VAULT'; readonly vaultId: number; readonly position: string | null; readonly nftId: number | null;
  readonly positionMint: string | null; readonly exists: boolean; readonly collateral: SolanaLendingTokenAmount; readonly debt: SolanaLendingTokenAmount;
  /** Debt per collateral at the operate oracle price, 1e15 (debt units per collateral unit, both normalized to 9 decimals). */
  readonly oraclePrice: string | null;
  readonly debtRatioBps: number | null; readonly collateralFactorBps: number; readonly liquidationThresholdBps: number; readonly liquidationMaxLimitBps: number;
  readonly slot: number; readonly source: 'SIMULATED' | 'CHAIN_RECOMPUTED' };
/** Jupiter Lend Earn shares (jlToken). Never collateral; no debt; no risk metric. */
export type JupiterEarnPositionView = { readonly model: 'JUPITER_EARN'; readonly fTokenMint: string; readonly shareAccount: string | null; readonly shares: string;
  readonly underlying: SolanaLendingTokenAmount; readonly exchangePrice: string; readonly slot: number; readonly source: 'SIMULATED' | 'CHAIN_RECOMPUTED' };
export type SolanaLendingPositionView = KaminoObligationView | JupiterVaultPositionView | JupiterEarnPositionView;

/**
 * FloFi's liquidation margin in protocol-native terms (the same 2x margin as its Aave health-factor-2 rule): after a borrow or a withdraw
 * with debt, debt stays at or below half the protocol's liquidation limit. `applies` is false for supply, repay and Earn.
 */
export type SolanaLendingRiskCheck = { readonly model: 'KAMINO_LTV' | 'JUPITER_VAULT_RATIO' | 'NONE'; readonly policy: 'FLOFI_LIQUIDATION_MULTIPLE_2';
  readonly applies: boolean; readonly measuredBps: number | null; readonly liquidationBps: number | null; readonly limitBps: number | null; readonly passed: boolean };
/** One owner token account the transaction touches, with its simulated balances (raw units). */
export type SolanaLendingTokenDelta = { readonly account: string; readonly mint: string; readonly decimals: number;
  readonly role: 'ASSET' | 'SHARES' | 'POSITION_NFT' | 'WRAPPED_SOL'; readonly before: string; readonly after: string; readonly closed: boolean };
export type SolanaLendingSetupAccount = { readonly kind: 'ASSOCIATED_TOKEN_ACCOUNT' | 'WRAPPED_SOL_ACCOUNT' | 'USER_METADATA' | 'OBLIGATION' | 'FARM_USER_STATE' |
  'POSITION' | 'TICK' | 'BRANCH'; readonly address: string; readonly lamports: string; readonly recoverable: boolean };
export type SolanaLendingReview = {
  readonly format: 'gryloo.solana-lending-review.v1'; readonly workflow: SemanticWorkflow; readonly chain: string; readonly cluster: 'mainnet-beta';
  readonly network: 'Solana'; readonly protocol: SolanaLendingProfile['protocol']; readonly adapterId: SolanaLendingProfile['adapterId'];
  readonly providerLabel: SolanaLendingProfile['providerLabel']; readonly product: SolanaLendingMarket['product']; readonly marketId: string;
  readonly market: string; readonly marketLabel: string; readonly operation: SolanaLendingFields['operation']; readonly mode: SolanaLendingFields['mode'];
  readonly owner: string; readonly asset: SolanaLendingAsset;
  /** The node's amount (raw). FULL repay: the owner's spending ceiling; FULL withdraw: the expected amount. */
  readonly amount: string;
  /** What the simulated transaction moves for the owner (supply/repay: spent; borrow/withdraw: received), raw. */
  readonly simulatedAmount: string;
  /** Owner-authorized bounds for reconciliation: the most the wallet may lose / the least it must receive of `asset` (raw; '0' if none). */
  readonly maximumSpend: string; readonly minimumReceive: string;
  readonly position: { readonly kind: 'KAMINO_OBLIGATION' | 'JUPITER_VAULT_POSITION' | 'JUPITER_EARN_SHARES'; readonly address: string | null;
    readonly id: string | null; readonly created: boolean };
  readonly before: SolanaLendingPositionView; readonly after: SolanaLendingPositionView; readonly risk: SolanaLendingRiskCheck;
  readonly setup: readonly SolanaLendingSetupAccount[]; readonly accountCreationLamports: string;
  /** Reviewed instruction list in transaction order (program id and decoded instruction name), for Review and reconciliation. */
  readonly instructions: readonly { readonly programId: string; readonly name: string }[];
  /** Present only for Jupiter Lend vault operations, whose `operate` accounts were built by the official Lend API and verified by FloFi. */
  readonly provider: { readonly kind: 'JUPITER_LEND_API'; readonly endpoint: string; readonly observedAt: string } | null;
  readonly state: { readonly slot: number; readonly ownerLamports: string };
  readonly blockhash: string; readonly lastValidBlockHeight: number; readonly computeUnitLimit: number; readonly computeUnitPrice: string;
  readonly estimatedFeeLamports: string; readonly maximumNetworkCostLamports: string;
  readonly message: string; readonly messageHash: string; readonly unsignedTransaction: string; readonly lookupTables: LookupTables;
  readonly simulationResult: { readonly slot: number; readonly unitsConsumed: number; readonly logs: readonly string[]; readonly ownerLamportsBefore: string;
    readonly ownerLamportsAfter: string; readonly tokens: readonly SolanaLendingTokenDelta[] };
  readonly expiresAt: string; readonly artifactSet: ArtifactSet; readonly simulation: SimulationBundle; readonly policy: AuthorizationPolicy;
  readonly manifest: StrategyManifest; readonly plan: ExecutionPlan; readonly commitment: string;
};
export type SolanaLendingReviewContent = Omit<SolanaLendingReview, 'format' | 'artifactSet' | 'simulation' | 'policy' | 'manifest' | 'plan' | 'commitment' |
  'workflow' | 'chain' | 'cluster' | 'network' | 'protocol' | 'adapterId' | 'providerLabel' | 'product' | 'marketId' | 'market' | 'marketLabel' | 'operation' |
  'mode' | 'owner' | 'asset' | 'amount' | 'expiresAt'>;
/**
 * One registry market as read from the chain at `slot` (display, comparison and card pickers only; Simulate re-reads everything). Rates are
 * APR in basis points before compounding, computed from on-chain state with each protocol's own formula; incentives are never folded into
 * base rates. A value FloFi could not verify is null, never zero or estimated.
 */
export type SolanaLendingMarketView = {
  readonly protocol: SolanaLendingProfile['protocol']; readonly providerLabel: SolanaLendingProfile['providerLabel']; readonly product: SolanaLendingMarket['product'];
  readonly marketId: string; readonly market: string; readonly label: string; readonly status: 'ACTIVE' | 'UNAVAILABLE';
  /** Reserve/Earn asset, or a vault's collateral; `debt` is set only for vaults (the asset borrowed against the collateral). */
  readonly asset: SolanaLendingTokenAmount; readonly debt: SolanaLendingTokenAmount | null;
  readonly operations: readonly SolanaLendingFields['operation'][];
  readonly supplyAprBps: number | null; readonly borrowAprBps: number | null;
  /** Protocol incentive stream verified on chain (Jupiter Lend Earn rewards); null when none is read (e.g. Kamino farms are not included). */
  readonly rewardsAprBps: number | null; readonly incentives: 'INCLUDED_SEPARATELY' | 'NONE' | 'NOT_INCLUDED';
  readonly utilizationBps: number | null;
  /** Raw units: supplied total, borrowed total, liquidity available to borrow/withdraw now (of `asset`, or of `debt` for a vault). */
  readonly totalSupply: string | null; readonly totalBorrow: string | null; readonly availableLiquidity: string | null;
  /** Remaining protocol caps in raw units (null when uncapped or unread). */
  readonly depositCapRemaining: string | null; readonly borrowCapRemaining: string | null;
  /** Collateral parameters (bps); null where the product has no collateral (Earn) or the asset is not collateral. */
  readonly maxLtvBps: number | null; readonly liquidationThresholdBps: number | null; readonly liquidationMaxLimitBps: number | null;
  readonly borrowFactorPct: number | null; readonly liquidationPenaltyBps: number | null;
  /** Whether a deposit here backs a loan (Kamino reserve with LTV > 0; Jupiter vault collateral) — never true for Jupiter Lend Earn. */
  readonly collateralEligible: boolean;
  /** Protocol oracle price of 1 whole `asset` in USD (Kamino) or in `debt` units (Jupiter vault), decimal string; null when not read. */
  readonly price: string | null; readonly priceQuote: 'USD' | 'DEBT_TOKEN' | null;
  readonly slot: number; readonly observedAt: string; readonly provenance: 'PUBLIC_READ_ONLY' | 'MOCKED';
  /** Closed reason codes for any limitation (e.g. 'INCENTIVES_NOT_INCLUDED', 'RATE_BASIS_UNSUPPORTED'). */
  readonly notes: readonly string[] };
/** Read-only ports a protocol may need besides the RPC (the Jupiter Lend API for vault `operate` accounts). */
export type SolanaLendingPorts = { readonly jupiterLendApi?: (path: string, body: Readonly<Record<string, unknown>>) => Promise<unknown> };

// ---------------------------------------------------------------------------------------------------------------- shared instructions
const S = SOLANA_LENDING_SYSTEM;
export const tokenProgramOf = (program: 'spl-token' | 'token-2022') => program === 'token-2022' ? S.token2022 : S.token;
/** The owner's canonical ATA for a registry asset. */
export const ownerTokenAccount = (owner: string, asset: Pick<SolanaLendingAsset, 'mint' | 'program'>) =>
  associatedTokenAddress(owner, asset.mint, tokenProgramOf(asset.program), S.associatedToken);
/** Associated Token Account CreateIdempotent (payer = owner); it also checks an existing ATA's owner atomically. */
export function createAtaIdempotent(payer: string, owner: string, mint: string, tokenProgram: string): SolanaInstruction {
  return { programId: S.associatedToken, data: Uint8Array.of(1), accounts: [
    { pubkey: payer, isSigner: true, isWritable: true }, { pubkey: associatedTokenAddress(owner, mint, tokenProgram, S.associatedToken), isSigner: false, isWritable: true },
    { pubkey: owner, isSigner: false, isWritable: false }, { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: S.system, isSigner: false, isWritable: false }, { pubkey: tokenProgram, isSigner: false, isWritable: false }] };
}
/** Wrap `lamports` of the owner's SOL into its wSOL ATA: CreateIdempotent, System Transfer, SyncNative. */
export function wrapSolInstructions(owner: string, lamports: bigint): SolanaInstruction[] {
  const wsol = associatedTokenAddress(owner, S_WSOL, S.token, S.associatedToken);
  return [createAtaIdempotent(owner, owner, S_WSOL, S.token),
    ...lamports > 0n ? [{ programId: S.system, data: Uint8Array.from([2, 0, 0, 0, ...u64Bytes(lamports)]), accounts: [
      { pubkey: owner, isSigner: true, isWritable: true }, { pubkey: wsol, isSigner: false, isWritable: true }] }] : [],
    { programId: S.token, data: Uint8Array.of(17), accounts: [{ pubkey: wsol, isSigner: false, isWritable: true }] }];
}
/** SPL CloseAccount of the owner's wSOL ATA back to the owner (unwraps the whole wSOL balance). */
export function closeWrappedSolInstruction(owner: string): SolanaInstruction {
  const wsol = associatedTokenAddress(owner, S_WSOL, S.token, S.associatedToken);
  return { programId: S.token, data: Uint8Array.of(9), accounts: [{ pubkey: wsol, isSigner: false, isWritable: true },
    { pubkey: owner, isSigner: false, isWritable: true }, { pubkey: owner, isSigner: true, isWritable: false }] };
}
const S_WSOL = 'So11111111111111111111111111111111111111112';

/** Compile the exact v0 message; refuses one that leaves no room for a wallet's appended assertions. */
export function compileSolanaLendingMessage(owner: string, instructions: readonly SolanaInstruction[], blockhash: string, tables: LookupTables, prefix: string): Uint8Array {
  const bytes = serializeMessageV0(compileMessageV0(owner, instructions, blockhash, tables));
  if (bytes.length + 1 + 64 > PACKET - SOLANA_LENDING_WALLET_HEADROOM_BYTES) throw new Error(`${prefix}_TRANSACTION_TOO_LARGE`, { cause: { bytes: bytes.length } });
  return bytes;
}

// ---------------------------------------------------------------------------------------------------------------- artifacts
/** The frozen v1 artifact chain (ArtifactSet → SimulationBundle → AuthorizationPolicy → StrategyManifest → ExecutionPlan) for one operation. */
export function buildSolanaLendingArtifacts(input: { intent: SolanaLendingIntent; workflow: SemanticWorkflow; stateArtifact: unknown; messageHash: string;
  programs: readonly { address: string; version: string; functionId: string }[]; maximumSpend: bigint; minimumReceive: bigint; maximumNetworkCostLamports: bigint;
  lastValidBlockHeight: number; observedAt: string; expiresAt: string; risk: SolanaLendingRiskCheck }) {
  const { intent, workflow } = input, { profile, market, asset, owner } = intent, chain = profile.chain, prefix = profile.idPrefix;
  const semanticHash = solanaSwapArtifactHash('semantic-workflow', workflow), adapter = { id: profile.adapterId, version: '1.0.0' };
  const moved = { chainId: chain, address: asset.mint, decimals: asset.decimals }, ownerRef = { chainId: chain, address: owner };
  const contracts = input.programs.map(p => ({ chainId: chain, address: p.address, version: p.version }));
  const artifactSet: ArtifactSet = { schemaVersion: '1.0.0', artifactSetId: `${prefix}-artifacts`, semanticWorkflowHash: semanticHash,
    artifacts: [{ artifactId: `${prefix}-lending-state`, nodeId: intent.nodeId, artifactHash: solanaSwapHash({ state: input.stateArtifact, messageHash: input.messageHash }) }] };
  const artifactHash = solanaSwapArtifactHash('artifact-set', artifactSet);
  const outputs = input.minimumReceive > 0n ? [{ nodeId: intent.nodeId, outputId: 'amount-out', expected: { asset: moved, amount: input.minimumReceive.toString() },
    minimum: { asset: moved, amount: input.minimumReceive.toString() }, adverse: { asset: moved, amount: input.minimumReceive.toString() } }] : [];
  const simulation: SimulationBundle = { schemaVersion: '1.0.0', simulationId: `${prefix}-simulation`, semanticWorkflowRevision: workflow.revision,
    semanticWorkflowHash: semanticHash, artifactSetHash: artifactHash, adapters: [adapter], contracts, outputs, propagatedOutputs: [], failurePaths: [],
    uncertainty: [{ code: 'SOLANA_FINALITY', description: 'Inclusion is a confirmed Solana slot; reconciliation waits for the finalized transaction.' },
      { code: 'LENDING_STATE_DRIFT', description: `${profile.providerLabel} interest, prices and liquidity can change between Review and landing; the program re-checks its own limits on chain.` }],
    unsupportedAssumptions: [], freshness: { observedAt: input.observedAt, expiresAt: input.expiresAt, maximumAgeSeconds: profile.reviewTtlSeconds } };
  const simulationHash = solanaSwapArtifactHash('simulation-bundle', simulation);
  const spend = input.maximumSpend.toString();
  const spendLimits = input.maximumSpend > 0n ? [{ asset: moved, maximumAmount: spend, maximumPerStepAmount: spend, maximumCumulativeAmount: spend }] : [];
  const gasBudgets = [{ asset: { chainId: chain, nativeId: 'SOL', decimals: 9 }, maximumAmount: input.maximumNetworkCostLamports.toString() }];
  const recovery = { failurePolicy: 'ABORT' as const, residualAssetRecipient: ownerRef, maximumAttemptsPerStep: 1, requiresHumanReview: true as const };
  const providers = { kind: 'FIXED' as const, providerId: profile.adapterId };
  // The declarative rule states FloFi's 2x liquidation margin: (protocol liquidation limit) / (debt) >= 2/1, i.e. the measured protocol-native
  // ratio stays at or below `maximumLtvBps` (half the liquidation threshold). It is a policy bound, never displayed as a health factor.
  const accountRiskRules: AuthorizationPolicy['accountRiskRules'] = input.risk.applies && input.risk.limitBps !== null ? [{ account: ownerRef,
    minimumHealthFactorNumerator: String(profile.minimumLiquidationMultiple), minimumHealthFactorDenominator: '1',
    maximumLtvBps: Math.min(10_000, input.risk.limitBps), maximumExposure: [], oracleId: `${profile.protocol}-oracle`,
    checkpointId: `${prefix}-${input.risk.model.toLowerCase().replaceAll('_', '-')}` }] : [];
  const policy: AuthorizationPolicy = { schemaVersion: '1.0.0', policyId: `${prefix}-policy`, semanticWorkflowHash: semanticHash, artifactSetHash: artifactHash, simulationHash,
    requiredAuthorizationClass: 'MODE_A', allowlists: { owners: [ownerRef], accounts: [ownerRef], recipients: [ownerRef], chains: [chain], adapters: [adapter],
      protocols: [profile.protocol], contracts, functions: input.programs.map(p => ({ chainId: chain, contract: p.address, functionId: p.functionId })) },
    budgetReservation: { rule: 'RESERVE_BEFORE_SUBMISSION', concurrentConsumption: 'CUMULATIVE_ACROSS_BRANCHES', implementation: 'NOT_IMPLEMENTED' },
    spendLimits, maximumSlippageBps: 0, gasBudgets, feeBudgets: [], oracleRules: [], accountRiskRules,
    checkpointRules: [], providers, nonce: String(input.lastValidBlockHeight), deadline: input.expiresAt, revocationEpoch: workflow.revision, recovery, enforcement: 'NOT_ENFORCED' };
  const policyHash = solanaSwapArtifactHash('authorization-policy', policy);
  const manifest: StrategyManifest = { schemaVersion: '1.0.0', manifestId: `${prefix}-manifest`, semanticWorkflowRevision: workflow.revision, semanticWorkflowHash: semanticHash,
    artifactSetHash: artifactHash, simulationHash, policyHash, authorizationMode: 'MODE_A', owner: ownerRef, executor: null, expiresAt: input.expiresAt,
    nonce: String(input.lastValidBlockHeight), revocationEpoch: workflow.revision, spendLimits, maximumSlippageBps: 0, gasBudgets, feeBudgets: [], providers, recovery,
    enforcement: 'NOT_ENFORCED' };
  const manifestHash = solanaSwapArtifactHash('strategy-manifest', manifest);
  const plan: ExecutionPlan = { schemaVersion: '1.0.0', executionPlanId: `${prefix}-plan`, semanticWorkflowHash: semanticHash, manifestHash,
    segments: [{ segmentId: `${prefix}-segment`, chainId: chain, dependencies: [], steps: [{ stepId: `${prefix}-${intent.fields.operation}`, nodeId: intent.nodeId,
      chainId: chain, adapter, dependencies: [], requiredAuthorizationClass: 'MODE_A', executionKind: 'DIRECT_TRANSACTION', payloadHash: input.messageHash }] }],
    checkpointIds: [], enforcement: 'NOT_ENFORCED' };
  solanaSwapArtifactHash('execution-plan', plan);
  void market;
  return { artifactSet, simulation, policy, manifest, plan };
}

/** Assemble the committed Review from a protocol's simulation result. */
export function finishSolanaLendingReview(intent: SolanaLendingIntent, workflow: SemanticWorkflow, content: SolanaLendingReviewContent & {
  artifacts: ReturnType<typeof buildSolanaLendingArtifacts>; expiresAt: string }): SolanaLendingReview {
  const { profile, market, fields, owner, asset } = intent, { artifacts, ...rest } = content;
  if (sha256Hex(fromBase64(rest.message)) !== rest.messageHash) fail('TRANSACTION_CHANGED');
  const review: Omit<SolanaLendingReview, 'commitment'> = { format: 'gryloo.solana-lending-review.v1', workflow, chain: profile.chain, cluster: profile.cluster,
    network: profile.network, protocol: profile.protocol, adapterId: profile.adapterId, providerLabel: profile.providerLabel, product: market.product, marketId: market.id,
    market: market.address, marketLabel: market.label, operation: fields.operation, mode: fields.mode, owner, asset, amount: fields.amount, ...rest, ...artifacts };
  return { ...review, commitment: solanaSwapHash(review) };
}

/** Review/Execute guard: commitment, semantic revision, owner, freshness, blockhash validity, exact message and the node's identity. */
export function assertSolanaLendingReview(review: SolanaLendingReview, workflow: SemanticWorkflow, owner: string, blockHeight: number, now = Date.now()): void {
  const X = review.protocol === 'kamino-lend' ? 'KAMINO_LEND' : 'JUPITER_LEND';
  const { commitment, ...content } = review;
  if (review.format !== 'gryloo.solana-lending-review.v1' || solanaSwapHash(content) !== commitment) throw new Error(`${X}_AUTHORIZATION_INVALID`);
  if (solanaSwapArtifactHash('semantic-workflow', workflow) !== review.manifest.semanticWorkflowHash || JSON.stringify(workflow) !== JSON.stringify(review.workflow))
    throw new Error(`${X}_SEMANTIC_REVISION_CHANGED`);
  if (owner !== review.owner) throw new Error(`${X}_WRONG_OWNER`);
  if (now >= Date.parse(review.expiresAt) || now < Date.parse(review.simulation.freshness.observedAt)) throw new Error(`${X}_REVIEW_EXPIRED`);
  if (!Number.isSafeInteger(blockHeight) || blockHeight >= review.lastValidBlockHeight - 20) throw new Error(`${X}_REVIEW_EXPIRED`);
  const intent = solanaLendingIntent(workflow, owner);
  if (intent.profile.protocol !== review.protocol || intent.market.address !== review.market || intent.fields.operation !== review.operation ||
      intent.fields.amount !== review.amount || intent.fields.mode !== review.mode || intent.asset.mint !== review.asset.mint) throw new Error(`${X}_SEMANTIC_REVISION_CHANGED`);
  // An explicit position in the node must be the reviewed one; a DEFAULT position is the one the Review bound.
  if (intent.position !== null && intent.position !== review.position.address) throw new Error(`${X}_POSITION_CHANGED`);
  const step = review.plan.segments[0]?.steps[0];
  if (sha256Hex(fromBase64(review.message)) !== review.messageHash || step?.executionKind !== 'DIRECT_TRANSACTION' || step.payloadHash !== review.messageHash ||
      toBase64(unsignedTransactionBytes(fromBase64(review.message))) !== review.unsignedTransaction) throw new Error(`${X}_TRANSACTION_CHANGED`);
}
/** The reviewed message (or it plus verified Lighthouse assertions) with a valid owner signature; anything else fails closed. */
export function verifySignedSolanaLending(review: Pick<SolanaLendingReview, 'message' | 'owner' | 'lookupTables' | 'protocol'>, signedBase64: unknown): SignedSolanaTransaction {
  return verifySignedSolanaSwap({ message: review.message, owner: review.owner, lookupTables: review.lookupTables }, signedBase64,
    review.protocol === 'kamino-lend' ? 'KAMINO_LEND' : 'JUPITER_LEND');
}

// ---------------------------------------------------------------------------------------------------------------- numbers
/** floor(a / b) in basis points (10_000 = 100%), null when b is zero. */
export function ratioBps(numerator: bigint, denominator: bigint): number | null {
  if (denominator <= 0n) return null;
  const bps = numerator * 10_000n / denominator;
  return bps > 1_000_000_000n ? 1_000_000_000 : Number(bps);
}
/** A non-negative fixed-point value (scaled by 2^shift) as a decimal string with `places` digits, rounded down. */
export function fixedToDecimal(value: bigint, shift: bigint, places = 6): string {
  if (value < 0n) return '-' + fixedToDecimal(-value, shift, places);
  const scaled = (value * 10n ** BigInt(places)) >> shift, unit = 10n ** BigInt(places), whole = scaled / unit, fraction = scaled % unit;
  return places ? `${whole}.${fraction.toString().padStart(places, '0')}` : whole.toString();
}
/** The owner's ATA balance `role` row helper for reviews and reconciliation. */
export const lendingTokenDelta = (account: string, mint: string, decimals: number, role: SolanaLendingTokenDelta['role'], before: bigint | null, after: bigint | null): SolanaLendingTokenDelta =>
  ({ account, mint, decimals, role, before: (before ?? 0n).toString(), after: (after ?? 0n).toString(), closed: after === null && before !== null });
export const SOLANA_LENDING_PROGRAM_VERSION = '1.0.0';
export type { SolanaRpc };
