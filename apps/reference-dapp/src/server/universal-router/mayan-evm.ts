// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MULTICHAIN-COVERAGE-001 (P01/P02): Mayan's direct FAST_MCTP bridge from an EVM source — native USDC on Base, Arbitrum One or
 * Ethereum to native USDC on another of them (Circle CCTP V2, no auction, no swap, no gas drop, no referrer, no custom payload).
 *
 * Construction is the official swap-sdk's (`getFastMctpFromEvmTxPayload`, `fromToken === fastMctpInputContract`, no auction): the owner approves
 * Mayan's Forwarder for exactly the input, then calls `Forwarder.forwardERC20(USDC, amount, zero permit, FastMCTP, bridge(...))`. FastMCTP burns the
 * USDC through Circle's TokenMessengerV2 with Mayan's direct hook (payload 1: recipient, redeem fee; no refund path, as on Solana).
 *
 * Trust model (owner decision for Mayan, BUILD-FLOFI-MAYAN-INTEGRATION-001): the pinned official deployments (Mayan Forwarder and FastMCTP, Circle's
 * proxies and implementations, USDC), Mayan's quote and status APIs and Circle's Iris message/attestation association are accepted dependencies.
 * FloFi still proves: the exact calldata, the owner's exact debit, the single burn and message with every field rebuilt, Circle's message for that
 * source transaction (and back by nonce), the destination redemption of exactly that message and attestation, and the recipient's net credit.
 * Server-side and read-only: nothing here can sign or send.
 */
import { createHash } from 'node:crypto';
import { supplyTopic } from '@defi-workflow-engine/reference-compiler';
import type { UniversalRoute } from '@defi-workflow-engine/workflow-contracts';
import type { Rpc } from '../public-testnet-service.ts';
import type { UniversalHttp } from './http.ts';
import type { ProviderStatusHint } from './relay-provider.ts';
import type { DestinationDelivery } from './types.ts';
import { evmCanonicalReceipt, evmCodeSha256, hex, isObject, quantity } from './evm-chain.ts';
import { assertMayanEvmPins, CIRCLE_V2_MESSENGER, CIRCLE_V2_TRANSMITTER, MAYAN_CIRCLE_IRIS, MAYAN_EVM_FAST_MCTP, mayanDestination, mayanDirectFloor,
  verifyMayanBaseSettlement, type MayanEvmDestination } from './mayan-cctp.ts';

/** Mayan's Forwarder (the official SDK's `MAYAN_FORWARDER_CONTRACT`): immutable, the same bytecode on Base, Arbitrum One and Ethereum. */
export const MAYAN_FORWARDER = '0x337685fdab40d39bd02028545a4ffa7d287cc3e2';
/** Observed read-only on 2026-12-15 (Base block 0x434f6ac, Arbitrum One block 0x1fcb6b68, Ethereum block 0x1966387); not a proxy. */
export const MAYAN_FORWARDER_CODE_SHA256 = 'fd1e4d3166b3aeabd0a40a4d6bf47f94a7a9300d94ca6efb74b1790a76418597';
const MAYAN = MAYAN_EVM_FAST_MCTP, MESSENGER = CIRCLE_V2_MESSENGER, TRANSMITTER = CIRCLE_V2_TRANSMITTER;
const PAYLOAD_DEFAULT = 1;
const FORWARD_ERC20 = supplyTopic('forwardERC20(address,uint256,(uint256,uint256,uint8,bytes32,bytes32),address,bytes)').slice(0, 10);
const BRIDGE = supplyTopic('bridge(address,uint256,uint64,uint256,uint64,bytes32,uint32,bytes32,uint8,uint8,uint32,bytes)').slice(0, 10);
const REDEEM = supplyTopic('redeem(bytes,bytes)').slice(0, 10);
const TRANSFER = supplyTopic('Transfer(address,address,uint256)');
const DEPOSIT_FOR_BURN = supplyTopic('DepositForBurn(address,uint256,address,bytes32,uint32,bytes32,bytes32,uint256,uint32,bytes)');
const MESSAGE_SENT = supplyTopic('MessageSent(bytes)');
const ADDRESS = /^0x[0-9a-f]{40}$/, HASH = /^0x[0-9a-f]{64}$/;
const UINT64 = 1n << 64n;

function requireProof(ok: unknown, code = 'MAYAN_EVM_PROOF_INVALID'): asserts ok {
  if (!ok) throw new Error(code);
}
const word = (value: bigint | number) => BigInt(value).toString(16).padStart(64, '0');
const address = (value: string) => value.slice(2).padStart(64, '0');
const u32 = (value: number) => value.toString(16).padStart(8, '0');
const u64 = (value: bigint) => value.toString(16).padStart(16, '0');
const padded = (data: string) => data.padEnd(Math.ceil(data.length / 64) * 64, '0');

export type MayanEvmIntent = Readonly<{
  /** Source and destination chains (CAIP-2), both pinned destinations of mayan-cctp.ts and different. */
  source: string; destination: string; owner: string; recipient: string;
  amount: bigint; redeemFee: bigint; circleMaxFee: bigint; minFinality: number; minimum: bigint;
}>;
/** Only for verifying recorded third-party transactions in tests: FloFi's own construction never has a referrer. */
type Referral = Readonly<{ referrer: string; bps: number }>;
const NO_REFERRAL: Referral = Object.freeze({ referrer: '0'.repeat(64), bps: 0 });

/** The two chains of an intent, validated (pinned, distinct) with every amount and address bounded. */
export function mayanEvmChains(intent: MayanEvmIntent): { source: MayanEvmDestination; destination: MayanEvmDestination } {
  let source: MayanEvmDestination, destination: MayanEvmDestination;
  try { source = mayanDestination(intent.source); destination = mayanDestination(intent.destination); } catch { return requireProof(false) as never; }
  const { owner, recipient, amount, redeemFee, circleMaxFee, minFinality, minimum } = intent;
  requireProof(source.chain !== destination.chain && ADDRESS.test(owner) && ADDRESS.test(recipient) && BigInt(recipient) !== 0n && BigInt(owner) !== 0n &&
    ![MAYAN, MAYAN_FORWARDER, MESSENGER, TRANSMITTER, destination.usdc, source.usdc].includes(recipient) &&
    amount > 0n && amount < UINT64 && redeemFee >= 0n && redeemFee < UINT64 && circleMaxFee >= 0n && circleMaxFee + redeemFee < amount &&
    Number.isInteger(minFinality) && minFinality >= 1 && minFinality <= 2000 && minimum > 0n && minimum <= mayanDirectFloor(amount, circleMaxFee, redeemFee));
  return { source, destination };
}
/** Mayan's direct hook (payload 1): recipient, gas drop 0, redeem fee, referrer, referrer bps, custom payload hash (none). 114 bytes. */
export function mayanEvmHook(intent: Pick<MayanEvmIntent, 'recipient' | 'redeemFee'>, referral: Referral = NO_REFERRAL): string {
  return '0x01' + address(intent.recipient) + u64(0n) + u64(intent.redeemFee) + referral.referrer + referral.bps.toString(16).padStart(2, '0') + '0'.repeat(64);
}
/** `FastMCTP.bridge(...)` as the SDK encodes it (`getEvmFastMctpBridgeTxPayload`): payload 1, no gas drop, no custom payload. */
export function mayanEvmBridgeData(intent: MayanEvmIntent, referral: Referral = NO_REFERRAL): string {
  const { source, destination } = mayanEvmChains(intent);
  return BRIDGE + address(source.usdc) + word(intent.amount) + word(intent.redeemFee) + word(intent.circleMaxFee) + word(0) + address(intent.recipient) +
    word(destination.domain) + referral.referrer + word(referral.bps) + word(PAYLOAD_DEFAULT) + word(intent.minFinality) + word(12 * 32) + word(0);
}
/** The owner's single deposit call: `Forwarder.forwardERC20(USDC, amount, zero permit, FastMCTP, bridge(...))` (value 0). */
export function mayanEvmDepositData(intent: MayanEvmIntent, referral: Referral = NO_REFERRAL): string {
  const { source } = mayanEvmChains(intent), inner = mayanEvmBridgeData(intent, referral).slice(2);
  return FORWARD_ERC20 + address(source.usdc) + word(intent.amount) + word(0).repeat(5) + address(MAYAN) + word(9 * 32) + word(inner.length / 2) + padded(inner);
}
/** The CCTP V2 message the burn emits (nonce, executed finality, executed fee and expiration zero: Circle fills them at attestation). */
export function mayanEvmSentMessage(intent: MayanEvmIntent, referral: Referral = NO_REFERRAL): string {
  const { source, destination } = mayanEvmChains(intent);
  const body = '00000001' + address(source.usdc) + address(MAYAN) + word(intent.amount) + address(MAYAN) + word(intent.circleMaxFee) + word(0) + word(0) +
    mayanEvmHook(intent, referral).slice(2);
  return '0x00000001' + u32(source.domain) + u32(destination.domain) + word(0) + address(MESSENGER) + address(MESSENGER) + address(MAYAN) + u32(intent.minFinality) +
    u32(0) + body;
}

type Log = { readonly emitter: string; readonly topics: readonly string[]; readonly data: string };
const logsOf = (raw: readonly unknown[]): Log[] => raw.map(l => {
  requireProof(isObject(l) && Array.isArray(l.topics) && l.removed !== true);
  return { emitter: hex(l.address), topics: (l.topics as unknown[]).map(t => hex(t)), data: hex(l.data) };
});
/**
 * The source effects of the owner's deposit (a simulation's or a receipt's logs): the owner pays exactly the input, once, to the Forwarder, which
 * hands exactly that to FastMCTP; exactly one DepositForBurn and one MessageSent, both rebuilt field by field from the intent. Returns the debit
 * and the sent message (FloFi's rebuild, which the attested message must extend).
 */
export function assertMayanEvmSourceEffects(intent: MayanEvmIntent, raw: readonly unknown[], referral: Referral = NO_REFERRAL): { ownerDebit: bigint; message: string } {
  const { source, destination } = mayanEvmChains(intent), logs = logsOf(raw), owner = '0x' + address(intent.owner);
  const transfers = logs.filter(l => l.emitter === source.usdc && l.topics[0] === TRANSFER);
  requireProof(transfers.every(t => t.topics.length === 3 && t.data.length === 66), 'MAYAN_EVM_DEBIT_INVALID');
  const out = transfers.filter(t => t.topics[1] === owner), into = transfers.filter(t => t.topics[2] === owner);
  requireProof(out.length === 1 && into.length === 0 && out[0]!.topics[2] === '0x' + address(MAYAN_FORWARDER) && BigInt(out[0]!.data) === intent.amount, 'MAYAN_EVM_DEBIT_INVALID');
  requireProof(transfers.filter(t => t.topics[1] === '0x' + address(MAYAN_FORWARDER) && t.topics[2] === '0x' + address(MAYAN) && BigInt(t.data) === intent.amount).length === 1,
    'MAYAN_EVM_DEBIT_INVALID');
  const hook = mayanEvmHook(intent, referral).slice(2);
  const burns = logs.filter(l => l.topics[0] === DEPOSIT_FOR_BURN), sent = logs.filter(l => l.topics[0] === MESSAGE_SENT);
  requireProof(burns.length === 1 && sent.length === 1 && burns[0]!.emitter === MESSENGER && sent[0]!.emitter === TRANSMITTER, 'MAYAN_EVM_BURN_INVALID');
  const burn = burns[0]!;
  requireProof(burn.topics.length === 4 && burn.topics[1] === '0x' + address(source.usdc) && burn.topics[2] === '0x' + address(MAYAN) &&
    burn.topics[3] === '0x' + word(intent.minFinality) && burn.data === '0x' + word(intent.amount) + address(MAYAN) + word(destination.domain) + address(MESSENGER) +
    address(MAYAN) + word(intent.circleMaxFee) + word(7 * 32) + word(hook.length / 2) + padded(hook), 'MAYAN_EVM_BURN_INVALID');
  const message = mayanEvmSentMessage(intent, referral).slice(2);
  requireProof(sent[0]!.data === '0x' + word(32) + word(message.length / 2) + padded(message), 'MAYAN_EVM_BURN_INVALID');
  return { ownerDebit: intent.amount, message: '0x' + message };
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

/** Circle's V2 message for a finalized EVM source transaction, rebuilt and compared; `null` while Iris has not attested it. */
export function mayanEvmAttestation(raw: unknown, sourceHash: string, intent: MayanEvmIntent, referral: Referral = NO_REFERRAL) {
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
  const m = messages[0] as Record<string, unknown>, sent = mayanEvmSentMessage(intent, referral);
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
  const minted = typeof m.destinationMintTxHash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(m.destinationMintTxHash) ? m.destinationMintTxHash.toLowerCase() : null;
  return { nonce: m.eventNonce as string, message, attestation: m.attestation as string, finality, fee, sourceDomain: source.domain, destinationMintTxHash: minted };
}

export type MayanEvmDeliveryDeps = { readonly source: Rpc; readonly destination: Rpc; readonly circle: Pick<UniversalHttp, 'get'>; readonly iris?: string };
/**
 * Read-only reconciliation of an EVM-source run. `sourceHash`: the owner's confirmed deposit. `hash` null: stop after the attestation (its
 * candidates are returned for observation); otherwise prove that candidate is the destination redemption of exactly this message and attestation.
 */
export async function verifyMayanEvmDelivery(deps: MayanEvmDeliveryDeps, intent: MayanEvmIntent, sourceHash: string, hash: string | null, referral: Referral = NO_REFERRAL) {
  const { source, destination } = mayanEvmChains(intent), iris = deps.iris ?? MAYAN_CIRCLE_IRIS;
  requireProof(HASH.test(sourceHash));
  const receipt = await evmCanonicalReceipt(deps.source, sourceHash);
  if (!receipt) return { kind: 'SOURCE_PENDING' as const };
  requireProof(quantity(receipt.status) === 1n && hex(receipt.from) === intent.owner && hex(receipt.to) === MAYAN_FORWARDER && Array.isArray(receipt.logs), 'MAYAN_SOURCE_DEBIT_INVALID');
  assertMayanEvmSourceEffects(intent, receipt.logs, referral);
  const lookup = async (query: string) => {
    const raw = await deps.circle.get(`${iris}/v2/messages/${source.domain}?${query}`);
    // Iris answers 404 until it has indexed the burn: the attestation is pending, not refused.
    return isObject(raw) && raw.__httpStatus === 404 ? null : raw;
  };
  const raw = await lookup('transactionHash=' + sourceHash);
  const proof = raw === null ? null : mayanEvmAttestation(raw, sourceHash, intent, referral);
  if (!proof) return { kind: 'ATTESTATION_PENDING' as const };
  // Circle's nonce index must name the same transaction and message: the association holds in both directions.
  const reverseRaw = await lookup('nonce=' + proof.nonce);
  const reverse = reverseRaw === null ? null : mayanEvmAttestation(reverseRaw, sourceHash, intent, referral);
  requireProof(isObject(reverseRaw) && String(reverseRaw.sourceTxHash ?? '').toLowerCase() === sourceHash && reverse?.message === proof.message &&
    reverse.attestation === proof.attestation, 'MAYAN_MESSAGE_MISMATCH');
  const attested = { nonce: proof.nonce, message: proof.message, attestation: proof.attestation, destinationMintTxHash: proof.destinationMintTxHash };
  if (hash === null) return { kind: 'ATTESTED' as const, ...attested };
  requireProof(HASH.test(hash));
  const tx = await deps.destination('eth_getTransactionByHash', [hash]);
  if (!tx || isObject(tx) && tx.blockNumber === null) return { kind: 'DESTINATION_PENDING' as const, ...attested };
  const encode = (data: string) => word(BigInt(data.length / 2 - 1)) + padded(data.slice(2));
  const first = encode(proof.message);
  requireProof(isObject(tx) && hex(tx.hash) === hash && hex(tx.to) === MAYAN && hex(tx.input) === REDEEM + word(64n) + word(64n + BigInt(first.length / 2)) + first +
    encode(proof.attestation), 'MAYAN_ATTESTATION_MISMATCH');
  await assertMayanEvmPins(deps.destination, hex(tx.blockNumber), destination);
  const burn = { nonce: proof.nonce, messageSender: '', amount: intent.amount, recipient: intent.recipient, minimum: intent.minimum, maxFee: intent.circleMaxFee,
    hook: mayanEvmHook(intent, referral), destination: destination.chain,
    origin: { domain: source.domain, sender: address(MESSENGER), burnToken: address(source.usdc), messageSender: address(MAYAN), finality: proof.finality } };
  const delivery = await verifyMayanBaseSettlement(deps.destination, burn, hash, { blockHash: hex(tx.blockHash), blockNumber: hex(tx.blockNumber) });
  requireProof(delivery.kind === 'DELIVERED', 'MAYAN_MINT_MISMATCH');
  return { kind: 'DELIVERED' as const, ...attested, delivery: { ...delivery, blockHash: hex(tx.blockHash), blockNumber: Number(quantity(tx.blockNumber)) } };
}

/** A fresh order identity for an EVM-source route: CCTP V2 assigns the on-chain nonce only at attestation, so the run claims this id instead. */
export function mayanEvmOrderId(quoteHash: string, owner: string, entropy: Uint8Array): string {
  requireProof(HASH.test(quoteHash) && ADDRESS.test(owner) && entropy.length === 32);
  return '0x' + createHash('sha256').update('flofi/mayan-evm-order/v1\n' + quoteHash + '\n' + owner + '\n' + Buffer.from(entropy).toString('hex')).digest('hex');
}

/**
 * The EVM-source route's own terms, re-derived (`MAYAN_FAST_MCTP_EVM_V1`): every field the owner signs must be FloFi's construction from them —
 * the Forwarder approval of exactly the input, the deposit calldata byte for byte, the pinned contracts and both chains' USDC and domains.
 */
export function mayanEvmRouteIntent(route: UniversalRoute): MayanEvmIntent {
  const o = route.order.orderData as Record<string, unknown>, s = route.source;
  const fail = (): never => { throw new Error('UNIVERSAL_ROUTE_TRANSACTION_INVALID'); };
  if (route.provider !== 'mayan' || route.order.kind !== 'MAYAN_FAST_MCTP_EVM_V1' || s.ecosystem !== 'EVM' || route.order.solver !== MAYAN ||
      route.order.depository !== MAYAN_FORWARDER || route.order.refunds.length !== 0 || typeof o.redeemFee !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(o.redeemFee) ||
      typeof o.circleMaxFee !== 'string' || !/^(0|[1-9][0-9]{0,30})$/.test(o.circleMaxFee) || !Number.isInteger(o.minFinalityThreshold) ||
      route.depositor !== route.refundAddress) return fail();
  const intent: MayanEvmIntent = { source: route.sourceChain, destination: route.destinationChain, owner: route.depositor, recipient: route.recipient,
    amount: BigInt(route.inputAmount), redeemFee: BigInt(o.redeemFee), circleMaxFee: BigInt(o.circleMaxFee), minFinality: o.minFinalityThreshold as number,
    minimum: BigInt(route.minimumOutput) };
  let chains: ReturnType<typeof mayanEvmChains>;
  try { chains = mayanEvmChains(intent); } catch { return fail(); }
  if (route.inputToken.address !== chains.source.usdc || route.outputToken.address !== chains.destination.usdc || o.sourceDomain !== chains.source.domain ||
      o.destinationDomain !== chains.destination.domain || o.mintRecipient !== MAYAN || o.forwarder !== MAYAN_FORWARDER || s.deposit.to !== MAYAN_FORWARDER ||
      s.deposit.value !== '0' || s.deposit.data !== mayanEvmDepositData(intent) || s.unwrap !== undefined || !s.approval || s.approval.token !== chains.source.usdc ||
      s.approval.spender !== MAYAN_FORWARDER || s.approval.amount !== route.inputAmount) return fail();
  return intent;
}

/** Review and begin: the source chain's Forwarder, FastMCTP and Circle pins at `at`, and the destination chain's at its latest block. */
export async function assertMayanEvmAdmission(source: Rpc, sourceChain: string, at: string, destination: Rpc, destinationChain: string): Promise<string> {
  const block = hex(await destination('eth_blockNumber', []));
  requireProof(/^0x[0-9a-f]+$/.test(block), 'UNIVERSAL_RPC_INVALID');
  let d: MayanEvmDestination;
  try { d = mayanDestination(destinationChain); } catch { return requireProof(false, 'UNIVERSAL_UNEXPECTED_CONTRACT') as never; }
  const [forwarder] = await Promise.all([assertMayanEvmSource(source, sourceChain, at), assertMayanEvmPins(destination, block, d)]);
  return forwarder;
}

export type MayanEvmDeliveryResult = { delivery: DestinationDelivery; nonce: string } | { divergent: string } | { waiting: string };
/**
 * The destination redemption of this run's exact CCTP message, proven at finality. Candidates: Circle's `destinationMintTxHash` and Mayan's reported
 * redeem hash (hints only). `claim` reserves the nonce and the delivery transaction for this run only (no duplicate settlement).
 */
export async function findMayanEvmDelivery(deps: MayanEvmDeliveryDeps, route: UniversalRoute, sourceHash: string, hint: ProviderStatusHint | null,
  claim: (nonce: string, hash: string) => Promise<boolean>): Promise<MayanEvmDeliveryResult> {
  const intent = mayanEvmRouteIntent(route);
  const verify = (hash: string | null) => verifyMayanEvmDelivery(deps, intent, sourceHash, hash);
  let attested: Awaited<ReturnType<typeof verify>>;
  try { attested = await verify(null); } catch (cause) { return classifyEvm(cause, true); }
  if (attested.kind === 'SOURCE_PENDING') return { waiting: 'UNIVERSAL_AWAITING_SOURCE_FINALITY' };
  if (attested.kind === 'ATTESTATION_PENDING') return { waiting: 'UNIVERSAL_ATTESTATION_PENDING' };
  const candidates = [...new Set([...'destinationMintTxHash' in attested && attested.destinationMintTxHash ? [attested.destinationMintTxHash] : [],
    ...hint?.source === 'mayan.status' ? hint.destinationTxHashes : []])].filter(h => HASH.test(h)).slice(0, 8);
  let waiting = 'UNIVERSAL_DESTINATION_PENDING';
  for (const hash of candidates) {
    let found: Awaited<ReturnType<typeof verify>>;
    try { found = await verify(hash); }
    catch (cause) {
      const result = classifyEvm(cause, false);
      if ('divergent' in result) return result;
      if (result.waiting !== 'UNIVERSAL_DELIVERY_NOT_THIS_MESSAGE') waiting = result.waiting;
      continue;
    }
    if (found.kind !== 'DELIVERED') continue;
    if (!await claim(found.nonce, hash)) return { divergent: 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN' };
    const block = await deps.destination('eth_getBlockByNumber', ['0x' + found.delivery.blockNumber.toString(16), false]);
    if (!isObject(block) || hex(block.hash) !== found.delivery.blockHash) return { waiting: 'UNIVERSAL_DESTINATION_PENDING' };
    return { nonce: found.nonce, delivery: { chainId: route.destinationChain, transactionHash: hash, position: { kind: 'BLOCK', height: found.delivery.blockNumber },
      blockHash: found.delivery.blockHash, timestamp: Number(quantity(block.timestamp)), recipient: route.recipient, token: route.outputToken.address!,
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
  if (code === 'MAYAN_MINT_MISMATCH') return { divergent: 'UNIVERSAL_DELIVERY_BELOW_MINIMUM' };
  return attestation ? { waiting: 'UNIVERSAL_ATTESTATION_UNAVAILABLE' } : { divergent: 'UNIVERSAL_DELIVERY_RECIPIENT_MISMATCH' };
}
