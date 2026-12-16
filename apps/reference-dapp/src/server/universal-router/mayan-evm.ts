// SPDX-License-Identifier: AGPL-3.0-only
/**
 * FAST_MCTP from Base, Arbitrum One or Ethereum. The Forwarder can swap into USDC before the burn.
 * Payload 1 is a direct bridge. Payload 3 carries the auction minimum, recipient and refund terms.
 *
 * Trust model (owner decision for Mayan, BUILD-FLOFI-MAYAN-INTEGRATION-001): the pinned official deployments (Mayan Forwarder and FastMCTP, Circle's
 * proxies and implementations, USDC), Mayan's quote and status APIs and Circle's Iris message/attestation association are accepted dependencies.
 * FloFi still proves: the exact calldata, the owner's exact debit, the single burn and message with every field rebuilt, Circle's message for that
 * source transaction (and back by nonce), the destination redemption of exactly that message and attestation, and the recipient's net credit.
 * Server-side and read-only: nothing here can sign or send.
 */
import { createHash } from 'node:crypto';
import { publicKeyBytes, supplyTopic, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { isSolanaPublicKey, SOLANA_MAINNET, type UniversalRoute } from '@defi-workflow-engine/workflow-contracts';
import type { Rpc } from '../public-testnet-service.ts';
import type { UniversalHttp } from './http.ts';
import type { ProviderStatusHint } from './relay-provider.ts';
import type { DestinationDelivery, RefundRecord } from './types.ts';
import { verifyMayanSolanaRedemption } from './mayan-solana-destination.ts';
import { evmCanonicalReceipt, evmCodeSha256, hex, isObject, quantity } from './evm-chain.ts';
import { assertMayanEvmPins, assertMayanSolanaPins, CIRCLE_SOLANA_MESSENGER, CIRCLE_V2_MESSENGER, CIRCLE_V2_TRANSMITTER, MAYAN_CIRCLE_IRIS, MAYAN_EVM_FAST_MCTP,
  MAYAN_FAST_MCTP_PROGRAM, MAYAN_SOURCE_USDC, mayanDestination, mayanDirectFloor, verifyMayanBaseSettlement, type MayanEvmDestination } from './mayan-cctp.ts';

/** Mayan's Forwarder (the official SDK's `MAYAN_FORWARDER_CONTRACT`): immutable, the same bytecode on Base, Arbitrum One and Ethereum. */
export const MAYAN_FORWARDER = '0x337685fdab40d39bd02028545a4ffa7d287cc3e2';
/** Observed read-only on 2026-12-15 (Base block 0x434f6ac, Arbitrum One block 0x1fcb6b68, Ethereum block 0x1966387); not a proxy. */
export const MAYAN_FORWARDER_CODE_SHA256 = 'fd1e4d3166b3aeabd0a40a4d6bf47f94a7a9300d94ca6efb74b1790a76418597';
/**
 * BUILD-FLOFI-MULTICHAIN-COVERAGE-001: a Solana destination's CCTP V2 accounts as FastMCTP sets them for Circle domain 5 (its `domainToCaller(5)`,
 * the same on Base, Arbitrum One and Ethereum, read 2026-12-15; and the Mayan vault its recorded Base → Solana burn mints to). A simulated burn that
 * names anything else is refused, so a changed mapping fails closed at Review.
 */
export const MAYAN_SOLANA_MINT_RECIPIENT = '34CDiCbdFvtkbzn2cYsHmWXxYHYrJ8uGfgXxQSbgTnkp';
export const MAYAN_SOLANA_CALLER = '8qYH55TzU67FbMFGT13gZd5pmfwS6jn1WXbqM67UjYMs';
const MAYAN = MAYAN_EVM_FAST_MCTP, MESSENGER = CIRCLE_V2_MESSENGER, TRANSMITTER = CIRCLE_V2_TRANSMITTER;
const selector = (signature: string) => supplyTopic(signature).slice(0, 10);
const FORWARD_ERC20 = selector('forwardERC20(address,uint256,(uint256,uint256,uint8,bytes32,bytes32),address,bytes)');
const SWAP_AND_FORWARD_ERC20 = selector('swapAndForwardERC20(address,uint256,(uint256,uint256,uint8,bytes32,bytes32),address,bytes,address,uint256,address,bytes)');
const SWAP_AND_FORWARD_ETH = selector('swapAndForwardEth(uint256,address,bytes,address,uint256,address,bytes)');
const BRIDGE = selector('bridge(address,uint256,uint64,uint256,uint64,bytes32,uint32,bytes32,uint8,uint8,uint32,bytes)');
const CREATE_ORDER = selector('createOrder(address,uint256,uint256,uint32,uint32,(uint8,bytes32,bytes32,uint64,uint64,uint64,uint64,uint64,bytes32,uint8))');
const REDEEM = selector('redeem(bytes,bytes)'), FULFILL = selector('fulfillOrder(bytes,bytes,address,bytes)'), REFUND = selector('refund(bytes,bytes)');
const TRANSFER = supplyTopic('Transfer(address,address,uint256)');
const DEPOSIT_FOR_BURN = supplyTopic('DepositForBurn(address,uint256,address,bytes32,uint32,bytes32,bytes32,uint256,uint32,bytes)');
const MESSAGE_SENT = supplyTopic('MessageSent(bytes)');
const ADDRESS = /^0x[0-9a-f]{40}$/, HASH = /^0x[0-9a-f]{64}$/, WORD = /^[0-9a-f]{64}$/;
const UINT64 = 1n << 64n, UINT128 = 1n << 128n;

function requireProof(ok: unknown, code = 'MAYAN_EVM_PROOF_INVALID'): asserts ok {
  if (!ok) throw new Error(code);
}
const word = (value: bigint | number) => BigInt(value).toString(16).padStart(64, '0');
const address = (value: string) => value.slice(2).padStart(64, '0');
const key = (value: string) => Buffer.from(publicKeyBytes(value)).toString('hex');
const u32 = (value: number) => value.toString(16).padStart(8, '0');
const u64 = (value: bigint) => value.toString(16).padStart(16, '0');
const padded = (data: string) => data.padEnd(Math.ceil(data.length / 64) * 64, '0');
const bytesArg = (data: string) => word(BigInt(data.length / 2)) + padded(data);

/** A source swap into the source chain's USDC through Mayan's Forwarder (`swapAndForward…`): the router and calldata of Mayan's official swap API. */
export type MayanEvmSwap = Readonly<{ /** The owner's input token, or null for native ETH. */ token: string | null; router: string; calldata: string; middleMin: bigint }>;
/** FAST_MCTP order mode (payload 3, auction): the solver delivers `tokenOut` (≥ `amountOutMin`, at most 8 decimals) or the order is refunded. */
export type MayanEvmOrder = Readonly<{ /** 32-byte hex, no 0x (zero: the destination's native coin). */ tokenOut: string; amountOutMin: bigint; refundFee: bigint; deadline: bigint }>;
export type MayanEvmIntent = Readonly<{
  /** The source chain (Base, Arbitrum One or Ethereum) and the destination: another of them, or Solana mainnet. */
  source: string; destination: string; owner: string; recipient: string;
  /** The owner's debit: of the source USDC, or of the swap's input token or native ETH. */ amount: bigint;
  redeemFee: bigint; circleMaxFee: bigint; minFinality: number;
  /** The run's guaranteed minimum output, in the output token's base units. */ minimum: bigint;
  swap?: MayanEvmSwap; order?: MayanEvmOrder;
}>;
/** Only for verifying recorded third-party transactions in tests: FloFi's own construction never has a referrer. */
type Referral = Readonly<{ referrer: string; bps: number }>;
const NO_REFERRAL: Referral = Object.freeze({ referrer: '0'.repeat(64), bps: 0 });

/** A destination's CCTP V2 identity, as 32-byte words: its domain, USDC, mint recipient, destination caller and token messenger. */
export type MayanEvmTarget = Readonly<{ chain: string; domain: number; solana: boolean; usdc: string; mint: string; caller: string; messenger: string;
  evm: MayanEvmDestination | null }>;
export function mayanEvmTarget(chain: string): MayanEvmTarget {
  if (chain === SOLANA_MAINNET) return { chain, domain: 5, solana: true, usdc: key(MAYAN_SOURCE_USDC), mint: key(MAYAN_SOLANA_MINT_RECIPIENT), caller: key(MAYAN_SOLANA_CALLER),
    messenger: key(CIRCLE_SOLANA_MESSENGER), evm: null };
  let d: MayanEvmDestination;
  try { d = mayanDestination(chain); } catch { return requireProof(false) as never; }
  return { chain, domain: d.domain, solana: false, usdc: address(d.usdc), mint: address(MAYAN), caller: address(MAYAN), messenger: address(MESSENGER), evm: d };
}
/** The recipient as the 32-byte `destAddr` the hook carries (an EVM address left-padded, or a Solana public key). */
const recipientWord = (intent: Pick<MayanEvmIntent, 'recipient' | 'destination'>) => intent.destination === SOLANA_MAINNET ? key(intent.recipient) : address(intent.recipient);

/** The two chains of an intent, validated (pinned, distinct) with every amount, address, swap and order field bounded. */
export function mayanEvmChains(intent: MayanEvmIntent): { source: MayanEvmDestination; destination: MayanEvmTarget } {
  let source: MayanEvmDestination, destination: MayanEvmTarget;
  try { source = mayanDestination(intent.source); destination = mayanEvmTarget(intent.destination); } catch { return requireProof(false) as never; }
  const { owner, recipient, amount, redeemFee, circleMaxFee, minFinality, minimum, swap, order } = intent;
  const protocol = [MAYAN, MAYAN_FORWARDER, MESSENGER, TRANSMITTER, source.usdc];
  const recipientOk = destination.solana
    ? isSolanaPublicKey(recipient) && ![MAYAN_SOLANA_MINT_RECIPIENT, MAYAN_SOLANA_CALLER, MAYAN_FAST_MCTP_PROGRAM, MAYAN_SOURCE_USDC, CIRCLE_SOLANA_MESSENGER].includes(recipient)
    : ADDRESS.test(recipient) && BigInt(recipient) !== 0n && ![...protocol, destination.evm!.usdc].includes(recipient);
  const bridged = swap ? swap.middleMin : amount;
  requireProof(source.chain !== destination.chain && ADDRESS.test(owner) && BigInt(owner) !== 0n && recipientOk && amount > 0n && amount < (swap ? UINT128 : UINT64) &&
    redeemFee >= 0n && redeemFee < UINT64 && circleMaxFee >= 0n && circleMaxFee + redeemFee < bridged && Number.isInteger(minFinality) && minFinality >= 1 &&
    minFinality <= 2000 && minimum > 0n);
  if (swap) requireProof((swap.token === null || ADDRESS.test(swap.token) && swap.token !== source.usdc && !protocol.includes(swap.token)) && ADDRESS.test(swap.router) &&
    !protocol.includes(swap.router) && /^0x(?:[0-9a-f]{2}){4,24576}$/.test(swap.calldata) && swap.middleMin > 0n && swap.middleMin < UINT64);
  if (order) requireProof(WORD.test(order.tokenOut) && order.amountOutMin > 0n && order.amountOutMin < UINT64 && order.refundFee >= 0n && order.refundFee < UINT64 &&
    order.deadline > 0n && order.deadline < UINT64);
  // A bridge (payload 1) has no on-chain minimum: the guaranteed minimum is FastMCTP's own floor on what is burned (the input, or the swap's minimum).
  else requireProof(minimum <= mayanDirectFloor(bridged, circleMaxFee, redeemFee));
  return { source, destination };
}
/**
 * Mayan's hook. Payload 1 (bridge): recipient, gas drop 0, redeem fee, referrer, referrer bps, custom payload hash (none) — 114 bytes. Payload 3
 * (order): recipient, token out, amountOutMin, gas drop 0, redeem fee, refund fee, deadline, referrer, referrer bps — 138 bytes.
 */
export function mayanEvmHook(intent: Pick<MayanEvmIntent, 'recipient' | 'redeemFee' | 'destination' | 'order'>, referral: Referral = NO_REFERRAL): string {
  const bps = referral.bps.toString(16).padStart(2, '0'), o = intent.order;
  return o ? '0x03' + recipientWord(intent) + o.tokenOut + u64(o.amountOutMin) + u64(0n) + u64(intent.redeemFee) + u64(o.refundFee) + u64(o.deadline) + referral.referrer + bps
    : '0x01' + recipientWord(intent) + u64(0n) + u64(intent.redeemFee) + referral.referrer + bps + '0'.repeat(64);
}
/** FastMCTP's call as the SDK encodes it: `bridge(...)` (payload 1, `getEvmFastMctpBridgeTxPayload`) or `createOrder(...)` (payload 3). */
export function mayanEvmBridgeData(intent: MayanEvmIntent, referral: Referral = NO_REFERRAL): string {
  const { source, destination } = mayanEvmChains(intent), o = intent.order;
  if (o) return CREATE_ORDER + address(source.usdc) + word(intent.amount) + word(intent.circleMaxFee) + word(destination.domain) + word(intent.minFinality) + word(3) +
    recipientWord(intent) + o.tokenOut + word(o.amountOutMin) + word(0) + word(intent.redeemFee) + word(o.refundFee) + word(o.deadline) + referral.referrer + word(referral.bps);
  return BRIDGE + address(source.usdc) + word(intent.amount) + word(intent.redeemFee) + word(intent.circleMaxFee) + word(0) + recipientWord(intent) +
    word(destination.domain) + referral.referrer + word(referral.bps) + word(1) + word(intent.minFinality) + word(12 * 32) + word(0);
}
/**
 * The owner's single deposit call (the SDK's `getFastMctpFromEvmTxPayload`): `forwardERC20(USDC, amount, zero permit, FastMCTP, call)` (value 0), or
 * with a source swap `swapAndForwardERC20(token, amount, zero permit, router, calldata, USDC, middleMin, FastMCTP, call)` (value 0) /
 * `swapAndForwardEth(amount, router, calldata, USDC, middleMin, FastMCTP, call)` (value: the amount).
 */
export function mayanEvmDepositData(intent: MayanEvmIntent, referral: Referral = NO_REFERRAL): string {
  const { source } = mayanEvmChains(intent), inner = mayanEvmBridgeData(intent, referral).slice(2), s = intent.swap;
  if (!s) return FORWARD_ERC20 + address(source.usdc) + word(intent.amount) + word(0).repeat(5) + address(MAYAN) + word(9 * 32) + bytesArg(inner);
  const swapData = s.calldata.slice(2);
  if (s.token === null) return SWAP_AND_FORWARD_ETH + word(intent.amount) + address(s.router) + word(7 * 32) + address(source.usdc) + word(s.middleMin) + address(MAYAN) +
    word(7 * 32 + 32 + padded(swapData).length / 2) + bytesArg(swapData) + bytesArg(inner);
  return SWAP_AND_FORWARD_ERC20 + address(s.token) + word(intent.amount) + word(0).repeat(5) + address(s.router) + word(13 * 32) + address(source.usdc) + word(s.middleMin) +
    address(MAYAN) + word(13 * 32 + 32 + padded(swapData).length / 2) + bytesArg(swapData) + bytesArg(inner);
}
/** The deposit's native value: the swap input for a native-ETH source swap, otherwise zero. */
export const mayanEvmDepositValue = (intent: MayanEvmIntent) => intent.swap && intent.swap.token === null ? intent.amount : 0n;
/** The CCTP V2 message the burn of `burned` USDC emits (nonce, executed finality, executed fee and expiration zero: Circle fills them at attestation). */
export function mayanEvmSentMessage(intent: MayanEvmIntent, referral: Referral = NO_REFERRAL, burned: bigint = intent.amount): string {
  const { source, destination } = mayanEvmChains(intent);
  const body = '00000001' + address(source.usdc) + destination.mint + word(burned) + address(MAYAN) + word(intent.circleMaxFee) + word(0) + word(0) +
    mayanEvmHook(intent, referral).slice(2);
  return '0x00000001' + u32(source.domain) + u32(destination.domain) + word(0) + address(MESSENGER) + destination.messenger + destination.caller + u32(intent.minFinality) +
    u32(0) + body;
}

type Log = { readonly emitter: string; readonly topics: readonly string[]; readonly data: string };
const logsOf = (raw: readonly unknown[]): Log[] => raw.map(l => {
  requireProof(isObject(l) && Array.isArray(l.topics) && l.removed !== true);
  return { emitter: hex(l.address), topics: (l.topics as unknown[]).map(t => hex(t)), data: hex(l.data) };
});
/**
 * The source effects of the owner's deposit (a simulation's or a receipt's logs): the owner pays exactly the input, once, to the Forwarder (a
 * native swap input is the call's own value), and receives nothing back; the Forwarder hands FastMCTP exactly the input USDC, or with a swap at
 * least the swap's minimum; exactly one DepositForBurn and one MessageSent, both rebuilt field by field from the intent and the burned amount.
 */
export function assertMayanEvmSourceEffects(intent: MayanEvmIntent, raw: readonly unknown[], referral: Referral = NO_REFERRAL): { ownerDebit: bigint; burned: bigint; message: string } {
  const { source, destination } = mayanEvmChains(intent), logs = logsOf(raw), owner = '0x' + address(intent.owner);
  const transfers = logs.filter(l => l.topics[0] === TRANSFER && l.topics.length === 3);
  requireProof(transfers.every(t => t.data.length === 66), 'MAYAN_EVM_DEBIT_INVALID');
  const paid = intent.swap ? intent.swap.token : source.usdc;
  const out = transfers.filter(t => t.topics[1] === owner), into = transfers.filter(t => t.topics[2] === owner);
  requireProof(into.length === 0 && (paid === null ? out.length === 0 : out.length === 1 && out[0]!.emitter === paid &&
    out[0]!.topics[2] === '0x' + address(MAYAN_FORWARDER) && BigInt(out[0]!.data) === intent.amount), 'MAYAN_EVM_DEBIT_INVALID');
  const handed = transfers.filter(t => t.emitter === source.usdc && t.topics[1] === '0x' + address(MAYAN_FORWARDER) && t.topics[2] === '0x' + address(MAYAN));
  requireProof(handed.length === 1, 'MAYAN_EVM_DEBIT_INVALID');
  const burned = BigInt(handed[0]!.data);
  requireProof(intent.swap ? burned >= intent.swap.middleMin : burned === intent.amount, 'MAYAN_EVM_DEBIT_INVALID');
  const hook = mayanEvmHook(intent, referral).slice(2);
  const burns = logs.filter(l => l.topics[0] === DEPOSIT_FOR_BURN), sent = logs.filter(l => l.topics[0] === MESSAGE_SENT);
  requireProof(burns.length === 1 && sent.length === 1 && burns[0]!.emitter === MESSENGER && sent[0]!.emitter === TRANSMITTER, 'MAYAN_EVM_BURN_INVALID');
  const burn = burns[0]!;
  requireProof(burn.topics.length === 4 && burn.topics[1] === '0x' + address(source.usdc) && burn.topics[2] === '0x' + address(MAYAN) &&
    burn.topics[3] === '0x' + word(intent.minFinality) && burn.data === '0x' + word(burned) + destination.mint + word(destination.domain) + destination.messenger +
    destination.caller + word(intent.circleMaxFee) + word(7 * 32) + word(hook.length / 2) + padded(hook), 'MAYAN_EVM_BURN_INVALID');
  const message = mayanEvmSentMessage(intent, referral, burned).slice(2);
  requireProof(sent[0]!.data === '0x' + word(32) + word(message.length / 2) + padded(message), 'MAYAN_EVM_BURN_INVALID');
  return { ownerDebit: intent.amount, burned, message: '0x' + message };
}

/** The Forwarder and FastMCTP on the source chain, and Circle's and USDC's pinned deployments there (fails closed on any difference). */
export async function assertMayanEvmSource(rpc: Rpc, chain: string, at: string): Promise<string> {
  const code = 'UNIVERSAL_UNEXPECTED_CONTRACT';
  let d: MayanEvmDestination;
  try { d = mayanDestination(chain); } catch { return requireProof(false, code) as never; }
  requireProof(quantity(await rpc('eth_chainId', [])) === d.chainId && /^0x[0-9a-f]+$/.test(at), code);
  const [forwarder] = await Promise.all([evmCodeSha256(rpc, MAYAN_FORWARDER, at), assertMayanEvmPins(rpc, at, d)]);
  requireProof(forwarder === MAYAN_FORWARDER_CODE_SHA256, code);
  return forwarder;
}

/** Circle's V2 message for a finalized EVM source transaction, rebuilt (with the burned amount) and compared; `null` while Iris has not attested it. */
export function mayanEvmAttestation(raw: unknown, sourceHash: string, intent: MayanEvmIntent, referral: Referral = NO_REFERRAL, burned: bigint = intent.amount) {
  const { source } = mayanEvmChains(intent);
  requireProof(isObject(raw) && Array.isArray(raw.messages) && raw.messages.length >= 1 && raw.messages.length <= 8, 'MAYAN_MESSAGE_MISMATCH');
  const messages: unknown[] = raw.messages;
  requireProof(messages.every(m => isObject(m) && m.cctpVersion === 2), 'MAYAN_MESSAGE_MISMATCH');
  if (messages.some(m => isObject(m) && m.status !== 'complete')) {
    requireProof(messages.every(m => isObject(m) && (m.status === 'pending_confirmations' || m.status === 'complete')), 'MAYAN_MESSAGE_MISMATCH');
    return null;
  }
  // One burn, one message: a second message, or a message that is not exactly this burn's, is never disambiguated by guessing.
  requireProof(messages.length === 1, 'MAYAN_MESSAGE_MISMATCH');
  const m = messages[0] as Record<string, unknown>, sent = mayanEvmSentMessage(intent, referral, burned);
  requireProof(typeof m.message === 'string' && /^0x[0-9a-f]+$/.test(m.message) && m.message.length === sent.length && typeof m.eventNonce === 'string' &&
    HASH.test(m.eventNonce) && BigInt(m.eventNonce) > 0n && typeof m.attestation === 'string' && /^0x(?:[a-f0-9]{130})+$/.test(m.attestation) &&
    m.attestation.length <= 2 + 130 * 16, 'MAYAN_MESSAGE_MISMATCH');
  const message = m.message as string, at = (offset: number, bytes: number) => message.slice(2 + offset * 2, 2 + (offset + bytes) * 2);
  // Circle fills exactly these at attestation (byte offsets in the message): the nonce (12..44), the executed finality (144..148), and in the body
  // the executed fee (312..344) and the expiration block (344..376). Every other byte must be FloFi's rebuild of the burn.
  const finality = Number.parseInt(at(144, 4), 16), fee = BigInt('0x' + at(312, 32)), expiration = at(344, 32);
  const filled = sent.slice(0, 2 + 24) + m.eventNonce.slice(2) + sent.slice(2 + 88, 2 + 288) + u32(finality) + sent.slice(2 + 296, 2 + 624) + word(fee) + expiration +
    sent.slice(2 + 752);
  requireProof(filled === message && [1000, 2000].includes(finality) && finality >= intent.minFinality && fee <= intent.circleMaxFee &&
    (raw.sourceTxHash === undefined || String(raw.sourceTxHash).toLowerCase() === sourceHash), 'MAYAN_MESSAGE_MISMATCH');
  const minted = typeof m.destinationMintTxHash === 'string' && (HASH.test(m.destinationMintTxHash.toLowerCase()) || /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(m.destinationMintTxHash))
    ? m.destinationMintTxHash.startsWith('0x') ? m.destinationMintTxHash.toLowerCase() : m.destinationMintTxHash : null;
  return { nonce: m.eventNonce as string, message, attestation: m.attestation as string, finality, fee, sourceDomain: source.domain, destinationMintTxHash: minted };
}

export type MayanEvmDeliveryDeps = { readonly source: Rpc; readonly destination: Rpc | null; readonly solana?: SolanaRpc; readonly circle: Pick<UniversalHttp, 'get'>;
  readonly iris?: string };
/** The two leading `bytes` arguments of a destination call (`redeem`, `fulfillOrder` or `refund`) whose selector is `expected`. */
function leadingBytes(input: string, selectors: readonly string[]): [string, string] | null {
  if (!selectors.includes(input.slice(0, 10))) return null;
  const body = input.slice(10), at = (offset: bigint) => {
    const start = Number(offset) * 2, length = Number(BigInt('0x' + body.slice(start, start + 64))) * 2;
    return '0x' + body.slice(start + 64, start + 64 + length);
  };
  try { return [at(BigInt('0x' + body.slice(0, 64))), at(BigInt('0x' + body.slice(64, 128)))]; } catch { return null; }
}
/**
 * Read-only reconciliation of an EVM-source run. `sourceHash`: the owner's confirmed deposit. `hash` null: stop after the attestation (its
 * candidates are returned for observation); otherwise prove that candidate is the destination redemption (bridge), fulfilment or refund (order) of
 * exactly this message and attestation — on an EVM chain by the pinned FastMCTP, on Solana by the pinned Mayan program.
 */
export async function verifyMayanEvmDelivery(deps: MayanEvmDeliveryDeps, intent: MayanEvmIntent, sourceHash: string, hash: string | null, referral: Referral = NO_REFERRAL,
  outputMint: string | null = MAYAN_SOURCE_USDC) {
  const result = await observeMayanBurn(deps, intent, sourceHash, referral);
  if (result.kind !== 'ATTESTED' || hash === null) return result;
  return verifyCandidate(deps, intent, result, hash, referral, outputMint);
}

// Bind the source and both Iris lookups once for all candidate hashes in this observation.
async function observeMayanBurn(deps: MayanEvmDeliveryDeps, intent: MayanEvmIntent, sourceHash: string, referral: Referral) {
  const { source } = mayanEvmChains(intent), iris = deps.iris ?? MAYAN_CIRCLE_IRIS;
  requireProof(HASH.test(sourceHash));
  const receipt = await evmCanonicalReceipt(deps.source, sourceHash);
  if (!receipt) return { kind: 'SOURCE_PENDING' as const };
  requireProof(quantity(receipt.status) === 1n && hex(receipt.from) === intent.owner && hex(receipt.to) === MAYAN_FORWARDER && Array.isArray(receipt.logs), 'MAYAN_SOURCE_DEBIT_INVALID');
  const { burned } = assertMayanEvmSourceEffects(intent, receipt.logs, referral);
  const lookup = async (query: string) => {
    const raw = await deps.circle.get(`${iris}/v2/messages/${source.domain}?${query}`);
    // Iris answers 404 until it has indexed the burn: the attestation is pending, not refused.
    return isObject(raw) && raw.__httpStatus === 404 ? null : raw;
  };
  const raw = await lookup('transactionHash=' + sourceHash);
  const proof = raw === null ? null : mayanEvmAttestation(raw, sourceHash, intent, referral, burned);
  if (!proof) return { kind: 'ATTESTATION_PENDING' as const };
  // Circle's nonce index must name the same transaction and message: the association holds in both directions.
  const reverseRaw = await lookup('nonce=' + proof.nonce);
  const reverse = reverseRaw === null ? null : mayanEvmAttestation(reverseRaw, sourceHash, intent, referral, burned);
  requireProof(isObject(reverseRaw) && String(reverseRaw.sourceTxHash ?? '').toLowerCase() === sourceHash && reverse?.message === proof.message &&
    reverse.attestation === proof.attestation, 'MAYAN_MESSAGE_MISMATCH');
  return { kind: 'ATTESTED' as const, ...proof, burned };
}

type AttestedBurn = Extract<Awaited<ReturnType<typeof observeMayanBurn>>, { kind: 'ATTESTED' }>;
async function verifyCandidate(deps: MayanEvmDeliveryDeps, intent: MayanEvmIntent, proof: AttestedBurn, hash: string, referral: Referral, outputMint: string | null) {
  const { source, destination } = mayanEvmChains(intent);
  const { burned, nonce, message, attestation, destinationMintTxHash } = proof;
  const attested = { burned, nonce, message, attestation, destinationMintTxHash };
  if (destination.solana) {
    requireProof(deps.solana && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(hash), 'MAYAN_ATTESTATION_MISMATCH');
    const solana = deps.solana!;
    if (intent.order && (!proof.destinationMintTxHash || hash === proof.destinationMintTxHash)) return { kind: 'DESTINATION_PENDING' as const, ...attested };
    const found = await verifyMayanSolanaRedemption(solana, hash, { message: proof.message, attestation: proof.attestation, recipient: intent.recipient,
      mint: outputMint, minimum: intent.minimum, ...intent.order ? { order: { registration: proof.destinationMintTxHash!,
        refundAmount: burned - proof.fee - intent.order.refundFee } } : {} });
    if (!found) return { kind: 'DESTINATION_PENDING' as const, ...attested };
    await assertMayanSolanaPins(solana, found.slot);
    return { kind: found.kind, ...attested, delivery: { kind: found.kind, amount: found.amount, hash, blockHash: null, blockNumber: found.slot,
      timestamp: found.blockTime, token: found.mint } };
  }
  requireProof(HASH.test(hash) && deps.destination);
  const rpc = deps.destination!;
  const tx = await rpc('eth_getTransactionByHash', [hash]);
  if (!tx || isObject(tx) && tx.blockNumber === null) return { kind: 'DESTINATION_PENDING' as const, ...attested };
  const args = isObject(tx) ? leadingBytes(hex(tx.input), intent.order ? [FULFILL, REFUND] : [REDEEM]) : null;
  requireProof(isObject(tx) && hex(tx.hash) === hash && hex(tx.to) === MAYAN && args && args[0] === proof.message && args[1] === proof.attestation,
    'MAYAN_ATTESTATION_MISMATCH');
  await assertMayanEvmPins(rpc, hex(tx.blockNumber), destination.evm!);
  const burn = { nonce: proof.nonce, messageSender: '', amount: burned, recipient: intent.recipient, minimum: intent.minimum, maxFee: intent.circleMaxFee,
    hook: mayanEvmHook(intent, referral), destination: destination.chain,
    origin: { domain: source.domain, sender: address(MESSENGER), burnToken: address(source.usdc), messageSender: address(MAYAN), finality: proof.finality } };
  const delivery = await verifyMayanBaseSettlement(rpc, burn, hash, { blockHash: hex(tx.blockHash), blockNumber: hex(tx.blockNumber) });
  const token = delivery.kind === 'REFUNDED' ? destination.evm!.usdc : intent.order ? orderTokenAddress(intent.order) : destination.evm!.usdc;
  return { kind: delivery.kind, ...attested, delivery: { ...delivery, blockHash: hex(tx.blockHash), blockNumber: Number(quantity(tx.blockNumber)), timestamp: null, token } };
}
/** An order's EVM output token (`native` for the destination's native coin). */
const orderTokenAddress = (order: MayanEvmOrder) => BigInt('0x' + order.tokenOut) === 0n ? 'native' : '0x' + order.tokenOut.slice(24);

/** A fresh order identity for an EVM-source route: CCTP V2 assigns the on-chain nonce only at attestation, so the run claims this id instead. */
export function mayanEvmOrderId(quoteHash: string, owner: string, entropy: Uint8Array): string {
  requireProof(HASH.test(quoteHash) && ADDRESS.test(owner) && entropy.length === 32);
  return '0x' + createHash('sha256').update('flofi/mayan-evm-order/v1\n' + quoteHash + '\n' + owner + '\n' + Buffer.from(entropy).toString('hex')).digest('hex');
}

/** Mayan's 8-decimal cap on order amounts: base units of a token with `decimals` for an order's `amountOutMin`. */
export const mayanOrderMinimum = (amountOutMin: bigint, decimals: number) => decimals > 8 ? amountOutMin * 10n ** BigInt(decimals - 8) : amountOutMin;
const units = (v: unknown, digits = 30) => typeof v === 'string' && new RegExp(`^(0|[1-9][0-9]{0,${digits}})$`).test(v) ? BigInt(v) : null;
/**
 * The EVM-source route's own terms, re-derived (`MAYAN_FAST_MCTP_EVM_V1`): every field the owner signs must be FloFi's construction from them — the
 * Forwarder approval of exactly the input (none for native ETH), the deposit calldata and value byte for byte, the pinned contracts, both chains'
 * domains, the swap (router and calldata of Mayan's API) and the order (token out, minimum, refund fee, deadline).
 */
export function mayanEvmRouteIntent(route: UniversalRoute): MayanEvmIntent {
  const o = route.order.orderData as Record<string, unknown>, s = route.source;
  const fail = (): never => { throw new Error('UNIVERSAL_ROUTE_TRANSACTION_INVALID'); };
  if (route.provider !== 'mayan' || route.order.kind !== 'MAYAN_FAST_MCTP_EVM_V1' || s.ecosystem !== 'EVM' || route.order.solver !== MAYAN ||
      route.order.depository !== MAYAN_FORWARDER || route.order.refunds.length > 1 || units(o.redeemFee, 19) === null || units(o.circleMaxFee) === null ||
      !Number.isInteger(o.minFinalityThreshold) || route.depositor !== route.refundAddress || !['FAST_MCTP_BRIDGE', 'FAST_MCTP_ORDER'].includes(o.mode as string)) return fail();
  const sw = isObject(o.swap) ? o.swap : null, or = isObject(o.order) ? o.order : null;
  const swap: MayanEvmSwap | undefined = sw ? { token: sw.token === null ? null : typeof sw.token === 'string' ? sw.token : fail(), router: String(sw.router),
    calldata: String(sw.calldata), middleMin: units(sw.middleMin, 19) ?? fail() } : undefined;
  const order: MayanEvmOrder | undefined = or ? { tokenOut: String(or.tokenOut), amountOutMin: units(or.amountOutMin, 19) ?? fail(), refundFee: units(or.refundFee, 19) ?? fail(),
    deadline: units(or.deadline, 19) ?? fail() } : undefined;
  if ((o.mode === 'FAST_MCTP_ORDER') !== (order !== undefined)) return fail();
  const intent: MayanEvmIntent = { source: route.sourceChain, destination: route.destinationChain, owner: route.depositor, recipient: route.recipient,
    amount: BigInt(route.inputAmount), redeemFee: units(o.redeemFee)!, circleMaxFee: units(o.circleMaxFee)!, minFinality: o.minFinalityThreshold as number,
    minimum: BigInt(route.minimumOutput), ...swap ? { swap } : {}, ...order ? { order } : {} };
  let chains: ReturnType<typeof mayanEvmChains>;
  try { chains = mayanEvmChains(intent); } catch { return fail(); }
  const inToken = swap ? swap.token : chains.source.usdc;
  const outOk = order ? route.minimumOutput === mayanOrderMinimum(order.amountOutMin, route.outputToken.decimals).toString() &&
      (BigInt('0x' + order.tokenOut) === 0n ? route.outputToken.kind === 'NATIVE'
        : route.outputToken.kind === 'TOKEN' && (chains.destination.solana ? key(route.outputToken.address!) === order.tokenOut : address(route.outputToken.address!) === order.tokenOut))
    : route.outputToken.address === (chains.destination.solana ? MAYAN_SOURCE_USDC : chains.destination.evm!.usdc);
  const refundsOk = order ? route.order.refunds.length === 1 && route.order.refunds[0]!.chainId === route.destinationChain && route.order.refunds[0]!.recipient === route.recipient &&
    route.order.refunds[0]!.currency === (chains.destination.solana ? MAYAN_SOURCE_USDC : chains.destination.evm!.usdc) : route.order.refunds.length === 0;
  if (route.inputToken.address !== inToken || !outOk || !refundsOk || o.sourceDomain !== chains.source.domain || o.destinationDomain !== chains.destination.domain ||
      o.forwarder !== MAYAN_FORWARDER || s.deposit.to !== MAYAN_FORWARDER || s.deposit.value !== mayanEvmDepositValue(intent).toString() ||
      s.deposit.data !== mayanEvmDepositData(intent) || s.unwrap !== undefined ||
      (inToken === null ? s.approval !== null : !s.approval || s.approval.token !== inToken || s.approval.spender !== MAYAN_FORWARDER || s.approval.amount !== route.inputAmount))
    return fail();
  return intent;
}

/** Review and begin: the source chain's Forwarder, FastMCTP and Circle pins at `at`, and the destination chain's at its latest block. */
export async function assertMayanEvmAdmission(source: Rpc, sourceChain: string, at: string, destination: Rpc | null, destinationChain: string,
  solana?: SolanaRpc): Promise<string> {
  // A Solana destination: the Mayan program and Circle's programs there, at the current finalized slot.
  if (destinationChain === SOLANA_MAINNET) {
    requireProof(solana, 'UNIVERSAL_UNEXPECTED_CONTRACT');
    const slot = await solana!('getSlot', [{ commitment: 'finalized' }]);
    requireProof(Number.isSafeInteger(slot), 'UNIVERSAL_RPC_INVALID');
    const [forwarder] = await Promise.all([assertMayanEvmSource(source, sourceChain, at), assertMayanSolanaPins(solana!, slot as number)]);
    return forwarder;
  }
  requireProof(destination, 'UNIVERSAL_UNEXPECTED_CONTRACT');
  const block = hex(await destination!('eth_blockNumber', []));
  requireProof(/^0x[0-9a-f]+$/.test(block), 'UNIVERSAL_RPC_INVALID');
  let d: MayanEvmDestination;
  try { d = mayanDestination(destinationChain); } catch { return requireProof(false, 'UNIVERSAL_UNEXPECTED_CONTRACT') as never; }
  const [forwarder] = await Promise.all([assertMayanEvmSource(source, sourceChain, at), assertMayanEvmPins(destination!, block, d)]);
  return forwarder;
}

export type MayanEvmDeliveryResult = { delivery: DestinationDelivery; nonce: string } | { refund: RefundRecord; nonce: string } | { divergent: string } | { waiting: string };
/**
 * The destination redemption of this run's exact CCTP message, proven at finality. Candidates: Circle's `destinationMintTxHash` and Mayan's reported
 * redeem hash (hints only). `claim` reserves the nonce and the delivery transaction for this run only (no duplicate settlement).
 */
export async function findMayanEvmDelivery(deps: MayanEvmDeliveryDeps, route: UniversalRoute, sourceHash: string, hint: ProviderStatusHint | null,
  claim: (nonce: string, hash: string) => Promise<boolean>): Promise<MayanEvmDeliveryResult> {
  const intent = mayanEvmRouteIntent(route), out = route.outputToken;
  const mint = intent.destination === SOLANA_MAINNET ? out.kind === 'NATIVE' ? null : out.address : MAYAN_SOURCE_USDC;
  let attested: Awaited<ReturnType<typeof observeMayanBurn>>;
  try { attested = await observeMayanBurn(deps, intent, sourceHash, NO_REFERRAL); } catch (cause) { return classifyEvm(cause, true); }
  if (attested.kind === 'SOURCE_PENDING') return { waiting: 'UNIVERSAL_AWAITING_SOURCE_FINALITY' };
  if (attested.kind === 'ATTESTATION_PENDING') return { waiting: 'UNIVERSAL_ATTESTATION_PENDING' };
  const candidates = [...new Set([...'destinationMintTxHash' in attested && attested.destinationMintTxHash && !(intent.order && intent.destination === SOLANA_MAINNET) ? [attested.destinationMintTxHash] : [],
    ...hint?.source === 'mayan.status' ? [...hint.destinationTxHashes, ...hint.refundTxHashes] : []])]
    .filter(h => intent.destination === SOLANA_MAINNET ? /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(h) : HASH.test(h)).slice(0, 8);
  let waiting = 'UNIVERSAL_DESTINATION_PENDING';
  for (const hash of candidates) {
    let found: Awaited<ReturnType<typeof verifyCandidate>>;
    try { found = await verifyCandidate(deps, intent, attested, hash, NO_REFERRAL, mint); }
    catch (cause) {
      const result = classifyEvm(cause, false);
      if ('divergent' in result) return result;
      if (result.waiting !== 'UNIVERSAL_DELIVERY_NOT_THIS_MESSAGE') waiting = result.waiting;
      continue;
    }
    if (found.kind !== 'DELIVERED' && found.kind !== 'REFUNDED') continue;
    if (!await claim(found.nonce, hash)) return { divergent: 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN' };
    let timestamp = found.delivery.timestamp;
    if (found.delivery.blockHash !== null) {
      const block = await deps.destination!('eth_getBlockByNumber', ['0x' + found.delivery.blockNumber.toString(16), false]);
      if (!isObject(block) || hex(block.hash) !== found.delivery.blockHash) return { waiting: 'UNIVERSAL_DESTINATION_PENDING' };
      timestamp = Number(quantity(block.timestamp));
    }
    // An order its auction did not fulfil is refunded to the recipient in USDC on the destination chain (minus Mayan's refund fee).
    if (found.kind === 'REFUNDED') return { nonce: found.nonce, refund: { chainId: route.destinationChain, transactionHash: hash, recipient: route.recipient,
      token: found.delivery.token ?? 'native', amount: found.delivery.amount.toString() } };
    return { nonce: found.nonce, delivery: { chainId: route.destinationChain, transactionHash: hash,
      position: { kind: found.delivery.blockHash === null ? 'SLOT' : 'BLOCK', height: found.delivery.blockNumber },
      blockHash: found.delivery.blockHash, timestamp, recipient: route.recipient, token: out.kind === 'NATIVE' ? 'native' : out.address!,
      amount: found.delivery.amount.toString(), orderBound: true, orderProof: 'MAYAN_CCTP_V2_V1', discoveredBy: 'PROVIDER_HINT',
      contentHash: '0x' + createHash('sha256').update(JSON.stringify({ nonce: found.nonce, message: found.message, attestation: found.attestation, hash })).digest('hex'),
      final: true } };
  }
  return { waiting };
}
/** Read failures stay temporary; inconsistent protocol evidence is a divergence; a candidate that redeems another message is skipped. */
function classifyEvm(cause: unknown, attestation: boolean): { divergent: string } | { waiting: string } {
  const code = cause instanceof Error ? cause.message : '';
  if (/^(PUBLIC_RPC_|SOLANA_RPC_|UNIVERSAL_RPC_|EVM_OBSERVATION_)/.test(code)) throw cause;
  if (/^UNIVERSAL_PROVIDER_/.test(code)) return { waiting: 'UNIVERSAL_ATTESTATION_UNAVAILABLE' };
  if (code === 'MAYAN_DESTINATION_NOT_FINAL') return { waiting: 'UNIVERSAL_AWAITING_FINALITY' };
  if (code === 'MAYAN_ATTESTATION_MISMATCH') return { waiting: 'UNIVERSAL_DELIVERY_NOT_THIS_MESSAGE' };
  if (code === 'UNIVERSAL_UNEXPECTED_CONTRACT') return { waiting: 'UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE' };
  if (code === 'MAYAN_MESSAGE_MISMATCH' || code === 'MAYAN_EVM_BURN_INVALID' || code === 'MAYAN_EVM_DEBIT_INVALID' || code === 'MAYAN_SOURCE_DEBIT_INVALID')
    return { divergent: 'UNIVERSAL_MAYAN_EVIDENCE_MISMATCH' };
  if (code === 'MAYAN_MINT_MISMATCH' || code === 'MAYAN_FULFILL_MISMATCH') return { divergent: 'UNIVERSAL_DELIVERY_BELOW_MINIMUM' };
  if (code === 'MAYAN_SOLANA_REDEMPTION_INVALID') return { waiting: 'UNIVERSAL_DELIVERY_NOT_THIS_MESSAGE' };
  return attestation ? { waiting: 'UNIVERSAL_ATTESTATION_UNAVAILABLE' } : { divergent: 'UNIVERSAL_DELIVERY_RECIPIENT_MISMATCH' };
}
