// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: independent reconciliation of Kamino Lend and Jupiter Lend operations and their Evidence Bundles.
 * MOCKED only: the Reviews are synthetic, assembled with the compiler's shared lending core (exact v0 message, frozen artifact chain, commitment),
 * signed by an in-memory disposable wallet, and "landed" by a scripted in-process finalized-transaction RPC. Nothing touches a network.
 */
import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { createSolanaLendingNode, hashArtifactBytes, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { validateArtifact } from '@defi-workflow-engine/workflow-contracts/schemas';
import { JUPITER_LEND_PROGRAM, KAMINO_LEND_PROGRAM, KAMINO_MAIN_MARKET, SOLANA_LENDING_SYSTEM, solanaLendingAssetOf, solanaLendingMarketById } from '@defi-workflow-engine/action-registry';
import { LIGHTHOUSE_PROGRAM, applyMockedPhantomLighthouseGuards, associatedTokenAddress, base58Encode, buildSolanaLendingArtifacts, closeWrappedSolInstruction, compileSolanaLendingMessage,
  createAtaIdempotent, createMockedSolanaWallet, finishSolanaLendingReview, fromBase64, parseMessageV0, parseTransaction, setComputeUnitLimit, setComputeUnitPrice,
  sha256Hex, solanaLendingIntent, toBase64, u64Bytes, unsignedTransactionBytes, verifySignedSolanaLending, wrapSolInstructions, type SolanaInstruction, type SolanaLendingPositionView,
  type SolanaLendingReview, type SolanaLendingRiskCheck, type SolanaLendingSetupAccount, type SolanaLendingTokenDelta, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { createSolanaLendingRun, prepareSolanaLendingAttempt, recordSolanaLendingSignature, solanaLendingObservationDecision, solanaLendingTransition,
  validateSolanaLendingRun } from '../../reference-executor/src/solana-lending.js';
import { buildSolanaLendingEvidence, classifySolanaLendingEvidence, reconcileSolanaLendingAttempt, solanaLendingAbsenceDecision, solanaLendingAbsenceProof,
  type SolanaLendingObservation } from '../src/solana-lending.js';

type Op = 'supply' | 'borrow' | 'repay' | 'withdraw';
const NOW = Date.parse('2026-11-29T03:00:00.000Z'), SLOT = 475_200_000, LANDED = SLOT + 7, HEIGHT = 453_000_000, LVBH = HEIGHT + 150;
const UNITS = 400_000, PRICE = '200000', FEE = 5_000n + 80_000n, L0 = 3_000_000_000n, GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const S = SOLANA_LENDING_SYSTEM, WSOL = 'So11111111111111111111111111111111111111112';
const key = (label: string) => base58Encode(sha256(new TextEncoder().encode(`flofi-lending-test:${label}`)));
const BLOCKHASH = key('blockhash');

type Spec = { marketId: string; operation: Op; mode?: 'EXACT' | 'FULL'; amount: bigint; simulated?: bigint; minimumReceive?: bigint; maximumSpend?: bigint;
  firstUse?: boolean; shares?: bigint; extra?: SolanaInstruction; program?: string; listed?: (list: { programId: string; name: string }[]) => { programId: string; name: string }[];
  /** Extra read-only accounts on the protocol instruction (e.g. a program a scripted inner instruction invokes); another operation discriminator. */
  accounts?: string[]; discriminator?: string };
const KI = KAMINO_LEND_PROGRAM.instructions, JI = JUPITER_LEND_PROGRAM.instructions;
const hexBytes = (hex: string) => Uint8Array.from(hex.match(/../g)!.map(b => parseInt(b, 16)));
/** The pinned Anchor discriminator of the product's operation instruction. */
const actionOf = (product: string, op: Op, mode: 'EXACT' | 'FULL') => product === 'KAMINO_RESERVE' ? { supply: KI.depositV2, borrow: KI.borrowV2, repay: KI.repayV2, withdraw: KI.withdrawV2 }[op]
  : product === 'JUPITER_EARN' ? op === 'supply' ? JI.deposit : mode === 'FULL' ? JI.redeem : JI.withdraw : JI.operate;
const nameOf = (ix: SolanaInstruction, op: Op) => ix.programId === S.computeBudget ? ix.data[0] === 2 ? 'set-compute-unit-limit' : 'set-compute-unit-price'
  : ix.programId === S.associatedToken ? 'create-ata-idempotent' : ix.programId === S.system ? 'system-transfer' : ix.programId === S.token ? ix.data[0] === 17 ? 'sync-native' : 'close-account' : op;
const tokenAmount = (mint: string, symbol: string, decimals: number, amount: bigint) => ({ mint, symbol, decimals, amount: amount.toString() });

/** A synthetic Review assembled with the shared compiler core: a real v0 message, the frozen artifact chain and the Review commitment. */
function lendingReview(owner: string, spec: Spec): SolanaLendingReview {
  const { profile, market } = solanaLendingMarketById(spec.marketId)!;
  const op = spec.operation, mode = spec.mode ?? 'EXACT', asset = solanaLendingAssetOf(market, op)!, spends = op === 'supply' || op === 'repay';
  const workflow: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: 'wf-lending', revision: 1, resourceEdges: [], nodes: [createSolanaLendingNode('node-001', { chain: profile.chain,
    protocol: profile.protocol, operation: op, market: market.address, asset: { mint: asset.mint, decimals: asset.decimals, program: asset.program }, amount: spec.amount.toString(),
    mode, position: 'DEFAULT' })] };
  const intent = solanaLendingIntent(workflow, owner), simulated = spec.simulated ?? spec.amount, first = spec.firstUse === true;
  const program = market.product === 'KAMINO_RESERVE' ? KAMINO_LEND_PROGRAM.klend : market.product === 'JUPITER_EARN' ? JUPITER_LEND_PROGRAM.lending : JUPITER_LEND_PROGRAM.vaults;
  const protocolAccounts = market.product === 'KAMINO_RESERVE' ? [market.reserve, market.lendingMarket, market.vaults.liquiditySupply, market.vaults.collateralMint, market.vaults.collateralSupply]
    : market.product === 'JUPITER_EARN' ? [market.lending, market.fTokenMint, market.tokenReserve, market.supplyPosition, market.liquidityVault]
      : [market.vaultConfig, key(`vault-state-${market.vaultId}`), key(`oracle-${market.vaultId}`), key(`vault-supply-${market.vaultId}`)];
  const ata = (mint: string) => associatedTokenAddress(owner, mint, S.token, S.associatedToken);
  const signedMove = spends ? -simulated : simulated;
  const row = (account: string, mint: string, decimals: number, role: SolanaLendingTokenDelta['role'], before: bigint, after: bigint): SolanaLendingTokenDelta =>
    ({ account, mint, decimals, role, before: before.toString(), after: after.toString(), closed: false });
  const assetRow = (a: { mint: string; decimals: number; native: boolean }, moves: boolean) => a.native ? row(ata(WSOL), WSOL, 9, 'WRAPPED_SOL', 0n, 0n)
    : row(ata(a.mint), a.mint, a.decimals, 'ASSET', 50_000_000n, 50_000_000n + (moves ? signedMove : 0n));
  const setup: SolanaLendingSetupAccount[] = [];
  const rows: SolanaLendingTokenDelta[] = [];
  let position: SolanaLendingReview['position'], before: SolanaLendingPositionView, after: SolanaLendingPositionView;
  const shift = (amount: bigint, delta: bigint) => amount + (op === 'supply' || op === 'borrow' ? delta : -delta);
  if (market.product === 'KAMINO_RESERVE') {
    const obligation = key('kamino-obligation');
    rows.push(assetRow(market.asset, true));
    if (first) setup.push({ kind: 'USER_METADATA', address: key('kamino-user-metadata'), lamports: '8066880', recoverable: false },
      { kind: 'OBLIGATION', address: obligation, lamports: '24164880', recoverable: false });
    const reserve = market.reserve, base = { mint: asset.mint, symbol: market.asset.symbol, decimals: asset.decimals, reserve, valueUsd: null };
    const deposit = first ? 0n : 100_000_000n, collateral = first ? 0n : 90_000_000n, debt = first ? 0n : 20_000_000n;
    const view = (deposited: bigint, cTokens: bigint, borrowed: bigint, source: 'SIMULATED' | 'CHAIN_RECOMPUTED', exists: boolean): SolanaLendingPositionView => ({ model: 'KAMINO_OBLIGATION',
      obligation, exists, lendingMarket: market.lendingMarket, tag: 0, elevationGroup: 0,
      deposits: cTokens > 0n ? [{ ...base, amount: deposited.toString(), collateralAmount: cTokens.toString() }] : [], borrows: borrowed > 0n ? [{ ...base, amount: borrowed.toString() }] : [],
      depositedValueUsd: '0.000000', debtValueUsd: '0.000000', adjustedDebtValueUsd: '0.000000', borrowLimitUsd: '0.000000', liquidationLimitUsd: '0.000000', ltvBps: null, maxLtvBps: null,
      liquidationLtvBps: null, slot: SLOT, source });
    before = view(deposit, collateral, debt, 'CHAIN_RECOMPUTED', !first);
    after = op === 'supply' || op === 'withdraw' ? view(mode === 'FULL' ? 0n : shift(deposit, simulated), mode === 'FULL' ? 0n : shift(collateral, simulated * 9n / 10n), debt, 'SIMULATED', true)
      : view(deposit, collateral, mode === 'FULL' ? 0n : shift(debt, simulated), 'SIMULATED', true);
    position = { kind: 'KAMINO_OBLIGATION', address: obligation, id: '0', created: first };
  } else if (market.product === 'JUPITER_EARN') {
    const shareAccount = ata(market.fTokenMint), held = first ? 0n : 100_000_000n, shares = spec.shares ?? simulated * 9n / 10n;
    const sharesAfter = op === 'supply' ? held + shares : mode === 'FULL' ? 0n : held - shares;
    rows.push(assetRow(market.asset, true), row(shareAccount, market.fTokenMint, market.asset.decimals, 'SHARES', held, sharesAfter));
    if (first) setup.push({ kind: 'ASSOCIATED_TOKEN_ACCOUNT', address: shareAccount, lamports: '2039280', recoverable: true });
    const view = (count: bigint, source: 'SIMULATED' | 'CHAIN_RECOMPUTED'): SolanaLendingPositionView => ({ model: 'JUPITER_EARN', fTokenMint: market.fTokenMint, shareAccount,
      shares: count.toString(), underlying: tokenAmount(market.asset.mint, market.asset.symbol, market.asset.decimals, count * 10n / 9n), exchangePrice: '1111111111111', slot: SLOT, source });
    before = view(held, 'CHAIN_RECOMPUTED'); after = view(sharesAfter, 'SIMULATED');
    position = { kind: 'JUPITER_EARN_SHARES', address: shareAccount, id: null, created: first };
  } else {
    const positionAddress = key(`vault-position-${market.vaultId}`), positionMint = key(`vault-position-mint-${market.vaultId}`), nftAccount = ata(positionMint);
    rows.push(assetRow(market.collateral, op === 'supply' || op === 'withdraw'), assetRow(market.debt, op === 'borrow' || op === 'repay'),
      row(nftAccount, positionMint, 0, 'POSITION_NFT', first ? 0n : 1n, 1n));
    if (first) setup.push({ kind: 'POSITION', address: positionAddress, lamports: '1384080', recoverable: false },
      { kind: 'POSITION', address: positionMint, lamports: '1461600', recoverable: false }, { kind: 'POSITION', address: nftAccount, lamports: '2039280', recoverable: false });
    const collateral = first ? 0n : 2_000_000_000n, debt = first ? 0n : 50_000_000n;
    const view = (col: bigint, owed: bigint, source: 'SIMULATED' | 'CHAIN_RECOMPUTED'): SolanaLendingPositionView => ({ model: 'JUPITER_VAULT', vaultId: market.vaultId,
      position: positionAddress, nftId: 7, positionMint, exists: true, collateral: tokenAmount(market.collateral.mint, 'SOL', 9, col),
      debt: tokenAmount(market.debt.mint, market.debt.symbol, market.debt.decimals, owed), oraclePrice: '140000000000000000', debtRatioBps: null, collateralFactorBps: 7500,
      liquidationThresholdBps: 8000, liquidationMaxLimitBps: 8500, slot: SLOT, source });
    before = view(collateral, debt, 'CHAIN_RECOMPUTED');
    after = op === 'supply' || op === 'withdraw' ? view(mode === 'FULL' ? 0n : shift(collateral, simulated), debt, 'SIMULATED') : view(collateral, mode === 'FULL' ? 0n : shift(debt, simulated), 'SIMULATED');
    position = { kind: 'JUPITER_VAULT_POSITION', address: positionAddress, id: '7', created: first };
  }
  const native = asset.native, w = (pubkey: string) => ({ pubkey, isSigner: false, isWritable: true });
  const instructions: SolanaInstruction[] = [setComputeUnitLimit(UNITS), ...setComputeUnitPrice(PRICE),
    ...native ? wrapSolInstructions(owner, spends ? simulated : 0n) : [createAtaIdempotent(owner, owner, asset.mint, S.token)],
    { programId: spec.program ?? program, accounts: [{ pubkey: owner, isSigner: true, isWritable: true }, ...rows.map(r => w(r.account)), ...setup.map(s => w(s.address)),
      ...protocolAccounts.map(w), ...(spec.accounts ?? []).map(pubkey => ({ pubkey, isSigner: false, isWritable: false }))],
      data: Uint8Array.from([...hexBytes(spec.discriminator ?? actionOf(market.product, op, mode)), ...u64Bytes(spec.amount)]) },
    ...spec.extra ? [spec.extra] : [], ...native ? [closeWrappedSolInstruction(owner)] : []];
  const tables = market.product === 'JUPITER_EARN' ? {} : { [market.product === 'KAMINO_RESERVE' ? KAMINO_MAIN_MARKET.lookupTable : key(`vault-alt-${market.vaultId}`)]: protocolAccounts };
  const bytes = compileSolanaLendingMessage(owner, instructions, BLOCKHASH, tables, profile.codePrefix);
  const message = toBase64(bytes), messageHash = sha256Hex(bytes), observedAt = new Date(NOW).toISOString(), expiresAt = new Date(NOW + 60_000).toISOString();
  const created = setup.reduce((sum, s) => sum + BigInt(s.lamports), 0n);
  const maximumSpend = spends ? spec.maximumSpend ?? spec.amount : 0n;
  // As the adapters review it: a withdrawal's minimum is the authored amount (a FULL one: min(authored expected, simulated)); a borrow's is its amount.
  const minimumReceive = spends ? 0n : spec.minimumReceive ?? (op === 'withdraw' && simulated > spec.amount ? spec.amount : simulated);
  const risk: SolanaLendingRiskCheck = op === 'borrow' ? { model: market.product === 'KAMINO_RESERVE' ? 'KAMINO_LTV' : 'JUPITER_VAULT_RATIO', policy: 'FLOFI_LIQUIDATION_MULTIPLE_2',
    applies: true, measuredBps: 2500, liquidationBps: 8000, limitBps: 4000, passed: true } : { model: 'NONE', policy: 'FLOFI_LIQUIDATION_MULTIPLE_2', applies: false, measuredBps: null,
    liquidationBps: null, limitBps: null, passed: true };
  const artifacts = buildSolanaLendingArtifacts({ intent, workflow, stateArtifact: { slot: SLOT, market: market.id }, messageHash, programs: [{ address: program, version: '1.0.0', functionId: op }],
    maximumSpend, minimumReceive, maximumNetworkCostLamports: FEE + created, lastValidBlockHeight: LVBH, observedAt, expiresAt, risk });
  const listed = instructions.map(ix => ({ programId: ix.programId, name: nameOf(ix, op) }));
  return finishSolanaLendingReview(intent, workflow, { simulatedAmount: simulated.toString(), maximumSpend: maximumSpend.toString(), minimumReceive: minimumReceive.toString(),
    position, before, after, risk, setup, accountCreationLamports: created.toString(), instructions: spec.listed ? spec.listed(listed) : listed,
    provider: market.product === 'JUPITER_VAULT' ? { kind: 'JUPITER_LEND_API', endpoint: JUPITER_LEND_PROGRAM.api + JUPITER_LEND_PROGRAM.operateInstructions, observedAt } : null,
    state: { slot: SLOT, ownerLamports: L0.toString() }, blockhash: BLOCKHASH, lastValidBlockHeight: LVBH, computeUnitLimit: UNITS, computeUnitPrice: PRICE,
    estimatedFeeLamports: FEE.toString(), maximumNetworkCostLamports: (FEE + created).toString(), message, messageHash, unsignedTransaction: toBase64(unsignedTransactionBytes(bytes)),
    lookupTables: tables, simulationResult: { slot: SLOT, unitsConsumed: 300_000, logs: [], ownerLamportsBefore: L0.toString(),
      ownerLamportsAfter: (L0 - FEE + (native ? signedMove : 0n) - created).toString(), tokens: rows }, artifacts, expiresAt });
}

type TokenOverride = { pre?: bigint | null; post?: bigint | null; owner?: string; mint?: string };
type Chain = { tokens: Record<string, TokenOverride>; extraTokens: { account: string; mint: string; owner: string; pre: bigint; post: bigint }[]; ownerExtra: bigint;
  lamports: Record<string, { pre?: bigint; post?: bigint }>; err: unknown; fee: bigint; version: unknown; slot: number; loaded: unknown; onChainBytes: string; status: unknown;
  statusErr: unknown; confirmation: string; genesis: string; failing: Record<string, string>; transaction: null; statusContextSlot: number;
  /** Programs the protocol instruction invokes internally (each must be one of the transaction's keys); `omitLoaded` drops `meta.loadedAddresses`. */
  inner: string[]; omitLoaded: boolean;
  /** `meta.innerInstructions` as the provider returns it (default: the scripted groups); `blocks` answers getBlock by slot (absent: skipped slot). */
  innerInstructions: unknown; blocks: Record<number, unknown> };
/** A scripted finalized-transaction RPC for exactly these signed bytes: by default the chain did what the Review simulated. */
function scripted(review: SolanaLendingReview, signed: string, c: Partial<Chain> = {}) {
  const parsed = parseMessageV0(parseTransaction(fromBase64(signed, 2048)).message);
  const resolve = (pick: 'writable' | 'readonly') => parsed.lookups.flatMap(l => l[pick].map(i => review.lookupTables[l.table]![i]!));
  const writable = resolve('writable'), readonly = resolve('readonly'), keys = [...parsed.staticKeys, ...writable, ...readonly];
  const rent = new Map(review.setup.map(s => [s.address, BigInt(s.lamports)])), created = [...rent.values()].reduce((a, b) => a + b, 0n);
  const spends = review.operation === 'supply' || review.operation === 'repay', move = BigInt(review.simulatedAmount);
  const nativeLeg = review.asset.native ? spends ? -move : move : 0n, fee = c.fee ?? FEE;
  const wrapped = new Set(review.simulationResult.tokens.filter(t => t.role === 'WRAPPED_SOL').map(t => t.account));
  const lamports = keys.map(k => {
    const base = k === review.owner ? { pre: L0, post: L0 - fee + nativeLeg - created + (c.ownerExtra ?? 0n) } : rent.has(k) ? { pre: 0n, post: rent.get(k)! }
      : wrapped.has(k) ? { pre: 0n, post: 0n } : { pre: 1_000_000n, post: 1_000_000n };
    return { ...base, ...c.lamports?.[k] };
  });
  const entry = (account: string, mint: string, owner: string, decimals: number, amount: bigint) => ({ accountIndex: keys.indexOf(account), mint, owner,
    programId: S.token, uiTokenAmount: { amount: amount.toString(), decimals, uiAmount: null, uiAmountString: amount.toString() } });
  const preTokens: unknown[] = [], postTokens: unknown[] = [];
  for (const t of review.simulationResult.tokens) {
    if (t.role === 'WRAPPED_SOL' && t.before === '0' && t.after === '0' && !c.tokens?.[t.account]) continue; // created and closed inside the transaction
    const o = c.tokens?.[t.account], preAmount = o?.pre !== undefined ? o.pre : rent.has(t.account) ? null : BigInt(t.before), postAmount = o?.post !== undefined ? o.post : BigInt(t.after);
    if (preAmount !== null) preTokens.push(entry(t.account, o?.mint ?? t.mint, o?.owner ?? review.owner, t.decimals, preAmount));
    if (postAmount !== null) postTokens.push(entry(t.account, o?.mint ?? t.mint, o?.owner ?? review.owner, t.decimals, postAmount));
  }
  for (const x of c.extraTokens ?? []) { preTokens.push(entry(x.account, x.mint, x.owner, 6, x.pre)); postTokens.push(entry(x.account, x.mint, x.owner, 6, x.post)); }
  const slot = c.slot ?? LANDED, err = c.err === undefined ? null : c.err;
  const protocolIndex = review.instructions.findIndex(i => i.name === review.operation);
  const innerInstructions = c.inner ? [{ index: protocolIndex, instructions: c.inner.map(p => ({ programIdIndex: keys.indexOf(p), accounts: [], data: '', stackHeight: 2 })) }] : [];
  const tx = { slot, blockTime: 1_795_000_000, version: c.version === undefined ? 0 : c.version, transaction: [c.onChainBytes ?? signed, 'base64'], meta: { err, fee: Number(fee),
    preBalances: lamports.map(l => Number(l.pre)), postBalances: lamports.map(l => Number(l.post)), preTokenBalances: preTokens, postTokenBalances: postTokens,
    ...c.omitLoaded ? {} : { loadedAddresses: c.loaded ?? { writable, readonly } }, innerInstructions: 'innerInstructions' in c ? c.innerInstructions : innerInstructions,
    logMessages: [], computeUnitsConsumed: 300_000 } };
  const calls: { method: string; params: readonly unknown[] }[] = [];
  const rpc: SolanaRpc = async (method, params) => {
    calls.push({ method, params });
    if (c.failing?.[method]) throw new Error(c.failing[method]);
    if (method === 'getGenesisHash') return c.genesis ?? GENESIS;
    if (method === 'getSlot') return LANDED + 40;
    if (method === 'getSignatureStatuses') return { context: { slot: c.statusContextSlot ?? LANDED + 40 }, value: [c.status !== undefined ? c.status
      : { slot, confirmations: null, err: c.statusErr !== undefined ? c.statusErr : err, confirmationStatus: c.confirmation ?? 'finalized' }] };
    if (method === 'getTransaction') return c.transaction === null ? null : tx;
    if (method === 'getBlock') {
      const block = c.blocks?.[params[0] as number];
      if (block === undefined) throw new Error('Slot was skipped, or missing in long-term storage');
      return block;
    }
    throw new Error('SOLANA_RPC_METHOD_DENIED');
  };
  return { rpc, calls, keys };
}
function executed(spec: Spec, c: Partial<Chain> = {}, wallet = createMockedSolanaWallet()) {
  const review = lendingReview(wallet.owner, spec);
  const signed = verifySignedSolanaLending(review, wallet.sign(review.unsignedTransaction));
  return { review, signed, wallet, ...scripted(review, signed.transaction, c), run: { review, attempt: { signature: signed.signature, transaction: signed.transaction } } };
}
/** The re-read position at the landed slot: the simulated after-state as the chain would now show it. */
const reread = (review: SolanaLendingReview, patch: Record<string, unknown> = {}) => ({ ...review.after, source: 'CHAIN_RECOMPUTED', slot: LANDED, ...patch }) as SolanaLendingPositionView;

const HAPPY: [string, Spec, Partial<Chain>?][] = [
  ['Kamino USDC supply (lookup table)', { marketId: 'kamino-main-usdc', operation: 'supply', amount: 25_000_000n }],
  ['Kamino SOL supply creating the obligation', { marketId: 'kamino-main-sol', operation: 'supply', amount: 1_000_000_000n, firstUse: true }],
  ['Kamino USDC borrow', { marketId: 'kamino-main-usdc', operation: 'borrow', amount: 5_000_000n }],
  ['Kamino USDT exact repay', { marketId: 'kamino-main-usdt', operation: 'repay', amount: 5_000_000n }],
  ['Kamino USDT full repay below the ceiling', { marketId: 'kamino-main-usdt', operation: 'repay', mode: 'FULL', amount: 25_000_000n, simulated: 20_000_123n }],
  ['Kamino SOL exact withdraw (one lamport of rounding)', { marketId: 'kamino-main-sol', operation: 'withdraw', amount: 400_000_000n, simulated: 400_000_001n }],
  ['Kamino USDC full withdraw', { marketId: 'kamino-main-usdc', operation: 'withdraw', mode: 'FULL', amount: 100_000_000n, simulated: 100_000_017n }],
  ['Jupiter Earn USDC first supply', { marketId: 'jupiter-lend-earn-usdc', operation: 'supply', amount: 10_000_000n, firstUse: true }],
  ['Jupiter Earn SOL supply', { marketId: 'jupiter-lend-earn-sol', operation: 'supply', amount: 2_000_000_000n }],
  ['Jupiter Earn USDT exact withdraw', { marketId: 'jupiter-lend-earn-usdt', operation: 'withdraw', amount: 30_000_000n }],
  ['Jupiter Earn SOL full withdraw (redeem)', { marketId: 'jupiter-lend-earn-sol', operation: 'withdraw', mode: 'FULL', amount: 111_000_000n, simulated: 111_111_111n }],
  ['Jupiter vault 1 SOL collateral opening a position', { marketId: 'jupiter-lend-vault-1', operation: 'supply', amount: 1_500_000_000n, firstUse: true }],
  ['Jupiter vault 1 USDC borrow', { marketId: 'jupiter-lend-vault-1', operation: 'borrow', amount: 7_000_000n }],
  ['Jupiter vault 2 USDT exact repay (asked amount − 1, took the amount)', { marketId: 'jupiter-lend-vault-2', operation: 'repay', amount: 3_000_000n, simulated: 3_000_000n, maximumSpend: 3_000_000n }],
  ['Jupiter vault 2 USDT exact repay (asked amount − 1, took amount − 1)', { marketId: 'jupiter-lend-vault-2', operation: 'repay', amount: 3_000_000n, simulated: 2_999_999n, maximumSpend: 3_000_000n }],
  ['Jupiter vault 2 SOL full withdraw', { marketId: 'jupiter-lend-vault-2', operation: 'withdraw', mode: 'FULL', amount: 2_000_000_000n, simulated: 2_000_000_000n }],
  ['Jupiter vault 1 USDC full repay (i128::MIN payback +1, owner ceiling)', { marketId: 'jupiter-lend-vault-1', operation: 'repay', mode: 'FULL', amount: 25_000_000n,
    simulated: 20_000_001n, maximumSpend: 25_000_000n }],
];

describe('Solana lending reconciliation (MOCKED chain)', () => {
  it.each(HAPPY)('reconciles %s from the finalized transaction and balances', async (_name, spec, chain) => {
    const { review, rpc, run, calls } = executed(spec, chain);
    const o = await reconcileSolanaLendingAttempt(rpc, run);
    expect(o).toMatchObject({ verdict: 'RECONCILED', reason: `${review.protocol === 'kamino-lend' ? 'KAMINO_LEND' : 'JUPITER_LEND'}_TRANSACTION_AND_BALANCES_VERIFIED`, found: true,
      confirmation: 'finalized', slot: LANDED, feeLamports: FEE.toString(), assetMoved: review.simulatedAmount, transactionFailed: false, positionAfter: null, positionEffect: null,
      accountCreationLamports: review.accountCreationLamports });
    expect(o.programs).toContain(review.product === 'KAMINO_RESERVE' ? KAMINO_LEND_PROGRAM.klend : review.product === 'JUPITER_EARN' ? JUPITER_LEND_PROGRAM.lending : JUPITER_LEND_PROGRAM.vaults);
    expect(o.explorer).toBe(solanaLendingMarketById(spec.marketId)!.profile.explorerTx(run.attempt.signature));
    expect(o.tokens.map(t => t.account)).toEqual(review.simulationResult.tokens.map(t => t.account));
    // Read-only, by signature only: nothing is ever sent.
    expect(calls.map(c => c.method)).toEqual(['getGenesisHash', 'getSlot', 'getSignatureStatuses', 'getTransaction']);
    expect(calls.find(c => c.method === 'getTransaction')?.params[1]).toEqual({ encoding: 'base64', commitment: 'finalized', maxSupportedTransactionVersion: 0 });
  });
  it('accepts a full repay up to the owner ceiling and an exact withdraw above the minimum', async () => {
    const repay = executed({ marketId: 'kamino-main-usdt', operation: 'repay', mode: 'FULL', amount: 25_000_000n, simulated: 20_000_000n });
    const account = repay.review.simulationResult.tokens[0]!.account;
    expect(await reconcileSolanaLendingAttempt(repay.rpc, repay.run)).toMatchObject({ verdict: 'RECONCILED', assetMoved: '20000000' });
    // Interest accrued between Review and landing: the program took more than simulated, still within the ceiling.
    const accrued = scripted(repay.review, repay.signed.transaction, { tokens: { [account]: { post: 50_000_000n - 20_000_050n } } });
    expect(await reconcileSolanaLendingAttempt(accrued.rpc, repay.run)).toMatchObject({ verdict: 'RECONCILED', assetMoved: '20000050' });
    const above = scripted(repay.review, repay.signed.transaction, { tokens: { [account]: { post: 50_000_000n - 25_000_001n } } });
    expect(await reconcileSolanaLendingAttempt(above.rpc, repay.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_MAXIMUM_SPEND_EXCEEDED' });
    const withdraw = executed({ marketId: 'kamino-main-sol', operation: 'withdraw', amount: 400_000_000n, simulated: 400_000_000n });
    const more = scripted(withdraw.review, withdraw.signed.transaction, { ownerExtra: 3n });
    expect(await reconcileSolanaLendingAttempt(more.rpc, withdraw.run)).toMatchObject({ verdict: 'RECONCILED', assetMoved: '400000003' });
    const less = scripted(withdraw.review, withdraw.signed.transaction, { ownerExtra: -1n });
    expect(await reconcileSolanaLendingAttempt(less.rpc, withdraw.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_MINIMUM_RECEIVE_VIOLATED' });
  });
  it('reconciles SOL through an existing empty wSOL account (closed, its rent back to the owner) and refuses one that held wrapped SOL', async () => {
    const spec: Spec = { marketId: 'kamino-main-sol', operation: 'supply', amount: 1_000_000_000n };
    const a = executed(spec), wsol = a.review.simulationResult.tokens.find(t => t.role === 'WRAPPED_SOL')!.account, rent = 2_039_280n;
    const existing = scripted(a.review, a.signed.transaction, { lamports: { [wsol]: { pre: rent, post: 0n } }, tokens: { [wsol]: { pre: 0n, post: null } }, ownerExtra: rent });
    expect(await reconcileSolanaLendingAttempt(existing.rpc, a.run)).toMatchObject({ verdict: 'RECONCILED', assetMoved: '1000000000', accountCreationLamports: '0' });
    const held = scripted(a.review, a.signed.transaction, { lamports: { [wsol]: { pre: rent + 1n, post: 0n } }, tokens: { [wsol]: { pre: 1n, post: null } }, ownerExtra: rent + 1n });
    expect(await reconcileSolanaLendingAttempt(held.rpc, a.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_TOKEN_DELTA_MISMATCH' });
  });
  it('accepts a FULL withdraw that delivers the authored expected amount, even below the simulated (accrued) amount, and nothing less', async () => {
    const full = executed({ marketId: 'kamino-main-usdc', operation: 'withdraw', mode: 'FULL', amount: 100_000_000n, simulated: 100_000_017n });
    expect(full.review.minimumReceive).toBe('100000000');
    const account = full.review.simulationResult.tokens[0]!.account;
    const fewer = scripted(full.review, full.signed.transaction, { tokens: { [account]: { post: 50_000_000n + 100_000_000n } } });
    expect(await reconcileSolanaLendingAttempt(fewer.rpc, full.run)).toMatchObject({ verdict: 'RECONCILED', assetMoved: '100000000' });
    const short = scripted(full.review, full.signed.transaction, { tokens: { [account]: { post: 50_000_000n + 99_999_999n } } });
    expect(await reconcileSolanaLendingAttempt(short.rpc, full.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_MINIMUM_RECEIVE_VIOLATED' });
  });
  it('bounds a Jupiter vault full repay by the owner ceiling, not the simulated payback', async () => {
    // The adapter's FULL repay: i128::MIN payback rounds up by one base unit; maximumSpend is the node's ceiling (accrual between Review and landing).
    const vault = executed({ marketId: 'jupiter-lend-vault-1', operation: 'repay', mode: 'FULL', amount: 25_000_000n, simulated: 20_000_001n, maximumSpend: 25_000_000n });
    expect(vault.review).toMatchObject({ simulatedAmount: '20000001', maximumSpend: '25000000', minimumReceive: '0' });
    const usdc = vault.review.simulationResult.tokens.find(t => t.role === 'ASSET')!.account;
    const accrued = scripted(vault.review, vault.signed.transaction, { tokens: { [usdc]: { post: 50_000_000n - 20_000_050n } } });
    expect(await reconcileSolanaLendingAttempt(accrued.rpc, vault.run)).toMatchObject({ verdict: 'RECONCILED', reason: 'JUPITER_LEND_TRANSACTION_AND_BALANCES_VERIFIED', assetMoved: '20000050' });
    const ceiling = scripted(vault.review, vault.signed.transaction, { tokens: { [usdc]: { post: 50_000_000n - 25_000_000n } } });
    expect(await reconcileSolanaLendingAttempt(ceiling.rpc, vault.run)).toMatchObject({ verdict: 'RECONCILED', assetMoved: '25000000' });
    const above = scripted(vault.review, vault.signed.transaction, { tokens: { [usdc]: { post: 50_000_000n - 25_000_001n } } });
    expect(await reconcileSolanaLendingAttempt(above.rpc, vault.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_LEND_MAXIMUM_SPEND_EXCEEDED', assetMoved: '25000001' });
    // The debt cleared on the re-read position verifies it.
    const read = { readPositionAfter: async (_rpc: SolanaRpc, review: SolanaLendingReview) => reread(review) };
    const cleared = await reconcileSolanaLendingAttempt(accrued.rpc, vault.run, read);
    expect(cleared).toMatchObject({ verdict: 'RECONCILED', reason: 'JUPITER_LEND_TRANSACTION_AND_POSITION_VERIFIED', positionEffect: 'VERIFIED' });
    expect(cleared.positionAfter).toMatchObject({ model: 'JUPITER_VAULT', debt: { amount: '0' } });
  });
  it('accepts an associated token account someone else created first (no deposit paid)', async () => {
    const earn = executed({ marketId: 'jupiter-lend-earn-usdc', operation: 'supply', amount: 10_000_000n, firstUse: true });
    const share = earn.review.setup[0]!.address;
    const existing = scripted(earn.review, earn.signed.transaction, { lamports: { [share]: { pre: 2_039_280n, post: 2_039_280n } }, ownerExtra: 2_039_280n,
      tokens: { [share]: { pre: 0n } } });
    expect(await reconcileSolanaLendingAttempt(existing.rpc, earn.run)).toMatchObject({ verdict: 'RECONCILED', accountCreationLamports: '0' });
    const wrongRent = scripted(earn.review, earn.signed.transaction, { lamports: { [share]: { pre: 0n, post: 2_039_281n } }, ownerExtra: -1n });
    expect(await reconcileSolanaLendingAttempt(wrongRent.rpc, earn.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_LEND_ACCOUNT_DEPOSIT_MISMATCH' });
  });
  it('reconciles the reviewed bytes plus a verified Phantom guard, and refuses an unrecorded guard', async () => {
    const wallet = createMockedSolanaWallet(), review = lendingReview(wallet.owner, { marketId: 'kamino-main-usdc', operation: 'supply', amount: 25_000_000n });
    const guarded = applyMockedPhantomLighthouseGuards(review.unsignedTransaction, { lamportsAtLeast: 1n, tokenAccount: review.simulationResult.tokens[0]!.account,
      tokenAmountAtLeast: 0n }, review.lookupTables);
    const signed = verifySignedSolanaLending(review, wallet.sign(guarded));
    expect(signed.walletGuard?.instructions).toHaveLength(2);
    const { rpc } = scripted(review, signed.transaction);
    const o = await reconcileSolanaLendingAttempt(rpc, { review, attempt: { signature: signed.signature, transaction: signed.transaction, walletGuard: signed.walletGuard! } });
    expect(o).toMatchObject({ verdict: 'RECONCILED', walletGuard: signed.walletGuard });
    expect(o.programs).toContain(LIGHTHOUSE_PROGRAM);
    expect(await reconcileSolanaLendingAttempt(rpc, { review, attempt: { signature: signed.signature, transaction: signed.transaction } }))
      .toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_TRANSACTION_MISMATCH' });
  });
});

describe('Solana lending reconciliation: divergence', () => {
  const kamino: Spec = { marketId: 'kamino-main-usdc', operation: 'supply', amount: 25_000_000n };
  it('fails closed on a wrong amount, a reversed direction and unrelated owner movements', async () => {
    const a = executed(kamino), account = a.review.simulationResult.tokens[0]!.account;
    // A KLend deposit may take one base unit less than simulated (exchange-price rounding at landing), never more than the reviewed ceiling.
    const rounded = scripted(a.review, a.signed.transaction, { tokens: { [account]: { post: 50_000_000n - 24_999_999n } } });
    expect(await reconcileSolanaLendingAttempt(rounded.rpc, a.run)).toMatchObject({ verdict: 'RECONCILED', assetMoved: '24999999' });
    for (const [post, reason] of [[50_000_000n - 25_000_001n, 'KAMINO_LEND_MAXIMUM_SPEND_EXCEEDED'], [50_000_000n - 24_999_998n, 'KAMINO_LEND_AMOUNT_DELTA_MISMATCH'],
      [50_000_001n, 'KAMINO_LEND_DIRECTION_MISMATCH']] as const) {
      const chain = scripted(a.review, a.signed.transaction, { tokens: { [account]: { post } } });
      expect(await reconcileSolanaLendingAttempt(chain.rpc, a.run)).toMatchObject({ verdict: 'DIVERGENT', reason });
    }
    // Another owner token account in the transaction moved (here a protocol account index reported as an owner USDT account).
    const unrelated = scripted(a.review, a.signed.transaction, { extraTokens: [{ account: solanaLendingMarketById('kamino-main-usdc')!.market.address, mint: key('usdt-like'),
      owner: a.review.owner, pre: 5n, post: 0n }] });
    expect(await reconcileSolanaLendingAttempt(unrelated.rpc, a.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_UNRELATED_ASSET_MOVEMENT' });
    // The owner's SOL moved by more than the fee and the reviewed deposits on a token operation.
    const sol = scripted(a.review, a.signed.transaction, { ownerExtra: -1n });
    expect(await reconcileSolanaLendingAttempt(sol.rpc, a.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_UNRELATED_ASSET_MOVEMENT' });
    // A reviewed token account that is not the owner's (or not the reviewed mint) at finality.
    const owner = scripted(a.review, a.signed.transaction, { tokens: { [account]: { owner: key('somebody') } } });
    expect(await reconcileSolanaLendingAttempt(owner.rpc, a.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_TOKEN_ACCOUNT_MISMATCH' });
    const mint = scripted(a.review, a.signed.transaction, { tokens: { [account]: { mint: key('other-mint') } } });
    expect(await reconcileSolanaLendingAttempt(mint.rpc, a.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_TOKEN_ACCOUNT_MISMATCH' });
  });
  it('accepts the Jupiter vault one-unit payback rounding either way, never above the authorized amount', async () => {
    // FloFi asked for amount − 1: simulated with or without the rounding unit, a landing either way stays within maximumSpend = the amount.
    for (const simulated of [2_999_999n, 3_000_000n]) {
      const repay = executed({ marketId: 'jupiter-lend-vault-2', operation: 'repay', amount: 3_000_000n, simulated, maximumSpend: 3_000_000n });
      const usdt = repay.review.simulationResult.tokens.find(t => t.role === 'ASSET')!.account;
      for (const [moved, verdict, reason] of [[2_999_999n, 'RECONCILED', 'JUPITER_LEND_TRANSACTION_AND_BALANCES_VERIFIED'],
        [3_000_000n, 'RECONCILED', 'JUPITER_LEND_TRANSACTION_AND_BALANCES_VERIFIED'], [3_000_001n, 'DIVERGENT', 'JUPITER_LEND_MAXIMUM_SPEND_EXCEEDED'],
        [2_999_998n, 'DIVERGENT', 'JUPITER_LEND_AMOUNT_DELTA_MISMATCH']] as const) {
        const chain = scripted(repay.review, repay.signed.transaction, { tokens: { [usdt]: { post: 50_000_000n - moved } } });
        expect(await reconcileSolanaLendingAttempt(chain.rpc, repay.run)).toMatchObject({ verdict, reason, assetMoved: moved.toString() });
      }
    }
    // Earn deposits and every borrow stay exact.
    const earn = executed({ marketId: 'jupiter-lend-earn-usdc', operation: 'supply', amount: 10_000_000n });
    const usdc = earn.review.simulationResult.tokens.find(t => t.role === 'ASSET')!.account;
    const off = scripted(earn.review, earn.signed.transaction, { tokens: { [usdc]: { post: 50_000_000n - 9_999_999n } } });
    expect(await reconcileSolanaLendingAttempt(off.rpc, earn.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_LEND_AMOUNT_DELTA_MISMATCH' });
  });
  it('fails closed on native SOL legs that differ from the simulation', async () => {
    const sol = executed({ marketId: 'kamino-main-sol', operation: 'supply', amount: 1_000_000_000n, firstUse: true });
    const extra = scripted(sol.review, sol.signed.transaction, { ownerExtra: -10n });
    expect(await reconcileSolanaLendingAttempt(extra.rpc, sol.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_MAXIMUM_SPEND_EXCEEDED', assetMoved: '1000000010' });
    const short = scripted(sol.review, sol.signed.transaction, { ownerExtra: 2n });
    expect(await reconcileSolanaLendingAttempt(short.rpc, sol.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_AMOUNT_DELTA_MISMATCH', assetMoved: '999999998' });
    // The temporary wrapped-SOL account kept a balance instead of being closed.
    const wsol = sol.review.simulationResult.tokens[0]!.account;
    const kept = scripted(sol.review, sol.signed.transaction, { tokens: { [wsol]: { pre: null, post: 5n } }, lamports: { [wsol]: { pre: 0n, post: 2_039_285n } }, ownerExtra: -2_039_285n });
    expect(await reconcileSolanaLendingAttempt(kept.rpc, sol.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_TOKEN_DELTA_MISMATCH' });
  });
  it('fails closed on shares and position NFT movements outside the review', async () => {
    const earn = executed({ marketId: 'jupiter-lend-earn-usdc', operation: 'supply', amount: 10_000_000n });
    const shares = earn.review.simulationResult.tokens.find(t => t.role === 'SHARES')!;
    // Shares only get dearer: fewer shares than simulated reconcile, more do not.
    const fewer = scripted(earn.review, earn.signed.transaction, { tokens: { [shares.account]: { post: BigInt(shares.after) - 3n } } });
    expect(await reconcileSolanaLendingAttempt(fewer.rpc, earn.run)).toMatchObject({ verdict: 'RECONCILED' });
    const more = scripted(earn.review, earn.signed.transaction, { tokens: { [shares.account]: { post: BigInt(shares.after) + 1n } } });
    expect(await reconcileSolanaLendingAttempt(more.rpc, earn.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_LEND_SHARES_DELTA_MISMATCH' });
    const none = scripted(earn.review, earn.signed.transaction, { tokens: { [shares.account]: { post: BigInt(shares.before) } } });
    expect(await reconcileSolanaLendingAttempt(none.rpc, earn.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_LEND_SHARES_DELTA_MISMATCH' });
    const redeem = executed({ marketId: 'jupiter-lend-earn-sol', operation: 'withdraw', mode: 'FULL', amount: 111_000_000n, simulated: 111_111_111n });
    const held = redeem.review.simulationResult.tokens.find(t => t.role === 'SHARES')!;
    const partial = scripted(redeem.review, redeem.signed.transaction, { tokens: { [held.account]: { post: 1n } } });
    expect(await reconcileSolanaLendingAttempt(partial.rpc, redeem.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_LEND_SHARES_DELTA_MISMATCH' });
    const vault = executed({ marketId: 'jupiter-lend-vault-1', operation: 'borrow', amount: 7_000_000n });
    const nft = vault.review.simulationResult.tokens.find(t => t.role === 'POSITION_NFT')!;
    const moved = scripted(vault.review, vault.signed.transaction, { tokens: { [nft.account]: { post: 0n } } });
    expect(await reconcileSolanaLendingAttempt(moved.rpc, vault.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_LEND_POSITION_NFT_MISMATCH' });
    // The collateral token account of a borrow must not move.
    const collateral = vault.review.simulationResult.tokens.find(t => t.role === 'WRAPPED_SOL')!;
    const leak = scripted(vault.review, vault.signed.transaction, { tokens: { [collateral.account]: { pre: 4n, post: 0n } }, lamports: { [collateral.account]: { pre: 2_039_284n, post: 0n } },
      ownerExtra: 2_039_284n });
    expect(await reconcileSolanaLendingAttempt(leak.rpc, vault.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_LEND_TOKEN_DELTA_MISMATCH' });
  });
  it('fails closed on an extra, missing or foreign program', async () => {
    const memo: SolanaInstruction = { programId: key('memo-like-program'), accounts: [], data: Uint8Array.of(1) };
    // The transaction carries an instruction the Review's instruction list does not show.
    const hidden = executed({ ...kamino, extra: memo, listed: list => list.filter(i => i.programId !== memo.programId) });
    expect(await reconcileSolanaLendingAttempt(hidden.rpc, hidden.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_INSTRUCTION_MISMATCH' });
    // An Earn operation that never reaches the Lending program (here the vaults program) is not the reviewed product.
    const wrong = executed({ marketId: 'jupiter-lend-earn-usdc', operation: 'supply', amount: 10_000_000n, program: JUPITER_LEND_PROGRAM.vaults });
    expect(await reconcileSolanaLendingAttempt(wrong.rpc, wrong.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_LEND_PROGRAM_MISMATCH' });
    // Cross-protocol isolation: a Kamino operation may never invoke a Jupiter Lend program, nor the reverse.
    const foreign = executed({ ...kamino, extra: { programId: JUPITER_LEND_PROGRAM.lending, accounts: [], data: Uint8Array.of(1) } });
    expect(await reconcileSolanaLendingAttempt(foreign.rpc, foreign.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_PROGRAM_MISMATCH' });
    const reverse = executed({ marketId: 'jupiter-lend-earn-usdc', operation: 'supply', amount: 10_000_000n, extra: { programId: KAMINO_LEND_PROGRAM.klend, accounts: [], data: Uint8Array.of(1) } });
    expect(await reconcileSolanaLendingAttempt(reverse.rpc, reverse.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_LEND_PROGRAM_MISMATCH' });
  });
  it('enforces its own program and instruction allowlists even when the Review lists the extra instruction', async () => {
    // A program outside FloFi's frozen top-level set, listed by the Review (a builder omission the Review would only repeat).
    const memo: SolanaInstruction = { programId: key('memo-like-program'), accounts: [], data: Uint8Array.of(1) };
    const listedMemo = executed({ ...kamino, extra: memo });
    expect(await reconcileSolanaLendingAttempt(listedMemo.rpc, listedMemo.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_UNEXPECTED_PROGRAM' });
    // An SPL Token Approve (delegating an owner token account) moves no balance, but is not one of FloFi's instruction kinds.
    const owner = createMockedSolanaWallet(), usdc = associatedTokenAddress(owner.owner, solanaLendingAssetOf(solanaLendingMarketById('jupiter-lend-vault-1')!.market, 'borrow')!.mint,
      S.token, S.associatedToken);
    const approve: SolanaInstruction = { programId: S.token, data: Uint8Array.from([4, ...u64Bytes(1_000_000n)]), accounts: [{ pubkey: usdc, isSigner: false, isWritable: true },
      { pubkey: key('delegate'), isSigner: false, isWritable: false }, { pubkey: owner.owner, isSigner: true, isWritable: false }] };
    const delegated = executed({ marketId: 'jupiter-lend-vault-1', operation: 'borrow', amount: 7_000_000n, extra: approve }, {}, owner);
    expect(delegated.review.instructions.map(i => i.programId)).toContain(S.token);
    expect(await reconcileSolanaLendingAttempt(delegated.rpc, delegated.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_LEND_UNEXPECTED_INSTRUCTION' });
    // Another operation's instruction of the right program, a second operation instruction, and an unknown discriminator are refused.
    const borrowInSupply = executed({ ...kamino, discriminator: KI.borrowV2 });
    expect(await reconcileSolanaLendingAttempt(borrowInSupply.rpc, borrowInSupply.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_UNEXPECTED_INSTRUCTION' });
    const twice = executed({ ...kamino, extra: { programId: KAMINO_LEND_PROGRAM.klend, accounts: [], data: Uint8Array.from([...hexBytes(KI.depositV2), ...u64Bytes(1n)]) } });
    expect(await reconcileSolanaLendingAttempt(twice.rpc, twice.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_UNEXPECTED_INSTRUCTION' });
    const unknown = executed({ marketId: 'jupiter-lend-earn-usdc', operation: 'supply', amount: 10_000_000n, discriminator: '0707070707070707' });
    expect(await reconcileSolanaLendingAttempt(unknown.rpc, unknown.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_LEND_UNEXPECTED_INSTRUCTION' });
    // Earn: a full exit is a redeem, an exact withdrawal a withdraw; the other one is not the reviewed operation.
    const redeemForExact = executed({ marketId: 'jupiter-lend-earn-usdt', operation: 'withdraw', amount: 30_000_000n, discriminator: JI.redeem });
    expect(await reconcileSolanaLendingAttempt(redeemForExact.rpc, redeemForExact.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_LEND_UNEXPECTED_INSTRUCTION' });
  });
  it('accepts only the product\'s own inner programs, and never the other protocol\'s', async () => {
    const farms = executed({ ...kamino, accounts: [KAMINO_LEND_PROGRAM.farms] }, { inner: [S.token, KAMINO_LEND_PROGRAM.farms, S.system] });
    const o = await reconcileSolanaLendingAttempt(farms.rpc, farms.run);
    expect(o).toMatchObject({ verdict: 'RECONCILED' });
    expect(o.innerPrograms).toEqual([S.token, KAMINO_LEND_PROGRAM.farms, S.system]);
    const vault = executed({ marketId: 'jupiter-lend-vault-1', operation: 'borrow', amount: 7_000_000n, accounts: [JUPITER_LEND_PROGRAM.liquidity, JUPITER_LEND_PROGRAM.oracle] },
      { inner: [JUPITER_LEND_PROGRAM.liquidity, JUPITER_LEND_PROGRAM.oracle, S.token] });
    expect(await reconcileSolanaLendingAttempt(vault.rpc, vault.run)).toMatchObject({ verdict: 'RECONCILED' });
    const stranger = executed({ ...kamino, accounts: [key('memo-like-program')] }, { inner: [key('memo-like-program')] });
    expect(await reconcileSolanaLendingAttempt(stranger.rpc, stranger.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_UNEXPECTED_PROGRAM' });
    // The vault's Oracle program is not an Earn program; a Jupiter Lend program inside a Kamino transaction (or the reverse) is cross-protocol.
    const oracle = executed({ marketId: 'jupiter-lend-earn-usdc', operation: 'supply', amount: 10_000_000n, accounts: [JUPITER_LEND_PROGRAM.oracle] }, { inner: [JUPITER_LEND_PROGRAM.oracle] });
    expect(await reconcileSolanaLendingAttempt(oracle.rpc, oracle.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_LEND_UNEXPECTED_PROGRAM' });
    const foreign = executed({ ...kamino, accounts: [JUPITER_LEND_PROGRAM.liquidity] }, { inner: [JUPITER_LEND_PROGRAM.liquidity] });
    expect(await reconcileSolanaLendingAttempt(foreign.rpc, foreign.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_PROGRAM_MISMATCH' });
    const reverse = executed({ marketId: 'jupiter-lend-vault-1', operation: 'borrow', amount: 7_000_000n, accounts: [KAMINO_LEND_PROGRAM.farms] }, { inner: [KAMINO_LEND_PROGRAM.farms] });
    expect(await reconcileSolanaLendingAttempt(reverse.rpc, reverse.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_LEND_PROGRAM_MISMATCH' });
  });
  it('never passes the inner or foreign-program checks without recorded inner instructions (inconclusive, observe again)', async () => {
    for (const innerInstructions of [null, undefined, 'none', {}, [{ index: 3 }], [{ index: 3, instructions: null }]]) {
      const missing = executed(kamino, { innerInstructions });
      expect(await reconcileSolanaLendingAttempt(missing.rpc, missing.run)).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'KAMINO_LEND_INNER_INSTRUCTIONS_UNAVAILABLE',
        found: true, positionAfter: null });
    }
    // An empty list is a recorded answer (no CPI), and a top-level divergence is still reported as divergent first.
    const none = executed(kamino, { innerInstructions: [] });
    expect(await reconcileSolanaLendingAttempt(none.rpc, none.run)).toMatchObject({ verdict: 'RECONCILED', innerPrograms: [] });
    const foreignTop = executed({ ...kamino, extra: { programId: JUPITER_LEND_PROGRAM.lending, accounts: [], data: new Uint8Array(8) } }, { innerInstructions: null });
    expect(await reconcileSolanaLendingAttempt(foreignTop.rpc, foreignTop.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_PROGRAM_MISMATCH' });
  });
  it('fails closed on a fee above the review, changed bytes, replayed bytes, a signature mismatch and other lookups', async () => {
    const a = executed(kamino);
    const fee = scripted(a.review, a.signed.transaction, { fee: FEE + 1n });
    expect(await reconcileSolanaLendingAttempt(fee.rpc, a.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_FEE_MISMATCH' });
    // The chain reports other bytes for the signature.
    const other = executed({ ...kamino, amount: 25_000_001n }, {}, a.wallet);
    const changed = scripted(a.review, a.signed.transaction, { onChainBytes: other.signed.transaction });
    expect(await reconcileSolanaLendingAttempt(changed.rpc, a.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_TRANSACTION_MISMATCH' });
    // Replay: bytes the owner signed for another Review are never this Review's transaction (another protocol included).
    const earn = executed({ marketId: 'jupiter-lend-earn-usdc', operation: 'supply', amount: 25_000_000n }, {}, a.wallet);
    expect(await reconcileSolanaLendingAttempt(a.rpc, { review: a.review, attempt: other.run.attempt })).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_TRANSACTION_MISMATCH' });
    expect(await reconcileSolanaLendingAttempt(a.rpc, { review: a.review, attempt: earn.run.attempt })).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_TRANSACTION_MISMATCH' });
    expect(await reconcileSolanaLendingAttempt(earn.rpc, { review: earn.review, attempt: a.run.attempt })).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_LEND_TRANSACTION_MISMATCH' });
    expect(await reconcileSolanaLendingAttempt(a.rpc, { review: a.review, attempt: { ...a.run.attempt, signature: other.signed.signature } }))
      .toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_SIGNATURE_MISMATCH' });
    // A signature by another wallet over the reviewed message.
    const stranger = createMockedSolanaWallet().sign(a.review.unsignedTransaction);
    expect(await reconcileSolanaLendingAttempt(a.rpc, { review: a.review, attempt: { signature: a.signed.signature, transaction: stranger } }))
      .toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_TRANSACTION_MISMATCH' });
    const lookups = scripted(a.review, a.signed.transaction, { loaded: { writable: [key('elsewhere')], readonly: [] } });
    expect(await reconcileSolanaLendingAttempt(lookups.rpc, a.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_LOOKUP_MISMATCH' });
    const early = scripted(a.review, a.signed.transaction, { slot: SLOT - 1 });
    expect(await reconcileSolanaLendingAttempt(early.rpc, a.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_SLOT_MISMATCH' });
  });
  it('treats a landed failed transaction as divergent (REVERTED) with only the fee charged', async () => {
    const failed = executed(kamino, { err: { InstructionError: [3, { Custom: 6016 }] } });
    const o = await reconcileSolanaLendingAttempt(failed.rpc, failed.run);
    expect(o).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_TRANSACTION_FAILED', transactionFailed: true, found: true, feeLamports: FEE.toString(), assetMoved: null });
  });
  it('refuses the wrong cluster', async () => {
    const a = executed({ marketId: 'jupiter-lend-vault-1', operation: 'borrow', amount: 7_000_000n }, { genesis: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' });
    expect(await reconcileSolanaLendingAttempt(a.rpc, a.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'SOLANA_WRONG_CLUSTER', found: false });
    expect(a.calls.map(c => c.method)).toEqual(['getGenesisHash']);
  });
});

describe('Solana lending reconciliation: inconclusive and absent', () => {
  const kamino: Spec = { marketId: 'kamino-main-usdc', operation: 'supply', amount: 25_000_000n };
  it('keeps RPC and provider failures inconclusive, with closed codes only', async () => {
    const down = executed(kamino, { failing: { getSignatureStatuses: 'fetch failed: connect ECONNREFUSED 10.0.0.1:8899' } });
    expect(await reconcileSolanaLendingAttempt(down.rpc, down.run)).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'KAMINO_LEND_RPC_UNAVAILABLE' });
    const version = executed(kamino, { failing: { getTransaction: 'Transaction version (1) is not supported by the requesting client.' } });
    expect(await reconcileSolanaLendingAttempt(version.rpc, version.run)).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'KAMINO_LEND_TRANSACTION_VERSION_UNSUPPORTED' });
    const legacy = executed(kamino, { version: 'legacy' });
    expect(await reconcileSolanaLendingAttempt(legacy.rpc, legacy.run)).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'KAMINO_LEND_TRANSACTION_VERSION_UNSUPPORTED' });
    const stale = executed(kamino, { statusContextSlot: LANDED });
    expect(await reconcileSolanaLendingAttempt(stale.rpc, stale.run)).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'SOLANA_RPC_STALE_STATUS' });
    const inconsistent = executed(kamino, { statusErr: { InstructionError: [0, 'Custom'] } });
    expect(await reconcileSolanaLendingAttempt(inconsistent.rpc, inconsistent.run)).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'KAMINO_LEND_RPC_INCONSISTENT' });
    const malformed = executed(kamino, { loaded: 'nonsense' });
    expect(await reconcileSolanaLendingAttempt(malformed.rpc, malformed.run)).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'SOLANA_RPC_INVALID' });
  });
  it('treats an omitted lookup resolution as an RPC failure on a lookup-table transaction, never as a divergence', async () => {
    const omitted = executed(kamino, { omitLoaded: true });
    expect(parseMessageV0(parseTransaction(fromBase64(omitted.signed.transaction, 2048)).message).lookups).toHaveLength(1);
    expect(await reconcileSolanaLendingAttempt(omitted.rpc, omitted.run)).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'SOLANA_RPC_INVALID', found: true });
    const partial = executed(kamino, { loaded: { writable: [] } });
    expect(await reconcileSolanaLendingAttempt(partial.rpc, partial.run)).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'SOLANA_RPC_INVALID' });
    const vault = executed({ marketId: 'jupiter-lend-vault-1', operation: 'borrow', amount: 7_000_000n }, { omitLoaded: true });
    expect(await reconcileSolanaLendingAttempt(vault.rpc, vault.run)).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'SOLANA_RPC_INVALID' });
    // A lookup-free Earn transaction may come without it; a reported resolution must still be empty.
    const earn = executed({ marketId: 'jupiter-lend-earn-usdc', operation: 'supply', amount: 10_000_000n }, { omitLoaded: true });
    expect(await reconcileSolanaLendingAttempt(earn.rpc, earn.run)).toMatchObject({ verdict: 'RECONCILED' });
    const extra = executed({ marketId: 'jupiter-lend-earn-usdc', operation: 'supply', amount: 10_000_000n }, { loaded: { writable: [key('elsewhere')], readonly: [] } });
    expect(await reconcileSolanaLendingAttempt(extra.rpc, extra.run)).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_LEND_LOOKUP_MISMATCH' });
  });
  it('waits for finality and for the status index', async () => {
    const confirmed = executed(kamino, { confirmation: 'confirmed' });
    expect(await reconcileSolanaLendingAttempt(confirmed.rpc, confirmed.run)).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'AWAITING_FINALITY', found: true, confirmation: 'confirmed' });
    const noTx = executed(kamino, { transaction: null });
    expect(await reconcileSolanaLendingAttempt(noTx.rpc, noTx.run)).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'AWAITING_FINALITY', found: true });
    const index = executed(kamino, { status: null });
    expect(await reconcileSolanaLendingAttempt(index.rpc, index.run)).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'AWAITING_STATUS_INDEX', found: true, absenceVerified: false });
  });
  it('proves absence at the finalized slot even when the status answer comes from a processed slot whose block is not finalized yet', async () => {
    // An RPC may answer statuses from its processed bank (S = F + 32): a finalized getBlock(S) fails until S finalizes. The proof is anchored at
    // the finalized slot F (S ≥ F is required), so a dropped transaction still expires instead of waiting forever.
    const finalized = LANDED + 40, processed = finalized + 32;
    const dropped = executed(kamino, { status: null, transaction: null, statusContextSlot: processed,
      blocks: { [finalized]: { blockHeight: LVBH + 1, blockTime: 1_795_000_000, parentSlot: finalized - 1, blockhash: BLOCKHASH } } });
    const o = await reconcileSolanaLendingAttempt(dropped.rpc, dropped.run);
    expect(o).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'TRANSACTION_NOT_OBSERVED', found: false, absenceVerified: true,
      absenceProof: { slot: finalized, blockHeight: LVBH + 1, expired: true } });
    expect(dropped.calls.filter(c => c.method === 'getBlock').map(c => c.params[0])).toEqual([finalized]);
    expect(solanaLendingAbsenceDecision(o, LVBH)).toBe('EXPIRED');
    // A status answer behind the finalized slot is stale and proves nothing.
    const stale = executed(kamino, { status: null, transaction: null, statusContextSlot: finalized - 1 });
    expect(await reconcileSolanaLendingAttempt(stale.rpc, stale.run)).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'SOLANA_RPC_STALE_STATUS' });
  });
  it('proves absence only with a null status, no finalized transaction and the finalized block past validity', async () => {
    const statusSlot = LANDED + 40, block = (blockHeight: number) => ({ [statusSlot]: { blockHeight, blockTime: 1_795_000_000, parentSlot: statusSlot - 1, blockhash: BLOCKHASH } });
    const absent = executed(kamino, { status: null, transaction: null, blocks: block(LVBH + 1) });
    const o = await reconcileSolanaLendingAttempt(absent.rpc, absent.run);
    expect(o).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'TRANSACTION_NOT_OBSERVED', found: false, absenceVerified: true,
      absenceProof: { slot: statusSlot, blockHeight: LVBH + 1, expired: true } });
    // The height comes from the block at the finalized slot (no transactions), never from another call's block height.
    expect(absent.calls.find(c => c.method === 'getBlock')?.params).toEqual([statusSlot, { commitment: 'finalized', transactionDetails: 'none', rewards: false,
      maxSupportedTransactionVersion: 0 }]);
    expect(absent.calls.some(c => c.method === 'getBlockHeight')).toBe(false);
    expect(solanaLendingAbsenceDecision(o, LVBH)).toBe('EXPIRED');
    // At or before the last valid height the blockhash can still land: absence is not verified and the service waits.
    const early = executed(kamino, { status: null, transaction: null, blocks: block(LVBH) });
    const pending = await reconcileSolanaLendingAttempt(early.rpc, early.run);
    expect(pending).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'TRANSACTION_NOT_OBSERVED', absenceVerified: false, absenceProof: { blockHeight: LVBH, expired: false } });
    expect(solanaLendingAbsenceDecision(pending, LVBH)).toBe('WAIT');
    // A skipped (or not yet finalized) context slot, or a malformed block, proves nothing: observe again later.
    for (const blocks of [{}, { [statusSlot]: { blockHeight: null } }, { [statusSlot]: null }]) {
      const skipped = executed(kamino, { status: null, transaction: null, blocks });
      const unproven = await reconcileSolanaLendingAttempt(skipped.rpc, skipped.run);
      expect(unproven).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'KAMINO_LEND_ABSENCE_PROOF_UNAVAILABLE', found: false, absenceVerified: false, absenceProof: null });
      expect(solanaLendingAbsenceDecision(unproven, LVBH)).toBe('WAIT');
    }
    // A forged observation cannot expire a run: the decision re-checks the proof against the reviewed validity.
    expect(solanaLendingAbsenceDecision({ found: false, absenceVerified: true, absenceProof: { slot: statusSlot, blockHeight: LVBH, expired: true } }, LVBH)).toBe('WAIT');
    expect(solanaLendingAbsenceDecision({ found: false, absenceVerified: true }, LVBH)).toBe('WAIT');
    expect(solanaLendingAbsenceDecision({ found: true, absenceVerified: false }, LVBH)).toBe('FOUND');
    expect(await solanaLendingAbsenceProof(absent.rpc, statusSlot, LVBH)).toEqual({ slot: statusSlot, blockHeight: LVBH + 1, expired: true });
    expect(await solanaLendingAbsenceProof(absent.rpc, -1, LVBH)).toBeNull();
    expect(solanaLendingObservationDecision(o.found, LVBH, LVBH)).toBe('WAIT');
    expect(solanaLendingObservationDecision(o.found, LVBH + 1, LVBH)).toBe('EXPIRED');
    // No signature yet: nothing to observe and no RPC call.
    const unsigned = executed(kamino);
    expect(await reconcileSolanaLendingAttempt(unsigned.rpc, { review: unsigned.review, attempt: null })).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'TRANSACTION_NOT_OBSERVED', found: false });
    expect(unsigned.calls).toEqual([]);
  });
  it('refuses a Review that no longer matches its registry market', async () => {
    const a = executed(kamino);
    const tampered = { ...a.review, marketId: 'kamino-main-usdt' };
    expect(await reconcileSolanaLendingAttempt(a.rpc, { review: tampered, attempt: a.run.attempt })).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'KAMINO_LEND_REVIEW_INVALID' });
    const product = { ...a.review, product: 'JUPITER_EARN' as const };
    expect(await reconcileSolanaLendingAttempt(a.rpc, { review: product, attempt: a.run.attempt })).toMatchObject({ reason: 'KAMINO_LEND_REVIEW_INVALID' });
    expect(a.calls).toEqual([]);
  });
});

describe('Solana lending reconciliation: position read after landing', () => {
  it.each([
    ['Kamino supply adds collateral', { marketId: 'kamino-main-usdc', operation: 'supply', amount: 25_000_000n }],
    ['Kamino first supply creates the obligation', { marketId: 'kamino-main-sol', operation: 'supply', amount: 1_000_000_000n, firstUse: true }],
    ['Kamino borrow adds debt', { marketId: 'kamino-main-usdc', operation: 'borrow', amount: 5_000_000n }],
    ['Kamino full repay clears the debt', { marketId: 'kamino-main-usdt', operation: 'repay', mode: 'FULL', amount: 25_000_000n, simulated: 20_000_123n }],
    ['Kamino withdraw removes collateral', { marketId: 'kamino-main-usdc', operation: 'withdraw', amount: 10_000_000n }],
    ['Earn supply adds shares', { marketId: 'jupiter-lend-earn-usdc', operation: 'supply', amount: 10_000_000n }],
    ['Earn full withdraw burns every share', { marketId: 'jupiter-lend-earn-sol', operation: 'withdraw', mode: 'FULL', amount: 111_000_000n, simulated: 111_111_111n }],
    ['vault supply adds collateral', { marketId: 'jupiter-lend-vault-1', operation: 'supply', amount: 1_500_000_000n }],
    ['vault borrow adds debt', { marketId: 'jupiter-lend-vault-1', operation: 'borrow', amount: 7_000_000n }],
    ['vault repay reduces debt', { marketId: 'jupiter-lend-vault-2', operation: 'repay', amount: 3_000_000n }],
  ] as [string, Spec][])('reconciles when the re-read position shows it: %s', async (_name, spec) => {
    const a = executed(spec);
    const seen: number[] = [];
    const o = await reconcileSolanaLendingAttempt(a.rpc, a.run, { readPositionAfter: async (_rpc, review, minContextSlot) => { seen.push(minContextSlot); return reread(review); } });
    expect(o).toMatchObject({ verdict: 'RECONCILED', reason: `${a.review.protocol === 'kamino-lend' ? 'KAMINO_LEND' : 'JUPITER_LEND'}_TRANSACTION_AND_POSITION_VERIFIED`,
      positionEffect: 'VERIFIED' });
    expect(o.positionAfter).toEqual(reread(a.review));
    expect(seen).toEqual([LANDED]);
  });
  it('keeps delayed visibility inconclusive and re-observable, never divergent', async () => {
    const a = executed({ marketId: 'kamino-main-usdc', operation: 'supply', amount: 25_000_000n });
    const observe = (read: () => Promise<SolanaLendingPositionView>) => reconcileSolanaLendingAttempt(a.rpc, a.run, { readPositionAfter: read });
    // Lag only: a read below the landed slot (even one showing the pre-transaction state), a view that is not a chain read, a failed or malformed read.
    for (const read of [async () => reread(a.review, { slot: LANDED - 1 }), async () => ({ ...a.review.before, slot: LANDED - 1 }), async () => reread(a.review, { source: 'SIMULATED' }),
      async () => { throw new Error('Minimum context slot has not been reached'); }, async () => null as unknown as SolanaLendingPositionView,
      async () => reread(a.review, { slot: Number.NaN })]) {
      const o = await observe(read);
      expect(o).toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'POSITION_NOT_YET_VISIBLE', found: true, assetMoved: '25000000', positionAfter: null, positionEffect: null });
    }
    // The next observation sees it.
    expect(await observe(async () => reread(a.review))).toMatchObject({ verdict: 'RECONCILED', positionEffect: 'VERIFIED' });
    // A first use whose obligation the lagging read does not show yet is lag too, not another position.
    const first = executed({ marketId: 'kamino-main-sol', operation: 'supply', amount: 1_000_000_000n, firstUse: true });
    expect(await reconcileSolanaLendingAttempt(first.rpc, first.run, { readPositionAfter: async () => ({ ...first.review.before, slot: LANDED - 1 }) }))
      .toMatchObject({ verdict: 'INCONCLUSIVE', reason: 'POSITION_NOT_YET_VISIBLE' });
  });
  it('reconciles on transaction and balances, disclosed, when a read at or after landing cannot isolate the effect', async () => {
    // A chain read at or after the landed slot includes the transaction: never lag. Interest accrued since Review exceeds an exact repay ...
    const repay = executed({ marketId: 'kamino-main-usdt', operation: 'repay', amount: 5_000_000n });
    const before = repay.review.before as Extract<SolanaLendingPositionView, { model: 'KAMINO_OBLIGATION' }>;
    for (const accrued of [6_000_000n, 60_000_000n, 600_000_000n]) {
      const owed = BigInt(before.borrows[0]!.amount) + accrued - 5_000_000n;
      const view = reread(repay.review, { borrows: [{ ...before.borrows[0]!, amount: owed.toString() }], slot: LANDED + 9_000 });
      const o = await reconcileSolanaLendingAttempt(repay.rpc, repay.run, { readPositionAfter: async () => view });
      expect(o).toMatchObject({ verdict: 'RECONCILED', reason: 'KAMINO_LEND_POSITION_EFFECT_NOT_ISOLATED', positionEffect: 'NOT_ISOLATED', assetMoved: '5000000', positionAfter: view });
    }
    // ... the owner's later activity undid a supply (withdrew everything) or a FULL repay (borrowed again) ...
    const supply = executed({ marketId: 'kamino-main-usdc', operation: 'supply', amount: 25_000_000n });
    expect(await reconcileSolanaLendingAttempt(supply.rpc, supply.run, { readPositionAfter: async (_rpc, review) => reread(review, { deposits: [] }) }))
      .toMatchObject({ verdict: 'RECONCILED', reason: 'KAMINO_LEND_POSITION_EFFECT_NOT_ISOLATED', positionEffect: 'NOT_ISOLATED' });
    const full = executed({ marketId: 'kamino-main-usdt', operation: 'repay', mode: 'FULL', amount: 25_000_000n, simulated: 20_000_000n });
    // A FULL repay whose re-read still owes debt is reported with that residual debt, never as fully repaid.
    expect(await reconcileSolanaLendingAttempt(full.rpc, full.run, { readPositionAfter: async () => ({ ...full.review.before, slot: LANDED }) }))
      .toMatchObject({ verdict: 'RECONCILED', reason: 'KAMINO_LEND_REPAID_WITH_RESIDUAL_DEBT', positionEffect: 'RESIDUAL_DEBT', repayOutcome: 'RESIDUAL_DEBT' });
    // ... or vault collateral accrued past an exact withdraw.
    const vault = executed({ marketId: 'jupiter-lend-vault-1', operation: 'withdraw', amount: 1_000_000n });
    const grown = reread(vault.review, { collateral: { mint: vault.review.asset.mint, symbol: 'SOL', decimals: 9, amount: '2000000500' } });
    expect(await reconcileSolanaLendingAttempt(vault.rpc, vault.run, { readPositionAfter: async () => grown }))
      .toMatchObject({ verdict: 'RECONCILED', reason: 'JUPITER_LEND_POSITION_EFFECT_NOT_ISOLATED', positionEffect: 'NOT_ISOLATED' });
    // Still the reviewed position: anything else stays divergent, and the transaction checks still come first.
    expect(await reconcileSolanaLendingAttempt(repay.rpc, repay.run, { readPositionAfter: async (_rpc, review) => reread(review, { obligation: key('another-obligation') }) }))
      .toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_POSITION_MISMATCH' });
    const wrong = scripted(repay.review, repay.signed.transaction, { tokens: { [repay.review.simulationResult.tokens[0]!.account]: { post: 50_000_000n - 5_000_001n } } });
    expect(await reconcileSolanaLendingAttempt(wrong.rpc, repay.run, { readPositionAfter: async (_rpc, review) => reread(review) }))
      .toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_AMOUNT_DELTA_MISMATCH' });
  });
  it('treats another position than the reviewed one as divergent', async () => {
    const a = executed({ marketId: 'kamino-main-usdc', operation: 'borrow', amount: 5_000_000n });
    for (const patch of [{ obligation: key('another-obligation') }, { lendingMarket: key('another-market') }, { model: 'JUPITER_EARN' }]) {
      const o = await reconcileSolanaLendingAttempt(a.rpc, a.run, { readPositionAfter: async (_rpc, review) => reread(review, patch) });
      expect(o).toMatchObject({ verdict: 'DIVERGENT', reason: 'KAMINO_LEND_POSITION_MISMATCH' });
    }
    const vault = executed({ marketId: 'jupiter-lend-vault-1', operation: 'borrow', amount: 7_000_000n });
    for (const patch of [{ vaultId: 2 }, { position: key('other-position') }, { positionMint: key('other-mint') }]) {
      const o = await reconcileSolanaLendingAttempt(vault.rpc, vault.run, { readPositionAfter: async (_rpc, review) => reread(review, patch) });
      expect(o).toMatchObject({ verdict: 'DIVERGENT', reason: 'JUPITER_LEND_POSITION_MISMATCH' });
    }
  });
});

describe('Solana lending reconciliation: repay outcome and residual debt', () => {
  const kaminoDebt = (review: SolanaLendingReview, amount: string | null) => {
    const before = review.before as Extract<SolanaLendingPositionView, { model: 'KAMINO_OBLIGATION' }>;
    return reread(review, { borrows: amount === null ? [] : [{ ...before.borrows[0]!, amount }] });
  };
  it('reports a FULL repay as fully repaid only when the re-read shows no debt left', async () => {
    const full = executed({ marketId: 'kamino-main-usdt', operation: 'repay', mode: 'FULL', amount: 25_000_000n, simulated: 20_000_000n });
    const cleared = await reconcileSolanaLendingAttempt(full.rpc, full.run, { readPositionAfter: async (_rpc, review) => kaminoDebt(review, null) });
    expect(cleared).toMatchObject({ verdict: 'RECONCILED', reason: 'KAMINO_LEND_TRANSACTION_AND_POSITION_VERIFIED', positionEffect: 'VERIFIED', repayOutcome: 'FULLY_REPAID', residualDebt: '0' });
    // Interest accrued past the ceiling: KLend settled min(ceiling, debt) and one base unit (or more) is still owed.
    for (const left of ['1', '4999999']) {
      const residual = await reconcileSolanaLendingAttempt(full.rpc, full.run, { readPositionAfter: async (_rpc, review) => kaminoDebt(review, left) });
      expect(residual).toMatchObject({ verdict: 'RECONCILED', reason: 'KAMINO_LEND_REPAID_WITH_RESIDUAL_DEBT', positionEffect: 'RESIDUAL_DEBT', repayOutcome: 'RESIDUAL_DEBT', residualDebt: left });
    }
    // Without a position read nothing claims the debt is gone.
    expect(await reconcileSolanaLendingAttempt(full.rpc, full.run)).toMatchObject({ verdict: 'RECONCILED', repayOutcome: 'NOT_CONFIRMED', residualDebt: null });
    const vault = executed({ marketId: 'jupiter-lend-vault-1', operation: 'repay', mode: 'FULL', amount: 25_000_000n, simulated: 20_000_001n, maximumSpend: 25_000_000n });
    const left = await reconcileSolanaLendingAttempt(vault.rpc, vault.run, { readPositionAfter: async (_rpc, review) => reread(review, {
      debt: { ...(review.after as Extract<SolanaLendingPositionView, { model: 'JUPITER_VAULT' }>).debt, amount: '12' } }) });
    expect(left).toMatchObject({ reason: 'JUPITER_LEND_REPAID_WITH_RESIDUAL_DEBT', repayOutcome: 'RESIDUAL_DEBT', residualDebt: '12' });
    // A zero-debt read that cannot isolate this operation (here the reviewed before-state is unreadable) is NOT_CONFIRMED, never FULLY_REPAID.
    const vaultBefore = vault.review.before as Extract<SolanaLendingPositionView, { model: 'JUPITER_VAULT' }>;
    const opaque = { ...vault.run, review: { ...vault.review, before: { ...vaultBefore, debt: { ...vaultBefore.debt, amount: 'unknown' } } } };
    const unisolated = await reconcileSolanaLendingAttempt(vault.rpc, opaque, { readPositionAfter: async (_rpc, review) => reread(review, {
      debt: { ...(review.after as Extract<SolanaLendingPositionView, { model: 'JUPITER_VAULT' }>).debt, amount: '0' } }) });
    expect(unisolated).toMatchObject({ verdict: 'RECONCILED', reason: 'JUPITER_LEND_POSITION_EFFECT_NOT_ISOLATED', positionEffect: 'NOT_ISOLATED', repayOutcome: 'NOT_CONFIRMED',
      residualDebt: '0' });
  });
  it('reports an EXACT repay as partial with the debt that remains', async () => {
    const repay = executed({ marketId: 'kamino-main-usdt', operation: 'repay', amount: 5_000_000n });
    const before = repay.review.before as Extract<SolanaLendingPositionView, { model: 'KAMINO_OBLIGATION' }>;
    const owed = (BigInt(before.borrows[0]!.amount) - 5_000_000n).toString();
    expect(await reconcileSolanaLendingAttempt(repay.rpc, repay.run, { readPositionAfter: async (_rpc, review) => kaminoDebt(review, owed) }))
      .toMatchObject({ verdict: 'RECONCILED', positionEffect: 'VERIFIED', repayOutcome: 'PARTIAL', residualDebt: owed });
  });
  it('states a residual debt, or an unconfirmed full repay, in the evidence and never as fully repaid', async () => {
    const full = executed({ marketId: 'kamino-main-usdt', operation: 'repay', mode: 'FULL', amount: 25_000_000n, simulated: 20_000_000n });
    const { journal } = createSolanaLendingRun(full.review, 'MOCKED', NOW);
    const residual = await reconcileSolanaLendingAttempt(full.rpc, full.run, { readPositionAfter: async (_rpc, review) => kaminoDebt(review, '7') });
    const withResidual = buildSolanaLendingEvidence({ id: `kamino-${'a'.repeat(32)}`, review: full.review, journal, provenance: 'MOCKED', ownerInitiated: true, observation: residual, now: NOW });
    expect(withResidual.bundle.reconciliation.limitations.join(' ')).toContain('the position was not fully repaid');
    expect(withResidual.publicExecution).toMatchObject({ repayOutcome: 'RESIDUAL_DEBT', residualDebt: '7' });
    const unread = await reconcileSolanaLendingAttempt(full.rpc, full.run);
    const notConfirmed = buildSolanaLendingEvidence({ id: `kamino-${'b'.repeat(32)}`, review: full.review, journal, provenance: 'MOCKED', ownerInitiated: true, observation: unread, now: NOW });
    expect(notConfirmed.bundle.reconciliation.limitations.join(' ')).toContain('does not show the position as fully repaid');
    // A forged "fully repaid" without a verified zero-debt read is refused.
    expect(() => buildSolanaLendingEvidence({ id: `kamino-${'c'.repeat(32)}`, review: full.review, journal, provenance: 'MOCKED', ownerInitiated: true,
      observation: { ...residual, repayOutcome: 'FULLY_REPAID' }, now: NOW })).toThrow('KAMINO_LEND_EVIDENCE_NOT_RECONCILED');
  });
});

describe('Solana lending evidence', () => {
  async function reconciledRun(spec: Spec, provenance: 'MOCKED' | 'PUBLIC_MAINNET', read: boolean | ((review: SolanaLendingReview) => SolanaLendingPositionView) = true) {
    const a = executed(spec);
    let run = createSolanaLendingRun(a.review, provenance, NOW);
    run = prepareSolanaLendingAttempt({ ...run, authorization: a.review.commitment }, HEIGHT, NOW + 1_000);
    run = solanaLendingTransition(recordSolanaLendingSignature(run, a.signed, NOW + 2_000), 'PENDING', {}, NOW + 3_000);
    const reader = read === true ? reread : read === false ? null : read;
    const observation = await reconcileSolanaLendingAttempt(a.rpc, run, reader ? { readPositionAfter: async (_rpc, review) => reader(review) } : {});
    run = { ...solanaLendingTransition(run, 'CONFIRMED', { reconciled: true }, NOW + 4_000), verdict: 'RECONCILED', observations: [observation] };
    return { a, run, observation };
  }
  it('builds a schema-valid MOCKED Evidence Bundle with the re-read position and debt', async () => {
    const { a, run, observation } = await reconciledRun({ marketId: 'kamino-main-usdc', operation: 'borrow', amount: 5_000_000n }, 'MOCKED');
    const evidence = buildSolanaLendingEvidence({ id: run.id, review: a.review, journal: run.journal, provenance: 'MOCKED', ownerInitiated: true, observation, now: NOW + 5_000 });
    expect(evidence.evidenceClass).toBe('MOCKED');
    expect(evidence.bundle).toMatchObject({ environment: 'MOCKED', outcome: 'RECONCILED', evidenceBundleId: run.id, observedAt: new Date(NOW + 5_000).toISOString() });
    expect(validateArtifact('evidence-bundle', evidence.bundle)).toEqual(evidence.bundle);
    expect(hashArtifactBytes('evidence-bundle', new TextEncoder().encode(JSON.stringify(evidence.bundle)))).toBe(evidence.bundleHash);
    const usdc = { chainId: a.review.chain, address: a.review.asset.mint, decimals: 6 };
    expect(evidence.bundle.reconciliation.debt).toEqual([{ asset: usdc, amount: '25000000' }]);
    expect(evidence.bundle.reconciliation.positions).toEqual([{ asset: usdc, amount: '100000000' }]);
    expect(evidence.bundle.reconciliation.balances).toEqual([{ asset: usdc, amount: '55000000' }]);
    expect(evidence.bundle.reconciliation.fees).toEqual([{ asset: { chainId: a.review.chain, nativeId: 'SOL', decimals: 9 }, amount: FEE.toString() }]);
    expect(evidence.bundle.reconciliation.limitations).toContain(`Position state read after landing at slot ${LANDED}; amounts and prices are Kamino Lend's own on-chain values (protocol oracle prices).`);
    expect(evidence.bundle.reconciliation.limitations).toContain('MOCKED in-process chain double: not a public transaction and not real funds.');
    expect(evidence.publicExecution).toMatchObject({ environment: 'MOCKED', realFunds: false, protocol: 'kamino-lend', operation: 'borrow', actualAmount: '5000000', signature: a.signed.signature });
    // One injected clock across the run's journal (no system-clock entries).
    expect(run.journal.entries.map(e => e.recordedAt).slice(-4)).toEqual([1_000, 2_000, 3_000, 4_000].map(d => new Date(NOW + d).toISOString()));
    // The durable run accepts exactly this evidence.
    validateSolanaLendingRun({ ...run, evidence });
    expect(() => validateSolanaLendingRun({ ...run, evidence: { ...evidence, bundleHash: '0x' + '0'.repeat(64) } })).toThrow('KAMINO_LEND_STORE_CORRUPT');
  });
  it('states honest limitations without a position read, for Earn and for native SOL', async () => {
    const { a, run, observation } = await reconciledRun({ marketId: 'jupiter-lend-earn-sol', operation: 'supply', amount: 2_000_000_000n }, 'MOCKED', false);
    const evidence = buildSolanaLendingEvidence({ id: run.id, review: a.review, journal: run.journal, provenance: 'MOCKED', ownerInitiated: true, observation });
    expect(evidence.bundle.reconciliation).toMatchObject({ positions: [], debt: [], balances: [{ asset: { chainId: a.review.chain, nativeId: 'SOL', decimals: 9 }, amount: observation.owner!.lamportsAfter }] });
    expect(evidence.bundle.reconciliation.limitations).toEqual(expect.arrayContaining(['Position state was not re-read after landing: this evidence proves the transaction and its balance movements only.',
      'Jupiter Lend Earn shares are not collateral and carry no debt.', 'Native SOL movements exclude the network fee and the reviewed account deposits, which are reported separately.']));
  });
  it('discloses a position read that cannot isolate the operation and refuses an invalid clock', async () => {
    const accrued = (review: SolanaLendingReview) => {
      const before = review.before as Extract<SolanaLendingPositionView, { model: 'KAMINO_OBLIGATION' }>;
      return reread(review, { borrows: [{ ...before.borrows[0]!, amount: (BigInt(before.borrows[0]!.amount) + 1_000_000n).toString() }] });
    };
    const { a, run, observation } = await reconciledRun({ marketId: 'kamino-main-usdt', operation: 'repay', amount: 500_000n }, 'MOCKED', accrued);
    expect(observation).toMatchObject({ verdict: 'RECONCILED', positionEffect: 'NOT_ISOLATED' });
    const evidence = buildSolanaLendingEvidence({ id: run.id, review: a.review, journal: run.journal, provenance: 'MOCKED', ownerInitiated: true, observation, now: NOW + 5_000 });
    expect(evidence.bundle.reconciliation.limitations).toContain('That position read does not isolate this operation\'s effect (interest accrued since Review, or the position ' +
      'changed after landing): this evidence proves the transaction and its balance movements only.');
    expect(evidence.publicExecution).toMatchObject({ positionEffect: 'NOT_ISOLATED', reason: 'KAMINO_LEND_POSITION_EFFECT_NOT_ISOLATED' });
    validateSolanaLendingRun({ ...run, evidence });
    const build = (patch: Partial<Parameters<typeof buildSolanaLendingEvidence>[0]>) => () => buildSolanaLendingEvidence({ id: run.id, review: a.review, journal: run.journal,
      provenance: 'MOCKED', ownerInitiated: true, observation, ...patch });
    for (const now of [Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY, 8_640_000_000_000_001]) expect(build({ now }), String(now)).toThrow('KAMINO_LEND_CLOCK_INVALID');
    // A re-read position without its stated effect is not evidence.
    expect(build({ observation: { ...observation, positionEffect: null } })).toThrow('KAMINO_LEND_EVIDENCE_NOT_RECONCILED');
  });
  it('classifies only an owner-initiated reconciled mainnet run as executed evidence', async () => {
    const { a, run, observation } = await reconciledRun({ marketId: 'jupiter-lend-vault-1', operation: 'borrow', amount: 7_000_000n }, 'PUBLIC_MAINNET');
    expect(classifySolanaLendingEvidence({ provenance: 'MOCKED', ownerInitiated: true, observation })).toBe('MOCKED');
    expect(classifySolanaLendingEvidence({ provenance: 'PUBLIC_MAINNET', ownerInitiated: false, observation })).toBe('PUBLIC_READ_ONLY');
    expect(classifySolanaLendingEvidence({ provenance: 'PUBLIC_MAINNET', ownerInitiated: true, observation: { ...observation, verdict: 'INCONCLUSIVE' } })).toBe('PUBLIC_READ_ONLY');
    expect(classifySolanaLendingEvidence({ provenance: 'PUBLIC_MAINNET', ownerInitiated: true, observation: null })).toBe('PUBLIC_READ_ONLY');
    expect(classifySolanaLendingEvidence({ provenance: 'PUBLIC_DEVNET' as never, ownerInitiated: true, observation })).toBe('PUBLIC_READ_ONLY');
    expect(classifySolanaLendingEvidence({ provenance: 'PUBLIC_MAINNET', ownerInitiated: true, observation })).toBe('PUBLIC_EXECUTED');
    const evidence = buildSolanaLendingEvidence({ id: run.id, review: a.review, journal: run.journal, provenance: 'PUBLIC_MAINNET', ownerInitiated: true, observation });
    expect(evidence).toMatchObject({ evidenceClass: 'PUBLIC_EXECUTED', bundle: { environment: 'MAINNET_EXECUTED' }, publicExecution: { realFunds: true } });
    expect(evidence.bundle.reconciliation.positions.map(p => p.amount)).toEqual(['2000000000', '1']);
    expect(evidence.bundle.reconciliation.debt).toEqual([{ asset: { chainId: a.review.chain, address: a.review.asset.mint, decimals: 6 }, amount: '57000000' }]);
    validateSolanaLendingRun({ ...run, evidence });
    // MOCKED evidence is never accepted on a public run, nor the reverse.
    expect(() => validateSolanaLendingRun({ ...run, provenance: 'MOCKED', evidence })).toThrow('JUPITER_LEND_STORE_CORRUPT');
  });
  it('refuses evidence for anything but a reconciled owner-initiated observation of this protocol', async () => {
    const { a, run, observation } = await reconciledRun({ marketId: 'kamino-main-usdc', operation: 'supply', amount: 25_000_000n }, 'MOCKED');
    const build = (patch: Partial<Parameters<typeof buildSolanaLendingEvidence>[0]>) => () => buildSolanaLendingEvidence({ id: run.id, review: a.review, journal: run.journal,
      provenance: 'MOCKED', ownerInitiated: true, observation, ...patch });
    expect(build({ observation: { ...observation, verdict: 'INCONCLUSIVE' } as SolanaLendingObservation })).toThrow('KAMINO_LEND_EVIDENCE_NOT_RECONCILED');
    expect(build({ observation: { ...observation, verdict: 'DIVERGENT' } as SolanaLendingObservation })).toThrow('KAMINO_LEND_EVIDENCE_NOT_RECONCILED');
    expect(build({ ownerInitiated: false })).toThrow('KAMINO_LEND_EVIDENCE_NOT_RECONCILED');
    expect(build({ provenance: 'PUBLIC_DEVNET' as never })).toThrow('KAMINO_LEND_EVIDENCE_PROVENANCE_MISMATCH');
    expect(build({ id: 'jlend-' + 'a'.repeat(32) })).toThrow('KAMINO_LEND_EVIDENCE_ID_INVALID');
    expect(build({ review: { ...a.review, market: key('unknown-market') } })).toThrow('KAMINO_LEND_REVIEW_INVALID');
  });
});
