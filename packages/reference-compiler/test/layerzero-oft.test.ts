// SPDX-License-Identifier: AGPL-3.0-only
import { keccak_256 } from '@noble/hashes/sha3.js';
import { describe, expect, it } from 'vitest';
import { OFT_QUOTE_OFT_SELECTOR, OFT_QUOTE_SEND_SELECTOR, OFT_RECEIVED_TOPIC, OFT_SEND_SELECTOR, OFT_SENT_TOPIC, OFT_ENFORCED_OPTIONS_SELECTOR, SOLANA_OFT_LZ_RECEIVE_DISCRIMINATOR,
  decodeErc20TransferLog, decodeOftBytesResult, decodeOftQuoteOft, decodeOftQuoteSend, decodeOftReceivedLog, decodeOftSend, decodeOftSentLog, decodeSolanaOftLzReceive,
  encodeOftEnforcedOptions, encodeOftQuoteOft, encodeOftQuoteSend, encodeOftSend, layerZeroGuid, oftRecipientBytes32, oftRecipientOf, oftRemoveDust,
  parseLayerZeroOptions, base58Decode } from '../src/index.js';

const BRS = '0x0000006238e3c7797ae71827da303560bae1b125';
const selector = (signature: string) => '0x' + Buffer.from(keccak_256(new TextEncoder().encode(signature))).toString('hex').slice(0, 8);
const topic = (signature: string) => '0x' + Buffer.from(keccak_256(new TextEncoder().encode(signature))).toString('hex');
const SUBJECT = '0x7e63d8d571a4793941b903ce2f445dcfb1f1090e';
// Real eth_call results, Base mainnet block 72,066,067 (BUILD-NORA-002 read-only evidence, 2026-12-18).
const QUOTE_OFT_100 = '0x0000000000000000000000000000000000000000000000000000000000000000ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff00000000000000000000000000000000000000000000000000000000000000a00000000000000000000000000000000000000000000000000000000005f5e1000000000000000000000000000000000000000000000000000000000005f5e1000000000000000000000000000000000000000000000000000000000000000000';
const QUOTE_SEND_BASE_ETH = '0x000000000000000000000000000000000000000000000000000691d332c324be0000000000000000000000000000000000000000000000000000000000000000';
const ENFORCED_BASE_SOLANA = '0x0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000002600030100210100000000000000000000000000030d40000000000000000000000000001f1df00000000000000000000000000000000000000000000000000000';

describe('BUILD-NORA-002 LayerZero V2 OFT codec', () => {
  it('uses the selectors and event topics of the IOFT signatures', () => {
    expect(OFT_QUOTE_OFT_SELECTOR).toBe(selector('quoteOFT((uint32,bytes32,uint256,uint256,bytes,bytes,bytes))'));
    expect(OFT_QUOTE_SEND_SELECTOR).toBe(selector('quoteSend((uint32,bytes32,uint256,uint256,bytes,bytes,bytes),bool)'));
    expect(OFT_SEND_SELECTOR).toBe(selector('send((uint32,bytes32,uint256,uint256,bytes,bytes,bytes),(uint256,uint256),address)'));
    expect(OFT_ENFORCED_OPTIONS_SELECTOR).toBe(selector('enforcedOptions(uint32,uint16)'));
    expect(OFT_SENT_TOPIC).toBe(topic('OFTSent(bytes32,uint32,address,uint256,uint256)'));
    expect(OFT_RECEIVED_TOPIC).toBe(topic('OFTReceived(bytes32,uint32,address,uint256)'));
    expect(SOLANA_OFT_LZ_RECEIVE_DISCRIMINATOR).toBe('0x08b3786d2176bd50');
  });
  it('encodes recipients: EVM addresses left-padded, Solana wallets as their 32-byte key (never a token account)', () => {
    expect(oftRecipientBytes32('EVM', SUBJECT)).toBe('0x000000000000000000000000' + SUBJECT.slice(2));
    expect(oftRecipientOf('EVM', oftRecipientBytes32('EVM', SUBJECT))).toBe(SUBJECT);
    const wallet = 'htEfnEL8TnmfY5huT9CdJhnRN4ze8T5brBunyuP6xXL';
    const to = oftRecipientBytes32('SOLANA', wallet);
    expect(to).toBe('0x' + Buffer.from(base58Decode(wallet)).toString('hex'));
    expect(oftRecipientOf('SOLANA', to)).toBe(wallet);
    expect(() => oftRecipientBytes32('EVM', '0x1234')).toThrow('LAYERZERO_RECIPIENT_INVALID');
    expect(() => oftRecipientBytes32('SOLANA', '0OIl')).toThrow('LAYERZERO_RECIPIENT_INVALID');
    expect(() => oftRecipientOf('EVM', '0x' + '1'.repeat(64))).toThrow('LAYERZERO_RECIPIENT_INVALID');
  });
  it('builds quote calldata that the deployed OFT answered, and decodes those answers', () => {
    const param = { dstEid: 30101, to: oftRecipientBytes32('EVM', SUBJECT), amountLD: 100_000_000n, minAmountLD: 0n, extraOptions: '0x', composeMsg: '0x', oftCmd: '0x' };
    expect(encodeOftQuoteOft(param)).toBe(OFT_QUOTE_OFT_SELECTOR + '0'.repeat(62) + '20' + '0'.repeat(60) + '7595' + param.to.slice(2) +
      100_000_000n.toString(16).padStart(64, '0') + '0'.repeat(64) + 'e0'.padStart(64, '0') + '100'.padStart(64, '0') + '120'.padStart(64, '0') + '0'.repeat(192));
    expect(encodeOftQuoteSend(param).slice(0, 138)).toBe(OFT_QUOTE_SEND_SELECTOR + '40'.padStart(64, '0') + '0'.repeat(64));
    expect(decodeOftQuoteOft(QUOTE_OFT_100)).toEqual({ minAmountLD: 0n, maxAmountLD: (1n << 256n) - 1n, feeDetails: [], amountSentLD: 100_000_000n, amountReceivedLD: 100_000_000n });
    expect(decodeOftQuoteSend(QUOTE_SEND_BASE_ETH)).toEqual({ nativeFee: 1_849_186_136_040_638n, lzTokenFee: 0n });
    expect(decodeOftBytesResult(ENFORCED_BASE_SOLANA)).toBe('0x00030100210100000000000000000000000000030d40000000000000000000000000001f1df0');
    expect(encodeOftEnforcedOptions(30168, 1)).toBe(OFT_ENFORCED_OPTIONS_SELECTOR + '75d8'.padStart(64, '0') + '1'.padStart(64, '0'));
    expect(() => decodeOftQuoteSend('0x12')).toThrow('LAYERZERO_QUOTE_INVALID');
    expect(() => decodeOftQuoteOft('0x' + '0'.repeat(10))).toThrow('LAYERZERO_QUOTE_INVALID');
  });
  it('decodes OFT fee details (int256 and string) when a deployment reports them', () => {
    const w = (v: bigint) => (v < 0n ? (1n << 256n) + v : v).toString(16).padStart(64, '0');
    const text = Buffer.from('fee').toString('hex').padEnd(64, '0');
    const result = '0x' + w(0n) + w(1000n) + w(5n * 32n) + w(99n) + w(98n) + w(1n) + w(32n) + w(-1n) + w(64n) + w(3n) + text;
    expect(decodeOftQuoteOft(result)).toEqual({ minAmountLD: 0n, maxAmountLD: 1000n, feeDetails: [{ feeAmountLD: -1n, description: 'fee' }], amountSentLD: 99n, amountReceivedLD: 98n });
  });
  it('round-trips send calldata and refuses non-canonical or ZRO-paid sends', () => {
    const param = { dstEid: 30168, to: oftRecipientBytes32('SOLANA', 'htEfnEL8TnmfY5huT9CdJhnRN4ze8T5brBunyuP6xXL'), amountLD: 1_234_567n, minAmountLD: 1_234_567n,
      extraOptions: '0x', composeMsg: '0x', oftCmd: '0x' };
    const data = encodeOftSend(param, { nativeFee: 1_239_766_948_867_402n, lzTokenFee: 0n }, SUBJECT);
    expect(data.startsWith(OFT_SEND_SELECTOR)).toBe(true);
    expect(decodeOftSend(data)).toEqual({ param, fee: { nativeFee: 1_239_766_948_867_402n, lzTokenFee: 0n }, refundAddress: SUBJECT });
    const withOptions = encodeOftSend({ ...param, extraOptions: '0x00030100110100000000000000000000000000013880' }, { nativeFee: 1n, lzTokenFee: 0n }, SUBJECT);
    expect(decodeOftSend(withOptions).param.extraOptions).toBe('0x00030100110100000000000000000000000000013880');
    expect(() => decodeOftSend(data + '00')).toThrow('LAYERZERO_ABI_NON_CANONICAL');
    expect(() => encodeOftSend(param, { nativeFee: 1n, lzTokenFee: 1n }, SUBJECT)).toThrow('LAYERZERO_SEND_PARAM_INVALID');
    expect(() => encodeOftSend({ ...param, minAmountLD: param.amountLD + 1n }, { nativeFee: 1n, lzTokenFee: 0n }, SUBJECT)).toThrow('LAYERZERO_SEND_PARAM_INVALID');
  });
  it('converts through shared decimals explicitly: no dust at rate 1, truncation otherwise', () => {
    expect(oftRemoveDust(1_234_567n, 1n)).toEqual({ amountLD: 1_234_567n, dust: 0n, amountSD: 1_234_567n });
    expect(oftRemoveDust(1_234_567_890_123n, 1_000_000_000_000n)).toEqual({ amountLD: 1_000_000_000_000n, dust: 234_567_890_123n, amountSD: 1n });
    expect(() => oftRemoveDust(1n, 0n)).toThrow('LAYERZERO_AMOUNT_INVALID');
  });
  it('parses only executor lzReceive and native-drop options', () => {
    expect(parseLayerZeroOptions('0x00030100110100000000000000000000000000013880')).toEqual([{ type: 'LZ_RECEIVE', gas: 80_000n, value: 0n }]);
    expect(parseLayerZeroOptions('0x00030100210100000000000000000000000000030d40000000000000000000000000001f1df0'))
      .toEqual([{ type: 'LZ_RECEIVE', gas: 200_000n, value: 2_039_280n }]);
    expect(() => parseLayerZeroOptions('0x0001' + '0'.repeat(64))).toThrow('LAYERZERO_OPTIONS_UNSUPPORTED');
    expect(() => parseLayerZeroOptions('0x0003020011010000000000000000000000000000013880')).toThrow('LAYERZERO_OPTIONS_UNSUPPORTED'); // DVN worker
    expect(() => parseLayerZeroOptions('0x000301001303' + '0'.repeat(36))).toThrow('LAYERZERO_OPTIONS_UNSUPPORTED'); // compose
    expect(() => parseLayerZeroOptions('0x0003')).toThrow('LAYERZERO_OPTIONS_UNSUPPORTED');
  });
  it('computes the EndpointV2 GUID and decodes OFT events', () => {
    const guid = layerZeroGuid(7n, 30184, '0x' + BRS.slice(2).padStart(64, '0'), 30101, '0x' + BRS.slice(2).padStart(64, '0'));
    const packed = '0000000000000007' + '000075e8' + BRS.slice(2).padStart(64, '0') + '00007595' + BRS.slice(2).padStart(64, '0');
    expect(guid).toBe('0x' + Buffer.from(keccak_256(Buffer.from(packed, 'hex'))).toString('hex'));
    const pad = (a: string) => '0x' + a.slice(2).padStart(64, '0');
    const sent = { address: BRS, topics: [OFT_SENT_TOPIC, guid, pad(SUBJECT)], data: '0x' + (30101).toString(16).padStart(64, '0') + 5n.toString(16).padStart(64, '0') + 5n.toString(16).padStart(64, '0') };
    expect(decodeOftSentLog(sent, BRS)).toEqual({ guid, dstEid: 30101, from: SUBJECT, amountSentLD: 5n, amountReceivedLD: 5n });
    expect(decodeOftSentLog({ ...sent, address: SUBJECT }, BRS)).toBeNull();
    const received = { address: BRS, topics: [OFT_RECEIVED_TOPIC, guid, pad(SUBJECT)], data: '0x' + (30184).toString(16).padStart(64, '0') + 5n.toString(16).padStart(64, '0') };
    expect(decodeOftReceivedLog(received, BRS)).toEqual({ guid, srcEid: 30184, to: SUBJECT, amountReceivedLD: 5n });
    expect(() => decodeOftReceivedLog({ ...received, data: '0x00' }, BRS)).toThrow('LAYERZERO_EVENT_INVALID');
    const burn = { address: BRS, topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', pad(SUBJECT), pad('0x' + '0'.repeat(40))], data: pad('0x05') };
    expect(decodeErc20TransferLog(burn, BRS)).toEqual({ from: SUBJECT, to: '0x' + '0'.repeat(40), amount: 5n });
  });
  it('decodes a Solana OFT lz_receive of a plain OFT message', () => {
    const wallet = 'htEfnEL8TnmfY5huT9CdJhnRN4ze8T5brBunyuP6xXL', guid = '0x' + 'ab'.repeat(32);
    const bytes = new Uint8Array(132), view = new DataView(bytes.buffer);
    bytes.set(Buffer.from(SOLANA_OFT_LZ_RECEIVE_DISCRIMINATOR.slice(2), 'hex'), 0);
    view.setUint32(8, 30184, true); bytes.set(Buffer.from(BRS.slice(2).padStart(64, '0'), 'hex'), 12); view.setBigUint64(44, 9n, true);
    bytes.set(Buffer.from(guid.slice(2), 'hex'), 52); view.setUint32(84, 40, true); bytes.set(base58Decode(wallet), 88);
    new DataView(bytes.buffer, 120, 8).setBigUint64(0, 1_234_567n, false); view.setUint32(128, 0, true);
    expect(decodeSolanaOftLzReceive(bytes)).toEqual({ srcEid: 30184, sender: '0x' + BRS.slice(2).padStart(64, '0'), nonce: 9n, guid, to: wallet, amountSD: 1_234_567n });
    expect(decodeSolanaOftLzReceive(new Uint8Array(8))).toBeNull();
    const compose = bytes.slice(); new DataView(compose.buffer).setUint32(84, 41, true);
    expect(() => decodeSolanaOftLzReceive(compose)).toThrow('LAYERZERO_EVENT_INVALID');
  });
});
