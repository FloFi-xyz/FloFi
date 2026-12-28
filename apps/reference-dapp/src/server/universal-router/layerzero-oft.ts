// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-NORA-002: LayerZero V2 OFT as a routing provider of the universal router, for the verified canonical BRS deployments only.
 *
 * There is no provider API: the route is the token issuer's own burn/mint messaging, read and quoted on chain.
 *  - Admission (`assertLayerZeroAdmission`): before every quote, every Review and every execution, the source OFT, its proxy implementation, the
 *    EndpointV2, the peer for the destination, the enforced options, the send library and its ULN and executor configuration are read at one
 *    source block and must equal the pins of `NORA_BRS_OFT_DEPLOYMENTS`; the destination side (the EVM peer and receive configuration at its latest
 *    block, or the Solana OFT store, peer config, program deployment and mint authority at `finalized`) must trust the source back. Any drift fails closed (`UNIVERSAL_UNEXPECTED_CONTRACT`).
 *  - Quote: `quoteOFT` (limits, fee details, the exact received amount after shared-decimal conversion) and `quoteSend` (the native messaging
 *    fee) on the source chain. FloFi adds no options of its own; the destination executes what Nora enforced and the fee pays for it.
 *  - Transaction: FloFi encodes `send(SendParam, MessagingFee, owner)` itself; the value is the quoted fee plus a bounded headroom
 *    (`LAYERZERO_MESSAGING_FEE_HEADROOM_BPS`) that the EndpointV2 refunds to the owner in the same transaction when it is not needed.
 *  - Source proof (`assertLayerZeroSourceEffects`): exactly one `OFTSent` from the owner for the reviewed destination and amount, and the burn of
 *    exactly that amount from the owner; the GUID is read from it.
 *  - Delivery proof (`findLayerZeroDelivery`): on an EVM destination, the destination OFT's `OFTReceived` for that GUID, from the source
 *    endpoint id, to the reviewed recipient, for exactly the reviewed amount, with the matching mint in the same receipt; on Solana, a finalized
 *    transaction whose OFT program `lz_receive` carries that GUID (recomputed from its nonce, both endpoint ids, the pinned peer and the store),
 *    the reviewed recipient and amount, and whose token balances credit exactly that amount to the recipient's BRS account.
 * A source confirmation is never a delivery. FloFi never resubmits a source transaction; a message that is not executed on the destination stays
 * retryable there (LayerZero Scan link) and the run needs attention. Server-side and read-only: nothing here can sign or send.
 */
import { createHash, randomBytes } from 'node:crypto';
import { LAYERZERO_V2_EIDS, NORA_BRS, NORA_BRS_OFT_DEPLOYMENTS, NORA_BRS_OFT_ENFORCED_OPTIONS, NORA_BRS_OFT_PEERS, OFT_MSG_TYPE_SEND, layerZeroOftRefusal,
  type NoraBrsEvmOft, type NoraBrsSolanaOft } from '@defi-workflow-engine/action-registry';
import { associatedTokenAddress, base58Decode, decodeErc20TransferLog, decodeOftBytesResult, decodeOftQuoteOft, decodeOftQuoteSend, decodeOftReceivedLog, decodeOftSend,
  decodeOftSentLog, decodeSolanaOftLzReceive, encodeOftEnforcedOptions, encodeOftQuoteOft, encodeOftQuoteSend, encodeOftSend, layerZeroGuid, oftRecipientBytes32,
  oftRemoveDust, parseLayerZeroOptions, SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID, type OftSendParam, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { canonicalizeUniversalRoute, SOLANA_MAINNET, universalMessagingFee, type UniversalRoute } from '@defi-workflow-engine/workflow-contracts';
import type { Rpc } from '../public-testnet-service.ts';
import type { UniversalQuoteRequest } from './relay-provider.ts';
import type { DestinationDelivery } from './types.ts';
import * as evm from './evm-chain.ts';

export const LAYERZERO_PROTOCOL = 'layerzero-oft';
/** The value sent above the quoted messaging fee, so a fee that rises a little before the owner signs still pays; the endpoint refunds the rest. */
export const LAYERZERO_MESSAGING_FEE_HEADROOM_BPS = 1_000;
/**
 * An upper bound of the gas of one BRS OFT `send`, used only to cost a LayerZero route against another provider's route (route-economics.ts). The
 * recorded `eth_simulateV1` of the exact send used 309,514 to 334,695 gas on the four directions (docs/builds/BUILD-NORA-002); the Review's own gas
 * limit for the largest is 334,695 × 1.3 + 25,000 ≈ 460,104, so this bound only over-states the LayerZero route's cost. The Review simulates the real send.
 */
export const LAYERZERO_SEND_GAS_BOUND = 470_000n;
/** A quote is served for at most this long; the Review re-reads everything at its own block, and execution re-quotes again. */
export const LAYERZERO_QUOTE_TTL_SECONDS = 120;
/** Source-chain confirmation time the pinned ULN configuration implies (16 confirmations): a lower bound, without DVN and executor latency. */
const BLOCK_SECONDS: Readonly<Record<string, number>> = { 'eip155:8453': 2, 'eip155:1': 12 };
const SCAN_BLOCKS = 2_000, SCAN_WINDOWS = 5, SOLANA_SIGNATURES = 25, SOLANA_PAGES = 4;
/**
 * How far the EVM scan cursor must move before the run records it: the append-only run log grows by one snapshot per saved change, so a cursor
 * that moved with every poll would grow it without bound while a message waits (a full observation's budget keeps that growth bounded).
 */
export const LAYERZERO_CURSOR_STEP = SCAN_BLOCKS * SCAN_WINDOWS;
const EIP1967_IMPLEMENTATION = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const SEL = Object.freeze({ token: '0xfc0c546a', endpoint: '0x5e280f11', oftVersion: '0x156a0d0f', sharedDecimals: '0x857749b0', decimalConversionRate: '0x963efcaa',
  approvalRequired: '0x9f68b964', peers: '0xbb0b6a53', paused: '0x5c975abb', eid: '0x416ecebf', getSendLibrary: '0xb96a277f', getReceiveLibrary: '0x402f8468',
  getConfig: '0x2b3197b9' });
const fail = (code: string): never => { throw new Error(code); };
const word = (v: bigint | number | string) => (typeof v === 'string' ? v.replace(/^0x/, '') : BigInt(v).toString(16)).padStart(64, '0');
const sha = (value: unknown) => '0x' + createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const iso = (ms: number) => new Date(ms).toISOString();

export type LayerZeroOftAdapter = {
  readonly id: 'layerzero';
  /** Null when FloFi executes this request through LayerZero; otherwise the stable reason it does not (nothing is read). */
  readonly refusal: (request: Pick<UniversalQuoteRequest, 'source' | 'destination' | 'inputToken' | 'outputToken'>) => string | null;
  readonly quote: (request: UniversalQuoteRequest) => Promise<UniversalRoute>;
};
export type LayerZeroDeps = { readonly evmRpcs: Readonly<Record<string, Rpc>>; readonly solanaRpc: SolanaRpc };

export function layerZeroRequestRefusal(r: Pick<UniversalQuoteRequest, 'source' | 'destination' | 'inputToken' | 'outputToken'>): string | null {
  if (r.inputToken.kind !== 'TOKEN' || r.outputToken.kind !== 'TOKEN') return 'LAYERZERO_ASSET_NOT_REGISTERED';
  return layerZeroOftRefusal(r.source.chain, r.inputToken.address, r.destination.chain, r.outputToken.address);
}
const evmDeployment = (chain: string): NoraBrsEvmOft => {
  const d = NORA_BRS_OFT_DEPLOYMENTS[chain];
  return d?.kind === 'EVM_NATIVE_OFT' ? d : fail('LAYERZERO_ROUTE_NOT_REGISTERED');
};
const solanaDeployment = (): NoraBrsSolanaOft => {
  const d = NORA_BRS_OFT_DEPLOYMENTS[SOLANA_MAINNET];
  return d?.kind === 'SOLANA_NATIVE_OFT' ? d : fail('LAYERZERO_ROUTE_NOT_REGISTERED');
};
const eidOf = (chain: string): number => LAYERZERO_V2_EIDS[chain] ?? fail('LAYERZERO_ROUTE_NOT_REGISTERED');

// --- admission ------------------------------------------------------------------------------------------------------------
const call = (rpc: Rpc, to: string, data: string, at: string) => evm.evmCall(rpc, to, data, at);
const addressOf = (result: string) => { if (result.length !== 66 || !/^0x0{24}/.test(result)) fail('UNIVERSAL_UNEXPECTED_CONTRACT'); return '0x' + result.slice(26); };
const uintOf = (result: string) => { if (result.length !== 66) fail('UNIVERSAL_UNEXPECTED_CONTRACT'); return BigInt(result); };
/** ULN config bytes of `getConfig(oapp, lib, eid, 2)`: confirmations, required DVNs; optional DVNs must be absent. */
function decodeUlnConfig(result: string): { confirmations: bigint; required: string[] } {
  const body = result.slice(2), w = (i: number) => BigInt('0x' + (body.slice(i * 64, i * 64 + 64) || fail('UNIVERSAL_UNEXPECTED_CONTRACT')));
  // bytes(offset, length) → tuple(offset) → (confirmations, requiredCount, optionalCount, optionalThreshold, requiredOffset, optionalOffset, …)
  if (w(0) !== 32n || w(2) !== 32n) fail('UNIVERSAL_UNEXPECTED_CONTRACT');
  const t = 3, confirmations = w(t), requiredCount = w(t + 1), optionalCount = w(t + 2), threshold = w(t + 3);
  const requiredAt = t + Number(w(t + 4)) / 32, optionalAt = t + Number(w(t + 5)) / 32;
  if (optionalCount !== 0n || threshold !== 0n || w(requiredAt) !== requiredCount || w(optionalAt) !== 0n || requiredCount > 16n) fail('UNIVERSAL_UNEXPECTED_CONTRACT');
  const required = Array.from({ length: Number(requiredCount) }, (_, i) => { const v = w(requiredAt + 1 + i); if (v >> 160n) fail('UNIVERSAL_UNEXPECTED_CONTRACT'); return '0x' + v.toString(16).padStart(40, '0'); });
  return { confirmations, required };
}
/** Executor config bytes of `getConfig(oapp, lib, eid, 1)`: (maxMessageSize, executor). */
function decodeExecutorConfig(result: string): { executor: string } {
  const body = result.slice(2), w = (i: number) => BigInt('0x' + (body.slice(i * 64, i * 64 + 64) || fail('UNIVERSAL_UNEXPECTED_CONTRACT')));
  if (w(0) !== 32n || w(1) !== 64n) fail('UNIVERSAL_UNEXPECTED_CONTRACT');
  const executor = w(3);
  if (executor >> 160n || w(2) < 1n) fail('UNIVERSAL_UNEXPECTED_CONTRACT');
  return { executor: '0x' + executor.toString(16).padStart(40, '0') };
}
/** One EVM OFT deployment, read at `at`, against its pins; `remote` is the peer it must trust (and, when sending, the options it enforces). */
/**
 * `receive`: on a destination, the receive ULN configuration for the source must be able to verify what the source sends: the same confirmations
 * and the same number of required DVNs (each DVN has its own address per chain), with no optional DVNs.
 */
async function assertEvmOft(rpc: Rpc, d: NoraBrsEvmOft, remoteChain: string, at: string, sending: boolean,
  receive?: { readonly confirmations: number; readonly requiredDvns: number }): Promise<string> {
  const remoteEid = eidOf(remoteChain), oftWord = word(d.oft);
  const reads: [string, string][] = [[d.oft, SEL.token], [d.oft, SEL.endpoint], [d.oft, SEL.oftVersion], [d.oft, SEL.sharedDecimals], [d.oft, SEL.decimalConversionRate],
    [d.oft, SEL.approvalRequired], [d.oft, SEL.peers + word(remoteEid)], [d.oft, SEL.paused], [d.endpoint, SEL.eid],
    [d.endpoint, (sending ? SEL.getSendLibrary : SEL.getReceiveLibrary) + oftWord + word(remoteEid)]];
  const [codes, implementation, ...results] = await Promise.all([
    Promise.all([d.oft, d.endpoint].map(a => rpc('eth_getCode', [a, at]).then(evm.hex))),
    rpc('eth_getStorageAt', [d.oft, EIP1967_IMPLEMENTATION, at]).then(evm.hex),
    ...reads.map(([to, data]) => call(rpc, to, data, at))]);
  const [token, endpoint, version, shared, rate, approval, peer, paused, eid, library] = results as string[];
  const implementationAddress = addressOf(implementation);
  const implementationCode = evm.hex(await rpc('eth_getCode', [implementationAddress, at]));
  const hash = (code: string) => evm.sha256Hex(Buffer.from(code.slice(2), 'hex'));
  if (hash(codes[0]!) !== d.proxyCodeSha256 || hash(codes[1]!) !== d.endpointCodeSha256 || implementationAddress !== d.implementation ||
      hash(implementationCode) !== d.implementationCodeSha256 || addressOf(token!) !== d.token || addressOf(endpoint!) !== d.endpoint ||
      version !== '0x' + d.oftInterfaceId.slice(2) + '0'.repeat(56) + word(d.oftVersion) ||
      uintOf(shared!) !== BigInt(d.sharedDecimals) || uintOf(rate!) !== BigInt(d.decimalConversionRate) || uintOf(approval!) !== 0n || uintOf(eid!) !== BigInt(d.eid) ||
      peer !== NORA_BRS_OFT_PEERS[d.chain]?.[remoteChain] || uintOf(paused!) !== 0n) fail('UNIVERSAL_UNEXPECTED_CONTRACT');
  const lib = sending ? addressOf(library!) : addressOf('0x' + library!.slice(2, 66));
  if (lib !== (sending ? d.sendLibrary : d.receiveLibrary)) fail('UNIVERSAL_UNEXPECTED_CONTRACT');
  if (!sending && receive) {
    const uln = decodeUlnConfig(await call(rpc, d.endpoint, SEL.getConfig + oftWord + word(lib) + word(remoteEid) + word(2), at));
    if (uln.confirmations !== BigInt(receive.confirmations) || uln.required.length !== receive.requiredDvns) fail('UNIVERSAL_UNEXPECTED_CONTRACT');
  }
  if (sending) {
    const [enforced, uln, executor] = await Promise.all([call(rpc, d.oft, encodeOftEnforcedOptions(remoteEid, OFT_MSG_TYPE_SEND), at),
      call(rpc, d.endpoint, SEL.getConfig + oftWord + word(lib) + word(remoteEid) + word(2), at), call(rpc, d.endpoint, SEL.getConfig + oftWord + word(lib) + word(remoteEid) + word(1), at)]);
    const options = decodeOftBytesResult(enforced);
    if (options !== NORA_BRS_OFT_ENFORCED_OPTIONS[d.chain]?.[remoteChain]) fail('UNIVERSAL_UNEXPECTED_CONTRACT');
    parseLayerZeroOptions(options);
    const ulnConfig = decodeUlnConfig(uln), executorConfig = decodeExecutorConfig(executor);
    if (ulnConfig.confirmations !== BigInt(d.confirmations) || ulnConfig.required.join() !== d.requiredDvns.join() || executorConfig.executor !== d.executor)
      fail('UNIVERSAL_UNEXPECTED_CONTRACT');
  }
  return hash(implementationCode);
}
/** The Solana side: the OFT store (native type, the BRS mint, not paused, rate 1) and the peer config that trusts `remoteChain`'s OFT. */
async function assertSolanaOft(solana: SolanaRpc, remoteChain: string): Promise<void> {
  const s = solanaDeployment(), peerConfig = s.peerConfigs[remoteChain] ?? fail('LAYERZERO_ROUTE_NOT_REGISTERED');
  const result = await solana('getMultipleAccounts', [[s.store, peerConfig, s.program], { encoding: 'base64', commitment: 'finalized' }]);
  const value = evm.isObject(result) && Array.isArray((result as Record<string, unknown>).value) ? (result as Record<string, unknown>).value as unknown[] : fail('UNIVERSAL_RPC_INVALID');
  const data = (i: number, owner: string): Uint8Array => {
    const a = value[i];
    if (!evm.isObject(a) || a.owner !== owner || !Array.isArray(a.data) || a.data[1] !== 'base64') return fail('UNIVERSAL_UNEXPECTED_CONTRACT');
    return Uint8Array.from(Buffer.from(String(a.data[0]), 'base64'));
  };
  const store = data(0, s.program), peer = data(1, s.program), program = value[2];
  if (!evm.isObject(program) || program.executable !== true || program.owner !== 'BPFLoaderUpgradeab1e11111111111111111111111') fail('UNIVERSAL_UNEXPECTED_CONTRACT');
  // The program's deployment: its ProgramData header (tag 3 ‖ slot u64 ‖ Some(upgrade authority)) must be the verified deployment; a redeployment fails
  // closed until it is verified again.
  const header = await solana('getMultipleAccounts', [[s.programData], { encoding: 'base64', commitment: 'finalized', dataSlice: { offset: 0, length: 45 } }]);
  const listed = evm.isObject(header) && Array.isArray((header as Record<string, unknown>).value) ? (header as { value: unknown[] }).value[0] : null;
  const h = evm.isObject(listed) ? listed : null;
  const bytes = h && h.owner === 'BPFLoaderUpgradeab1e11111111111111111111111' && Array.isArray(h.data) ? Uint8Array.from(Buffer.from(String(h.data[0]), 'base64')) : null;
  if (!bytes || bytes.length !== 45 || new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true) !== 3 ||
      new DataView(bytes.buffer, bytes.byteOffset).getBigUint64(4, true) !== BigInt(s.deploymentSlot) || bytes[12] !== 1 ||
      Buffer.from(bytes.subarray(13, 45)).toString('hex') !== Buffer.from(base58Decode(s.upgradeAuthority)).toString('hex')) fail('UNIVERSAL_UNEXPECTED_CONTRACT');
  const view = new DataView(store.buffer, store.byteOffset, store.byteLength), key = (at: number) => Buffer.from(store.subarray(at, at + 32)).toString('hex');
  const hexKey = (b58: string) => Buffer.from(base58Decode(b58)).toString('hex');
  // OFTStore: discriminator(8) ‖ oft_type(1, 0 = Native) ‖ ld2sd_rate(u64) ‖ token_mint ‖ token_escrow ‖ endpoint_program ‖ bump ‖ tvl_ld(u64) ‖ admin ‖ default_fee_bps(u16) ‖ paused(bool)
  if (store.length < 8 + 1 + 8 + 96 + 1 + 8 + 32 + 2 + 1 || store[8] !== 0 || view.getBigUint64(9, true) !== BigInt(s.ld2sdRate) || key(17) !== hexKey(s.mint) ||
      key(49) !== hexKey(s.escrow) || key(81) !== hexKey(s.endpointProgram) || key(122) !== hexKey(s.admin) || view.getUint16(154, true) !== s.defaultFeeBps || store[156] !== 0)
    fail('UNIVERSAL_UNEXPECTED_CONTRACT');
  // PeerConfig: discriminator(8) ‖ peer_address(32) ‖ enforced_options …
  if (peer.length < 40 || '0x' + Buffer.from(peer.subarray(8, 40)).toString('hex') !== NORA_BRS_OFT_PEERS[SOLANA_MAINNET]?.[remoteChain]) fail('UNIVERSAL_UNEXPECTED_CONTRACT');
  // The delivery mints with the store's signature: the BRS mint's authority must still be the pinned SPL multisig, initialized, needing one signature, with
  // the store among its signers. A changed authority would make every lz_receive mint fail after the source burn (protocol-integrations review).
  const mintRead = await solana('getMultipleAccounts', [[s.mint, s.mintAuthority], { encoding: 'base64', commitment: 'finalized' }]);
  const accounts = evm.isObject(mintRead) && Array.isArray((mintRead as Record<string, unknown>).value) ? (mintRead as { value: unknown[] }).value : fail('UNIVERSAL_RPC_INVALID');
  const tokenData = (i: number): Uint8Array => {
    const a = accounts[i];
    if (!evm.isObject(a) || a.owner !== s.tokenProgram || !Array.isArray(a.data) || a.data[1] !== 'base64') return fail('UNIVERSAL_UNEXPECTED_CONTRACT');
    return Uint8Array.from(Buffer.from(String(a.data[0]), 'base64'));
  };
  // Mint: mint_authority COption(u32 tag ‖ pubkey) ‖ supply u64 ‖ decimals u8 ‖ is_initialized ‖ freeze_authority COption. Multisig: m ‖ n ‖ is_initialized ‖ signers[11].
  const mint = tokenData(0), multisig = tokenData(1), storeKey = hexKey(s.store);
  if (mint.length !== 82 || new DataView(mint.buffer, mint.byteOffset).getUint32(0, true) !== 1 || Buffer.from(mint.subarray(4, 36)).toString('hex') !== hexKey(s.mintAuthority) ||
      mint[44] !== NORA_BRS.decimals || mint[45] !== 1 || multisig.length !== 355 || multisig[0] !== 1 || multisig[2] !== 1 || multisig[1]! < 1 || multisig[1]! > 11 ||
      !Array.from({ length: multisig[1]! }, (_, i) => Buffer.from(multisig.subarray(3 + 32 * i, 35 + 32 * i)).toString('hex')).includes(storeKey))
    fail('UNIVERSAL_UNEXPECTED_CONTRACT');
}
/**
 * The pins of a LayerZero route on both sides, at the source block `at`. Returns the SHA-256 of the source OFT implementation's code (recorded at
 * Review and required again at execution).
 */
export async function assertLayerZeroAdmission(deps: LayerZeroDeps, sourceChain: string, destinationChain: string, at: string): Promise<string> {
  const source = evmDeployment(sourceChain), rpc = deps.evmRpcs[sourceChain] ?? fail('UNIVERSAL_NETWORK_NOT_ENABLED');
  const checks: Promise<unknown>[] = [assertEvmOft(rpc, source, destinationChain, at, true)];
  if (destinationChain === SOLANA_MAINNET) checks.push(assertSolanaOft(deps.solanaRpc, sourceChain));
  else checks.push(assertEvmOft(deps.evmRpcs[destinationChain] ?? fail('UNIVERSAL_NETWORK_NOT_ENABLED'), evmDeployment(destinationChain), sourceChain, 'latest', false,
    { confirmations: source.confirmations, requiredDvns: source.requiredDvns.length }));
  const [code] = await Promise.all(checks);
  return code as string;
}

/**
 * BRS is an issuer stablecoin with a freeze: its EVM implementation exposes `isFrozen(address)` (selector present in the pinned code), and the
 * Solana mint has a freeze authority. A frozen owner cannot send. Nora's Bridging page (docs.nora.finance/integrate/flows/bridging, read 2026-12-18)
 * says a freeze on the destination does not stop an inbound credit on the EVM chains: the BRS lands on the frozen address and stays there until it is
 * unfrozen. On Solana an SPL `mint_to` into a frozen token account fails, leaving the message undelivered. Either way the bridged BRS would be out of
 * the recipient's reach, so both a frozen owner and a frozen recipient (or recipient token account) are refused before anything is signed.
 */
const IS_FROZEN = '0xe5839836';
async function assertNotFrozen(deps: LayerZeroDeps, sourceChain: string, owner: string, at: string, destinationChain: string, recipient: string): Promise<void> {
  const source = evmDeployment(sourceChain), rpc = deps.evmRpcs[sourceChain] ?? fail('UNIVERSAL_NETWORK_NOT_ENABLED');
  if (uintOf(await call(rpc, source.oft, IS_FROZEN + word(owner.toLowerCase()), at)) !== 0n) fail('LAYERZERO_OWNER_FROZEN');
  if (destinationChain !== SOLANA_MAINNET) {
    const d = evmDeployment(destinationChain), destination = deps.evmRpcs[destinationChain] ?? fail('UNIVERSAL_NETWORK_NOT_ENABLED');
    if (uintOf(await call(destination, d.oft, IS_FROZEN + word(recipient.toLowerCase()), 'latest')) !== 0n) fail('LAYERZERO_RECIPIENT_FROZEN');
    return;
  }
  const s = solanaDeployment(), ata = associatedTokenAddress(recipient, s.mint, s.tokenProgram, SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID);
  const result = await deps.solanaRpc('getMultipleAccounts', [[ata], { encoding: 'base64', commitment: 'confirmed' }]);
  const account = evm.isObject(result) && Array.isArray((result as Record<string, unknown>).value) ? (result as { value: unknown[] }).value[0] : fail('UNIVERSAL_RPC_INVALID');
  // An existing SPL token account: state byte at offset 108 (0 uninitialized, 1 initialized, 2 frozen). A missing account is created on delivery.
  if (evm.isObject(account) && Array.isArray(account.data)) {
    const data = Buffer.from(String(account.data[0]), 'base64');
    if (data.length >= 165 && data[108] === 2) fail('LAYERZERO_RECIPIENT_FROZEN');
  }
}

// --- quote ----------------------------------------------------------------------------------------------------------------
export type LayerZeroOrderData = { readonly srcEid: number; readonly dstEid: number; readonly oft: string; readonly to: string; readonly amountLD: string;
  readonly minAmountLD: string; readonly nativeFee: string; readonly maxNativeFee: string; readonly enforcedOptions: string; readonly block: number };
export function layerZeroOrderData(route: UniversalRoute): LayerZeroOrderData {
  if (route.provider !== 'layerzero' || route.order.kind !== 'LAYERZERO_OFT_V2') fail('UNIVERSAL_ROUTE_ORDER_INVALID');
  return route.order.orderData as unknown as LayerZeroOrderData;
}
/**
 * The send a LayerZero route commits to, rebuilt from its own intent and checked against its calldata, order and fee line: the registered peers and
 * endpoint ids, the reviewed recipient as the OFT `to`, the exact amount with `minAmountLD` equal to it (no dust at rate 1, no OFT fee), no options,
 * compose message or OFT command of FloFi's own, and a refund address equal to the owner.
 */
export function assertLayerZeroRoute(route: UniversalRoute): { param: OftSendParam; nativeFee: bigint; value: bigint } {
  const r = canonicalizeUniversalRoute(route), o = layerZeroOrderData(r);
  if (r.source.ecosystem !== 'EVM' || layerZeroOftRefusal(r.sourceChain, r.inputToken.address, r.destinationChain, r.outputToken.address) !== null)
    return fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
  const source = evmDeployment(r.sourceChain), destinationEcosystem = r.destinationChain === SOLANA_MAINNET ? 'SOLANA' : 'EVM';
  const decoded = decodeOftSend(r.source.deposit.data), fee = universalMessagingFee(r);
  const expected: OftSendParam = { dstEid: eidOf(r.destinationChain), to: oftRecipientBytes32(destinationEcosystem, r.recipient), amountLD: BigInt(r.inputAmount),
    minAmountLD: BigInt(r.minimumOutput), extraOptions: '0x', composeMsg: '0x', oftCmd: '0x' };
  const value = BigInt(r.source.deposit.value);
  if (r.source.deposit.to !== source.oft || JSON.stringify(decoded.param, (_, v) => typeof v === 'bigint' ? v.toString() : v) !==
      JSON.stringify(expected, (_, v) => typeof v === 'bigint' ? v.toString() : v) || decoded.fee.nativeFee !== value || decoded.fee.lzTokenFee !== 0n ||
      decoded.refundAddress !== r.depositor || fee === null || fee > value || value > fee + fee * BigInt(LAYERZERO_MESSAGING_FEE_HEADROOM_BPS) / 10_000n + 1n ||
      o.srcEid !== source.eid || o.dstEid !== expected.dstEid || o.oft !== source.oft || o.to !== expected.to || o.amountLD !== r.inputAmount || o.minAmountLD !== r.minimumOutput ||
      o.nativeFee !== fee.toString() || o.maxNativeFee !== value.toString() || o.enforcedOptions !== NORA_BRS_OFT_ENFORCED_OPTIONS[r.sourceChain]?.[r.destinationChain] ||
      BigInt(r.minimumOutput) !== oftRemoveDust(BigInt(r.inputAmount), BigInt(source.decimalConversionRate)).amountLD)
    fail('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
  return { param: expected, nativeFee: fee!, value };
}
export function layerZeroFeeValue(nativeFee: bigint): bigint {
  return nativeFee + (nativeFee * BigInt(LAYERZERO_MESSAGING_FEE_HEADROOM_BPS) + 9_999n) / 10_000n;
}
/** A fresh FloFi order identity for one quote: bound to the quote, the owner and random entropy (the GUID only exists once the source executes). */
export const layerZeroOrderId = (quoteHash: string, owner: string, entropy: Uint8Array) =>
  sha(`flofi/layerzero-oft-order/v1\n${quoteHash}\n${owner}\n${Buffer.from(entropy).toString('hex')}`);

export function createLayerZeroOftAdapter(deps: LayerZeroDeps & { readonly entropy?: () => Uint8Array }): LayerZeroOftAdapter {
  const entropy = deps.entropy ?? (() => randomBytes(32));
  return {
    id: 'layerzero',
    refusal: layerZeroRequestRefusal,
    async quote(r: UniversalQuoteRequest): Promise<UniversalRoute> {
      const refused = layerZeroRequestRefusal(r);
      if (refused) fail(refused);
      if (r.inputToken.decimals !== NORA_BRS.decimals || r.outputToken.decimals !== NORA_BRS.decimals) fail('LAYERZERO_ASSET_NOT_REGISTERED');
      const source = evmDeployment(r.source.chain), rpc = deps.evmRpcs[r.source.chain] ?? fail('UNIVERSAL_NETWORK_NOT_ENABLED');
      const block = Number(evm.quantity(await rpc('eth_blockNumber', []))), at = evm.tag(block);
      await assertLayerZeroAdmission(deps, r.source.chain, r.destination.chain, at);
      await assertNotFrozen(deps, r.source.chain, r.owner, at, r.destination.chain, r.recipient);
      const amount = BigInt(r.amount), dust = oftRemoveDust(amount, BigInt(source.decimalConversionRate));
      // Shared-decimal conversion: an amount with dust would leave part of the intent on the source; FloFi never sends less than the owner asked.
      if (dust.dust !== 0n) fail('LAYERZERO_AMOUNT_HAS_DUST');
      const to = oftRecipientBytes32(r.destination.ecosystem === 'SOLANA' ? 'SOLANA' : 'EVM', r.recipient);
      const probe: OftSendParam = { dstEid: eidOf(r.destination.chain), to, amountLD: amount, minAmountLD: 0n, extraOptions: '0x', composeMsg: '0x', oftCmd: '0x' };
      const quoted = decodeOftQuoteOft(await call(rpc, source.oft, encodeOftQuoteOft(probe), at));
      if (quoted.feeDetails.length) fail('LAYERZERO_OFT_FEE_UNSUPPORTED');
      if (amount < quoted.minAmountLD || amount > quoted.maxAmountLD) fail('LAYERZERO_AMOUNT_OUT_OF_LIMITS');
      if (quoted.amountSentLD !== dust.amountLD || quoted.amountReceivedLD !== dust.amountLD) fail('LAYERZERO_QUOTE_INCONSISTENT');
      const param: OftSendParam = { ...probe, minAmountLD: quoted.amountReceivedLD };
      const raw = await call(rpc, source.oft, encodeOftQuoteSend(param), at), fee = decodeOftQuoteSend(raw);
      if (fee.lzTokenFee !== 0n || fee.nativeFee < 1n) fail('LAYERZERO_QUOTE_INCONSISTENT');
      const value = layerZeroFeeValue(fee.nativeFee), owner = r.owner.toLowerCase();
      const quoteHash = sha({ chain: r.source.chain, block, quoteOft: quoted.amountReceivedLD.toString(), quoteSend: raw });
      const expiresMs = r.nowMs + Math.min(LAYERZERO_QUOTE_TTL_SECONDS, r.reviewTtlSeconds) * 1000;
      const orderData: LayerZeroOrderData = { srcEid: source.eid, dstEid: param.dstEid, oft: source.oft, to, amountLD: amount.toString(), minAmountLD: param.minAmountLD.toString(),
        nativeFee: fee.nativeFee.toString(), maxNativeFee: value.toString(), enforcedOptions: NORA_BRS_OFT_ENFORCED_OPTIONS[r.source.chain]![r.destination.chain]!, block };
      const native = r.source.native;
      return canonicalizeUniversalRoute({
        format: 'flofi.universal-route.v1', provider: 'layerzero', protocol: LAYERZERO_PROTOCOL, sourceChain: r.source.chain, destinationChain: r.destination.chain,
        inputToken: { ...r.inputToken, symbol: NORA_BRS.symbol }, outputToken: { ...r.outputToken, symbol: NORA_BRS.symbol }, inputAmount: r.amount,
        expectedOutput: quoted.amountReceivedLD.toString(), minimumOutput: quoted.amountReceivedLD.toString(), slippageBps: r.slippageBps,
        depositor: owner, recipient: r.recipient, refundAddress: owner,
        steps: [{ kind: 'BRIDGE', protocol: LAYERZERO_PROTOCOL, fromChain: r.source.chain, toChain: r.destination.chain, fromToken: r.inputToken.address!,
          toToken: r.outputToken.address!, amountIn: r.amount, amountOut: quoted.amountReceivedLD.toString() }],
        fees: [{ kind: 'MESSAGING_FEE', label: 'LayerZero messaging fee (DVNs, executor, destination execution)', chainId: r.source.chain, token: 'native',
          decimals: native.decimals, symbol: native.symbol, amount: fee.nativeFee.toString(), included: false, recipient: null }],
        source: { ecosystem: 'EVM', chainId: r.source.chain, approval: null, deposit: { to: source.oft, data: encodeOftSend(param, { nativeFee: value, lzTokenFee: 0n }, owner),
          value: value.toString() } },
        order: { kind: 'LAYERZERO_OFT_V2', orderId: layerZeroOrderId(quoteHash, owner, entropy()), orderData: orderData as unknown as Record<string, unknown>,
          solver: source.oft, deadline: Math.ceil(expiresMs / 1000), depository: source.oft, refunds: [] },
        destination: { additionalAuthorization: 'NONE' },
        quote: { id: `layerzero:${source.eid}:${param.dstEid}:${block}`, rawHash: quoteHash, quotedAt: iso(r.nowMs), expiresAt: iso(expiresMs),
          estimatedDurationSeconds: source.confirmations * (BLOCK_SECONDS[r.source.chain] ?? 12) },
      });
    },
  };
}

// --- source and destination proof ------------------------------------------------------------------------------------------
/** The owner's proven debit of a LayerZero send: one `OFTSent` from the owner for the reviewed destination and amount, and exactly that burn. */
export function assertLayerZeroSourceEffects(route: UniversalRoute, logs: readonly evm.EvmLog[], owner: string): { ownerDebit: bigint; guid: string } {
  const o = layerZeroOrderData(route), oft = o.oft;
  const sent = logs.map(l => decodeOftSentLog(l, oft)).filter(e => e !== null);
  if (sent.length !== 1) fail('UNIVERSAL_DEPOSIT_EVENT_MISMATCH');
  const e = sent[0]!;
  if (e.from !== owner || e.dstEid !== o.dstEid || e.amountSentLD !== BigInt(route.inputAmount) || e.amountReceivedLD !== BigInt(route.minimumOutput))
    fail('UNIVERSAL_DEPOSIT_EVENT_MISMATCH');
  const transfers = logs.map(l => decodeErc20TransferLog(l, oft)).filter(t => t !== null && t.from === owner);
  if (transfers.length !== 1 || transfers[0]!.to !== '0x' + '0'.repeat(40) || transfers[0]!.amount !== BigInt(route.inputAmount)) fail('UNIVERSAL_OWNER_DEBIT_MISMATCH');
  return { ownerDebit: BigInt(route.inputAmount), guid: e.guid };
}
export type LayerZeroDeliveryResult = { delivery: DestinationDelivery } | { waiting: string; scanFrom?: number } | { divergent: string };
/** LayerZero Scan's page of a source transaction (the message, its DVN verification and destination execution). */
export const layerZeroScanUrl = (sourceHash: string) => `https://layerzeroscan.com/tx/${sourceHash}`;

/** An EVM destination: the destination OFT's `OFTReceived` for the GUID, scanned forward from `from` in bounded windows. */
async function findEvmDelivery(rpc: Rpc, route: UniversalRoute, guid: string, from: number, claim: (hash: string) => Promise<boolean>): Promise<LayerZeroDeliveryResult> {
  const d = evmDeployment(route.destinationChain), o = layerZeroOrderData(route);
  const safe = await evm.evmSafeHead(rpc), head = Number(evm.quantity(await rpc('eth_blockNumber', [])));
  let cursor = from;
  for (let i = 0; i < SCAN_WINDOWS && cursor <= head; i++) {
    const to = Math.min(cursor + SCAN_BLOCKS - 1, head);
    const logs = await rpc('eth_getLogs', [{ address: d.oft, fromBlock: evm.tag(cursor), toBlock: evm.tag(to), topics: ['0xefed6d3500546b29533b128a29e3a94d70788727f0507505ac12eaf2e578fd9c', guid] }]);
    if (!Array.isArray(logs)) fail('UNIVERSAL_RPC_INVALID');
    for (const entry of logs as unknown[]) {
      if (!evm.isObject(entry) || entry.removed === true) continue;
      const hash = evm.hex(entry.transactionHash);
      const receipt = await evm.evmCanonicalReceipt(rpc, hash);
      if (!receipt) return { waiting: 'UNIVERSAL_DESTINATION_PENDING', scanFrom: Math.max(from, Math.min(cursor, safe + 1)) };
      if (evm.quantity(receipt.status) !== 1n) continue;
      const rlogs = (Array.isArray(receipt.logs) ? receipt.logs.filter(evm.isObject) : []) as unknown as evm.EvmLog[];
      const received = rlogs.map(l => decodeOftReceivedLog(l, d.oft)).filter(e => e !== null && e.guid === guid);
      if (received.length !== 1) continue;
      const e = received[0]!;
      if (e.srcEid !== o.srcEid) return { divergent: 'UNIVERSAL_DELIVERY_ORDER_NOT_BOUND' };
      if (e.to !== route.recipient) return { divergent: 'UNIVERSAL_DELIVERY_RECIPIENT_MISMATCH' };
      if (e.amountReceivedLD !== BigInt(route.minimumOutput)) return { divergent: 'UNIVERSAL_DELIVERY_BELOW_MINIMUM' };
      const mints = rlogs.map(l => decodeErc20TransferLog(l, d.oft)).filter(t => t !== null && t.from === '0x' + '0'.repeat(40) && t.to === route.recipient && t.amount === e.amountReceivedLD);
      if (mints.length < 1) return { divergent: 'UNIVERSAL_DELIVERY_RECIPIENT_MISMATCH' };
      if (!await claim(guid)) return { divergent: 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN' };
      const blockNumber = Number(evm.quantity(receipt.blockNumber)), blockHash = evm.hex(receipt.blockHash);
      return { delivery: { chainId: route.destinationChain, transactionHash: hash, position: { kind: 'BLOCK', height: blockNumber }, blockHash, timestamp: receipt.timestamp,
        recipient: route.recipient, token: route.outputToken.address!, amount: e.amountReceivedLD.toString(), orderBound: true, orderProof: 'LAYERZERO_OFT_V2_V1',
        discoveredBy: 'CHAIN_SCAN', contentHash: sha({ guid, hash, blockHash, srcEid: e.srcEid, to: e.to, amount: e.amountReceivedLD.toString() }), final: blockNumber <= safe } };
    }
    cursor = to + 1;
  }
  // Never past the safe head: a block that can still be reorganized, or that a lagging RPC has not indexed yet, is read again next time.
  return { waiting: 'UNIVERSAL_DESTINATION_PENDING', scanFrom: Math.max(from, Math.min(cursor, safe + 1)) };
}
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** Base58 instruction data of a JSON-encoded transaction (bounded: a Solana transaction is at most 1,232 bytes). */
function instructionData(text: unknown): Uint8Array {
  if (typeof text !== 'string' || text.length > 1_700) return fail('UNIVERSAL_RPC_INVALID');
  let n = 0n;
  for (const char of text) { const digit = B58.indexOf(char); if (digit < 0) return fail('UNIVERSAL_RPC_INVALID'); n = n * 58n + BigInt(digit); }
  const body: number[] = [];
  while (n > 0n) { body.unshift(Number(n % 256n)); n /= 256n; }
  let zeros = 0;
  for (const char of text) { if (char !== '1') break; zeros++; }
  return Uint8Array.from([...new Array<number>(zeros).fill(0), ...body]);
}
type SolanaTx = { slot: number; blockTime: number | null; meta: Record<string, unknown>; keys: string[]; instructions: { program: string; data: Uint8Array }[] };
async function solanaTransaction(solana: SolanaRpc, signature: string): Promise<SolanaTx | null> {
  const raw = await solana('getTransaction', [signature, { encoding: 'json', commitment: 'finalized', maxSupportedTransactionVersion: 1 }]);
  if (raw === null) return null;
  if (!evm.isObject(raw) || !evm.isObject(raw.transaction) || !evm.isObject(raw.meta) || !evm.isObject((raw.transaction as Record<string, unknown>).message)) fail('UNIVERSAL_RPC_INVALID');
  const t = raw as Record<string, unknown>, message = (t.transaction as Record<string, unknown>).message as Record<string, unknown>, meta = t.meta as Record<string, unknown>;
  const signatures = (t.transaction as Record<string, unknown>).signatures;
  if ((t.version !== 'legacy' && t.version !== 0 && t.version !== 1) || !Array.isArray(signatures) || signatures[0] !== signature ||
      !Number.isSafeInteger(t.slot) || meta.err === undefined) fail('UNIVERSAL_RPC_INVALID');
  const loaded = evm.isObject(meta.loadedAddresses) ? meta.loadedAddresses as Record<string, unknown> : {};
  const keys = [...(message.accountKeys as string[] ?? []), ...(loaded.writable as string[] ?? []), ...(loaded.readonly as string[] ?? [])];
  // Only the OFT program's instructions are decoded (the others are never read); their base58 data can exceed a public key's length.
  const program = solanaDeployment().program;
  const decode = (ix: unknown) => { const i = ix as { programIdIndex: number; data: string }, id = keys[i.programIdIndex] ?? '';
    return { program: id, data: id === program ? instructionData(i.data) : new Uint8Array(0) }; };
  const inner = Array.isArray(meta.innerInstructions) ? (meta.innerInstructions as { instructions: unknown[] }[]).flatMap(x => x.instructions) : [];
  return { slot: Number(t.slot), blockTime: typeof t.blockTime === 'number' ? t.blockTime : null, meta, keys,
    instructions: [...(message.instructions as unknown[] ?? []), ...inner].map(decode) };
}
/** A Solana destination: the finalized `lz_receive` of the GUID among the recipient's BRS account's recent transactions (after the Review slot). */
async function findSolanaDelivery(solana: SolanaRpc, route: UniversalRoute, guid: string, fromSlot: number, claim: (hash: string) => Promise<boolean>): Promise<LayerZeroDeliveryResult> {
  const s = solanaDeployment(), o = layerZeroOrderData(route);
  const ata = associatedTokenAddress(route.recipient, s.mint, s.tokenProgram, SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID);
  // Paged back to the Review slot (bounded), so other transfers to the account cannot hide the delivery behind the newest page.
  const listed: unknown[] = [];
  for (let page = 0, before: string | undefined; page < SOLANA_PAGES; page++) {
    const raw = await solana('getSignaturesForAddress', [ata, { limit: SOLANA_SIGNATURES, commitment: 'finalized', ...before ? { before } : {} }]);
    const batch: unknown[] = Array.isArray(raw) ? raw : fail('UNIVERSAL_RPC_INVALID');
    listed.push(...batch);
    const last = batch.at(-1);
    if (batch.length < SOLANA_SIGNATURES || !evm.isObject(last) || typeof last.slot !== 'number' || last.slot < fromSlot || typeof last.signature !== 'string') break;
    before = last.signature;
  }
  const store = '0x' + Buffer.from(base58Decode(s.store)).toString('hex'), peer = NORA_BRS_OFT_PEERS[SOLANA_MAINNET]![route.sourceChain]!;
  for (const item of listed as unknown[]) {
    if (!evm.isObject(item) || typeof item.signature !== 'string' || item.err !== null || typeof item.slot !== 'number' || item.slot < fromSlot) continue;
    const tx = await solanaTransaction(solana, item.signature);
    if (!tx || tx.meta.err !== null) continue;
    const all = tx.instructions.filter(ix => ix.program === s.program).map(ix => { try { return decodeSolanaOftLzReceive(ix.data); } catch { return null; } })
      .filter(x => x !== null), receives = all.filter(x => x.guid === guid);
    if (receives.length !== 1) continue;
    const m = receives[0]!;
    // Another message executed in the same transaction may credit the same account: the balance change must be the sum of all of them.
    const credited = all.filter(x => x.to === route.recipient).reduce((sum, x) => sum + x.amountSD * BigInt(s.ld2sdRate), 0n);
    if (m.srcEid !== o.srcEid || m.sender !== peer || layerZeroGuid(m.nonce, m.srcEid, m.sender, s.eid, store) !== guid) return { divergent: 'UNIVERSAL_DELIVERY_ORDER_NOT_BOUND' };
    if (m.to !== route.recipient) return { divergent: 'UNIVERSAL_DELIVERY_RECIPIENT_MISMATCH' };
    const amount = m.amountSD * BigInt(s.ld2sdRate);
    if (amount !== BigInt(route.minimumOutput)) return { divergent: 'UNIVERSAL_DELIVERY_BELOW_MINIMUM' };
    const balance = (list: unknown) => (Array.isArray(list) ? list : []).filter(evm.isObject).filter(b => b.mint === s.mint && b.owner === route.recipient &&
      tx.keys[Number(b.accountIndex)] === ata).map(b => BigInt(String((b.uiTokenAmount as Record<string, unknown>)?.amount ?? '0')));
    const pre = balance(tx.meta.preTokenBalances), post = balance(tx.meta.postTokenBalances);
    if (post.length !== 1 || post[0]! - (pre[0] ?? 0n) !== credited) return { divergent: 'UNIVERSAL_DELIVERY_RECIPIENT_MISMATCH' };
    if (!await claim(guid)) return { divergent: 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN' };
    return { delivery: { chainId: route.destinationChain, transactionHash: item.signature, position: { kind: 'SLOT', height: tx.slot }, blockHash: null, timestamp: tx.blockTime,
      recipient: route.recipient, token: s.mint, amount: amount.toString(), orderBound: true, orderProof: 'LAYERZERO_OFT_V2_V1', discoveredBy: 'CHAIN_SCAN',
      contentHash: sha({ guid, signature: item.signature, slot: tx.slot, nonce: m.nonce.toString(), to: m.to, amount: amount.toString() }), final: true } };
  }
  return { waiting: 'UNIVERSAL_DESTINATION_PENDING' };
}
/**
 * The destination delivery of a LayerZero run, proven on the destination chain alone (no provider status). `claim` receives the message GUID: one
 * message settles exactly one run (two messages executed in one destination transaction still settle their own runs).
 */
export function findLayerZeroDelivery(deps: LayerZeroDeps, route: UniversalRoute, guid: string, from: { block?: number; slot?: number },
  claim: (hash: string) => Promise<boolean>): Promise<LayerZeroDeliveryResult> {
  if (!/^0x[0-9a-f]{64}$/.test(guid)) return Promise.resolve({ divergent: 'UNIVERSAL_TRANSACTION_MISMATCH' });
  if (route.destinationChain === SOLANA_MAINNET) return findSolanaDelivery(deps.solanaRpc, route, guid, from.slot ?? 0, claim);
  return findEvmDelivery(deps.evmRpcs[route.destinationChain] ?? fail('UNIVERSAL_NETWORK_NOT_ENABLED'), route, guid, from.block ?? 0, claim);
}
