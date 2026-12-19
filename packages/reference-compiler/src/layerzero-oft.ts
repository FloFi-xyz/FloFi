// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-NORA-002: the LayerZero V2 OFT interface FloFi uses, encoded and decoded strictly (no ABI library; every decoder re-encodes and compares).
 *
 * EVM (IOFT, LayerZero V2 `oapp/contracts/oft/interfaces/IOFT.sol`, selectors computed from the signatures):
 *   struct SendParam { uint32 dstEid; bytes32 to; uint256 amountLD; uint256 minAmountLD; bytes extraOptions; bytes composeMsg; bytes oftCmd; }
 *   quoteOFT(SendParam) → (OFTLimit{min,max}, OFTFeeDetail[]{int256 feeAmountLD, string description}, OFTReceipt{amountSentLD, amountReceivedLD})
 *   quoteSend(SendParam, bool payInLzToken) → MessagingFee{nativeFee, lzTokenFee}
 *   send(SendParam, MessagingFee, address refundAddress) payable
 *   event OFTSent(bytes32 indexed guid, uint32 dstEid, address indexed fromAddress, uint256 amountSentLD, uint256 amountReceivedLD)
 *   event OFTReceived(bytes32 indexed guid, uint32 srcEid, address indexed toAddress, uint256 amountReceivedLD)
 * Solana (LayerZero OFT program): `lz_receive` (Anchor discriminator sha256("global:lz_receive")[..8]) with
 *   LzReceiveParams { src_eid: u32, sender: [u8; 32], nonce: u64, guid: [u8; 32], message: Vec<u8>, extra_data: Vec<u8> }, and the OFT message
 *   `to (32 bytes) ‖ amountSD (u64, big-endian)` (no compose part: FloFi never sends one).
 * GUID (EndpointV2 `GUID.generate`): keccak256(abi.encodePacked(uint64 nonce, uint32 srcEid, bytes32 sender, uint32 dstEid, bytes32 receiver)).
 */
import { keccak_256 } from '@noble/hashes/sha3.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { base58Decode, base58Encode } from './solana.js';

export const OFT_QUOTE_OFT_SELECTOR = '0x0d35b415';
export const OFT_QUOTE_SEND_SELECTOR = '0x3b6f743b';
export const OFT_SEND_SELECTOR = '0xc7c7f5b3';
export const OFT_ENFORCED_OPTIONS_SELECTOR = '0x5535d461';
export const OFT_SENT_TOPIC = '0x85496b760a4b7f8d66384b9df21b381f5d1b1e79f229a47aaf4c232edc2fe59a';
export const OFT_RECEIVED_TOPIC = '0xefed6d3500546b29533b128a29e3a94d70788727f0507505ac12eaf2e578fd9c';
export const ERC20_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

const fail = (code = 'LAYERZERO_ABI_NON_CANONICAL'): never => { throw new Error(code); };
const HEX = /^0x(?:[0-9a-f]{2})*$/, ADDRESS = /^0x[0-9a-f]{40}$/, B32 = /^0x[0-9a-f]{64}$/;
const U256 = (1n << 256n) - 1n, U64 = (1n << 64n) - 1n, U128 = (1n << 128n) - 1n;
const strip = (hex: string) => hex.slice(2);
const word = (value: bigint): string => { if (value < 0n || value > U256) fail(); return value.toString(16).padStart(64, '0'); };
const bytesTail = (hex: string): string => { const body = strip(hex), length = body.length / 2; return word(BigInt(length)) + body.padEnd(Math.ceil(length / 32) * 64, '0'); };
const readWord = (body: string, index: number): bigint => { const slice = body.slice(index * 64, index * 64 + 64); if (slice.length !== 64) fail(); return BigInt('0x' + slice); };

export type OftSendParam = { readonly dstEid: number; readonly to: string; readonly amountLD: bigint; readonly minAmountLD: bigint; readonly extraOptions: string;
  readonly composeMsg: string; readonly oftCmd: string };
function checkParam(p: OftSendParam): void {
  if (!Number.isSafeInteger(p.dstEid) || p.dstEid < 1 || p.dstEid > 0xffff_ffff || !B32.test(p.to) || p.amountLD < 1n || p.amountLD > U256 || p.minAmountLD < 0n ||
      p.minAmountLD > p.amountLD || !HEX.test(p.extraOptions) || !HEX.test(p.composeMsg) || !HEX.test(p.oftCmd)) fail('LAYERZERO_SEND_PARAM_INVALID');
}
/** The ABI encoding of a SendParam tuple (its own head and tail, as it appears after its offset). */
export function encodeOftSendParam(p: OftSendParam): string {
  checkParam(p);
  const options = bytesTail(p.extraOptions), compose = bytesTail(p.composeMsg), command = bytesTail(p.oftCmd);
  const at = 7 * 32;
  return word(BigInt(p.dstEid)) + strip(p.to) + word(p.amountLD) + word(p.minAmountLD) + word(BigInt(at)) + word(BigInt(at + options.length / 2)) +
    word(BigInt(at + options.length / 2 + compose.length / 2)) + options + compose + command;
}
/** `quoteOFT(SendParam)` calldata. */
export const encodeOftQuoteOft = (p: OftSendParam): string => OFT_QUOTE_OFT_SELECTOR + word(32n) + encodeOftSendParam(p);
/** `quoteSend(SendParam, false)` calldata: FloFi always pays in the native coin, never in ZRO. */
export const encodeOftQuoteSend = (p: OftSendParam): string => OFT_QUOTE_SEND_SELECTOR + word(64n) + word(0n) + encodeOftSendParam(p);
/** `enforcedOptions(uint32 eid, uint16 msgType)` calldata. */
export const encodeOftEnforcedOptions = (eid: number, msgType: number): string => {
  if (!Number.isSafeInteger(eid) || eid < 1 || eid > 0xffff_ffff || !Number.isSafeInteger(msgType) || msgType < 0 || msgType > 0xffff) fail('LAYERZERO_SEND_PARAM_INVALID');
  return OFT_ENFORCED_OPTIONS_SELECTOR + word(BigInt(eid)) + word(BigInt(msgType));
};
export type OftMessagingFee = { readonly nativeFee: bigint; readonly lzTokenFee: bigint };
/** `send(SendParam, MessagingFee, refundAddress)` calldata. `lzTokenFee` must be zero (native fee only). */
export function encodeOftSend(p: OftSendParam, fee: OftMessagingFee, refundAddress: string): string {
  if (!ADDRESS.test(refundAddress) || fee.nativeFee < 1n || fee.nativeFee > U256 || fee.lzTokenFee !== 0n) fail('LAYERZERO_SEND_PARAM_INVALID');
  return OFT_SEND_SELECTOR + word(128n) + word(fee.nativeFee) + word(0n) + word(BigInt(refundAddress)) + encodeOftSendParam(p);
}
/** Reads back `send` calldata; anything that does not re-encode to the same bytes is refused. */
export function decodeOftSend(data: string): { readonly param: OftSendParam; readonly fee: OftMessagingFee; readonly refundAddress: string } {
  if (!HEX.test(data) || !data.startsWith(OFT_SEND_SELECTOR)) return fail();
  const body = data.slice(10);
  if (readWord(body, 0) !== 128n) fail();
  const nativeFee = readWord(body, 1), lzTokenFee = readWord(body, 2), refund = readWord(body, 3);
  if (refund >> 160n) fail();
  const refundAddress = '0x' + refund.toString(16).padStart(40, '0');
  const t = body.slice(128 * 2), bytesAt = (offset: bigint): string => {
    const start = Number(offset) / 32; if (Number(offset) % 32 !== 0) fail();
    const length = Number(readWord(t, start)); if (length > 10_000) fail();
    const hex = t.slice((start + 1) * 64, (start + 1) * 64 + length * 2); if (hex.length !== length * 2) fail();
    return '0x' + hex;
  };
  const dstEid = readWord(t, 0);
  if (dstEid > 0xffff_ffffn) fail();
  const param: OftSendParam = { dstEid: Number(dstEid), to: '0x' + t.slice(64, 128), amountLD: readWord(t, 2), minAmountLD: readWord(t, 3),
    extraOptions: bytesAt(readWord(t, 4)), composeMsg: bytesAt(readWord(t, 5)), oftCmd: bytesAt(readWord(t, 6)) };
  const decoded = { param, fee: { nativeFee, lzTokenFee }, refundAddress };
  if (encodeOftSend(param, decoded.fee, refundAddress) !== data) fail();
  return decoded;
}
/** `quoteSend` result: the native fee and the ZRO fee (FloFi requires zero ZRO). */
export function decodeOftQuoteSend(result: unknown): OftMessagingFee {
  if (typeof result !== 'string' || !HEX.test(result) || result.length !== 2 + 128) return fail('LAYERZERO_QUOTE_INVALID');
  const body = result.slice(2);
  return { nativeFee: readWord(body, 0), lzTokenFee: readWord(body, 1) };
}
export type OftQuote = { readonly minAmountLD: bigint; readonly maxAmountLD: bigint; readonly feeDetails: readonly { readonly feeAmountLD: bigint; readonly description: string }[];
  readonly amountSentLD: bigint; readonly amountReceivedLD: bigint };
/** `quoteOFT` result: limits, fee details and the receipt (what is debited and what the destination is credited). */
export function decodeOftQuoteOft(result: unknown): OftQuote {
  if (typeof result !== 'string' || !HEX.test(result) || result.length < 2 + 6 * 64) return fail('LAYERZERO_QUOTE_INVALID');
  const body = result.slice(2);
  try {
    const minAmountLD = readWord(body, 0), maxAmountLD = readWord(body, 1), detailsAt = Number(readWord(body, 2)) / 32;
    const amountSentLD = readWord(body, 3), amountReceivedLD = readWord(body, 4);
    if (!Number.isInteger(detailsAt) || detailsAt < 5) fail();
    const count = Number(readWord(body, detailsAt));
    if (count > 8) fail();
    const base = detailsAt + 1, feeDetails = [] as { feeAmountLD: bigint; description: string }[];
    for (let i = 0; i < count; i++) {
      const at = base + Number(readWord(body, base + i)) / 32, raw = readWord(body, at);
      const fee = raw >> 255n ? raw - (1n << 256n) : raw;
      const textAt = at + Number(readWord(body, at + 1)) / 32, length = Number(readWord(body, textAt));
      if (length > 256) fail();
      const hex = body.slice((textAt + 1) * 64, (textAt + 1) * 64 + length * 2);
      if (hex.length !== length * 2) fail();
      feeDetails.push({ feeAmountLD: fee, description: new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(hex.match(/../g) ?? [], h => parseInt(h, 16))) });
    }
    return { minAmountLD, maxAmountLD, feeDetails, amountSentLD, amountReceivedLD };
  } catch { return fail('LAYERZERO_QUOTE_INVALID'); }
}
/** `enforcedOptions` result (an ABI `bytes`), as lower-case hex. */
export function decodeOftBytesResult(result: unknown): string {
  if (typeof result !== 'string' || !HEX.test(result) || result.length < 2 + 128) return fail('LAYERZERO_QUOTE_INVALID');
  const body = result.slice(2);
  if (readWord(body, 0) !== 32n) fail('LAYERZERO_QUOTE_INVALID');
  const length = Number(readWord(body, 1)), hex = body.slice(128, 128 + length * 2);
  if (length > 4_096 || hex.length !== length * 2) fail('LAYERZERO_QUOTE_INVALID');
  return '0x' + hex;
}

// --- recipients, amounts, options --------------------------------------------------------------------------------------
/** The OFT `to` of a recipient: an EVM address left-padded to 32 bytes, or a Solana wallet public key (the OFT program derives its token account). */
export function oftRecipientBytes32(ecosystem: 'EVM' | 'SOLANA', recipient: string): string {
  if (ecosystem === 'EVM') { if (!ADDRESS.test(recipient)) fail('LAYERZERO_RECIPIENT_INVALID'); return '0x' + recipient.slice(2).padStart(64, '0'); }
  let bytes: Uint8Array;
  try { bytes = base58Decode(recipient); } catch { return fail('LAYERZERO_RECIPIENT_INVALID'); }
  if (bytes.length !== 32 || base58Encode(bytes) !== recipient) fail('LAYERZERO_RECIPIENT_INVALID');
  return '0x' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}
/** The recipient an OFT `to` names on a destination ecosystem (the inverse of `oftRecipientBytes32`). */
export function oftRecipientOf(ecosystem: 'EVM' | 'SOLANA', to: string): string {
  if (!B32.test(to)) fail('LAYERZERO_RECIPIENT_INVALID');
  if (ecosystem === 'EVM') { if (!/^0x0{24}/.test(to)) fail('LAYERZERO_RECIPIENT_INVALID'); return '0x' + to.slice(26); }
  return base58Encode(Uint8Array.from(to.slice(2).match(/../g)!, h => parseInt(h, 16)));
}
/**
 * OFTCore `_removeDust`: the amount the destination is credited, in local decimals, after conversion through shared decimals. With
 * `rate` = 10^(localDecimals − sharedDecimals) = 1 (BRS: 6 and 6) nothing is lost; any other rate truncates the remainder (dust stays with the sender).
 */
export function oftRemoveDust(amountLD: bigint, rate: bigint): { readonly amountLD: bigint; readonly dust: bigint; readonly amountSD: bigint } {
  if (rate < 1n || amountLD < 0n) fail('LAYERZERO_AMOUNT_INVALID');
  const amountSD = amountLD / rate;
  if (amountSD > U64) fail('LAYERZERO_AMOUNT_INVALID');
  return { amountLD: amountSD * rate, dust: amountLD % rate, amountSD };
}
export type LayerZeroExecutorOption = { readonly type: 'LZ_RECEIVE'; readonly gas: bigint; readonly value: bigint } | { readonly type: 'NATIVE_DROP'; readonly amount: bigint; readonly receiver: string };
/**
 * Type-3 options (`0x0003` then `workerId (1) ‖ size (2) ‖ optionType (1) ‖ option`): only executor lzReceive (gas, optional value) and native
 * drop are understood; anything else (compose, ordered execution, DVN options, another worker) is refused rather than guessed.
 */
export function parseLayerZeroOptions(options: string): readonly LayerZeroExecutorOption[] {
  if (!HEX.test(options) || !options.startsWith('0x0003')) return fail('LAYERZERO_OPTIONS_UNSUPPORTED');
  const body = options.slice(6), out: LayerZeroExecutorOption[] = [];
  let at = 0;
  while (at < body.length) {
    if (body.length - at < 8) fail('LAYERZERO_OPTIONS_UNSUPPORTED');
    const worker = parseInt(body.slice(at, at + 2), 16), size = parseInt(body.slice(at + 2, at + 6), 16), type = parseInt(body.slice(at + 6, at + 8), 16);
    const option = body.slice(at + 8, at + 8 + (size - 1) * 2);
    if (worker !== 1 || size < 1 || option.length !== (size - 1) * 2) fail('LAYERZERO_OPTIONS_UNSUPPORTED');
    if (type === 1 && (option.length === 32 || option.length === 64)) {
      out.push({ type: 'LZ_RECEIVE', gas: BigInt('0x' + option.slice(0, 32)), value: option.length === 64 ? BigInt('0x' + option.slice(32)) : 0n });
    } else if (type === 2 && option.length === 96) out.push({ type: 'NATIVE_DROP', amount: BigInt('0x' + option.slice(0, 32)), receiver: '0x' + option.slice(32) });
    else fail('LAYERZERO_OPTIONS_UNSUPPORTED');
    at += 8 + (size - 1) * 2;
  }
  if (!out.length) fail('LAYERZERO_OPTIONS_UNSUPPORTED');
  return out;
}
/** Bounds of a u128 executor value (gas or lamports/wei); used to reject absurd enforced options. */
export const isU128 = (v: bigint) => v >= 0n && v <= U128;

// --- GUID and events ---------------------------------------------------------------------------------------------------
const hexBytes = (hex: string) => Uint8Array.from(strip(hex).match(/../g) ?? [], h => parseInt(h, 16));
const toHex = (bytes: Uint8Array) => '0x' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
/** EndpointV2 GUID of a packet. */
export function layerZeroGuid(nonce: bigint, srcEid: number, sender: string, dstEid: number, receiver: string): string {
  if (nonce < 0n || nonce > U64 || !B32.test(sender) || !B32.test(receiver)) fail('LAYERZERO_GUID_INVALID');
  const be = (v: bigint, n: number) => v.toString(16).padStart(n * 2, '0');
  return toHex(keccak_256(hexBytes('0x' + be(nonce, 8) + be(BigInt(srcEid), 4) + strip(sender) + be(BigInt(dstEid), 4) + strip(receiver))));
}
export type EvmLogLike = { readonly address: string; readonly topics: readonly string[]; readonly data: string };
const lower = (v: unknown) => typeof v === 'string' ? v.toLowerCase() : '';
/** An `OFTSent` log of `oft`, or null for any other log. */
export function decodeOftSentLog(log: EvmLogLike, oft: string): { readonly guid: string; readonly dstEid: number; readonly from: string; readonly amountSentLD: bigint;
  readonly amountReceivedLD: bigint } | null {
  if (lower(log.address) !== oft || log.topics.length !== 3 || lower(log.topics[0]) !== OFT_SENT_TOPIC) return null;
  const data = lower(log.data), from = lower(log.topics[2]);
  if (!/^0x[0-9a-f]{192}$/.test(data) || !B32.test(lower(log.topics[1])) || !/^0x0{24}[0-9a-f]{40}$/.test(from)) fail('LAYERZERO_EVENT_INVALID');
  const body = data.slice(2), dstEid = readWord(body, 0);
  if (dstEid > 0xffff_ffffn) fail('LAYERZERO_EVENT_INVALID');
  return { guid: lower(log.topics[1]), dstEid: Number(dstEid), from: '0x' + from.slice(26), amountSentLD: readWord(body, 1), amountReceivedLD: readWord(body, 2) };
}
/** An `OFTReceived` log of `oft`, or null for any other log. */
export function decodeOftReceivedLog(log: EvmLogLike, oft: string): { readonly guid: string; readonly srcEid: number; readonly to: string; readonly amountReceivedLD: bigint } | null {
  if (lower(log.address) !== oft || log.topics.length !== 3 || lower(log.topics[0]) !== OFT_RECEIVED_TOPIC) return null;
  const data = lower(log.data), to = lower(log.topics[2]);
  if (!/^0x[0-9a-f]{128}$/.test(data) || !B32.test(lower(log.topics[1])) || !/^0x0{24}[0-9a-f]{40}$/.test(to)) fail('LAYERZERO_EVENT_INVALID');
  const body = data.slice(2), srcEid = readWord(body, 0);
  if (srcEid > 0xffff_ffffn) fail('LAYERZERO_EVENT_INVALID');
  return { guid: lower(log.topics[1]), srcEid: Number(srcEid), to: '0x' + to.slice(26), amountReceivedLD: readWord(body, 1) };
}
/** An ERC-20 `Transfer` of `token` (from, to, amount), or null. */
export function decodeErc20TransferLog(log: EvmLogLike, token: string): { readonly from: string; readonly to: string; readonly amount: bigint } | null {
  if (lower(log.address) !== token || log.topics.length !== 3 || lower(log.topics[0]) !== ERC20_TRANSFER_TOPIC) return null;
  const from = lower(log.topics[1]), to = lower(log.topics[2]), data = lower(log.data);
  if (!/^0x0{24}[0-9a-f]{40}$/.test(from) || !/^0x0{24}[0-9a-f]{40}$/.test(to) || !/^0x[0-9a-f]{64}$/.test(data)) fail('LAYERZERO_EVENT_INVALID');
  return { from: '0x' + from.slice(26), to: '0x' + to.slice(26), amount: BigInt(data) };
}

/** Anchor discriminator of the OFT program's `lz_receive`. */
export const SOLANA_OFT_LZ_RECEIVE_DISCRIMINATOR = toHex(sha256(new TextEncoder().encode('global:lz_receive')).subarray(0, 8));
export type SolanaOftLzReceive = { readonly srcEid: number; readonly sender: string; readonly nonce: bigint; readonly guid: string; readonly to: string; readonly amountSD: bigint };
/** Reads an OFT program `lz_receive` instruction's data (a plain OFT message: recipient and shared-decimal amount), or null for any other instruction. */
export function decodeSolanaOftLzReceive(data: Uint8Array): SolanaOftLzReceive | null {
  if (data.length < 8 || toHex(data.subarray(0, 8)) !== SOLANA_OFT_LZ_RECEIVE_DISCRIMINATOR) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length < 8 + 4 + 32 + 8 + 32 + 4) fail('LAYERZERO_EVENT_INVALID');
  const srcEid = view.getUint32(8, true), sender = toHex(data.subarray(12, 44)), nonce = view.getBigUint64(44, true), guid = toHex(data.subarray(52, 84));
  const length = view.getUint32(84, true);
  // A plain OFT message is exactly 40 bytes; a compose message (never sent by FloFi) is refused.
  if (length !== 40 || data.length < 88 + length + 4) fail('LAYERZERO_EVENT_INVALID');
  const message = data.subarray(88, 128), extra = view.getUint32(128, true);
  if (data.length !== 132 + extra) fail('LAYERZERO_EVENT_INVALID');
  const amountSD = new DataView(message.buffer, message.byteOffset + 32, 8).getBigUint64(0, false);
  return { srcEid, sender, nonce, guid, to: base58Encode(message.subarray(0, 32)), amountSD };
}
