// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MAYAN-INTEGRATION-001: the Mayan direct FAST_MCTP lifecycle inside the universal router service — the same run, Review,
 * authorization, claims, observation and evidence as Relay; only the provider-specific proofs live here.
 *
 *  Review    official deployments re-checked (pinned program, upgrade authority, Circle proxies and implementations, USDC); FloFi compiles
 *            the exact message from the route (`mayanDirectMessage`), simulates it, and names the one-use CCTP message account. Its key is the
 *            browser's and signs after the wallet (KAN-164) or, without one, exists only inside `buildMayanSolanaSource` and signs here. It is
 *            never stored or logged and controls no funds (it only names the account Circle writes the message to, whose rent the owner pays).
 *  Sign      the owner's wallet adds the owner signature to exactly those bytes (`verifyMayanWalletReturn`: both signatures, same message).
 *  Observe   the finalized owner-signed transaction debits exactly the input (`verifyMayanSourceDebit`).
 *  Settle    Circle's Iris names the message of that source transaction; FloFi rebuilds every field, requires the Base redemption of exactly
 *            that message and attestation by the pinned FastMCTP, and the recipient's net USDC credit at or above the reviewed floor, final.
 *  Mayan's status API and Iris's `destinationMintTxHash` only nominate candidate redemptions; neither is proof by itself.
 * FAST_MCTP direct (hook payload 1) has no refund path: an unredeemed message is a pending settlement that needs attention, never a refund.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { base58Encode, decodeSplTokenAccount, estimateFee, readSolanaAccounts, serializeSignedTransaction, simulateSolanaMessage, solanaMessageHash, toBase64,
  associatedTokenAddress, SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID, SOLANA_SYSTEM_PROGRAM_ID, type SignedSolanaTransaction, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import type { UniversalRoute } from '@defi-workflow-engine/workflow-contracts';
import type { Rpc } from '../public-testnet-service.ts';
import type { UniversalHttp } from './http.ts';
import { mayanOrderMinimum } from './mayan-evm.ts';
import * as evm from './evm-chain.ts';
import { solanaFinalizedTransaction, solanaSimulationFailure } from './solana-chain.ts';
import { bridgeFeeAuthorization, bridgeFeeCeiling } from '../../domain/bridge-fee-authorization.ts';
import type { ProviderStatusHint } from './relay-provider.ts';
import type { DestinationDelivery, RefundRecord, SolanaReviewSource, UniversalReview } from './types.ts';
import { assertMayanDeployments, MAYAN_EVM_FAST_MCTP, MAYAN_CCTP, MAYAN_FAST_MCTP_PROGRAM, MAYAN_PROGRAM_PIN, MAYAN_SOURCE_USDC, mayanDestination, mayanDirectMessage,
  mayanInitBridgeLedger, mayanWalletHandoff, verifyMayanDirectDelivery, verifyMayanSourceDebit, verifyMayanWalletReturn, type MayanSigningReview } from './mayan-cctp.ts';

const fail = (code: string, cause?: unknown): never => { throw new Error(code, cause === undefined ? undefined : { cause }); };
const SPL = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
/** Measurement ceiling for the four Mayan instructions (ATA, transfer, ledger, CCTP burn); the reviewed limit is the measured use plus margin. */
const MEASURE_UNITS = 600_000;
/** The reviewed fee of a direct deposit (two signatures) and the most it authorizes. Only where the owner signs first: a message another key already signed cannot change at all. */
export function mayanDirectFees(units: number, computeUnitPrice: string, spare: bigint, signsAfterWallet: boolean): { fee: bigint; maximumFee: bigint } {
  const fee = BigInt(estimateFee(units, computeUnitPrice, '10000'));
  return { fee, maximumFee: signsAfterWallet ? bridgeFeeCeiling(BigInt(estimateFee(MEASURE_UNITS, computeUnitPrice, '10000')), fee, spare) : fee };
}
export const MAYAN_DELIVERY_PROOF = 'MAYAN_CCTP_V2_V1' as const;

export type MayanReviewFields = { readonly messageAccount: string; readonly ledger: string; readonly randomKey: number; readonly redeemFee: string };
type OrderData = { ledger?: unknown; ledgerSeed?: unknown; redeemFee?: unknown; circleMaxFee?: unknown; destinationDomain?: unknown; mode?: unknown;
  order?: { tokenOut?: unknown; amountOutMin?: unknown; refundFee?: unknown; deadline?: unknown } };
const u64 = (v: unknown) => typeof v === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(v) ? BigInt(v) : null;

/** The route's own Mayan terms, re-derived: the instruction, ledger, order identity and contracts must be exactly FloFi's construction. */
export function mayanRouteTerms(route: UniversalRoute) {
  const o = route.order.orderData as OrderData;
  if (route.provider !== 'mayan' || route.order.kind !== 'MAYAN_FAST_MCTP_V1' || route.source.ecosystem !== 'SOLANA' || !Number.isInteger(o.ledgerSeed) ||
      typeof o.redeemFee !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(o.redeemFee) || o.circleMaxFee !== '0' || route.inputToken.address !== MAYAN_SOURCE_USDC ||
      route.order.solver !== MAYAN_EVM_FAST_MCTP || route.order.depository !== MAYAN_FAST_MCTP_PROGRAM) return fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
  // BUILD-FLOFI-MULTICHAIN-COVERAGE-001: the destination (Base, Arbitrum One or Ethereum), its domain and its native USDC, all from the pinned table.
  let destination: ReturnType<typeof mayanDestination>;
  try { destination = mayanDestination(route.destinationChain); } catch { return fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID'); }
  // An order (auction) delivers its own output token, at least its on-chain minimum (8 decimals at most); a bridge delivers the destination's USDC.
  const order = o.mode === 'FAST_MCTP_ORDER' && o.order ? { tokenOut: String(o.order.tokenOut), amountOutMin: u64(o.order.amountOutMin) ?? fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID'),
    refundFee: u64(o.order.refundFee) ?? fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID'), deadline: u64(o.order.deadline) ?? fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID') } : undefined;
  if (o.mode !== undefined && o.mode !== 'FAST_MCTP_BRIDGE' && !order) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
  const outOk = order ? route.minimumOutput === mayanOrderMinimum(order.amountOutMin, route.outputToken.decimals).toString() &&
      (route.outputToken.kind === 'NATIVE' ? BigInt('0x' + order.tokenOut) === 0n : route.outputToken.address!.toLowerCase().slice(2).padStart(64, '0') === order.tokenOut) &&
      route.order.refunds.length === 1 && route.order.refunds[0]!.chainId === route.destinationChain && route.order.refunds[0]!.recipient === route.recipient &&
      route.order.refunds[0]!.currency === destination.usdc
    : route.outputToken.address?.toLowerCase() === destination.usdc && route.order.refunds.length === 0;
  if (!outOk || (o.destinationDomain !== undefined && o.destinationDomain !== destination.domain)) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
  const terms = { owner: route.depositor, recipient: route.recipient, randomKey: o.ledgerSeed as number, amount: BigInt(route.inputAmount),
    minimum: BigInt(route.minimumOutput), redeemFee: BigInt(o.redeemFee as string), maxFee: MAYAN_CCTP.circleMaxFee, destination: destination.chain, ...order ? { order } : {} };
  let init: ReturnType<typeof mayanInitBridgeLedger>;
  try { init = mayanInitBridgeLedger(terms); } catch { return fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID'); }
  const ix = route.source.instruction;
  if (ix.programId !== init.programId || ix.data !== '0x' + init.data.toString('hex') || o.ledger !== init.ledger ||
      JSON.stringify(ix.accounts) !== JSON.stringify(init.accounts)) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
  return { ...terms, ledger: init.ledger };
}
/** The exact signing intent of a Mayan Review (route terms plus the message account, blockhash and compute budget the Review compiled). */
export function mayanIntentOf(review: UniversalReview): MayanSigningReview {
  const src = review.source as SolanaReviewSource, m = src.mayan ?? fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
  const terms = mayanRouteTerms(review.route);
  if (m.ledger !== terms.ledger || m.randomKey !== terms.randomKey || m.redeemFee !== terms.redeemFee.toString()) fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
  return { owner: terms.owner, messageAccount: m.messageAccount, blockhash: src.blockhash, randomKey: terms.randomKey, recipient: terms.recipient, amount: terms.amount,
    minimum: terms.minimum, redeemFee: terms.redeemFee, maxFee: terms.maxFee, ...terms.destination === 'eip155:8453' ? {} : { destination: terms.destination },
    ...'order' in terms && terms.order ? { order: terms.order } : {},
    computeUnitLimit: src.computeUnitLimit,
    ...src.computeUnitPrice !== '0' ? { computeUnitPrice: src.computeUnitPrice } : {}, message: src.message, ...m.signsAfterWallet ? { signsAfterWallet: true as const, authorizedFee: bridgeFeeAuthorization(src) } : {} };
}

/** Official deployments (Solana program and loader state, the destination's FastMCTP, Circle proxies and implementations, USDC) at current state. */
export async function assertMayanAdmission(solana: SolanaRpc, base: Rpc, destination = 'eip155:8453'): Promise<void> {
  try {
    const [slot, block] = await Promise.all([solana('getSlot', [{ commitment: 'finalized' }]), base('eth_blockNumber', [])]);
    if (!Number.isSafeInteger(slot) || typeof block !== 'string') fail('UNIVERSAL_RPC_INVALID');
    await assertMayanDeployments(solana, base, evm.tag(evm.quantity(block)), slot as number, destination);
  } catch (cause) {
    const code = cause instanceof Error ? cause.message : '';
    // A read that failed is unavailability; anything the pins refused is an unexpected contract.
    if (/^(PUBLIC_RPC_|SOLANA_RPC_|UNIVERSAL_RPC_)/.test(code)) throw cause;
    fail('UNIVERSAL_UNEXPECTED_CONTRACT');
  }
}

/**
 * Compiles and simulates the exact Mayan transaction of a route. Returns the Review's Solana source. `browserAccount` (KAN-164): the address of a one-use
 * key the owner's browser holds, which signs after their wallet. Without one (a caller that has no such key) the account is made and signs here.
 */
export async function buildMayanSolanaSource(solana: SolanaRpc, route: UniversalRoute, computeUnitPrice: string, browserAccount?: string): Promise<{ source: SolanaReviewSource; networkFee: string }> {
  const terms = mayanRouteTerms(route), owner = terms.owner;
  const ownerToken = associatedTokenAddress(owner, MAYAN_SOURCE_USDC, SPL, SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID);
  const before = await readSolanaAccounts(solana, browserAccount === undefined ? [owner, ownerToken] : [owner, ownerToken, browserAccount]);
  // The deposit creates this account, and its proof says so: one that already exists could be sent and never reconciled.
  if (before.accounts[2]) fail('UNIVERSAL_MESSAGE_ACCOUNT_INVALID');
  const ownerAccount = before.accounts[0] ?? fail('UNIVERSAL_OWNER_NOT_WALLET', { ownerAccount: 'ABSENT' });
  if (ownerAccount.owner !== SOLANA_SYSTEM_PROGRAM_ID || ownerAccount.data.length) fail('UNIVERSAL_OWNER_NOT_WALLET', { ownerAccount: 'NOT_A_WALLET' });
  const tokenAccount = before.accounts[1];
  const balance = tokenAccount && tokenAccount.owner === SPL && tokenAccount.data.length >= 165 ? decodeSplTokenAccount(tokenAccount.data, false).amount : 0n;
  if (balance < terms.amount) fail('UNIVERSAL_INSUFFICIENT_TOKEN');
  const latest = await solana('getLatestBlockhash', [{ commitment: 'confirmed' }]) as { value?: { blockhash?: unknown; lastValidBlockHeight?: unknown } } | null;
  const blockhash = typeof latest?.value?.blockhash === 'string' ? latest.value.blockhash : fail('SOLANA_RPC_INVALID');
  const lastValidBlockHeight = Number.isSafeInteger(latest?.value?.lastValidBlockHeight) ? latest!.value!.lastValidBlockHeight as number : fail('SOLANA_RPC_INVALID');
  // The one-use CCTP message account (swap-sdk `cctpMessage = Keypair.generate()`): the browser's, or created here, used for one signature, dropped.
  const own = browserAccount === undefined ? generateKeyPairSync('ed25519') : null;
  const messageAccount = browserAccount ?? base58Encode(Buffer.from(own!.publicKey.export({ format: 'jwk' }).x!, 'base64url'));
  const intent = { ...terms, messageAccount, blockhash, ...computeUnitPrice !== '0' ? { computeUnitPrice } : {} };
  const keys = [owner, ownerToken, messageAccount];
  const simulate = async (units: number) => {
    try { return await simulateSolanaMessage(solana, mayanDirectMessage({ ...intent, computeUnitLimit: units }), keys, 'UNIVERSAL'); }
    catch (cause) { return fail(solanaSimulationFailure(cause), cause); }
  };
  const measured = await simulate(MEASURE_UNITS);
  const units = Math.min(MEASURE_UNITS, Math.ceil(measured.unitsConsumed * 1.2) + 5_000);
  const message = mayanDirectMessage({ ...intent, computeUnitLimit: units }), simulated = await simulate(units);
  const after = simulated.accounts[1], ownerAfter = simulated.accounts[0]?.lamports ?? 0n;
  const debit = balance - (after && after.data.length >= 165 ? decodeSplTokenAccount(after.data, false).amount : 0n);
  if (debit !== terms.amount || !simulated.accounts[2] || simulated.accounts[2].lamports <= 0n) fail('UNIVERSAL_SIMULATED_DEBIT_MISMATCH');
  // Two signatures (owner and message account) plus the priority fee; rent of the ledger, its token account and the CCTP message account.
  const rent = ownerAccount.lamports > ownerAfter ? ownerAccount.lamports - ownerAfter : 0n, { fee, maximumFee } = mayanDirectFees(units, computeUnitPrice, ownerAccount.lamports - rent, !own);
  if (ownerAccount.lamports < fee + rent) fail('UNIVERSAL_INSUFFICIENT_SOL_FOR_FEES');
  const partial = toBase64(serializeSignedTransaction([null, own ? new Uint8Array(sign(null, message, own.privateKey)) : null], message));
  const review = { ...intent, computeUnitLimit: units, message: toBase64(message), ...own ? {} : { signsAfterWallet: true as const } };
  mayanWalletHandoff(review, partial); // the exact bytes the wallet will see, verified before they are saved
  const source: SolanaReviewSource = { ecosystem: 'SOLANA', slot: before.slot, balance: balance.toString(), lamports: ownerAccount.lamports.toString(),
    program: { id: MAYAN_PROGRAM_PIN.id, programData: MAYAN_PROGRAM_PIN.programData, authority: MAYAN_PROGRAM_PIN.authority, deploymentSlot: MAYAN_PROGRAM_PIN.deploymentSlot },
    message: review.message, messageHash: solanaMessageHash(message), unsignedTransaction: partial, blockhash, lastValidBlockHeight, computeUnitLimit: units,
    computeUnitPrice, estimatedFeeLamports: fee.toString(), maximumFeeLamports: maximumFee.toString(), vaultTokenCreationLamports: rent.toString(),
    simulation: { provenance: 'TRANSACTION_SIMULATION', method: 'simulateTransaction', slot: before.slot, unitsConsumed: simulated.unitsConsumed, orderId: route.order.orderId,
      ownerDebit: debit.toString(), notSimulated: ['DESTINATION_DELIVERY', 'SOLVER_BEHAVIOUR', 'REFUND'] },
    mayan: { messageAccount, ledger: terms.ledger, randomKey: terms.randomKey, redeemFee: terms.redeemFee.toString(), ...own ? {} : { signsAfterWallet: true as const } } };
  return { source, networkFee: (maximumFee + rent).toString() };
}

/** The exact two-slot bytes the wallet receives: the Review's message, the owner's slot empty, and the message account's signature or, when it signs last, its empty slot. */
export function assertMayanHandoff(review: UniversalReview): void {
  mayanWalletHandoff(mayanIntentOf(review), (review.source as SolanaReviewSource).unsignedTransaction);
}
/** The signed bytes, verified: the reviewed message (`verifyMayanWalletReturn`), and both signatures valid over it. */
export function mayanSignedTransaction(review: UniversalReview, signed: string): SignedSolanaTransaction {
  const src = review.source as SolanaReviewSource;
  try { return verifyMayanWalletReturn(mayanIntentOf(review), src.unsignedTransaction, signed); }
  catch (cause) {
    if (cause instanceof Error && cause.message === 'UNIVERSAL_ROUTE_TRANSACTION_INVALID') throw cause;
    return fail('UNIVERSAL_TRANSACTION_CHANGED');
  }
}

/** The finalized source transaction: its bytes are the submitted ones; a failed transaction is a revert; a landed one debits exactly the input. */
export async function mayanSourceLanded(solana: SolanaRpc, review: UniversalReview, signature: string, signed: string):
  Promise<{ status: 'FINALIZED'; slot: number; timestamp: number | null; ownerDebit: bigint; fee: bigint; contentHash: string } | { status: 'REVERTED'; slot: number; fee: bigint } | null> {
  const t = await solanaFinalizedTransaction(solana, signature);
  if (!t) return null;
  if (toBase64(t.bytes) !== signed) fail('UNIVERSAL_TRANSACTION_MISMATCH');
  if (t.err !== null) return { status: 'REVERTED', slot: t.slot, fee: t.fee };
  const intent = mayanIntentOf(review);
  try {
    const debit = await verifyMayanSourceDebit(solana, intent, (review.source as SolanaReviewSource).unsignedTransaction, signed);
    if (!debit) return null;
    return { status: 'FINALIZED', slot: debit.slot, timestamp: t.blockTime, ownerDebit: debit.amount, fee: t.fee, contentHash: t.contentHash };
  } catch (cause) {
    if (cause instanceof Error && /^MAYAN_/.test(cause.message)) fail('UNIVERSAL_OWNER_DEBIT_MISMATCH');
    throw cause;
  }
}

export type MayanDeliveryResult = { delivery: DestinationDelivery; nonce: string } | { refund: RefundRecord; nonce: string } | { divergent: string } | { waiting: string };
/**
 * The destination redemption of this run's exact CCTP message, proven on the destination at its safe head (FloFi's settlement finality). Candidates: Circle's `destinationMintTxHash` and
 * Mayan's reported redeem hash. `claim` reserves the nonce and the delivery transaction for this run only (no duplicate settlement).
 */
export async function findMayanDelivery(deps: { solana: SolanaRpc; base: Rpc; circle: Pick<UniversalHttp, 'get'>; iris: string },
  review: UniversalReview, sourceSignature: string, signed: string, hint: ProviderStatusHint | null,
  claim: (nonce: string, hash: string) => Promise<boolean>): Promise<MayanDeliveryResult> {
  const intent = mayanIntentOf(review), partial = (review.source as SolanaReviewSource).unsignedTransaction;
  const verify = (hash: string | null) => verifyMayanDirectDelivery(deps.solana, deps.base, deps.circle, intent, partial, signed, hash, deps.iris);
  let attested: Awaited<ReturnType<typeof verify>>;
  try { attested = await verify(null); }
  catch (cause) { return classify(cause, true); }
  if (attested.kind === 'SOURCE_PENDING') return { waiting: 'UNIVERSAL_AWAITING_SOURCE_FINALITY' };
  if (attested.kind === 'ATTESTATION_PENDING') return { waiting: 'UNIVERSAL_ATTESTATION_PENDING' };
  if (attested.debit.signature !== sourceSignature) return { divergent: 'UNIVERSAL_TRANSACTION_MISMATCH' };
  const candidates = [...new Set([...'destinationMintTxHash' in attested && attested.destinationMintTxHash ? [attested.destinationMintTxHash] : [],
    ...hint?.source === 'mayan.status' ? [...hint.destinationTxHashes, ...hint.refundTxHashes] : []])].filter(h => /^0x[0-9a-f]{64}$/.test(h)).slice(0, 8);
  let waiting = 'UNIVERSAL_DESTINATION_PENDING';
  for (const hash of candidates) {
    let found: Awaited<ReturnType<typeof verify>>;
    try { found = await verify(hash); }
    catch (cause) {
      const result = classify(cause, false);
      if ('divergent' in result) return result;
      if (result.waiting !== 'UNIVERSAL_DELIVERY_NOT_THIS_MESSAGE') waiting = result.waiting;
      continue;
    }
    if (found.kind !== 'DELIVERED' && found.kind !== 'REFUNDED') continue;
    if (!await claim(found.nonce, hash)) return { divergent: 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN' };
    const block = await deps.base('eth_getBlockByNumber', [evm.tag(BigInt(found.delivery.blockNumber)), false]);
    if (!evm.isObject(block) || evm.hex(block.hash) !== found.delivery.blockHash) return { waiting: 'UNIVERSAL_DESTINATION_PENDING' };
    // An order its auction did not fulfil is refunded to the recipient in the destination's USDC (minus Mayan's refund fee).
    if (found.kind === 'REFUNDED') return { nonce: found.nonce, refund: { chainId: review.route.destinationChain, transactionHash: hash, recipient: review.route.recipient,
      token: mayanDestination(review.route.destinationChain).usdc, amount: found.delivery.amount.toString() } };
    return { nonce: found.nonce, delivery: { chainId: review.route.destinationChain, transactionHash: hash, position: { kind: 'BLOCK', height: found.delivery.blockNumber },
      blockHash: found.delivery.blockHash, timestamp: Number(evm.quantity(block.timestamp)), recipient: review.route.recipient,
      token: review.route.outputToken.kind === 'NATIVE' ? 'native' : review.route.outputToken.address!,
      amount: found.delivery.amount.toString(), orderBound: true, orderProof: MAYAN_DELIVERY_PROOF, discoveredBy: 'PROVIDER_HINT',
      contentHash: '0x' + evm.sha256Hex(JSON.stringify({ nonce: found.nonce, message: found.message, attestation: found.attestation, hash })), final: true } };
  }
  return { waiting };
}
/** Read failures stay temporary; inconsistent protocol evidence is a divergence; a candidate that redeems another message is skipped. */
function classify(cause: unknown, attestation: boolean): { divergent: string } | { waiting: string } {
  const code = cause instanceof Error ? cause.message : '';
  if (/^(PUBLIC_RPC_|SOLANA_RPC_|UNIVERSAL_RPC_|EVM_OBSERVATION_)/.test(code)) throw cause;
  if (/^UNIVERSAL_PROVIDER_/.test(code)) return { waiting: 'UNIVERSAL_ATTESTATION_UNAVAILABLE' };
  if (code === 'MAYAN_DESTINATION_NOT_FINAL') return { waiting: 'UNIVERSAL_AWAITING_FINALITY' };
  if (code === 'MAYAN_ATTESTATION_MISMATCH') return { waiting: 'UNIVERSAL_DELIVERY_NOT_THIS_MESSAGE' };
  if (code === 'UNIVERSAL_UNEXPECTED_CONTRACT') return { waiting: 'UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE' };
  if (code === 'MAYAN_MESSAGE_MISMATCH' || code === 'MAYAN_BURN_MISMATCH' || code === 'MAYAN_SOURCE_DEBIT_INVALID' || code === 'MAYAN_WALLET_SIGNATURE_INVALID')
    return { divergent: 'UNIVERSAL_MAYAN_EVIDENCE_MISMATCH' };
  if (code === 'MAYAN_MINT_MISMATCH') return { divergent: 'UNIVERSAL_DELIVERY_BELOW_MINIMUM' };
  // An unreadable Iris answer is unavailability; a redemption of this exact message that fails its checks is a divergence.
  return attestation ? { waiting: 'UNIVERSAL_ATTESTATION_UNAVAILABLE' } : { divergent: 'UNIVERSAL_DELIVERY_RECIPIENT_MISMATCH' };
}
