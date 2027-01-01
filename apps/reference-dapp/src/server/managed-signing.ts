// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTH-WALLETS-001: resolves a FloFi Wallet signing request to the one reviewed FloFi attempt it may sign (spec §2, §3).
 *
 * The product origin carries a nonce script policy, and Privy trusts its page code. The server gate must still verify every requested
 * byte rather than trusting the page's interpretation of router or program calldata. The request names its run (`{flow, runId}`) and this resolver, given that run as the run's own
 * service loaded it, accepts the bytes only when ALL of these hold:
 *  - the flow is one FloFi can bind (`SIGNING_FLOWS`), else `FLOFI_WALLET_FLOW_NOT_SUPPORTED`;
 *  - the run is pending and authorized for its current Review, and its attempt is the pre-wallet one (PREPARED, or SUBMITTING after the
 *    durable handoff) with no signature or hash recorded yet;
 *  - the attempt's owner is a managed wallet saved to this FloFi account (the caller's `managed` check);
 *  - the bytes equal the attempt's exactly: Solana the reviewed message (legacy or v0) and its signature slots; EVM chainId, from, to, value, data and gas, plus nonce and fees
 *    wherever the attempt binds them. Where FloFi's managed provider filled them (non-strict catalog swaps), the nonce must be the owner's
 *    pending nonce and the fee cap must stay within a bound of the network's current fees, so two signatures can never both be valid;
 *  - the Review has not expired.
 * The summary is built from the server's Review only (amounts, minimum received, recipients, fees, expiry), never from request fields.
 * Nothing here signs, broadcasts or writes; claims (one signature and one broadcast per attempt) are the caller's.
 */
import { aaveReserveProfile, EVM_NETWORKS as EVM_PROFILES, JUPITER_PERPS_MAINNET, JUPITER_SOLANA_MAINNET, routerProfileFor, SOLANA_MAINNET_TRANSFER } from '@defi-workflow-engine/action-registry';
import { base58Encode, circlePaymaster, eip712, erc4337, erc7710, parseRlpInteger, parseSolanaWire, rlpBytes, rlpDecode, rlpList, solanaSignerSlot, verifyEd25519 } from '@defi-workflow-engine/reference-compiler';
import { circleFactsOf, circleGasPayment, circleOperationTypedData, circlePermitOf, circleUpgradeAuthorization, circleUserOpHash,
  type CircleFacts } from '../user-funded/circle-facts.ts';
import { firstUseFactsOf, firstUseMaxCost, isFirstUse, stagedFactsOf, stagedOperationOf, type StagedFacts } from '../user-funded/first-use-facts.ts';
import { delegatedCode, ownBatchOf, ownBatchTransaction, OWN_BATCH_SEND_MARGIN_MS } from '../user-funded/own-batch.ts';
import { mayanAuctionLines } from '../domain/financial-observation.ts';
import { workflowRequirement } from '../delegation/steps.ts';
import { evmCallsOf, NATIVE, type EvmGroupCalls } from '../user-funded/evm-calls.ts';
import { plannedSteps } from '../user-funded/planned.ts';
import { assertSolanaBatchArtifact, isSolanaBatchPrepared, type SolanaGroupTx } from '../user-funded/groups.ts';
import { assertSolanaStepArtifact, isSolanaStepPrepared } from '../user-funded/solana-step.ts';
import type { ManagedEvmTransaction } from './managed-evm-transaction.ts';
import { CIRCLE_OPERATION_CANCELLED, CIRCLE_OPERATION_NUMBER_USED } from '../workflow-runs/state-machine.ts';
import { reviewedSwapRequest, sameSwapRequest } from '../domain/public-testnet-swap.ts';
import { FLOFI_WALLET_EVM_CHAIN_IDS, isSigningFlow, isWalletBatchFlow, OPERATION_REVOKE_GAS, parseSignedAuthorization, SIGNING_FLOWS, type SigningContext, type SigningFlow, type SigningSummary } from '../wallet/flofi-signing.ts';
import type { WalletEcosystem } from '../wallet/wallet-registry.ts';
import type { JupiterRecord } from './jupiter-service.ts';
import type { SolanaTransferRecord } from './solana-transfer-service.ts';
import type { TransferRecord } from './robinhood-transfer-service.ts';
import type { PublicAttempt, PublicRun } from './public-testnet-service.ts';
import type { EvmReviewSource, UniversalRecord, SolanaReviewSource } from './universal-router/types.ts';
import type { RouterRecord } from './router-service.ts';
import type { SupplyRecord } from './supply-service.ts';
import type { UniswapLiquidityRecord } from './uniswap-liquidity-service.ts';
import type { UniswapPositionRecord } from './uniswap-position-service.ts';
import type { SolanaLendingRecord } from './solana-lending-service.ts';
import type { OrcaLiquidityRecord } from './orca-liquidity-service.ts';
import type { JupiterPerpsRecord } from './jupiter-perps-service.ts';
import { lendingEip1559Transaction } from '../wallet/flofi-lending-transaction.ts';
import { universalNetworkOfChain, SOLANA_MAINNET } from '@defi-workflow-engine/workflow-contracts';
import { nativeUnitOf, nativeCoinOf } from '../domain/network-registry.ts';

export { decodeSignedEip1559, type ManagedEvmTransaction } from './managed-evm-transaction.ts';

export type ManagedSigningRequest = { readonly ecosystem: 'evm'; readonly tx: ManagedEvmTransaction }
  /**
   * `wire`: the exact wire transaction the wallet was asked to sign, which every flow compares with its Review's. `presigned`: a slot already carries
   * a co-signer's signature (Mayan's message account, Jupiter Perps' API signer); only the flows that reviewed that signature bind such bytes.
   */
  | { readonly ecosystem: 'solana'; readonly message: Uint8Array; readonly chain?: 'solana:mainnet'; readonly address?: string; readonly wire: Uint8Array;
    readonly presigned?: boolean }
  /** BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: `eth_signTypedData_v4` of a reviewed 0x Gasless attempt (its trade or its gasless approval). */
  | { readonly ecosystem: 'evm-typed-data'; readonly address: string; readonly typedData: eip712.TypedData }
  /** Owner requirement (FloFi Wallet + Circle): an EIP-7702 authorization tuple of a reviewed Circle-paid group's upgrade. */
  | { readonly ecosystem: 'evm-authorization'; readonly address: string; readonly authorization: { readonly chainId: number; readonly contractAddress: string; readonly nonce: bigint } };
export type ManagedSigningDeps = {
  /** The run as its own service's `status` returns it; throws (any error) when it cannot be read. */
  readonly load: (flow: SigningFlow, runId: string) => Promise<unknown>;
  /** Whether `address` is a managed wallet saved to the requesting FloFi account. */
  readonly managed: (ecosystem: WalletEcosystem, address: string) => boolean | Promise<boolean>;
  /** EVM reads for provider-filled fields (non-strict catalog swaps); absent ⇒ such requests fail closed. */
  readonly pendingNonce?: (chainId: number, address: string) => Promise<bigint>;
  readonly fees?: (chainId: number) => Promise<{ readonly maxFeePerGas: bigint; readonly maxPriorityFeePerGas: bigint }>;
  /** MASTER-002 (P01): the code at an address now (`eth_getCode`, latest); absent: a FloFi Wallet batch is refused. */
  readonly accountCode?: (chainId: number, address: string) => Promise<string>;
  /** Why FloFi could not send a transaction on this network for its owner (its gates are off), or null. Read before a signature is claimed. */
  readonly broadcastRefusal?: (chainId: number) => Promise<string | null>;
  readonly now?: () => number;
  /**
   * Broadcast of signed bytes only: the nonce and fees FloFi Wallet filled were bounded against the network when the relay granted this
   * attempt's single signature, so they are not re-derived from a newer read (a fee move after signing must not drop a valid signature).
   * Every field the attempt binds, the owner and the expiry are still checked.
   */
  readonly filledBoundedAtSigning?: boolean;
};
/** A matched attempt: what FloFi Wallet shows, and the identity the caller claims once (signature, broadcast). */
export type ManagedSigningMatch = { readonly summary: SigningSummary; readonly attempt: string; readonly owner: string; readonly expiresAtMs: number;
  /** EVM only: the attempt's chain and the exact fields FloFi will broadcast (the request's, after every check). */
  readonly evm?: { readonly chainId: number; readonly tx: ManagedEvmTransaction };
  /** Typed data only: the reviewed EIP-712 digest the signature must recover against (FloFi relays it itself, after verifying it again). */
  readonly typedData?: { readonly digest: string; readonly kind: 'approval' | 'trade' | 'permit' | 'operation' };
  /** Owner requirement: the EIP-7702 authorization digest of a reviewed Circle upgrade (the signature must recover to the owner against it). */
  readonly authorization?: { readonly digest: string; /** MASTER-003 (P02): the chain FloFi sends the upgrading transaction on (a first batch only). */ readonly chainId?: number };
  /** MASTER-002 (P01): the exact preparation of a workflow run's batch this transaction belongs to: FloFi records it there before it sends it. */
  readonly batch?: { readonly groupIndex: number; readonly preparationId: string } };
export type ManagedSigningResult = { readonly ok: true; readonly value: ManagedSigningMatch } | { readonly ok: false; readonly code: string };

/** The fee cap a provider-filled request may carry, as a multiple of the network's current suggestion. */
export const FILLED_FEE_BOUND = 4n;
const EVM_NETWORKS: Readonly<Record<string, { readonly chainId: number; readonly network: string }>> = Object.freeze({
  robinhood: { chainId: 4663, network: 'Robinhood Chain' }, base: { chainId: 8453, network: 'Base' },
  arbitrum: { chainId: 42161, network: 'Arbitrum' }, ethereum: { chainId: 1, network: 'Ethereum' } });
const evmNetworkOf = (flow: SigningFlow) => EVM_NETWORKS[flow.split('-')[0]!] ?? null;
const ADDRESS = /^0x[0-9a-f]{40}$/, HEX = /^0x(?:[0-9a-f]{2})*$/;
const refuse = (code: string): ManagedSigningResult => ({ ok: false, code });
const NO_MATCH = 'FLOFI_WALLET_NO_MATCHING_REVIEW';
/** BUILD-FLOFI-AVALANCHE-001: a bridge FloFi Wallet signs lands where FloFi Wallet can sign again, so its owner can always move what arrives. Solana and Bitcoin keep their own rules. */
const landsWhereItSigns = (chain: string): boolean => !chain.startsWith('eip155:') || FLOFI_WALLET_EVM_CHAIN_IDS.has(Number(chain.slice(7)));
const record = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const big = (value: unknown): bigint | null => {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'string' && /^(?:0x[0-9a-fA-F]{1,64}|0|[1-9][0-9]{0,77})$/.test(value)) return BigInt(value);
  return null;
};
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);
const fromBase64 = (value: unknown): Uint8Array | null => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  try { return new Uint8Array(Buffer.from(value, 'base64')); } catch { return null; }
};
/** Base units as a decimal string: no rounding, no float. */
export function units(amount: unknown, decimals: number, symbol: string): string | null {
  const value = big(amount);
  if (value === null || value < 0n || !Number.isInteger(decimals) || decimals < 0 || decimals > 36) return null;
  const padded = value.toString().padStart(decimals + 1, '0'), whole = decimals ? padded.slice(0, -decimals) : padded;
  const fraction = decimals ? padded.slice(-decimals).replace(/0+$/, '') : '';
  return `${whole}${fraction ? `.${fraction}` : ''} ${symbol}`.trim();
}
/** Said beside a fee where the network charges for posting to Ethereum on top of gas × price: there the line is not the whole maximum. */
const l1Beside = (chainId: number): string => EVM_PROFILES.of(chainId)?.fees.model === 'OP_STACK' ? ' before the L1 data fee' : '';
/** Base units of the coin of an EVM network, as the person reads them before signing. */
const nativeUnits = (chainId: number, amount: unknown): string | null => { const coin = nativeUnitOf(chainId); return units(amount, coin.decimals, coin.symbol); };
const percent = (bps: unknown) => typeof bps === 'number' && Number.isSafeInteger(bps) && bps >= 0 && bps <= 10_000 ? `${(bps / 100).toFixed(2)}%` : null;
const short = (value: string) => value.length > 14 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;
type Line = { label: string; value: string };
const lines = (...entries: readonly (readonly [string, string | null | undefined])[]): Line[] | null =>
  entries.some(([, value]) => value === null) ? null : entries.filter((entry): entry is readonly [string, string] => typeof entry[1] === 'string').map(([label, value]) => ({ label, value }));

/** The message of an unsigned Solana wire transaction (every signature slot zero), or null. */
export function unsignedSolanaMessage(wire: Uint8Array): Uint8Array | null {
  const count = wire[0];
  if (count === undefined || count < 1 || count > 0x7f || wire.length <= 1 + 64 * count || wire.length > 1_232) return null;
  if (wire.subarray(1, 1 + 64 * count).some(byte => byte !== 0)) return null;
  return wire.subarray(1 + 64 * count);
}
/**
 * The message of a Solana wire transaction whose signature slots may already hold co-signer signatures (a Mayan message account), and
 * whether any does. Which slots may be filled is the binding flow's decision (`matchesReviewedWire`).
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P05): legacy or v0, read strictly. Null for anything else: another version, bytes after the message, a slot
 * count that is not the message's own signer count, a malformed length or index.
 */
export function solanaWireMessage(wire: Uint8Array): { readonly message: Uint8Array; readonly presigned: boolean } | null {
  try {
    const { message, signatures } = parseSolanaWire(wire);
    return { message, presigned: signatures.some(slot => slot.some(byte => byte !== 0)) };
  } catch { return null; }
}
/** What a Review holds for its one Solana signature: the message, its wire form, the fee payer when it is not the owner, and who signed already. */
type ReviewedSolana = { readonly message: string; readonly unsignedTransaction: string; readonly feePayer?: string; readonly cosigners?: readonly string[] };
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P05): the request is the reviewed wire transaction, every byte, so its version, accounts, lookup tables and
 * blockhash are the Review's. The fee payer is the owner, or exactly the one the Review names (Pimlico's Kora). The owner is a required signer whose slot
 * is empty; every other slot is empty too, except that of a co-signer the Review names, which must hold that key's valid signature.
 */
function matchesReviewedWire(request: Extract<ManagedSigningRequest, { ecosystem: 'solana' }>, owner: string, reviewed: ReviewedSolana): boolean {
  const bytes = fromBase64(reviewed.unsignedTransaction), message = fromBase64(reviewed.message), cosigners = reviewed.cosigners ?? [];
  if (!bytes || !message || !same(request.wire, bytes) || !same(request.message, message)) return false;
  try {
    const wire = parseSolanaWire(bytes);
    return same(wire.message, message) && wire.signers[0] === (reviewed.feePayer ?? owner) && solanaSignerSlot(wire, owner) !== null
      && cosigners.every(key => key !== owner && wire.signers.includes(key))
      && wire.signers.every((key, i) => cosigners.includes(key) ? verifyEd25519(wire.signatures[i]!, wire.message, key) : wire.signatures[i]!.every(byte => byte === 0));
  } catch { return false; }
}
/** Decodes an unsigned EIP-1559 (type 2) transaction; non-canonical encodings, access lists and any other type are refused. */
export function decodeUnsignedEip1559(hex: string): Omit<ManagedEvmTransaction, 'from'> | null {
  const value = hex.toLowerCase().startsWith('0x') ? hex.toLowerCase() : `0x${hex.toLowerCase()}`;
  if (!HEX.test(value) || value.length < 6 || value.length > 262_146 || !value.startsWith('0x02')) return null;
  try {
    const bytes = Buffer.from(value.slice(4), 'hex'), fields = rlpList(rlpDecode(new Uint8Array(bytes)));
    if (fields.length !== 9 || rlpList(fields[8]!).length !== 0) return null;
    const to = rlpBytes(fields[5]!);
    if (to.length !== 20) return null;
    const tx = { chainId: parseRlpInteger(fields[0]!), nonce: parseRlpInteger(fields[1]!), maxPriorityFeePerGas: parseRlpInteger(fields[2]!),
      maxFeePerGas: parseRlpInteger(fields[3]!), gas: parseRlpInteger(fields[4]!), to: `0x${Buffer.from(to).toString('hex')}`, value: parseRlpInteger(fields[6]!),
      data: `0x${Buffer.from(rlpBytes(fields[7]!)).toString('hex')}` };
    const canonical = erc7710.unsignedEip1559({ chainId: tx.chainId, nonce: tx.nonce, maxPriorityFeePerGas: tx.maxPriorityFeePerGas, maxFeePerGas: tx.maxFeePerGas,
      gasLimit: tx.gas, to: tx.to, value: tx.value, data: tx.data });
    return `0x${Buffer.from(canonical).toString('hex')}` === value ? tx : null;
  } catch { return null; }
}

async function solanaSwap(flow: 'jupiter-swap', runId: string, run: JupiterRecord, request: ManagedSigningRequest, deps: ManagedSigningDeps, now: number): Promise<ManagedSigningResult> {
  const review = run.review;
  // Mainnet only: a Devnet swap record (another format, chain or cluster) never matches, whatever its run id.
  if (run.id !== runId || review?.format !== 'gryloo.jupiter-review.v1' || review.chain !== JUPITER_SOLANA_MAINNET.chain || review.cluster !== 'mainnet-beta') return refuse(NO_MATCH);
  const attempt = run.attempt;
  if (run.verdict !== 'PENDING' || run.notSubmitted || run.authorization !== review.commitment || attempt?.state !== 'PREPARED' || attempt.signature
    || attempt.transaction || attempt.messageHash !== review.messageHash) return refuse(NO_MATCH);
  return solanaMatch(flow, runId, review.owner, { ...review, ...review.gas ? { feePayer: review.gas.feePayer } : {} }, review.expiresAt, `${flow}:${runId}:${review.messageHash}`, request, deps, now, () => lines(
    ['You pay', units(review.amount, review.input.decimals, review.input.symbol)],
    ['Expected to receive', units(review.quote.outAmount, review.output.decimals, review.output.symbol)],
    ['Minimum received', units(review.quote.otherAmountThreshold, review.output.decimals, review.output.symbol)],
    ['Max slippage', percent(review.slippageBps)],
    // ADR-0010: with Pimlico's Kora fee payer the owner pays no SOL; it repays the exact network fee in a token inside this transaction.
    ...review.gas ? [koraFeeLine(review.gas)] : [['Network fee (estimate)', units(review.estimatedFeeLamports, 9, 'SOL')] as const],
    ['Provider', 'Jupiter']), 'Swap');
}
async function solanaTransfer(flow: 'solana-transfer', runId: string, run: SolanaTransferRecord, request: ManagedSigningRequest, deps: ManagedSigningDeps, now: number): Promise<ManagedSigningResult> {
  const review = run.review;
  if (run.id !== runId || review?.format !== 'gryloo.solana-transfer-review.v1' || review.chain !== SOLANA_MAINNET_TRANSFER.chain
    || review.cluster !== SOLANA_MAINNET_TRANSFER.cluster) return refuse(NO_MATCH);
  const attempt = run.attempt;
  if (run.verdict !== 'PENDING' || run.notSubmitted || run.authorization !== review.commitment || attempt?.state !== 'PREPARED' || attempt.signature
    || attempt.transaction || attempt.messageHash !== review.messageHash) return refuse(NO_MATCH);
  const symbol = review.asset.symbol === 'SPL token' && review.asset.mint ? short(review.asset.mint) : review.asset.symbol;
  return solanaMatch(flow, runId, review.owner, { ...review, ...review.gas ? { feePayer: review.gas.feePayer } : {} }, review.expiresAt, `${flow}:${runId}:${review.messageHash}`, request, deps, now, () => lines(
    ['You send', units(review.amount, review.asset.decimals, symbol)],
    // The recipient receives exactly that amount; FloFi's fee leaves the wallet on top of it, in the same asset.
    ['FloFi fee', review.platformFee ? units(review.platformFee.amount, review.asset.decimals, symbol) : undefined],
    ['Recipient', review.recipient],
    ['Token mint', review.asset.mint ?? undefined],
    ...review.gas ? [koraFeeLine(review.gas)] : [['Max network cost', units(review.maximumNetworkCostLamports, 9, 'SOL')] as const]), 'Transfer');
}
/**
 * BUILD-FLOFI-MULTICHAIN-COVERAGE-001 (P03): a universal router Solana-source bridge (Relay or Mayan). The run must be pending and authorized for
 * its current Review, its last attempt the PREPARED deposit of that Review (no signature, no transaction, the reviewed message hash), and the
 * request's wire bytes exactly the Review's `unsignedTransaction`: the reviewed message, the owner's slot (the fee payer, slot 0) empty and any
 * co-signer slot (Mayan's one-use message account: signed at Review, or empty while it is to sign after the wallet) byte for byte the Review's. The summary comes from the Review only.
 */
async function universalSolanaBridge(flow: 'universal-solana-bridge', runId: string, run: UniversalRecord, request: ManagedSigningRequest, deps: ManagedSigningDeps,
  now: number): Promise<ManagedSigningResult> {
  const review = run.review, src = review?.source as SolanaReviewSource | undefined, attempt = run.attempts?.at(-1);
  if (run.id !== runId || review?.format !== 'flofi.universal-bridge-review.v1' || src?.ecosystem !== 'SOLANA' || review.intent.sourceChain !== SOLANA_MAINNET
    || review.route.sourceChain !== SOLANA_MAINNET || review.owner !== run.owner || review.route.depositor !== run.owner) return refuse(NO_MATCH);
  if (!landsWhereItSigns(review.intent.destinationChain)) return refuse('FLOFI_WALLET_NETWORK_UNSUPPORTED');
  if (run.verdict !== 'PENDING' || run.phase !== 'AUTHORIZED' || run.authorization !== review.commitment || attempt?.ecosystem !== 'SOLANA' || attempt.state !== 'PREPARED'
    || attempt.transactionHash || attempt.transaction || attempt.messageHash !== src.messageHash || attempt.reviewCommitment !== review.commitment) return refuse(NO_MATCH);
  if (request.ecosystem !== 'solana' || request.chain && request.chain !== 'solana:mainnet' || request.address !== undefined && request.address !== run.owner) return refuse(NO_MATCH);
  // The owner pays the fee and its slot is empty; only Mayan's one-use message account may have signed (at Review); the request is the reviewed wire, every byte.
  if (!matchesReviewedWire(request, run.owner, { message: src.message, unsignedTransaction: src.unsignedTransaction, ...src.mayan && !src.mayan.signsAfterWallet ? { cosigners: [src.mayan.messageAccount] } : {} })) return refuse(NO_MATCH);
  if (!await deps.managed('solana', run.owner)) return refuse(NO_MATCH);
  const expires = Math.min(Date.parse(review.expiresAt), Date.parse(review.deadlines.quoteExpiresAt));
  if (!Number.isFinite(expires) || expires <= now) return refuse('FLOFI_WALLET_REVIEW_EXPIRED');
  const { input, output } = review.tokens, route = review.route;
  const destination = universalNetworkOfChain(review.intent.destinationChain)?.name ?? null;
  const summaryLines = lines(
    ['You send', units(route.inputAmount, input.decimals, input.symbol)],
    ['Destination network', destination],
    ['Recipient', review.recipient],
    ['Expected to receive', units(route.expectedOutput, output.decimals, output.symbol)],
    ['Minimum received', units(route.minimumOutput, output.decimals, output.symbol)],
    ['Max slippage', percent(review.intent.slippageBps)],
    ['Max network cost', units(review.feePolicy.networkFeeUpperBound, review.feePolicy.networkFeeDecimals, review.feePolicy.networkFeeSymbol)],
    ...mayanAuctionLines(route).map(line => [line.label, line.value] as const),
    ['Provider', route.provider === 'mayan' ? 'Mayan' : route.provider === 'relay' ? 'Relay' : null]);
  if (!summaryLines) return refuse(NO_MATCH);
  return { ok: true, value: { attempt: `${flow}:${runId}:${attempt.attemptId}:${src.messageHash}`, owner: run.owner, expiresAtMs: expires,
    summary: { flow, runId, network: 'Solana', chain: 'solana:mainnet', realFunds: true, action: 'Cross-chain bridge', owner: run.owner, lines: summaryLines,
      expiresAt: new Date(expires).toISOString() } } };
}
/** "Network fee: 0.0031 USDC (paid to Pimlico)": the token amount the owner repays to Pimlico's Kora fee payer (ADR-0010 §4); never "free". */
function koraFeeLine(gas: { readonly amount: string; readonly token: { readonly decimals: number; readonly symbol: string } }): readonly [string, string | null] {
  const amount = units(gas.amount, gas.token.decimals, gas.token.symbol);
  return ['Network fee', amount === null ? null : `${amount} (paid to Pimlico)`];
}
async function solanaMatch(flow: SigningFlow, runId: string, owner: string, reviewed: ReviewedSolana, expiresAt: string, attempt: string, request: ManagedSigningRequest,
  deps: ManagedSigningDeps, now: number, build: () => Line[] | null, action: string): Promise<ManagedSigningResult> {
  // These flows sign an unsigned transaction: a pre-filled slot never matches their Review.
  if (request.ecosystem !== 'solana' || request.chain && request.chain !== 'solana:mainnet' || request.presigned
    || request.address !== undefined && request.address !== owner) return refuse(NO_MATCH);
  if (typeof owner !== 'string' || !matchesReviewedWire(request, owner, reviewed)) return refuse(NO_MATCH);
  if (!await deps.managed('solana', owner)) return refuse(NO_MATCH);
  const expires = Date.parse(expiresAt);
  if (!Number.isFinite(expires) || expires <= now) return refuse('FLOFI_WALLET_REVIEW_EXPIRED');
  const summaryLines = build();
  if (!summaryLines) return refuse(NO_MATCH);
  return { ok: true, value: { attempt, owner, expiresAtMs: expires, summary: { flow: flow as SigningSummary['flow'], runId, network: 'Solana',
    chain: 'solana:mainnet', realFunds: true, action, owner, lines: summaryLines, expiresAt: new Date(expires).toISOString() } } };
}

/**
 * The request's fields against the attempt's: every bound field equal; provider-filled nonce and fees checked against the chain now. `filled`: the fees are
 * FloFi Wallet's own (MASTER-003 P05: a Base Review that showed its network fee fixes them and leaves only the nonce to the wallet).
 */
async function evmFields(request: ManagedSigningRequest, bound: { from: string; to: string; value: string; data: string; chainId: number; gas: string;
  nonce?: string | undefined; maxFeePerGas?: string | undefined; maxPriorityFeePerGas?: string | undefined; authorization?: erc4337.Eip7702Authorization | undefined }, deps: ManagedSigningDeps): Promise<{ ok: true; tx: ManagedEvmTransaction; filled: boolean } | { ok: false; code: string }> {
  if (request.ecosystem !== 'evm') return { ok: false, code: NO_MATCH };
  // MASTER-003 (P02): an account upgrade travels only in the transaction that was prepared with exactly it. Every other flow binds none, so any is refused.
  const carried = request.tx.authorization, upgrade = bound.authorization;
  if ((carried === undefined) !== (upgrade === undefined) || carried && (carried.chainId !== upgrade!.chainId || carried.address.toLowerCase() !== upgrade!.address.toLowerCase()
    || carried.nonce !== upgrade!.nonce)) return { ok: false, code: NO_MATCH };
  const tx = request.tx, nonce = big(bound.nonce), maxFee = big(bound.maxFeePerGas), priority = big(bound.maxPriorityFeePerGas);
  if (tx.from !== bound.from.toLowerCase() || tx.to !== bound.to.toLowerCase() || tx.value !== big(bound.value) || tx.data !== bound.data.toLowerCase()
    || tx.chainId !== BigInt(bound.chainId) || tx.gas !== big(bound.gas) || tx.gas <= 0n || tx.maxPriorityFeePerGas > tx.maxFeePerGas) return { ok: false, code: NO_MATCH };
  if ((bound.nonce !== undefined && (nonce === null || tx.nonce !== nonce)) || (bound.maxFeePerGas !== undefined && (maxFee === null || tx.maxFeePerGas !== maxFee))
    || (bound.maxPriorityFeePerGas !== undefined && (priority === null || tx.maxPriorityFeePerGas !== priority))) return { ok: false, code: NO_MATCH };
  if (deps.filledBoundedAtSigning) return { ok: true, tx, filled: bound.maxFeePerGas === undefined };
  // BUILD-FLOFI-EXECUTION-PERFORMANCE-001: the pending-nonce and fee reads are independent network reads: asked together, judged in the same order.
  const needsNonce = bound.nonce === undefined, needsFees = bound.maxFeePerGas === undefined || bound.maxPriorityFeePerGas === undefined;
  if ((needsNonce && !deps.pendingNonce) || (needsFees && !deps.fees)) return { ok: false, code: 'FLOFI_WALLET_NETWORK_READ_FAILED' };
  const [nonceRead, feesRead] = await Promise.allSettled([needsNonce ? deps.pendingNonce!(bound.chainId, tx.from) : Promise.resolve(null),
    needsFees ? deps.fees!(bound.chainId) : Promise.resolve(null)]);
  if (needsNonce) {
    if (nonceRead.status === 'rejected' || nonceRead.value === null) return { ok: false, code: 'FLOFI_WALLET_NETWORK_READ_FAILED' };
    // Only the owner's next nonce: a second signature for the same attempt could otherwise be valid alongside the first.
    if (tx.nonce !== nonceRead.value) return { ok: false, code: 'FLOFI_WALLET_NONCE_MISMATCH' };
  }
  if (needsFees) {
    if (feesRead.status === 'rejected' || feesRead.value === null) return { ok: false, code: 'FLOFI_WALLET_NETWORK_READ_FAILED' };
    const suggested = feesRead.value;
    if (tx.maxFeePerGas > suggested.maxFeePerGas * FILLED_FEE_BOUND || tx.maxPriorityFeePerGas > suggested.maxPriorityFeePerGas * FILLED_FEE_BOUND + 1n)
      return { ok: false, code: 'FLOFI_WALLET_FEE_TOO_HIGH' };
  }
  return { ok: true, tx, filled: bound.maxFeePerGas === undefined };
}
async function evmTransfer(flow: SigningFlow, runId: string, run: TransferRecord, request: ManagedSigningRequest, deps: ManagedSigningDeps, now: number): Promise<ManagedSigningResult> {
  const network = evmNetworkOf(flow), review = run.review, attempt = run.attempt;
  if (!network || run.id !== runId || review?.format !== 'gryloo.native-transfer-review.v1' || review.chainId !== network.chainId) return refuse(NO_MATCH);
  if (run.verdict !== 'PENDING' || run.notSubmitted || run.authorization !== review.commitment || !attempt || !['PREPARED', 'SUBMITTING'].includes(attempt.state)
    || attempt.transactionHash || attempt.nonce !== review.nonce) return refuse(NO_MATCH);
  const owner = review.account.toLowerCase(), t = attempt.transaction;
  if (!ADDRESS.test(owner) || t.from.toLowerCase() !== owner || BigInt(t.chainId) !== BigInt(network.chainId)) return refuse(NO_MATCH);
  const fields = await evmFields(request, { ...t, chainId: network.chainId, nonce: attempt.nonce }, deps);
  if (!fields.ok) return refuse(fields.code);
  if (!await deps.managed('evm', owner)) return refuse(NO_MATCH);
  const expires = Date.parse(review.expiresAt);
  if (!Number.isFinite(expires) || expires <= now) return refuse('FLOFI_WALLET_REVIEW_EXPIRED');
  const token = review.asset, coin = nativeUnitOf(network.chainId);
  const summaryLines = lines(
    ['You send', token ? units(review.value, token.decimals, `(token ${short(token.token)})`) : units(review.value, coin.decimals, coin.symbol)],
    ['Token contract', token?.token],
    ['Recipient', review.recipient],
    ['Max network cost', units(review.feeBudget, coin.decimals, coin.symbol)],
    ['Nonce', BigInt(attempt.nonce).toString()]);
  if (!summaryLines) return refuse(NO_MATCH);
  return { ok: true, value: { attempt: `${flow}:${runId}:TRANSFER:${attempt.nonce}`, owner, expiresAtMs: expires, evm: { chainId: network.chainId, tx: fields.tx },
    summary: { flow: flow as SigningSummary['flow'], runId, network: network.network, chain: `eip155:${network.chainId}`, realFunds: true, action: 'Transfer', owner,
      lines: summaryLines, expiresAt: new Date(expires).toISOString() } } };
}
const DECIMALS: Readonly<Record<string, number>> = Object.freeze({ ETH: 18, WETH: 18, USDC: 6 });
const sideDecimals = (decimals: number | undefined, symbol: string) => Number.isInteger(decimals) ? decimals! : DECIMALS[symbol] ?? null;
async function evmSwap(flow: SigningFlow, runId: string, run: PublicRun, request: ManagedSigningRequest, deps: ManagedSigningDeps, now: number): Promise<ManagedSigningResult> {
  const network = evmNetworkOf(flow), q = run.quote, attempt: PublicAttempt | undefined = run.attempts?.at(-1);
  if (!network || q?.executionId !== runId || q.chainId !== network.chainId || q.environment !== 'MAINNET' || run.reviewedManifestHash !== q.manifestHash
    || run.divergence || run.outcome || !attempt || attempt.executionId !== runId || attempt.state !== 'PREPARED' || attempt.txHash
    || attempt.manifestHash !== q.manifestHash || attempt.environment !== 'MAINNET' || attempt.chainId !== network.chainId) return refuse(NO_MATCH);
  const owner = attempt.account.toLowerCase(), t = attempt.tx;
  if (!ADDRESS.test(owner) || t.from.toLowerCase() !== owner || (q.ownerReview && q.ownerReview.account.toLowerCase() !== owner)) return refuse(NO_MATCH);
  // MASTER-003 P06: on an owner-bound network the attempt must be, in every field, the request its accepted Review authorizes now: its own, or the swap the Review of
  // an approval bound right after it, once that approval, made under this same Review, confirmed and was read back on chain.
  const reviewed = q.ownerReview && reviewedSwapRequest(run);
  if (reviewed && (reviewed.step !== attempt.step || !reviewed.transaction || !sameSwapRequest(reviewed.transaction, t))) return refuse(NO_MATCH);
  const fields = await evmFields(request, { ...t, chainId: network.chainId }, deps);
  if (!fields.ok) return refuse(fields.code);
  if (!await deps.managed('evm', owner)) return refuse(NO_MATCH);
  const expires = Date.parse(q.expiresAt);
  if (!Number.isFinite(expires) || expires <= now) return refuse('FLOFI_WALLET_REVIEW_EXPIRED');
  const inDecimals = sideDecimals(q.inputDecimals, q.inputSymbol), outDecimals = sideDecimals(q.outputDecimals, q.outputSymbol);
  if (inDecimals === null || outDecimals === null) return refuse('FLOFI_WALLET_FLOW_NOT_SUPPORTED');
  // On Base (OP Stack) the L1 data fee is charged on top of gas × maxFeePerGas: the line says so instead of calling it a maximum.
  const fee = nativeUnits(network.chainId, fields.tx.gas * fields.tx.maxFeePerGas), l1 = l1Beside(network.chainId);
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P08): `amountIn` is what the pool receives. The owner approves and pays that amount plus FloFi's fee, in the same
  // transaction, as the service builds it and the page checks it for every wallet (`swapWalletRequestMatches`).
  const platformFee = q.conversion ? 0n : BigInt(q.platformFee?.amount ?? '0'), gross = BigInt(q.amountIn) + platformFee;
  let summaryLines: Line[] | null;
  if (attempt.step === 'approval') {
    // An exact ERC-20 approve(spender, amount) of the reviewed input token, as the swap service built it.
    const data = fields.tx.data;
    if (!/^0x095ea7b3[0-9a-f]{128}$/.test(data) || fields.tx.to !== q.inputToken.toLowerCase() || fields.tx.value !== 0n) return refuse(NO_MATCH);
    const spender = `0x${data.slice(34, 74)}`, amount = BigInt(`0x${data.slice(74)}`);
    if (!/^0x0{24}/.test(`0x${data.slice(10, 34)}`) || amount !== gross) return refuse(NO_MATCH);
    summaryLines = lines(['Approve', units(amount, inDecimals, q.inputSymbol)], ['Spender', spender], ['For', `Swap ${q.inputSymbol} → ${q.outputSymbol}`],
      [`Max network fee${l1}${fields.filled ? ' (set by FloFi Wallet)' : ''}`, fee]);
  } else summaryLines = lines(
    ['You pay', units(gross, inDecimals, q.inputSymbol)],
    ['FloFi fee (included)', platformFee > 0n ? units(platformFee, inDecimals, q.inputSymbol) : undefined],
    ['Expected to receive', units(q.expectedOut, outDecimals, q.outputSymbol)],
    ['Minimum received', units(q.minimumOut, outDecimals, q.outputSymbol)],
    ['Max slippage', percent(q.slippageBps)],
    [`Max network fee${l1}${fields.filled ? ' (set by FloFi Wallet)' : ''}`, fee],
    ['Nonce', fields.tx.nonce.toString()]);
  if (!summaryLines) return refuse(NO_MATCH);
  return { ok: true, value: { attempt: `${flow}:${attempt.attemptId}`, owner, expiresAtMs: expires, evm: { chainId: network.chainId, tx: fields.tx },
    summary: { flow: flow as SigningSummary['flow'], runId, network: network.network, chain: `eip155:${network.chainId}`, realFunds: true,
      action: attempt.step === 'approval' ? 'Token approval' : 'Swap', owner, lines: summaryLines, expiresAt: new Date(expires).toISOString() } } };
}

// --- P05: bridges from EVM networks, lending and liquidity -------------------------------------------------------------------------------------------
type ReviewedCall = { readonly to: string; readonly data: string; readonly value: string; readonly gasLimit: string };
type StoredEvmTx = { readonly from: string; readonly to: string; readonly data: string; readonly value: string; readonly chainId: string; readonly gas: string;
  readonly nonce?: string; readonly maxFeePerGas: string; readonly maxPriorityFeePerGas: string };
/** An attempt handed to the wallet and not answered yet: SUBMITTING with no hash of any kind. Only this state is ever signed or broadcast below. */
const awaitingWallet = (attempt: { readonly state: string; readonly transactionHash: string | null; readonly replacementHash?: string | null; readonly conflictingTransactionHash?: string;
  readonly receipt: unknown; readonly reconciled: boolean } | undefined) => attempt?.state === 'SUBMITTING' && !attempt.transactionHash && !attempt.replacementHash
  && !attempt.conflictingTransactionHash && !attempt.receipt && !attempt.reconciled;
/** The one reviewed call a step may send; none or several never match. */
const onlyCall = <T,>(calls: readonly T[] | undefined, matches: (call: T) => boolean): T | null => {
  const found = (calls ?? []).filter(matches);
  return found.length === 1 ? found[0]! : null;
};
/** What an exact ERC-20 `approve(spender, amount)` allows, read from its own bytes; null for any other call. */
function approvalOf(data: string): { readonly spender: string; readonly amount: bigint } | null {
  const match = /^0x095ea7b30{24}([0-9a-f]{40})([0-9a-f]{64})$/.exec(data.toLowerCase());
  return match ? { spender: `0x${match[1]}`, amount: BigInt(`0x${match[2]}`) } : null;
}
const approvalLines = (data: string, token: { readonly decimals: number; readonly symbol: string }, purpose: string) => {
  const approval = approvalOf(data);
  return approval ? [['Approve', units(approval.amount, token.decimals, token.symbol)], ['Spender', approval.spender], ['For', purpose]] as const : [['Approve', null]] as const;
};
const networkOfId = (chainId: number) => Object.values(EVM_NETWORKS).find(network => network.chainId === chainId) ?? null;
/**
 * One owner request of a reviewed run, whole: the stored attempt must carry exactly the reviewed call, gas and fees for its owner and network, and the
 * request must equal the stored attempt in every field, nonce and both fees included. Nothing is filled by the wallet, and nothing is taken from the
 * request but the equality.
 */
async function evmReviewedRequest(flow: SigningFlow, runId: string, reviewed: { readonly chainId: number; readonly owner: string; readonly tx: StoredEvmTx; readonly nonce: string;
  readonly call: ReviewedCall; readonly fees: { readonly maxFeePerGas: string; readonly maxPriorityFeePerGas: string }; readonly expires: number; readonly attempt: string;
  readonly action: string; readonly details: readonly (readonly [string, string | null | undefined])[] }, request: ManagedSigningRequest, deps: ManagedSigningDeps, now: number): Promise<ManagedSigningResult> {
  const { owner, tx, call, fees } = reviewed, network = networkOfId(reviewed.chainId), nonce = big(reviewed.nonce);
  if (!network || !ADDRESS.test(owner) || tx.from.toLowerCase() !== owner || big(tx.chainId) !== BigInt(network.chainId) || nonce === null || tx.nonce !== undefined && big(tx.nonce) !== nonce
    || tx.to.toLowerCase() !== call.to.toLowerCase() || tx.data.toLowerCase() !== call.data.toLowerCase() || big(tx.value) === null || big(tx.value) !== big(call.value)
    || big(tx.gas) === null || big(tx.gas) !== big(call.gasLimit) || big(tx.maxFeePerGas) === null || big(tx.maxFeePerGas) !== big(fees.maxFeePerGas)
    || big(tx.maxPriorityFeePerGas) === null || big(tx.maxPriorityFeePerGas) !== big(fees.maxPriorityFeePerGas)) return refuse(NO_MATCH);
  const fields = await evmFields(request, { from: tx.from, to: tx.to, value: tx.value, data: tx.data, chainId: network.chainId, gas: tx.gas, nonce: reviewed.nonce,
    maxFeePerGas: tx.maxFeePerGas, maxPriorityFeePerGas: tx.maxPriorityFeePerGas }, deps);
  if (!fields.ok) return refuse(fields.code);
  if (!await deps.managed('evm', owner)) return refuse(NO_MATCH);
  if (!Number.isFinite(reviewed.expires) || reviewed.expires <= now) return refuse('FLOFI_WALLET_REVIEW_EXPIRED');
  // On Base (OP Stack) the L1 data fee is charged on top of gas × maxFeePerGas: the line says so instead of calling it a maximum.
  const summaryLines = lines(...reviewed.details, [`Max network fee${l1Beside(network.chainId)}`, nativeUnits(network.chainId, fields.tx.gas * fields.tx.maxFeePerGas)],
    ['Nonce', nonce.toString()]);
  if (!summaryLines) return refuse(NO_MATCH);
  return { ok: true, value: { attempt: reviewed.attempt, owner, expiresAtMs: reviewed.expires, evm: { chainId: network.chainId, tx: fields.tx },
    summary: { flow, runId, network: network.network, chain: `eip155:${network.chainId}`, realFunds: true, action: reviewed.action, owner, lines: summaryLines,
      expiresAt: new Date(reviewed.expires).toISOString() } } };
}
const BRIDGE_PROVIDERS: Readonly<Record<string, string>> = Object.freeze({ relay: 'Relay', lifi: 'LI.FI', mayan: 'Mayan', across: 'Across', layerzero: 'LayerZero' });
/** The phase a bridge run is in while its step waits in the wallet: the deposit's hand-off moves it on, an approval or unwrap leaves it AUTHORIZED. */
const bridgePhase = (step: string) => step === 'DEPOSIT' ? 'SOURCE_SUBMITTED' : 'AUTHORIZED';
/** P05: an EVM-source universal bridge's approval, WETH unwrap or deposit. No owner transaction exists on the destination network. */
async function universalEvmBridge(flow: 'universal-evm-bridge', runId: string, run: UniversalRecord, request: ManagedSigningRequest, deps: ManagedSigningDeps,
  now: number): Promise<ManagedSigningResult> {
  const review = run.review, src = review?.source as EvmReviewSource | undefined, attempt = run.attempts?.at(-1);
  if (run.id !== runId || run.format !== 'flofi.universal-bridge-run.v1' || review?.format !== 'flofi.universal-bridge-review.v1' || src?.ecosystem !== 'EVM'
    || review.intent.sourceChain !== `eip155:${src.chainId}` || review.route.sourceChain !== review.intent.sourceChain || review.route.destinationChain !== review.intent.destinationChain
    || review.owner !== run.owner || review.route.depositor !== run.owner || review.route.recipient !== review.recipient) return refuse(NO_MATCH);
  if (!landsWhereItSigns(review.intent.destinationChain)) return refuse('FLOFI_WALLET_NETWORK_UNSUPPORTED');
  if (run.verdict !== 'PENDING' || run.authorization !== review.commitment || attempt?.ecosystem !== 'EVM' || !awaitingWallet(attempt) || attempt.reviewCommitment !== review.commitment
    || run.phase !== bridgePhase(attempt.step)) return refuse(NO_MATCH);
  const purpose = attempt.step === 'DEPOSIT' ? 'BRIDGE_DEPOSIT' : attempt.step, call = onlyCall(src.calls, item => item.purpose === purpose);
  const { input, output } = review.tokens, route = review.route, destination = universalNetworkOfChain(review.intent.destinationChain)?.name ?? null;
  if (!call || purpose === 'APPROVAL' && call.to.toLowerCase() !== route.inputToken.address?.toLowerCase()) return refuse(NO_MATCH);
  const bridge = `Bridge ${input.symbol} to ${destination ?? ''}`, provider = BRIDGE_PROVIDERS[route.provider] ?? null, value = big(call.value);
  // A route paid as native ETH deposits the WETH amount the owner unwrapped. Read from the route: a Review refreshed after the unwrap confirmed no
  // longer lists that call, and the owner still sends ETH only.
  const unwrapped = route.source.ecosystem === 'EVM' && route.source.unwrap !== undefined && value === big(route.inputAmount);
  return evmReviewedRequest(flow, runId, { chainId: src.chainId, owner: run.owner, tx: attempt.tx, nonce: attempt.nonce, call, fees: src.fees,
    expires: Math.min(Date.parse(review.expiresAt), Date.parse(review.deadlines.quoteExpiresAt)), attempt: `${flow}:${runId}:${attempt.attemptId}`,
    action: purpose === 'APPROVAL' ? 'Token approval' : purpose === 'UNWRAP' ? 'Unwrap WETH' : 'Cross-chain bridge',
    details: purpose === 'APPROVAL' ? [...approvalLines(call.data, input, bridge), ['Provider', provider]]
      : purpose === 'UNWRAP' ? [['Unwrap', units(route.inputAmount, 18, 'WETH')], ['For', bridge], ['Provider', provider]]
      : [['You send', units(route.inputAmount, input.decimals, unwrapped ? nativeCoinOf(review.intent.sourceChain)?.symbol ?? input.symbol : input.symbol)], ['Destination network', destination], ['Recipient', review.recipient],
        ['Expected to receive', units(route.expectedOutput, output.decimals, output.symbol)], ['Minimum received', units(route.minimumOutput, output.decimals, output.symbol)],
        ['Max slippage', percent(review.intent.slippageBps)],
        // A token deposit that also carries the network's coin pays the bridge protocol's message with it.
        [`${nativeUnitOf(src.chainId).symbol} sent with the deposit`, value !== null && value > 0n && input.kind === 'TOKEN' && !unwrapped ? nativeUnits(src.chainId, value) : undefined],
        ...mayanAuctionLines(route).map(line => [line.label, line.value] as const), ['Provider', provider]] }, request, deps, now);
}
/** P05: the certified Router's approval or deposit on exactly its flow's mainnet route. The testnet route has no signing flow. */
async function routerBridge(flow: SigningFlow, runId: string, run: RouterRecord, request: ManagedSigningRequest, deps: ManagedSigningDeps, now: number): Promise<ManagedSigningResult> {
  const [from, to] = flow === 'crosschain-router' ? ['base', 'arbitrum'] : flow.slice('crosschain-router-'.length).split('-to-');
  const source = EVM_NETWORKS[from ?? ''], destination = EVM_NETWORKS[to ?? ''], review = run.review, attempt = run.attempts?.at(-1);
  if (!source || !destination || run.id !== runId || run.format !== 'flofi.router-run.v1' || run.provenance === 'PUBLIC_TESTNET' || review?.format !== 'flofi.router-review.v1'
    || review.intent.sourceChain !== `eip155:${source.chainId}` || review.intent.destinationChain !== `eip155:${destination.chainId}` || review.owner !== run.owner) return refuse(NO_MATCH);
  if (run.verdict !== 'PENDING' || run.authorization !== review.commitment || !attempt || !awaitingWallet(attempt) || attempt.reviewCommitment !== review.commitment
    || run.phase !== bridgePhase(attempt.step)) return refuse(NO_MATCH);
  const profile = routerProfileFor(review.intent.sourceChain, review.intent.destinationChain);
  const call = onlyCall(review.calls, item => item.purpose === (attempt.step === 'DEPOSIT' ? 'BRIDGE_DEPOSIT' : attempt.step));
  if (!profile || !call || profile.source.token !== review.intent.inputToken.toLowerCase() || profile.destination.token !== review.intent.outputToken.toLowerCase()
    || call.purpose === 'APPROVAL' && call.to.toLowerCase() !== profile.source.token) return refuse(NO_MATCH);
  const input = profile.source, output = profile.destination, provider = BRIDGE_PROVIDERS[review.selection.selected] ?? null;
  return evmReviewedRequest(flow, runId, { chainId: source.chainId, owner: run.owner, tx: attempt.tx, nonce: attempt.nonce, call: { ...call, value: '0x0' }, fees: review.fees,
    expires: Math.min(Date.parse(review.expiresAt), Date.parse(review.deadlines.quoteExpiresAt)), attempt: `${flow}:${runId}:${attempt.attemptId}`,
    action: call.purpose === 'APPROVAL' ? 'Token approval' : 'Cross-chain bridge',
    details: call.purpose === 'APPROVAL' ? [...approvalLines(call.data, input, `Bridge ${input.symbol} to ${destination.network}`), ['Provider', provider]]
      : [['You send', units(review.intent.amount, input.decimals, input.symbol)], ['Destination network', destination.network], ['Recipient', review.recipient],
        ['Expected to receive', units(review.quote.expectedOutput, output.decimals, output.symbol)], ['Minimum received', units(review.quote.minimumOutput, output.decimals, output.symbol)],
        ['Max slippage', percent(review.intent.slippageBps)], ['Provider', provider]] }, request, deps, now);
}
const AAVE_LINES = Object.freeze({ SUPPLY: ['Supply', 'You supply'], BORROW: ['Borrow', 'You borrow'], REPAY: ['Repay', 'You repay at most'], WITHDRAW: ['Withdraw', 'You withdraw'] } as const);
/**
 * P05: an Aave V3 supply, borrow, repay or withdraw, or its exact approval. The Review holds a legacy gas price; the request is its one EIP-1559 form
 * (`lendingEip1559Transaction`), derived here again from the stored attempt, never read from the page.
 */
async function aaveLending(flow: SigningFlow, runId: string, run: SupplyRecord, request: ManagedSigningRequest, deps: ManagedSigningDeps, now: number): Promise<ManagedSigningResult> {
  const network = evmNetworkOf(flow), review = run.review, attempt = run.attempts?.at(-1);
  if (!network || run.id !== runId || run.format !== 'gryloo.supply-run.v1' || run.provenance === 'PUBLIC_TESTNET' || review?.format !== 'gryloo.supply-review.v1'
    || review.chain !== `eip155:${network.chainId}`) return refuse(NO_MATCH);
  const operation = review.withdraw ? 'WITHDRAW' : review.repay ? 'REPAY' : review.borrow ? 'BORROW' : 'SUPPLY';
  if (run.verdict !== 'PENDING' || run.notSubmitted || run.authorization !== review.commitment || !attempt || !awaitingWallet(attempt)
    || attempt.step !== operation && !(attempt.step === 'APPROVAL' && review.approvalRequired)) return refuse(NO_MATCH);
  const approval = attempt.step === 'APPROVAL', index = approval ? 0 : review.transactions.length - 1, call = review.transactions[index], gas = review.gasLimits[index];
  const owner = review.account.toLowerCase(), t = attempt.transaction, profile = aaveReserveProfile(review.chain, review.asset);
  if (!call || !gas || approval && (review.transactions.length < 2 || call.to.toLowerCase() !== review.asset.toLowerCase()) || !approval && call.to.toLowerCase() !== review.pool.toLowerCase()
    || t.from !== call.from || t.to !== call.to || t.data !== call.data || t.value !== call.value || t.chainId !== call.chainId || review.pool.toLowerCase() !== profile.pool.toLowerCase()) return refuse(NO_MATCH);
  const tx = lendingEip1559Transaction({ ...t, nonce: attempt.nonce, gas, gasPrice: review.gasPrice, priorityFee: review.priorityFee });
  const [action, label] = AAVE_LINES[operation];
  return evmReviewedRequest(flow, runId, { chainId: network.chainId, owner, tx, nonce: attempt.nonce, call: { ...call, gasLimit: gas },
    fees: { maxFeePerGas: tx.maxFeePerGas, maxPriorityFeePerGas: tx.maxPriorityFeePerGas }, expires: Date.parse(review.expiresAt),
    attempt: `${flow}:${runId}:${attempt.step}:${run.attempts.length}:${attempt.nonce}`, action: approval ? 'Token approval' : action,
    details: approval ? [...approvalLines(call.data, profile, `Aave V3 · ${action} ${profile.symbol}`)]
      : [[label, units(review.amount, profile.decimals, profile.symbol)], ['Protocol', 'Aave V3'], ['For', review.beneficiary]] }, request, deps, now);
}
const both = (first: string | null, second: string | null) => first === null || second === null ? null : `${first} + ${second}`;
const amountsOf = (review: { readonly token0: { readonly decimals: number; readonly symbol: string }; readonly token1: { readonly decimals: number; readonly symbol: string } },
  amount0: string, amount1: string) => both(units(amount0, review.token0.decimals, review.token0.symbol), units(amount1, review.token1.decimals, review.token1.symbol));
/** P05: opening a Uniswap v3 position: an exact token approval or the mint, on the flow's own mainnet. */
async function uniswapOpen(flow: SigningFlow, runId: string, run: UniswapLiquidityRecord, request: ManagedSigningRequest, deps: ManagedSigningDeps, now: number): Promise<ManagedSigningResult> {
  const network = evmNetworkOf(flow), review = run.review, attempt = run.attempts?.at(-1);
  if (!network || run.id !== runId || run.format !== 'flofi.uniswap-liquidity-run.v1' || run.provenance === 'PUBLIC_TESTNET' || review?.format !== 'flofi.uniswap-liquidity-review.v1'
    || review.chainId !== network.chainId || review.owner !== run.owner || run.verdict !== 'PENDING' || run.authorization !== review.commitment || !attempt || !awaitingWallet(attempt)
    || attempt.reviewCommitment !== review.commitment) return refuse(NO_MATCH);
  const call = onlyCall(review.calls, item => item.step === attempt.step), token = attempt.step === 'APPROVE_TOKEN0' ? review.token0 : attempt.step === 'APPROVE_TOKEN1' ? review.token1 : null;
  if (!call || call.to.toLowerCase() !== (token ? token.address : review.contracts.positionManager).toLowerCase()) return refuse(NO_MATCH);
  const pair = `${review.token0.symbol} / ${review.token1.symbol}`;
  return evmReviewedRequest(flow, runId, { chainId: network.chainId, owner: run.owner, tx: attempt.tx, nonce: attempt.nonce, call: { ...call, value: '0x0' }, fees: review.fees,
    expires: Date.parse(review.expiresAt), attempt: `${flow}:${runId}:${attempt.attemptId}`, action: token ? 'Token approval' : 'Open liquidity position',
    details: token ? [...approvalLines(call.data, token, `Uniswap v3 position ${pair}`)]
      : [['Pool', `Uniswap v3 ${pair}`], ['You deposit at most', amountsOf(review, review.intent.amount0Max, review.intent.amount1Max)],
        ['Minimum deposited', amountsOf(review, review.minimums.amount0Min, review.minimums.amount1Min)], ['Max slippage', percent(review.intent.slippageBps)],
        ['Recipient', review.recipient]] }, request, deps, now);
}
/** P05: managing an open Uniswap v3 position: its one reviewed Position Manager call (collect, partial withdrawal, exit or close). */
async function uniswapManage(flow: SigningFlow, runId: string, run: UniswapPositionRecord, request: ManagedSigningRequest, deps: ManagedSigningDeps, now: number): Promise<ManagedSigningResult> {
  const network = evmNetworkOf(flow), review = run.review, attempt = run.attempts?.at(-1);
  if (!network || run.id !== runId || run.format !== 'flofi.uniswap-position-run.v1' || review?.format !== 'flofi.uniswap-position-review.v1' || review.chainId !== network.chainId
    || review.owner !== run.owner || review.position.owner !== run.owner || run.request.operation !== review.operation || run.request.tokenId !== review.position.tokenId
    || run.verdict !== 'PENDING' || run.authorization !== review.commitment || !attempt || !awaitingWallet(attempt) || attempt.reviewCommitment !== review.commitment) return refuse(NO_MATCH);
  const call = review.calls.length === 1 ? review.calls[0] : null;
  if (!call || call.step !== review.operation || attempt.step !== review.operation || call.to.toLowerCase() !== review.contracts.positionManager.toLowerCase()) return refuse(NO_MATCH);
  const collect = review.operation === 'COLLECT';
  return evmReviewedRequest(flow, runId, { chainId: network.chainId, owner: run.owner, tx: attempt.tx, nonce: attempt.nonce, call: { ...call, value: '0x0' }, fees: review.fees,
    expires: Date.parse(review.expiresAt), attempt: `${flow}:${runId}:${attempt.attemptId}`,
    action: collect ? 'Collect fees' : review.close ? 'Close liquidity position' : review.operation === 'EXIT' ? 'Withdraw all liquidity' : 'Withdraw liquidity',
    details: [['Position', `Uniswap v3 ${review.token0.symbol} / ${review.token1.symbol} #${review.position.tokenId}`],
      ['Liquidity withdrawn', review.operation === 'DECREASE' ? percent(review.partBps) : undefined],
      ['Expected to receive', amountsOf(review, review.expected.collect0, review.expected.collect1)],
      ['Minimum withdrawn', collect ? undefined : amountsOf(review, review.minimums.amount0Min, review.minimums.amount1Min)],
      ['Recipient', review.recipient]] }, request, deps, now);
}
const SOLANA_LENDING_ACTIONS: Readonly<Record<string, readonly [string, string]>> = Object.freeze({ supply: ['Supply', 'You supply at most'], repay: ['Repay', 'You repay at most'],
  borrow: ['Borrow', 'You receive at least'], withdraw: ['Withdraw', 'You receive at least'] });
/** P05: one Kamino Lend or Jupiter Lend transaction on Solana mainnet: the reviewed message of the PREPARED attempt. */
async function solanaLending(flow: 'kamino-lending' | 'jupiter-lend', runId: string, run: SolanaLendingRecord, request: ManagedSigningRequest, deps: ManagedSigningDeps, now: number): Promise<ManagedSigningResult> {
  const review = run.review, attempt = run.attempt, protocol = flow === 'kamino-lending' ? 'kamino-lend' : 'jupiter-lend', operation = SOLANA_LENDING_ACTIONS[review?.operation];
  if (run.id !== runId || run.format !== 'gryloo.solana-lending-run.v1' || review?.format !== 'gryloo.solana-lending-review.v1' || run.protocol !== protocol || review.protocol !== protocol
    || run.operation !== review.operation || !operation || review.chain !== JUPITER_SOLANA_MAINNET.chain || review.cluster !== 'mainnet-beta') return refuse(NO_MATCH);
  if (run.verdict !== 'PENDING' || run.notSubmitted || run.authorization !== review.commitment || attempt?.state !== 'PREPARED' || attempt.signature || attempt.transaction
    || attempt.reconciled || attempt.messageHash !== review.messageHash) return refuse(NO_MATCH);
  const spends = review.operation === 'supply' || review.operation === 'repay';
  return solanaMatch(flow, runId, review.owner, review, review.expiresAt, `${flow}:${runId}:${review.messageHash}`, request, deps, now, () => lines(
    [operation[1], units(spends ? review.maximumSpend : review.minimumReceive, review.asset.decimals, review.asset.symbol)],
    ['Protocol', review.providerLabel], ['Market', review.marketLabel],
    ['New account deposits', big(review.accountCreationLamports) === 0n ? undefined : units(review.accountCreationLamports, 9, 'SOL')],
    ['Max network cost', units(review.maximumNetworkCostLamports, 9, 'SOL')]), operation[0]);
}
/** A signed raw USD value (6 decimals), exact: a loss keeps its sign. */
const signedUsd = (value: unknown): string | null => {
  const text = typeof value === 'string' && value.startsWith('-') ? units(value.slice(1), JUPITER_PERPS_MAINNET.usdDecimals, 'USD') : units(value, JUPITER_PERPS_MAINNET.usdDecimals, 'USD');
  return text !== null && typeof value === 'string' && value.startsWith('-') ? `-${text}` : text;
};
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P02): one Jupiter Perps transaction on Solana mainnet, opening (or adding to) a position or closing it in full.
 * The Review binds terms and bounds; the bytes are the ones the run's own service built, inspected and simulated again after the owner accepted them
 * (`attempt.prepared`, durable before any wallet request). The request must be those wire bytes, every one: the owner's slot (first, the fee payer) and
 * the keeper's (second) empty, Jupiter's API signature (third) exactly the prepared one. What the confirmation states about size, price limit and
 * minimum is what those bytes carry. The signature is useful only inside the prepared signing window, which is this request's expiry.
 */
async function solanaPerps(flow: 'jupiter-perps', runId: string, run: JupiterPerpsRecord, request: ManagedSigningRequest, deps: ManagedSigningDeps, now: number): Promise<ManagedSigningResult> {
  const P = JUPITER_PERPS_MAINNET, review = run.review, attempt = run.attempt, prepared = attempt?.prepared;
  if (run.id !== runId || run.format !== 'flofi.jupiter-perps-run.v1' || review?.format !== 'flofi.jupiter-perps-review.v1' || run.operation !== review.operation
    || review.chain !== P.chain || review.cluster !== P.cluster || review.protocol !== P.protocol || review.adapterId !== P.adapterId) return refuse(NO_MATCH);
  if (run.verdict !== 'PENDING' || run.notSubmitted || run.authorization !== review.commitment || attempt?.state !== 'PREPARED' || attempt.signature || attempt.transaction
    || attempt.reconciled || prepared?.format !== 'flofi.jupiter-perps-prepared.v1' || prepared.reviewCommitment !== review.commitment
    || attempt.messageHash !== prepared.messageHash) return refuse(NO_MATCH);
  if (request.ecosystem !== 'solana' || request.chain && request.chain !== 'solana:mainnet' || request.address !== undefined && request.address !== review.owner) return refuse(NO_MATCH);
  // Three signers: the owner (it pays the fee) and the keeper still empty, and Jupiter's API signer, whose valid signature is the prepared one.
  const wire = fromBase64(prepared.transaction);
  if (wire?.[0] !== P.signatures || base58Encode(wire.subarray(129, 193)) !== prepared.apiSignature
    || !matchesReviewedWire(request, review.owner, { message: prepared.message, unsignedTransaction: prepared.transaction, cosigners: [P.apiSigner] })) return refuse(NO_MATCH);
  if (!await deps.managed('solana', review.owner)) return refuse(NO_MATCH);
  const expires = Date.parse(prepared.signBy);
  if (!Number.isFinite(expires) || expires <= now) return refuse('FLOFI_WALLET_REVIEW_EXPIRED');
  const usd = (value: unknown) => units(value, P.usdDecimals, 'USD'), side = review.side === 'long' ? 'long' : 'short', { open, close } = review;
  const market = ['Perp market', `${review.marketLabel} · ${side === 'long' ? 'Long' : 'Short'}`] as const;
  const cost = [['Max slippage', percent(review.slippageBps)], ['Max network cost', units(review.networkCost.maximumNetworkCostLamports, 9, 'SOL')], ['Provider', review.providerLabel]] as const;
  let details: Line[] | null = null;
  if (review.operation === 'open' && open && 'openFeeUsd' in prepared.quote) {
    // One position per market and side: an open on an existing one adds to it and settles its borrow fees, so what it becomes is stated too.
    const q = prepared.quote, after = open.existing ? usd(q.positionSizeUsd) : undefined;
    details = lines(market, ['You pay', units(open.input.amount, open.input.decimals, open.input.symbol)], ['Leverage', `${open.leverage}x`], ['Position size', usd(q.sizeUsdDelta)],
      ['Added to your open position of', open.existing ? usd(open.existing.sizeUsd) : undefined], ['Position after (estimated)', after ? `${after} · ${q.leverage}x` : after],
      [side === 'long' ? 'Highest entry price' : 'Lowest entry price', usd(prepared.priceLimitUsd)], ['Liquidation price (estimated)', usd(q.liquidationPriceUsd)],
      ['Protocol fees (estimated)', usd((BigInt(q.openFeeUsd) + BigInt(q.priceImpactFeeUsd) + BigInt(q.outstandingBorrowFeeUsd)).toString())], ...cost);
  } else if (review.operation === 'close' && close && 'closeFeeUsd' in prepared.quote) {
    const q = prepared.quote;
    details = lines(market, ['Closes the full position of', usd(close.sizeUsd)], ['Minimum received', units(prepared.minimumReceive, close.receive.decimals, close.receive.symbol)],
      ['PnL after fees (estimated)', signedUsd(q.pnlAfterFeesUsd)], [side === 'long' ? 'Lowest exit price' : 'Highest exit price', usd(prepared.priceLimitUsd)],
      ['Protocol fees (estimated)', usd(q.totalFeeUsd)], ...cost);
  }
  if (!details) return refuse(NO_MATCH);
  return { ok: true, value: { attempt: `${flow}:${runId}:${prepared.messageHash}`, owner: review.owner, expiresAtMs: expires,
    summary: { flow, runId, network: 'Solana', chain: 'solana:mainnet', realFunds: true, action: `${review.operation === 'open' ? 'Open' : 'Close'} ${side} position`, owner: review.owner,
      lines: details, expiresAt: new Date(expires).toISOString() } } };
}
const ORCA_ACTIONS: Readonly<Record<string, string>> = Object.freeze({ OPEN: 'Open liquidity position', DECREASE_PARTIAL: 'Withdraw liquidity', EXIT: 'Close liquidity position', COLLECT: 'Collect fees' });
/**
 * P05: one Orca Whirlpools liquidity transaction on Solana mainnet. A Devnet run shares the `orcalp-` namespace and never matches. Opening also needs
 * the position's one-use mint key, which signs after the owner: the request therefore carries every slot empty.
 */
async function orcaLiquidity(flow: 'orca-liquidity-mainnet', runId: string, run: OrcaLiquidityRecord, request: ManagedSigningRequest, deps: ManagedSigningDeps, now: number): Promise<ManagedSigningResult> {
  const review = run.review, attempt = run.attempt, action = ORCA_ACTIONS[review?.operation];
  if (run.id !== runId || run.format !== 'gryloo.orca-liquidity-run.v1' || review?.format !== 'gryloo.orca-liquidity-review.v1' || run.provenance === 'PUBLIC_DEVNET'
    || run.operation !== review.operation || !action || review.chain !== JUPITER_SOLANA_MAINNET.chain || review.cluster !== 'mainnet-beta') return refuse(NO_MATCH);
  if (run.verdict !== 'PENDING' || run.notSubmitted || run.authorization !== review.commitment || attempt?.state !== 'PREPARED' || attempt.signature || attempt.transaction
    || attempt.messageHash !== review.messageHash) return refuse(NO_MATCH);
  const pool = `Orca ${review.token0.symbol} / ${review.token1.symbol}`;
  return solanaMatch(flow, runId, review.owner, review, review.expiresAt, `${flow}:${runId}:${review.messageHash}`, request, deps, now, () => lines(
    ['Pool', pool], ['Position', run.positionMint],
    ...review.operation === 'OPEN' ? [['You deposit at most', amountsOf(review, review.operationPlan.tokenA, review.operationPlan.tokenB)],
      ['Account deposits', units(review.estimatedRentLamports, 9, 'SOL')]] as const
      : [['Liquidity withdrawn', review.operation === 'DECREASE_PARTIAL' ? percent(review.partBps) : undefined],
        ['Minimum withdrawn', review.operation === 'COLLECT' ? undefined : amountsOf(review, review.operationPlan.tokenA, review.operationPlan.tokenB)]] as const,
    ['Max slippage', review.operation === 'COLLECT' ? undefined : percent(review.intent.slippageBps)],
    ['Network fee (estimate)', units(review.estimatedFeeLamports, 9, 'SOL')]), action);
}

/** Canonical JSON (sorted keys) of typed data without its `EIP712Domain` declaration (derived from the domain, checked by the hasher). */
function typedContent(data: eip712.TypedData): string {
  const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted((value as Record<string, unknown>)[key])])) : value;
  const types = Object.fromEntries(Object.entries(data.types).filter(([name]) => name !== 'EIP712Domain'));
  return JSON.stringify(sorted({ types, domain: data.domain, primaryType: data.primaryType, message: data.message }));
}
const GASLESS_DEADLINE_MARGIN_MS = 30_000;
/**
 * BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: FloFi Wallet may sign typed data only for the reviewed 0x Gasless attempt now waiting for its
 * signatures (SIGNING) on a Robinhood Chain swap Review: exactly the reviewed approval or the reviewed trade (same content, same EIP-712 digest),
 * for the attempt's owner. The summary is the Review's: the swap, the minimum received and the fee taken out of the swap, never "free".
 */
async function gaslessTypedData(flow: SigningFlow, runId: string, run: PublicRun, request: ManagedSigningRequest, deps: ManagedSigningDeps, now: number): Promise<ManagedSigningResult> {
  if (request.ecosystem !== 'evm-typed-data' || flow !== 'robinhood-swap') return refuse(NO_MATCH);
  const q = run.quote, gas = q?.gas, binding = gas?.zeroEx, attempt = run.gasless?.at(-1);
  if (q?.executionId !== runId || q.chainId !== 4663 || q.environment !== 'MAINNET' || run.reviewedManifestHash !== q.manifestHash || run.divergence || run.outcome
    || gas?.mechanism !== 'ZEROX_GASLESS_SWAP' || !binding || !attempt || attempt.state !== 'SIGNING' || attempt.executionId !== runId
    || attempt.manifestHash !== q.manifestHash || attempt.tradeHash !== binding.trade.hash) return refuse(NO_MATCH);
  const owner = attempt.account.toLowerCase();
  if (!ADDRESS.test(owner) || owner !== binding.taker || request.address.toLowerCase() !== owner) return refuse(NO_MATCH);
  let digest: string;
  try { digest = eip712.hashTypedData(request.typedData); } catch { return refuse('FLOFI_WALLET_TYPED_DATA_UNSUPPORTED'); }
  const content = typedContent(request.typedData);
  const kind = binding.approval && digest === binding.approval.hash && content === typedContent(binding.approval.eip712) ? 'approval' as const
    : digest === binding.trade.hash && content === typedContent(binding.trade.eip712) ? 'trade' as const : null;
  if (!kind) return refuse(NO_MATCH);
  if (!await deps.managed('evm', owner)) return refuse(NO_MATCH);
  const expires = Math.min(Date.parse(q.expiresAt), binding.trade.deadline * 1000 - GASLESS_DEADLINE_MARGIN_MS);
  if (!Number.isFinite(expires) || expires <= now) return refuse('FLOFI_WALLET_REVIEW_EXPIRED');
  const inDecimals = sideDecimals(q.inputDecimals, q.inputSymbol), outDecimals = sideDecimals(q.outputDecimals, q.outputSymbol);
  if (inDecimals === null || outDecimals === null) return refuse('FLOFI_WALLET_FLOW_NOT_SUPPORTED');
  const sideOf = (token: string) => token === q.inputToken ? { decimals: inDecimals, symbol: q.inputSymbol } : { decimals: outDecimals, symbol: q.outputSymbol };
  const feeOf = (fee: { readonly token: string; readonly amount: string }) => units(fee.amount, sideOf(fee.token).decimals, sideOf(fee.token).symbol);
  const fees = [binding.gasFee, ...binding.zeroExFee ? [binding.zeroExFee] : []];
  const sameToken = fees.every(fee => fee.token === fees[0]!.token);
  const feeText = sameToken ? feeOf({ token: fees[0]!.token, amount: fees.reduce((sum, fee) => sum + BigInt(fee.amount), 0n).toString() })
    : fees.map(feeOf).every(Boolean) ? fees.map(feeOf).join(' + ') : null;
  const summaryLines = kind === 'approval' ? lines(
    ['Approve', binding.approval!.unlimited ? `Unlimited ${q.inputSymbol}` : units(binding.approval!.value, inDecimals, q.inputSymbol)],
    ['Spender', `Permit2 ${binding.permit2}`], ['For', `Swap ${q.inputSymbol} → ${q.outputSymbol} on Robinhood Chain`], ['Network fee', 'Included in the swap'])
    : lines(['Swap', `${units(q.amountIn, inDecimals, q.inputSymbol)} → ${q.outputSymbol} on Robinhood Chain`],
      ['Minimum received', units(q.minimumOut, outDecimals, q.outputSymbol)], ['Fees included in the swap', feeText], ['Executed by', `0x Settler ${binding.settler}`]);
  if (!summaryLines) return refuse(NO_MATCH);
  return { ok: true, value: { attempt: `${flow}:${attempt.attemptId}:${kind}`, owner, expiresAtMs: expires, typedData: { digest, kind },
    summary: { flow: flow as SigningSummary['flow'], runId, network: 'Robinhood Chain', chain: 'eip155:4663', realFunds: true,
      action: kind === 'approval' ? 'Token approval (signature)' : 'Swap (signature)', owner, lines: summaryLines, expiresAt: new Date(expires).toISOString() } } };
}

// ── Owner requirement (FloFi Wallet + Circle): a user-funded workflow run's due Circle-paid group ──────────────────────────────────
/** What the gate reads of a workflow run (`loadSigningRun` for its group flows): the run and its groups as the run store returns them. */
export type CircleSigningRun = { readonly run: { readonly runId: string; readonly mode: string | null; readonly state: string; readonly currentStep: number;
    /** The run's own workflow (read only to name the assets a Batch Payment's operation moves). */ readonly strategy?: unknown; readonly workflowHash?: string };
  readonly groups: readonly { readonly groupIndex: number; readonly chain: string; readonly feePayer: string; readonly strategy: string; readonly state: string;
    readonly stepFrom: number; readonly stepTo: number; readonly validUntil: Date | string | null; readonly prepared: unknown;
    /** The owner's recorded answer for the group and what became of it (read only to cancel a signed operation). */ readonly authorization?: unknown;
    readonly outcome?: unknown; /** Why it closed, with what the chain showed after that (read only for the same cancellation). */ readonly code?: string | null }[] };
const CIRCLE_NETWORKS: Readonly<Record<string, { readonly chainId: number; readonly network: string }>> = Object.freeze({
  'base-circle-gas': { chainId: 8453, network: 'Base' }, 'arbitrum-circle-gas': { chainId: 42161, network: 'Arbitrum' }, 'ethereum-circle-gas': { chainId: 1, network: 'Ethereum' } });
const isCircleFlow = (flow: SigningFlow) => Object.hasOwn(CIRCLE_NETWORKS, flow);
/** MASTER-002 (P02): the first operation of a never-upgraded address, paid in its own ETH, on each FloFi mainnet (`user-funded/first-use.ts`). */
const isFirstUseFlow = (flow: SigningFlow) => flow.endsWith('-first-use');
/**
 * P05: what an operation moves, read from the calls it executes: they must encode to exactly the operation's call data, and every payment
 * must be the one call its step authored (recipient and amount). Asset names and decimals come from the run's own workflow, bound to its hash. The
 * totals come first, then each payment; null when any of it does not agree. BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P08): for every operation, not only a
 * Batch Payment, so the confirmation of a swap, a supply or a bridge paid in USDC says what leaves the wallet, as the Review does. MASTER-002 (P01): and
 * for FloFi Wallet's own batch, whose transaction carries the same call data.
 */
function operationLines(run: CircleSigningRun['run'], prepared: Readonly<Record<string, unknown>>, c: Pick<CircleFacts, 'accountKind' | 'callData'>, chainId: number, owner: string): readonly (readonly [string, string | null])[] | null {
  try {
    const group = prepared.group as EvmGroupCalls, workflow = workflowRequirement(run.strategy, run.workflowHash);
    if (!workflow.ok || group.owner.toLowerCase() !== owner || group.chainId !== chainId || erc4337.ownerAccountCallData(c.accountKind, evmCallsOf(group)) !== c.callData) return null;
    const steps = workflow.value.steps, planned = plannedSteps(workflow.value, group), totals = new Map<string, { amount: bigint; decimals: number; symbol: string }>();
    const payments: [string, string | null][] = [], others: [string, string | null][] = [];
    // Nothing the operation does stays unsaid: every call is one step's own, FloFi's fee, or the deadline check that moves nothing.
    const owned = group.steps.flatMap(step => step.calls), shown = new Set(owned);
    if (shown.size !== owned.length || group.calls.some((call, i) => shown.has(i) === (call.kind === 'PLATFORM_FEE' || call.kind === 'DEADLINE_GUARD'))) return null;
    for (const step of group.steps) {
      const { spend, recipient } = planned.get(step.stepIndex)!, action = steps[step.stepIndex]!.action;
      if (action !== 'transfer') {
        // A swap or bridge also states the least it delivers; a borrow or withdrawal spends nothing and states what it delivers.
        const { minimum, expected: delivered } = planned.get(step.stepIndex)!, said = spend ?? delivered;
        others.push([`Step ${step.stepIndex + 1}`, [action, ...said ? [units(said.units, said.decimals, said.symbol)] : [],
          ...spend && minimum ? [`for at least ${units(minimum.units, minimum.decimals, minimum.symbol)}`] : []].join(' ')]);
        continue;
      }
      const move = step.calls.length === 1 ? group.calls[step.calls[0]!] : undefined;
      if (!spend || !recipient || move?.kind !== 'ERC20_TRANSFER' && move?.kind !== 'NATIVE_TRANSFER' || move.to.toLowerCase() !== recipient.toLowerCase() || move.amount !== spend.units
        // The token the call moves is the one its step names: a symbol and its decimals are never said of another token.
        || (move.kind === 'ERC20_TRANSFER' ? move.token : NATIVE).toLowerCase() !== steps[step.stepIndex]!.inputs[0]?.address.toLowerCase()) return null;
      const total = totals.get(spend.asset) ?? { amount: 0n, decimals: spend.decimals, symbol: spend.symbol };
      totals.set(spend.asset, { ...total, amount: total.amount + BigInt(spend.units) });
      payments.push([`Payment ${payments.length + 1}`, `${units(spend.units, spend.decimals, spend.symbol)} to ${short(recipient)}`]);
    }
    if (!payments.length && !others.length) return null;
    const fees = group.calls.flatMap((call): [string, string | null][] => {
      if (call.kind !== 'PLATFORM_FEE') return [];
      const token = call.token?.toLowerCase(), ref = token ? steps.flatMap(s => [...s.inputs, ...s.outputs]).find(r => r.address.toLowerCase() === token) : nativeUnitOf(chainId);
      return [['FloFi fee', ref ? units(call.amount, ref.decimals, ref.symbol) : null]];
    });
    return [...payments.length ? [['You send', [...totals.values()].map(t => units(t.amount.toString(), t.decimals, t.symbol)).join(' and ')] as const] : [], ...fees, ...others, ...payments];
  } catch { return null; }
}
/**
 * A FloFi Wallet signature for the run's DUE Circle-paid group on this flow's network (PREPARED, still valid, its fee payer = the request's
 * address = a managed wallet of this account), re-derived from the prepared group alone — never from the page:
 *   authorization  stage AUTHORIZATION, the owner's consent recorded, exactly the recorded tuple (this chain, the pinned Simple7702Account v0.8,
 *                  the recorded nonce), and that nonce still the account's pending one (FLOFI_WALLET_NONCE_MISMATCH otherwise: the account moved)
 *   permit         stage PERMIT: exactly the USDC permit of the facts (spender = Circle's pinned paymaster, value = the reviewed cap)
 *   operation      stage OPERATION: exactly the operation's typed data rebuilt from the facts
 * Each is claimed once (its attempt id names the run, the group, the PREPARATION, the kind and what it binds): the account nonce and the USDC
 * permit nonce stay the same when the group is prepared again (a cancel in Privy, a retryable refusal, an expiry), so only the preparation's own
 * identity (`preparationId`; a preparation stored before it: its validity) lets a later preparation be signed, while each one is signed once.
 * The summary is the Review's own words.
 *
 * MASTER-002 (P02): `*-first-use` flows are the same gate for the run's due first use paid in ETH: the authorization and the operation, never a permit. Each
 * flow matches only its own kind of artifact, so neither can be signed under the other's words.
 */
async function circleGroupSigning(flow: SigningFlow, runId: string, loaded: CircleSigningRun, request: ManagedSigningRequest, deps: ManagedSigningDeps,
  now: number): Promise<ManagedSigningResult> {
  const firstUse = isFirstUseFlow(flow), network = (firstUse ? evmNetworkOf(flow) : CIRCLE_NETWORKS[flow])!, run = loaded.run;
  if (request.ecosystem !== 'evm-authorization' && request.ecosystem !== 'evm-typed-data') return refuse(NO_MATCH);
  if (run.runId !== runId || run.mode !== 'USER_FUNDED' || !['RUNNING', 'ATTENTION'].includes(run.state)) return refuse(NO_MATCH);
  const address = request.address.toLowerCase(), chain = `eip155:${network.chainId}`;
  const due = loaded.groups.filter(g => g.chain === chain && g.state === 'PREPARED' && g.strategy === 'EVM_USER_OPERATION' && g.stepFrom <= run.currentStep
    && run.currentStep <= g.stepTo && g.feePayer.toLowerCase() === address);
  const g = due.length === 1 ? due[0]! : null;
  const prepared = g?.prepared && typeof g.prepared === 'object' ? g.prepared as Readonly<Record<string, unknown>> : null;
  const c: StagedFacts | null = firstUse ? firstUseFactsOf(prepared) : circleFactsOf(prepared);
  if (!g || !prepared || !c || Number(prepared.chainId) !== network.chainId || String(prepared.owner).toLowerCase() !== address) return refuse(NO_MATCH);
  const expires = g.validUntil ? new Date(g.validUntil).getTime() : NaN;
  if (!Number.isFinite(expires) || expires <= now) return refuse('FLOFI_WALLET_REVIEW_EXPIRED');
  let kind: 'authorization' | 'permit' | 'operation', digest: string, bound: string;
  if (request.ecosystem === 'evm-authorization') {
    // The upgrade: only after the owner's consent in FloFi (Privy shows no confirmation screen for an authorization), only the recorded tuple.
    if (c.stage !== 'AUTHORIZATION' || !c.upgrade) return refuse(NO_MATCH);
    if (!c.upgrade.consentedAt) return refuse('FLOFI_WALLET_UPGRADE_CONSENT_REQUIRED');
    const tuple = circleUpgradeAuthorization(c), a = request.authorization;
    if (a.chainId !== network.chainId || a.chainId !== tuple.chainId || a.contractAddress.toLowerCase() !== erc4337.SIMPLE_7702_ACCOUNT_V0_8
      || tuple.address !== erc4337.SIMPLE_7702_ACCOUNT_V0_8 || a.nonce !== tuple.nonce) return refuse('FLOFI_WALLET_AUTHORIZATION_UNSUPPORTED');
    if (!deps.pendingNonce) return refuse('FLOFI_WALLET_NETWORK_READ_FAILED');
    let pending: bigint;
    try { pending = await deps.pendingNonce(network.chainId, address); } catch { return refuse('FLOFI_WALLET_NETWORK_READ_FAILED'); }
    if (pending !== tuple.nonce) return refuse('FLOFI_WALLET_NONCE_MISMATCH');
    kind = 'authorization'; digest = erc4337.eip7702AuthorizationHash(tuple); bound = tuple.nonce.toString();
  } else {
    let requested: string;
    try { requested = eip712.hashTypedData(request.typedData); } catch { return refuse('FLOFI_WALLET_TYPED_DATA_UNSUPPORTED'); }
    const content = typedContent(request.typedData);
    let expected: eip712.TypedData;
    try {
      expected = (c.stage === 'PERMIT' ? circlePaymaster.permitTypedData(circlePermitOf(c as CircleFacts, network.chainId, address))
        : c.stage === 'OPERATION' ? circleOperationTypedData(c, network.chainId, stagedOperationOf(c, address)) : null) as unknown as eip712.TypedData;
    } catch { return refuse(NO_MATCH); }
    if (!expected || requested !== eip712.hashTypedData(expected) || content !== typedContent(expected)) return refuse(NO_MATCH);
    kind = c.stage === 'PERMIT' ? 'permit' : 'operation'; digest = requested;
    bound = kind === 'permit' ? (c as CircleFacts).permitNonce : circleUserOpHash(c, network.chainId, stagedOperationOf(c, address));
  }
  if (!await deps.managed('evm', address)) return refuse(NO_MATCH);
  // What the fee may take at most, in the words of who takes it: Circle, in USDC; or the EntryPoint, in the network's coin, keeping what it does not use as a deposit.
  const cap = isFirstUse(c) ? nativeUnits(network.chainId, (c.stage === 'OPERATION' ? firstUseMaxCost(c) : c.maximum).toString()) : units(circleGasPayment(c).maxFee.amount, circleGasPayment(c).maxFee.decimals, 'USDC');
  const feeLine: readonly [string, string | null] = ['Network fee', cap === null ? null : isFirstUse(c) ? `At most ${cap}, from your ${nativeUnitOf(network.chainId).symbol}; what it does not use stays as this address's deposit in the EntryPoint`
    : `At most ${cap}, paid from your USDC through Circle`];
  const moves = kind === 'operation' ? operationLines(run, prepared, c, network.chainId, address) : [];
  if (!moves) return refuse(NO_MATCH);
  const summaryLines = kind === 'authorization' ? lines(
    ['Upgrade', `This FloFi Wallet address on ${network.network} to a smart account (EIP-7702)`],
    ['Why', isFirstUse(c) ? 'So every payment runs in one operation: all of them or none' : 'So its network fee can be paid in USDC'],
    ['What stays the same', 'Your address, balances and control'],
    ['Smart account', `Open-source Simple7702Account ${short(erc4337.SIMPLE_7702_ACCOUNT_V0_8)}; stays until you replace it`], feeLine)
    : kind === 'permit' ? lines(['Approve', `${cap ?? '—'} for the network fee`], ['Spender', `Circle paymaster ${(c as CircleFacts).paymaster}`], feeLine)
    : lines(c.atomicOnly ? ['Payments', `${g.stepTo - g.stepFrom + 1} on ${network.network} in one operation: all of them or none`]
      : ['Operation', `FloFi workflow steps on ${network.network}`], feeLine,
      ['Account', c.upgrade ? 'Upgraded to a smart account in this operation' : 'Your smart account'], ...moves);
  if (!summaryLines) return refuse(NO_MATCH);
  const preparation = c.preparationId ?? `v${expires}`;
  return { ok: true, value: { attempt: `${flow}:${runId}:g${g.groupIndex}:${preparation}:${kind}:${bound}`, owner: address, expiresAtMs: expires,
    ...kind === 'authorization' ? { authorization: { digest } } : { typedData: { digest, kind } },
    summary: { flow: flow as SigningSummary['flow'], runId, network: network.network, chain, realFunds: true,
      action: kind === 'authorization' ? 'Smart account upgrade (signature)' : kind === 'permit' ? 'USDC permit for the network fee (signature)' : 'Workflow operation (signature)',
      owner: address, lines: summaryLines, expiresAt: new Date(expires).toISOString() } } };
}

/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01): the run's DUE FloFi Wallet batch on this flow's network (PREPARED, unanswered, still valid, its fee payer = the
 * transaction's sender = a managed wallet of this account): exactly the one transaction its preparation fixed (`own-batch.ts`), the address to itself,
 * re-derived from the group's own calls. Every field is bound: recipient, no value, call data, number, gas and fees.
 *
 * Two facts are read from the chain now, because the preparation may be minutes old. The address must still be delegated to exactly the reviewed smart
 * account: a self-call to an address without code succeeds and does nothing. And its next number must still be the prepared one: another transaction
 * on its way would leave this one waiting behind it, or drop it. One signature per preparation; a later one keeps the number, so they exclude each other.
 *
 * MASTER-003 (P02), an address's first batch (`facts.upgrade`): the same transaction also carries the owner's authorization, which is asked for first. Both need the
 * owner's consent recorded in FloFi, an address that still has no code, and the prepared number still next: then nothing can have been delegated in between,
 * and the authorization (the number after it) replaces nothing. Each is signed once per preparation.
 */
async function walletBatchSigning(flow: SigningFlow, runId: string, loaded: CircleSigningRun, request: ManagedSigningRequest, deps: ManagedSigningDeps, now: number): Promise<ManagedSigningResult> {
  const network = evmNetworkOf(flow), run = loaded.run;
  if (!network || request.ecosystem !== 'evm' && request.ecosystem !== 'evm-authorization' || run.runId !== runId || run.mode !== 'USER_FUNDED' || !['RUNNING', 'ATTENTION'].includes(run.state)) return refuse(NO_MATCH);
  const owner = request.ecosystem === 'evm' ? request.tx.from : request.address.toLowerCase(), chain = `eip155:${network.chainId}`;
  const due = loaded.groups.filter(g => g.chain === chain && g.state === 'PREPARED' && g.strategy === 'EVM_WALLET_BATCH' && !g.authorization && g.stepFrom <= run.currentStep
    && run.currentStep <= g.stepTo && g.feePayer.toLowerCase() === owner);
  const g = due.length === 1 ? due[0]! : null, prepared = record(g?.prepared), facts = ownBatchOf(prepared);
  if (!g || !prepared || !facts || Number(prepared.chainId) !== network.chainId || String(prepared.owner).toLowerCase() !== owner) return refuse(NO_MATCH);
  // The Review ends before the calls' deadline on chain: what is signed here must still be sent, and mined, inside it.
  const expires = g.validUntil ? new Date(g.validUntil).getTime() - OWN_BATCH_SEND_MARGIN_MS : NaN;
  if (!Number.isFinite(expires) || expires <= now) return refuse('FLOFI_WALLET_REVIEW_EXPIRED');
  const bound = ownBatchTransaction(facts, prepared.request as Parameters<typeof ownBatchTransaction>[1]);
  if (bound.from !== owner || bound.chainId !== network.chainId) return refuse(NO_MATCH);
  if (bound.authorization && !facts.upgrade?.consentedAt) return refuse('FLOFI_WALLET_UPGRADE_CONSENT_REQUIRED');
  const asked = request.ecosystem === 'evm-authorization' ? request.authorization : null;
  if (asked && (!bound.authorization || asked.chainId !== bound.authorization.chainId || asked.contractAddress.toLowerCase() !== erc4337.SIMPLE_7702_ACCOUNT_V0_8
    || bound.authorization.address !== erc4337.SIMPLE_7702_ACCOUNT_V0_8 || asked.nonce !== bound.authorization.nonce)) return refuse('FLOFI_WALLET_AUTHORIZATION_UNSUPPORTED');
  const fields = asked ? null : await evmFields(request, bound, deps);
  if (fields && !fields.ok) return refuse(fields.code);
  if (!await deps.managed('evm', owner)) return refuse(NO_MATCH);
  if (!deps.accountCode || !deps.pendingNonce) return refuse('FLOFI_WALLET_NETWORK_READ_FAILED');
  let code: string, next: bigint;
  try { [code, next] = await Promise.all([deps.accountCode(network.chainId, owner), deps.pendingNonce(network.chainId, owner)]); } catch { return refuse('FLOFI_WALLET_NETWORK_READ_FAILED'); }
  if (code.toLowerCase() !== (bound.authorization ? '0x' : delegatedCode(facts.delegate))) return refuse('FLOFI_WALLET_BATCH_ACCOUNT_CHANGED');
  if (next !== BigInt(bound.nonce)) return refuse('FLOFI_WALLET_NONCE_MISMATCH');
  const moves = operationLines(run, prepared, { accountKind: facts.accountKind, callData: bound.data }, network.chainId, owner);
  const steps = g.stepTo - g.stepFrom + 1;
  const summaryLines = moves && lines(['Batch', `${steps === 1 ? '1 step' : `${steps} steps`} on ${network.network} in one transaction: all of it or nothing`],
    // On Base (OP Stack) the L1 data fee is charged on top of gas × maxFeePerGas: the line says so instead of calling it a maximum.
    [`Max network fee${l1Beside(network.chainId)}`, nativeUnits(network.chainId, BigInt(bound.gas) * BigInt(bound.maxFeePerGas))],
    ...bound.authorization ? [['Upgrade', `This address becomes a smart account in the same transaction (${short(facts.delegate)}), as you agreed in FloFi`] as const] : [], ...moves,
    ['Contract', `Your own address, a smart account (${short(facts.delegate)})`]);
  if (!summaryLines) return refuse(NO_MATCH);
  if (asked) return { ok: true, value: { attempt: `${flow}:${runId}:g${g.groupIndex}:${facts.preparationId}:authorization`, owner, expiresAtMs: expires,
    authorization: { digest: erc4337.eip7702AuthorizationHash(bound.authorization!), chainId: network.chainId },
    summary: { flow: flow as SigningSummary['flow'], runId, network: network.network, chain, realFunds: true, action: 'Smart account upgrade (signature)', owner, lines: summaryLines,
      expiresAt: new Date(expires).toISOString() } } };
  if (!fields) return refuse(NO_MATCH);
  return { ok: true, value: { attempt: `${flow}:${runId}:g${g.groupIndex}:${facts.preparationId}`, owner, expiresAtMs: expires, evm: { chainId: network.chainId, tx: fields.tx },
    batch: { groupIndex: g.groupIndex, preparationId: facts.preparationId },
    summary: { flow: flow as SigningSummary['flow'], runId, network: network.network, chain, realFunds: true, action: 'Workflow batch', owner, lines: summaryLines,
      expiresAt: new Date(expires).toISOString() } } };
}

// ── P05: a user-funded workflow run's Solana Batch Payment, and the cancellation of a signed operation FloFi never relayed ─────────
/**
 * The run's DUE Solana Batch Payment (PREPARED, unsigned, still valid, its fee payer = a managed wallet of this account): exactly the ONE v0
 * transaction the run prepared. The stored artifact is first re-derived from its own message (`assertSolanaBatchArtifact`: every recipient, amount,
 * token account and the manifest hash), so the summary states what the bytes do. One signature per prepared message: a preparation after it expired
 * has another blockhash, hence another message, and only follows the chain's proof that the earlier one never landed (workflow-runs/service.ts).
 */
async function solanaBatchSigning(flow: 'solana-batch-payment', runId: string, loaded: CircleSigningRun, request: ManagedSigningRequest, deps: ManagedSigningDeps,
  now: number): Promise<ManagedSigningResult> {
  const run = loaded.run;
  if (run.runId !== runId || run.mode !== 'USER_FUNDED' || !['RUNNING', 'ATTENTION'].includes(run.state)) return refuse(NO_MATCH);
  const due = loaded.groups.filter(g => g.chain === SOLANA_MAINNET && g.state === 'PREPARED' && g.strategy === 'SOLANA_SIGN_ALL' && g.stepFrom === run.currentStep);
  const g = due.length === 1 ? due[0]! : null, prepared = record(g?.prepared);
  if (!g || !prepared || g.authorization || !isSolanaBatchPrepared(prepared) || prepared.owner !== g.feePayer) return refuse(NO_MATCH);
  const tx = (prepared.transactions as readonly SolanaGroupTx[])[0]!, batch = tx.batch!, legs = tx.legs!;
  assertSolanaBatchArtifact(tx, g.feePayer);
  if (tx.stepIndex !== g.stepFrom || legs.length !== g.stepTo - g.stepFrom + 1) return refuse(NO_MATCH);
  const amount = (value: string) => units(value, batch.asset.decimals, batch.asset.symbol);
  return solanaMatch(flow, runId, g.feePayer, tx, g.validUntil ? new Date(g.validUntil).toISOString() : '', `${flow}:${runId}:g${g.groupIndex}:${tx.messageHash}`,
    request, deps, now, () => lines(
      ['You send', amount(batch.total)],
      ['Payments', `${legs.length} in one transaction: all of them or none`],
      ['Max network cost', units(batch.maximumNetworkCostLamports, 9, 'SOL')],
      ['Token mint', batch.asset.mint ?? undefined],
      ...legs.map((leg, i): readonly [string, string | null] => { const paid = amount(leg.amount); return [`Payment ${i + 1}`, paid && `${paid} to ${short(leg.recipient)}`]; })), 'Batch payment');
}
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P04): the run's DUE Solana step (PREPARED, unsigned, still valid, its fee payer = a managed wallet of this
 * account): exactly the ONE transaction the run prepared for it, a transfer or a Jupiter swap. The stored artifact is first re-derived from its own
 * message (`assertSolanaStepArtifact`), so the summary states what the bytes do. One signature per prepared message: another step, or the same one
 * prepared again after the chain proved the earlier message never landed, is another message and another claim.
 */
async function solanaStepSigning(flow: 'solana-workflow-step', runId: string, loaded: CircleSigningRun, request: ManagedSigningRequest, deps: ManagedSigningDeps,
  now: number): Promise<ManagedSigningResult> {
  const run = loaded.run;
  if (run.runId !== runId || run.mode !== 'USER_FUNDED' || !['RUNNING', 'ATTENTION'].includes(run.state)) return refuse(NO_MATCH);
  const due = loaded.groups.filter(g => g.chain === SOLANA_MAINNET && g.state === 'PREPARED' && g.strategy === 'SOLANA_SIGN_ALL' && g.stepFrom === run.currentStep);
  const g = due.length === 1 ? due[0]! : null, prepared = record(g?.prepared);
  if (!g || !prepared || g.authorization || g.stepFrom !== g.stepTo || !isSolanaStepPrepared(prepared) || prepared.owner !== g.feePayer) return refuse(NO_MATCH);
  const tx = (prepared.transactions as readonly SolanaGroupTx[])[0]!, step = assertSolanaStepArtifact(tx, g.feePayer);
  if (tx.stepIndex !== g.stepFrom) return refuse(NO_MATCH);
  // The same words as the step's own flow (`solanaTransfer`, `solanaSwap`): an unlisted token is named by its mint.
  const named = (asset: { readonly symbol: string; readonly mint: string | null }) => asset.symbol === 'SPL token' && asset.mint ? short(asset.mint) : asset.symbol;
  const cost = tx.gas ? koraFeeLine(tx.gas) : ['Max network cost', units(tx.maximumNetworkCostLamports ?? tx.estimatedFeeLamports, 9, 'SOL')] as const;
  return solanaMatch(flow, runId, g.feePayer, { ...tx, ...tx.gas ? { feePayer: tx.gas.feePayer } : {} }, g.validUntil ? new Date(g.validUntil).toISOString() : '',
    `${flow}:${runId}:g${g.groupIndex}:${tx.messageHash}`, request, deps, now, () => step.kind === 'TRANSFER' ? lines(
      ['Step', String(tx.stepIndex + 1)],
      ['You send', units(step.amount, step.asset.decimals, named(step.asset))],
      ['Recipient', step.recipient],
      ['Token mint', step.asset.mint ?? undefined],
      cost) : lines(
      ['Step', String(tx.stepIndex + 1)],
      ['You pay', units(step.amount, step.input.decimals, named(step.input))],
      ['Expected to receive', units(step.expectedOut, step.output.decimals, named(step.output))],
      ['Minimum received', units(step.minimumOut, step.output.decimals, named(step.output))],
      ['Max slippage', percent(step.slippageBps)],
      cost,
      ['Provider', 'Jupiter']), step.kind === 'TRANSFER' ? 'Transfer' : 'Swap');
}
const REVOKE_NETWORKS: Readonly<Record<string, { readonly chainId: number; readonly network: string }>> = Object.freeze({ 'base-operation-revoke': { chainId: 8453, network: 'Base' },
  'arbitrum-operation-revoke': { chainId: 42161, network: 'Arbitrum' }, 'ethereum-operation-revoke': { chainId: 1, network: 'Ethereum' },
  'robinhood-operation-revoke': { chainId: 4663, network: 'Robinhood Chain' } });
const isRevokeFlow = (flow: SigningFlow) => Object.hasOwn(REVOKE_NETWORKS, flow);
/** How long a cancellation's signature may take from its request to its broadcast (it has no Review of its own that could expire). */
const REVOKE_WINDOW_MS = 10 * 60_000;
/**
 * The owner cancels one operation they signed for a run that can no longer relay it (the run ended, or it halted AT that group), exactly where the
 * workflow page offers it: `EntryPoint.incrementNonce(key)` of that group's own nonce key, on the EntryPoint its account uses, with no value.
 * It moves no funds; repeated, it only spends the same key again. An operation FloFi may still submit, or one that reached the chain (it spent that
 * nonce already, so there is nothing to cancel), never matches.
 * One signature per nonce, fee and window: it has no preparation to make anew, so a cancel in Privy may be asked again in the next window (the
 * account's nonce still admits it once).
 */
async function operationRevoke(flow: SigningFlow, runId: string, loaded: CircleSigningRun, request: ManagedSigningRequest, deps: ManagedSigningDeps, now: number): Promise<ManagedSigningResult> {
  const network = REVOKE_NETWORKS[flow]!, run = loaded.run, gas = OPERATION_REVOKE_GAS[network.chainId];
  if (request.ecosystem !== 'evm' || !gas || run.runId !== runId || run.mode !== 'USER_FUNDED' || ['PENDING', 'RUNNING', 'ATTENTION'].includes(run.state)) return refuse(NO_MATCH);
  const owner = request.tx.from, chain = `eip155:${network.chainId}`;
  const matches = loaded.groups.flatMap(g => {
    const onChain = record(g.outcome)?.transactions;
    if (g.chain !== chain || g.strategy !== 'EVM_USER_OPERATION' || !g.authorization || ['SUBMITTED', 'UNCERTAIN', 'RECONCILED'].includes(g.state) || Array.isArray(onChain) && onChain.length > 0
      || g.code === CIRCLE_OPERATION_CANCELLED || g.code === CIRCLE_OPERATION_NUMBER_USED
      || g.feePayer.toLowerCase() !== owner || run.state === 'HALTED' && !(g.stepFrom <= run.currentStep && run.currentStep <= g.stepTo)) return [];
    const data = erc4337.incrementNonceCall(erc4337.nonceKeyOf(`${runId}:g${g.groupIndex}`));
    return data === request.tx.data ? [{ g, data, entryPoint: stagedFactsOf(record(g.prepared))?.entryPoint ?? erc4337.ENTRY_POINT_V0_7 }] : [];
  });
  const match = matches.length === 1 ? matches[0]! : null;
  if (!match) return refuse(NO_MATCH);
  const fields = await evmFields(request, { from: owner, to: match.entryPoint, value: '0', data: match.data, chainId: network.chainId, gas: gas.toString() }, deps);
  if (!fields.ok) return refuse(fields.code);
  if (!await deps.managed('evm', owner)) return refuse(NO_MATCH);
  const tx = fields.tx, { g } = match, expires = now + REVOKE_WINDOW_MS;
  // On Base (OP Stack) the L1 data fee is charged on top of gas × maxFeePerGas: the line says so instead of calling it a maximum.
  const summaryLines = lines(['Cancels', `The operation you signed for ${g.stepFrom === g.stepTo ? `step ${g.stepFrom + 1}` : `steps ${g.stepFrom + 1} to ${g.stepTo + 1}`}`],
    ['Funds moved', 'None'], ['Contract', `EntryPoint ${match.entryPoint}`], [`Max network cost${l1Beside(network.chainId)}`, nativeUnits(network.chainId, tx.gas * tx.maxFeePerGas)]);
  if (!summaryLines) return refuse(NO_MATCH);
  return { ok: true, value: { attempt: `${flow}:${runId}:g${g.groupIndex}:${tx.nonce}:${tx.maxFeePerGas}:${tx.maxPriorityFeePerGas}:w${Math.floor(now / REVOKE_WINDOW_MS)}`, owner, expiresAtMs: expires, evm: { chainId: network.chainId, tx },
    summary: { flow: flow as SigningSummary['flow'], runId, network: network.network, chain, realFunds: true, action: 'Cancel a signed operation', owner, lines: summaryLines,
      expiresAt: new Date(expires).toISOString() } } };
}

/**
 * The reviewed attempt `request` may be signed for, or the refusal. Unsupported flows are refused by name; every mismatch, foreign owner,
 * stale or already-signed attempt is `FLOFI_WALLET_NO_MATCHING_REVIEW` (the caller learns nothing about other runs).
 */
export async function resolveManagedSigning(context: SigningContext, request: ManagedSigningRequest, deps: ManagedSigningDeps): Promise<ManagedSigningResult> {
  const { flow, runId } = context;
  if (!isSigningFlow(flow)) return refuse('FLOFI_WALLET_FLOW_NOT_SUPPORTED');
  const ecosystem = request.ecosystem === 'evm-typed-data' || request.ecosystem === 'evm-authorization' ? 'evm' : request.ecosystem;
  if (!SIGNING_FLOWS[flow].run.test(runId) || SIGNING_FLOWS[flow].ecosystem !== ecosystem) return refuse(NO_MATCH);
  let loaded: unknown;
  try { loaded = await deps.load(flow, runId); } catch { return refuse('FLOFI_WALLET_REVIEW_UNAVAILABLE'); }
  const run = record(loaded), now = (deps.now ?? Date.now)();
  if (!run) return refuse(NO_MATCH);
  try {
    if (isCircleFlow(flow) || isFirstUseFlow(flow)) return await circleGroupSigning(flow, runId, run as unknown as CircleSigningRun, request, deps, now);
    if (flow === 'solana-batch-payment') return await solanaBatchSigning(flow, runId, run as unknown as CircleSigningRun, request, deps, now);
    if (flow === 'solana-workflow-step') return await solanaStepSigning(flow, runId, run as unknown as CircleSigningRun, request, deps, now);
    if (isWalletBatchFlow(flow)) return await walletBatchSigning(flow, runId, run as unknown as CircleSigningRun, request, deps, now);
    if (isRevokeFlow(flow)) return await operationRevoke(flow, runId, run as unknown as CircleSigningRun, request, deps, now);
    if (request.ecosystem === 'evm-authorization') return refuse(NO_MATCH);
    if (flow === 'jupiter-swap') return await solanaSwap(flow, runId, run as unknown as JupiterRecord, request, deps, now);
    if (flow === 'solana-transfer') return await solanaTransfer(flow, runId, run as unknown as SolanaTransferRecord, request, deps, now);
    if (flow === 'universal-solana-bridge') return await universalSolanaBridge(flow, runId, run as unknown as UniversalRecord, request, deps, now);
    // P05: named before the older name-shape rules below, so none of these flows can fall through to another flow's matcher.
    if (flow === 'universal-evm-bridge') return await universalEvmBridge(flow, runId, run as unknown as UniversalRecord, request, deps, now);
    if (flow.startsWith('crosschain-router')) return await routerBridge(flow, runId, run as unknown as RouterRecord, request, deps, now);
    if (flow.endsWith('-aave')) return await aaveLending(flow, runId, run as unknown as SupplyRecord, request, deps, now);
    if (flow === 'kamino-lending' || flow === 'jupiter-lend') return await solanaLending(flow, runId, run as unknown as SolanaLendingRecord, request, deps, now);
    if (flow === 'jupiter-perps') return await solanaPerps(flow, runId, run as unknown as JupiterPerpsRecord, request, deps, now);
    if (flow === 'orca-liquidity-mainnet') return await orcaLiquidity(flow, runId, run as unknown as OrcaLiquidityRecord, request, deps, now);
    if (flow.endsWith('-liquidity-position')) return await uniswapManage(flow, runId, run as unknown as UniswapPositionRecord, request, deps, now);
    if (flow.endsWith('-liquidity')) return await uniswapOpen(flow, runId, run as unknown as UniswapLiquidityRecord, request, deps, now);
    if (flow.endsWith('-mainnet-transfer')) return await evmTransfer(flow, runId, run as unknown as TransferRecord, request, deps, now);
    if (request.ecosystem === 'evm-typed-data') return await gaslessTypedData(flow, runId, run as unknown as PublicRun, request, deps, now);
    return await evmSwap(flow, runId, run as unknown as PublicRun, request, deps, now);
  } catch {
    // A record of an unexpected shape never matches (fail closed); it is not a read failure.
    return refuse(NO_MATCH);
  }
}

/**
 * A sign-context request body from FloFi Wallet's page: `{flow, runId}` and the exact operation it was asked to sign
 * (`{op:'evm_sign_transaction', address, tx}` with every EIP-1559 field, or `{op:'solana_sign_transaction', address, chain, transaction}` with
 * the unsigned wire transaction in base64). The binding may also travel as the operation's own `signing: {flow, runId}` (protocol.ts).
 */
export function parseSigningRequest(value: unknown): { readonly context: SigningContext; readonly request: ManagedSigningRequest } | null {
  const body = record(value), nested = body && record(body.signing);
  // Either `{flow, runId, op, …}` or the operation exactly as FloFi Wallet received it, with its `signing` binding.
  const r = nested ? Object.fromEntries(Object.entries(body!).filter(([key]) => key !== 'signing').concat(Object.entries(nested))) : body;
  if (!r || nested && (Object.keys(nested).length !== 2 || 'flow' in body! || 'runId' in body!)) return null;
  const flow = r.flow, runId = r.runId;
  if (typeof flow !== 'string' || typeof runId !== 'string') return null;
  const context = { flow, runId };
  if (r.op === 'evm_sign_transaction' && Object.keys(r).length === 5) {
    const tx = record(r.tx);
    const keys = ['from', 'to', 'value', 'data', 'chainId', 'nonce', 'gas', 'maxFeePerGas', 'maxPriorityFeePerGas'];
    if (!tx || Object.keys(tx).length !== keys.length + ('authorization' in tx ? 1 : 0) || !keys.every(key => typeof tx[key] === 'string')) return null;
    const lower = Object.fromEntries(keys.map(key => [key, (tx[key] as string).toLowerCase()])) as Record<string, string>;
    if (!ADDRESS.test(lower.from!) || !ADDRESS.test(lower.to!) || !HEX.test(lower.data!) || lower.data!.length > 262_146) return null;
    if (typeof r.address !== 'string' || r.address.toLowerCase() !== lower.from) return null;
    const quantity = (key: string) => /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/.test(lower[key]!) ? BigInt(lower[key]!) : null;
    // MASTER-003 (P02): the authorization of an address's first batch, re-read here as the owner's own signature on this transaction's chain, or refused.
    const carried = tx.authorization === undefined ? undefined : parseSignedAuthorization(tx.authorization), chain = quantity('chainId');
    let authorization: erc4337.SignedEip7702Authorization | undefined;
    if (carried !== undefined) try {
      authorization = erc4337.signedEip7702Authorization({ chainId: Number(chain), address: carried!.contractAddress, nonce: BigInt(carried!.nonce) }, carried!.signature, lower.from!);
    } catch { return null; }
    const fields = { value: quantity('value'), chainId: quantity('chainId'), nonce: quantity('nonce'), gas: quantity('gas'), maxFeePerGas: quantity('maxFeePerGas'),
      maxPriorityFeePerGas: quantity('maxPriorityFeePerGas') };
    if (Object.values(fields).some(field => field === null)) return null;
    return { context, request: { ecosystem: 'evm', tx: { from: lower.from!, to: lower.to!, data: lower.data!, ...fields as { [K in keyof typeof fields]: bigint }, ...authorization ? { authorization } : {} } } };
  }
  if (r.op === 'evm_sign_typed_data' && Object.keys(r).length === 5) {
    const typed = record(r.typedData), address = typeof r.address === 'string' ? r.address.toLowerCase() : '';
    if (!typed || !ADDRESS.test(address) || Object.keys(typed).length !== 4 || !record(typed.types) || !record(typed.domain) || !record(typed.message)
      || typeof typed.primaryType !== 'string' || JSON.stringify(typed).length > 65_536) return null;
    return { context, request: { ecosystem: 'evm-typed-data', address, typedData: typed as unknown as eip712.TypedData } };
  }
  if (r.op === 'evm_sign_authorization' && Object.keys(r).length === 5) {
    const a = record(r.authorization), address = typeof r.address === 'string' ? r.address.toLowerCase() : '';
    if (!a || Object.keys(a).length !== 3 || !ADDRESS.test(address) || typeof a.chainId !== 'number' || !Number.isSafeInteger(a.chainId) || a.chainId <= 0
      || typeof a.contractAddress !== 'string' || !ADDRESS.test(a.contractAddress.toLowerCase()) || typeof a.nonce !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(a.nonce)
      || BigInt(a.nonce) >= 1n << 64n) return null;
    return { context, request: { ecosystem: 'evm-authorization', address, authorization: { chainId: a.chainId, contractAddress: a.contractAddress.toLowerCase(), nonce: BigInt(a.nonce) } } };
  }
  if (r.op === 'solana_sign_transaction' && Object.keys(r).length === 6 && r.chain === 'solana:mainnet'
    && typeof r.address === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(r.address)) {
    // A pre-filled co-signer slot is parsed (and flagged): only a flow that reviewed exactly those bytes can match it.
    const wire = fromBase64(r.transaction), parsed = wire && solanaWireMessage(wire);
    return parsed ? { context, request: { ecosystem: 'solana', chain: r.chain, address: r.address, message: parsed.message, wire: wire!, presigned: parsed.presigned } } : null;
  }
  return null;
}
