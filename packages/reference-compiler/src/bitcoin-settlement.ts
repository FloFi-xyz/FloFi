// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BTC-NATIVE-001: proof that a Bitcoin Mainnet transaction delivered native BTC for a Relay order, dependency-free.
 *
 * FloFi never trusts an indexer's decoded view. From the raw transaction bytes it recomputes the txid (double SHA-256 of the
 * non-witness serialization), reads every output, sums what pays the reviewed recipient's output script, and requires the order
 * binding Relay writes into its fills: exactly one OP_RETURN output whose data is the ASCII text `0x<orderId>` — the same 32-byte id
 * the owner's source deposit carried (observed in public Relay Bitcoin fills on 2026-11-30, e.g. e0c817e1…f73a7e). Inclusion is proven
 * from the block header (its double-SHA-256 is the block hash, its proof of work meets its own target, and that target is a realistic
 * mainnet target) and the transaction's Merkle branch to the header's Merkle root. Confirmation depth and best-chain membership come
 * from the reader (two independent indexers in production; see the app's bitcoin-chain.ts).
 */
import { sha256d } from '@defi-workflow-engine/workflow-contracts';

const fail = (code: string): never => { throw new Error(code); };
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const fromHex = (text: string, code: string): Uint8Array => {
  if (typeof text !== 'string' || text.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(text)) fail(code);
  return Uint8Array.from((text.match(/../g) ?? []).map(b => parseInt(b, 16)));
};
const reversedHex = (bytes: Uint8Array) => hex(Uint8Array.from(bytes).reverse());
export const BITCOIN_TXID = /^[0-9a-f]{64}$/;
/** Confirmations after which a Bitcoin delivery is final for FloFi (the conventional six-block depth). */
export const BITCOIN_FINAL_CONFIRMATIONS = 6;

export type BitcoinOutput = { readonly index: number; readonly value: bigint; readonly script: string };
export type BitcoinTransaction = { readonly txid: string; readonly outputs: readonly BitcoinOutput[] };
/** Parses a serialized transaction (legacy or segwit) and recomputes its txid; trailing or missing bytes are refused. */
export function parseBitcoinTransaction(rawHex: string): BitcoinTransaction {
  const bytes = fromHex(rawHex, 'BITCOIN_TX_INVALID');
  if (bytes.length < 60 || bytes.length > 400_000) fail('BITCOIN_TX_INVALID');
  let at = 0;
  const take = (n: number) => { if (at + n > bytes.length) fail('BITCOIN_TX_INVALID'); const out = bytes.subarray(at, at + n); at += n; return out; };
  const varint = (): number => {
    const first = take(1)[0]!;
    if (first < 0xfd) return first;
    const width = first === 0xfd ? 2 : first === 0xfe ? 4 : 8, raw = take(width);
    let value = 0n; for (let i = width - 1; i >= 0; i--) value = (value << 8n) | BigInt(raw[i]!);
    if (value > 1_000_000n) fail('BITCOIN_TX_INVALID');
    return Number(value);
  };
  const version = take(4);
  let segwit = false;
  if (bytes[at] === 0x00 && bytes[at + 1] === 0x01) { segwit = true; at += 2; }
  const bodyStart = at;
  const inputs = varint();
  if (inputs < 1) fail('BITCOIN_TX_INVALID');
  for (let i = 0; i < inputs; i++) { take(36); take(varint()); take(4); }
  const count = varint();
  if (count < 1 || count > 10_000) fail('BITCOIN_TX_INVALID');
  const outputs: BitcoinOutput[] = [];
  for (let i = 0; i < count; i++) {
    const raw = take(8); let value = 0n;
    for (let j = 7; j >= 0; j--) value = (value << 8n) | BigInt(raw[j]!);
    outputs.push({ index: i, value, script: hex(take(varint())) });
  }
  const bodyEnd = at;
  if (segwit) for (let i = 0; i < inputs; i++) { const items = varint(); for (let j = 0; j < items; j++) take(varint()); }
  const locktime = take(4);
  if (at !== bytes.length) fail('BITCOIN_TX_INVALID');
  const legacy = Uint8Array.from([...version, ...bytes.subarray(bodyStart, bodyEnd), ...locktime]);
  return { txid: reversedHex(sha256d(legacy)), outputs };
}

/** The data of an OP_RETURN output script (single direct push or OP_PUSHDATA1), or null when the script is not one. */
export function opReturnData(script: string): Uint8Array | null {
  const bytes = fromHex(script, 'BITCOIN_TX_INVALID');
  if (bytes[0] !== 0x6a || bytes.length < 2) return null;
  const op = bytes[1]!;
  if (op >= 0x01 && op <= 0x4b) return bytes.length === 2 + op ? bytes.subarray(2) : null;
  if (op === 0x4c && bytes.length >= 3) return bytes.length === 3 + bytes[2]! ? bytes.subarray(3) : null;
  return null;
}
export type BitcoinFillCheck = { readonly ok: true; readonly amount: bigint; readonly orderBound: true }
  | { readonly ok: false; readonly reason: 'TXID_MISMATCH' | 'NO_CREDIT' | 'UNBOUND' | 'BELOW_MINIMUM' };
/**
 * The delivery a transaction makes for a Relay order: the sum of its outputs paying `recipientScript`, bound to the order by exactly one
 * OP_RETURN carrying `0x<orderId>`. A transaction with a different or ambiguous binding is not a fill of this order.
 */
export function relayBitcoinFill(tx: BitcoinTransaction, expected: { readonly txid: string; readonly orderId: string; readonly recipientScript: string;
  readonly minimum: bigint }): BitcoinFillCheck {
  if (tx.txid !== expected.txid.toLowerCase()) return { ok: false, reason: 'TXID_MISMATCH' };
  if (!/^0x[0-9a-f]{64}$/.test(expected.orderId)) fail('BITCOIN_ORDER_INVALID');
  // The order marker first: a transaction without exactly this order's marker is not this order's fill at all (never a "wrong recipient").
  const markers = tx.outputs.map(o => opReturnData(o.script)).filter((d): d is Uint8Array => d !== null);
  const text = (d: Uint8Array) => { try { return new TextDecoder('ascii', { fatal: true }).decode(d).toLowerCase(); } catch { return ''; } };
  if (markers.length !== 1 || text(markers[0]!) !== expected.orderId) return { ok: false, reason: 'UNBOUND' };
  const amount = tx.outputs.filter(o => o.script === expected.recipientScript.toLowerCase()).reduce((sum, o) => sum + o.value, 0n);
  if (amount === 0n) return { ok: false, reason: 'NO_CREDIT' };
  if (amount < expected.minimum) return { ok: false, reason: 'BELOW_MINIMUM' };
  return { ok: true, amount, orderBound: true };
}

// --- BUILD-BITCOIN-CROSSCHAIN-004: native BTC deposits for a Relay order -----------------------------------------------------
/** The unsigned transaction of a PSBT (BIP-174, hex): the value of the global map's only key type 0x00. Anything malformed is refused. */
export function psbtUnsignedTransactionHex(psbtHex: string): string {
  const bytes = fromHex(psbtHex, 'BITCOIN_PSBT_INVALID');
  if (bytes.length < 16 || bytes.length > 400_000 || hex(bytes.subarray(0, 5)) !== '70736274ff') fail('BITCOIN_PSBT_INVALID');
  let at = 5;
  const varint = (): number => {
    const first = bytes[at++];
    if (first === undefined) return fail('BITCOIN_PSBT_INVALID');
    if (first < 0xfd) return first;
    const width = first === 0xfd ? 2 : first === 0xfe ? 4 : 8;
    let value = 0;
    for (let i = width - 1; i >= 0; i--) value = value * 256 + (bytes[at + i] ?? fail('BITCOIN_PSBT_INVALID'));
    at += width;
    return value <= 400_000 ? value : fail('BITCOIN_PSBT_INVALID');
  };
  let unsigned: string | null = null;
  for (;;) {
    const keyLength = varint();
    if (keyLength === 0) break;
    const key = bytes.subarray(at, at + keyLength); at += keyLength;
    const valueLength = varint(), value = bytes.subarray(at, at + valueLength); at += valueLength;
    if (at > bytes.length) fail('BITCOIN_PSBT_INVALID');
    if (key.length === 1 && key[0] === 0x00) { if (unsigned !== null) fail('BITCOIN_PSBT_INVALID'); unsigned = hex(value); }
  }
  return unsigned ?? fail('BITCOIN_PSBT_INVALID');
}
export type RelayBitcoinDepositExpectation = { readonly depositoryScript: string; readonly amount: bigint; readonly orderId: string; readonly ownerScript: string };
/**
 * Whether a transaction is exactly a deposit for a Relay order: one output paying exactly `amount` to the depository script, exactly one OP_RETURN
 * whose single push is the ASCII text `0x<orderId>` (value 0), and every other output paying the owner's own script (change). Anything else — a
 * second depository payment, another recipient, a value on the marker, a different or second marker — is not this order's deposit.
 */
export function relayBitcoinDepositRefusal(tx: BitcoinTransaction, x: RelayBitcoinDepositExpectation): string | null {
  if (!/^0x[0-9a-f]{64}$/.test(x.orderId)) fail('BITCOIN_ORDER_INVALID');
  const depository = x.depositoryScript.toLowerCase(), owner = x.ownerScript.toLowerCase();
  if (depository === owner) return 'BITCOIN_DEPOSIT_OUTPUT_UNEXPECTED';
  const text = (d: Uint8Array) => { try { return new TextDecoder('ascii', { fatal: true }).decode(d); } catch { return ''; } };
  let payments = 0, markers = 0;
  for (const output of tx.outputs) {
    const data = opReturnData(output.script);
    if (output.script.startsWith('6a')) {
      if (data === null || output.value !== 0n || text(data) !== x.orderId) return 'BITCOIN_DEPOSIT_MARKER_INVALID';
      markers++;
    } else if (output.script === depository) {
      if (output.value !== x.amount) return 'BITCOIN_DEPOSIT_AMOUNT_MISMATCH';
      payments++;
    } else if (output.script !== owner) return 'BITCOIN_DEPOSIT_OUTPUT_UNEXPECTED';
  }
  if (markers !== 1) return 'BITCOIN_DEPOSIT_MARKER_INVALID';
  return payments === 1 ? null : 'BITCOIN_DEPOSIT_AMOUNT_MISMATCH';
}

// --- block inclusion -----------------------------------------------------------------------------------------------------
export type BitcoinHeader = { readonly hash: string; readonly previous: string; readonly merkleRoot: string; readonly time: number; readonly bits: number };
export function parseBitcoinHeader(rawHex: string): BitcoinHeader {
  const bytes = fromHex(rawHex, 'BITCOIN_HEADER_INVALID');
  if (bytes.length !== 80) fail('BITCOIN_HEADER_INVALID');
  const u32 = (offset: number) => (bytes[offset]! | bytes[offset + 1]! << 8 | bytes[offset + 2]! << 16 | bytes[offset + 3]! << 24) >>> 0;
  return { hash: reversedHex(sha256d(bytes)), previous: reversedHex(bytes.subarray(4, 36)), merkleRoot: reversedHex(bytes.subarray(36, 68)), time: u32(68), bits: u32(72) };
}
/** The target a compact `bits` value encodes. */
export function bitcoinTarget(bits: number): bigint {
  const exponent = bits >>> 24, mantissa = BigInt(bits & 0x007fffff);
  if (bits & 0x00800000) return 0n;
  return exponent <= 3 ? mantissa >> BigInt(8 * (3 - exponent)) : mantissa << BigInt(8 * (exponent - 3));
}
/**
 * A realistic Bitcoin Mainnet target ceiling: difficulty ≥ 10¹² (mainnet has been far above this since 2019). A header whose own target is
 * easier is refused even when its hash meets it, so a fabricated cheap block cannot stand in for a real one.
 */
export const BITCOIN_MAXIMUM_PLAUSIBLE_TARGET = 0x00000000ffff0000000000000000000000000000000000000000000000000000n / 1_000_000_000_000n;
export function bitcoinHeaderProofOfWork(header: BitcoinHeader): boolean {
  const target = bitcoinTarget(header.bits);
  return target > 0n && target <= BITCOIN_MAXIMUM_PLAUSIBLE_TARGET && BigInt('0x' + header.hash) <= target;
}
/** Whether `txid` at position `pos` hashes up the Merkle branch (Esplora `merkle-proof`, display order) to `merkleRoot`. */
export function verifyBitcoinMerkleBranch(txid: string, branch: readonly string[], pos: number, merkleRoot: string): boolean {
  if (!BITCOIN_TXID.test(txid) || !Array.isArray(branch) || branch.length > 32 || !Number.isSafeInteger(pos) || pos < 0 || pos >= 2 ** branch.length ||
      branch.some(h => typeof h !== 'string' || !BITCOIN_TXID.test(h))) return false;
  const internal = (display: string) => fromHex(display, 'BITCOIN_MERKLE_INVALID').reverse();
  let node = internal(txid), index = pos;
  for (const sibling of branch) {
    const s = internal(sibling);
    node = sha256d(Uint8Array.from(index & 1 ? [...s, ...node] : [...node, ...s]));
    index >>>= 1;
  }
  return index === 0 && reversedHex(node) === merkleRoot;
}
