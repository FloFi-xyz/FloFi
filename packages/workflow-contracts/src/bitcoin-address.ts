// SPDX-License-Identifier: Apache-2.0
/**
 * BTC-NATIVE-001: Bitcoin Mainnet addresses, dependency-free (schema validation, the browser and the server share it).
 *
 * Accepted (each verified as a recipient of a real Relay Bitcoin quote on 2026-11-30): Legacy P2PKH (`1…`), Nested SegWit / P2SH (`3…`),
 * Native SegWit v0 P2WPKH and P2WSH (`bc1q…`, Bech32) and Taproot P2TR (`bc1p…`, Bech32m, the output key must be a valid secp256k1 x-only
 * point: Relay refuses an off-curve key and the coins could never be spent). Everything else is refused: testnet/signet/regtest
 * (`tb1…`, `bcrt1…`, `m…`, `n…`, `2…`), mixed-case Bech32, future witness versions, wrong checksums, EVM and Solana addresses.
 *
 * The canonical form is lower-case Bech32 (an all-upper-case Bech32 address, which is valid, is lower-cased) or the exact Base58Check text.
 * `scriptPubKey` is the output script a delivery must pay; `relayBytes` is Relay's `bitcoin-vm` byte encoding (settlement-sdk
 * `encodeAddress`: witness version ‖ program, or 0xff ‖ version ‖ hash160 for Base58Check), reproduced against a live order id.
 */
export type BitcoinAddressType = 'P2PKH' | 'P2SH' | 'P2WPKH' | 'P2WSH' | 'P2TR';
export type BitcoinAddress = { readonly address: string; readonly type: BitcoinAddressType; readonly scriptPubKey: string; readonly relayBytes: string };
export const BITCOIN_ADDRESS_TYPES: readonly BitcoinAddressType[] = Object.freeze(['P2PKH', 'P2SH', 'P2WPKH', 'P2WSH', 'P2TR']);

/** Bitcoin Core's default dust relay policy (3 sat/vB). Serialized output plus estimated spending input.
 * https://github.com/bitcoin/bitcoin/blob/master/src/policy/policy.cpp
 */
export const BITCOIN_CORE_DUST_SATOSHIS: Readonly<Record<BitcoinAddressType, number>> = Object.freeze({
  P2PKH: (34 + 148) * 3,
  P2SH: (32 + 148) * 3,
  P2WPKH: (31 + 67) * 3,
  P2WSH: (43 + 67) * 3,
  P2TR: (43 + 67) * 3,
});

// --- SHA-256 (FIPS 180-4), for Base58Check only ------------------------------------------------------------------------
const K = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
export function sha256Bytes(message: Uint8Array): Uint8Array {
  const length = message.length, padded = new Uint8Array(((length + 9 + 63) >> 6) << 6);
  padded.set(message); padded[length] = 0x80;
  const view = new DataView(padded.buffer), bits = BigInt(length) * 8n;
  view.setUint32(padded.length - 8, Number(bits >> 32n)); view.setUint32(padded.length - 4, Number(bits & 0xffffffffn));
  const h = Uint32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]), w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3), s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h as unknown as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0; h[1] = (h[1]! + b) >>> 0; h[2] = (h[2]! + c) >>> 0; h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0; h[5] = (h[5]! + f) >>> 0; h[6] = (h[6]! + g) >>> 0; h[7] = (h[7]! + hh) >>> 0;
  }
  const out = new Uint8Array(32), outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, h[i]!);
  return out;
}
/** Bitcoin's double SHA-256. */
export const sha256d = (bytes: Uint8Array): Uint8Array => sha256Bytes(sha256Bytes(bytes));
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

// --- Base58Check -------------------------------------------------------------------------------------------------------
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58CheckPayload(text: string): Uint8Array | null {
  if (!/^[1-9A-HJ-NP-Za-km-z]{25,35}$/.test(text)) return null;
  let n = 0n;
  for (const char of text) n = n * 58n + BigInt(B58.indexOf(char));
  const body: number[] = [];
  while (n > 0n) { body.unshift(Number(n % 256n)); n /= 256n; }
  let zeros = 0;
  for (const char of text) { if (char !== '1') break; zeros++; }
  const bytes = Uint8Array.from([...new Array<number>(zeros).fill(0), ...body]);
  if (bytes.length !== 25) return null;
  const payload = bytes.slice(0, 21), check = sha256d(payload);
  for (let i = 0; i < 4; i++) if (check[i] !== bytes[21 + i]) return null;
  return payload;
}

// --- Bech32 / Bech32m (BIP-173, BIP-350) -------------------------------------------------------------------------------
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
function polymod(values: readonly number[]): number {
  let chk = 1;
  for (const value of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GENERATOR[i]!;
  }
  return chk >>> 0;
}
const hrpExpand = (hrp: string) => [...[...hrp].map(c => c.charCodeAt(0) >> 5), 0, ...[...hrp].map(c => c.charCodeAt(0) & 31)];
function convertBits(data: readonly number[], from: number, to: number, pad: boolean): number[] | null {
  let acc = 0, bits = 0; const out: number[] = [], max = (1 << to) - 1;
  for (const value of data) {
    if (value < 0 || value >> from) return null;
    acc = (acc << from) | value; bits += from;
    while (bits >= to) { bits -= to; out.push((acc >> bits) & max); }
  }
  if (pad) { if (bits) out.push((acc << (to - bits)) & max); }
  else if (bits >= from || ((acc << (to - bits)) & max)) return null;
  return out;
}
/** A mainnet segwit address: witness version and program, or null. Bech32 for v0, Bech32m for v1+ (BIP-350). */
function decodeSegwit(text: string): { version: number; program: Uint8Array } | null {
  if (text.length < 14 || text.length > 90 || (text !== text.toLowerCase() && text !== text.toUpperCase())) return null;
  const lower = text.toLowerCase(), separator = lower.lastIndexOf('1');
  if (lower.slice(0, separator) !== 'bc' || separator + 7 > lower.length) return null;
  const data: number[] = [];
  for (const char of lower.slice(separator + 1)) { const v = CHARSET.indexOf(char); if (v < 0) return null; data.push(v); }
  const check = polymod([...hrpExpand('bc'), ...data]);
  const version = data[0]!;
  if (version > 16 || check !== (version === 0 ? 1 : 0x2bc830a3)) return null;
  const program = convertBits(data.slice(1, -6), 5, 8, false);
  if (!program || program.length < 2 || program.length > 40) return null;
  if (version === 0 && program.length !== 20 && program.length !== 32) return null;
  return { version, program: Uint8Array.from(program) };
}
export function encodeSegwitAddress(version: number, program: Uint8Array): string {
  const data = [version, ...convertBits([...program], 8, 5, true)!];
  const mod = polymod([...hrpExpand('bc'), ...data, 0, 0, 0, 0, 0, 0]) ^ (version === 0 ? 1 : 0x2bc830a3);
  return 'bc1' + [...data, ...[0, 1, 2, 3, 4, 5].map(i => (mod >>> (5 * (5 - i))) & 31)].map(v => CHARSET[v]).join('');
}

// --- secp256k1 x-only key validity (BIP-340 lift_x) --------------------------------------------------------------------
const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const modPow = (base: bigint, exponent: bigint, modulus: bigint) => {
  let result = 1n, b = base % modulus, e = exponent;
  while (e > 0n) { if (e & 1n) result = result * b % modulus; b = b * b % modulus; e >>= 1n; }
  return result;
};
/** Whether 32 bytes are the x coordinate of a secp256k1 point (x < p and x³ + 7 is a square mod p). */
export function isSecp256k1XOnlyKey(program: Uint8Array): boolean {
  if (program.length !== 32) return false;
  const x = BigInt('0x' + hex(program));
  if (x >= P) return false;
  const rhs = (modPow(x, 3n, P) + 7n) % P;
  return rhs === 0n || modPow(rhs, (P - 1n) / 2n, P) === 1n;
}

/**
 * The Bitcoin Mainnet address in canonical form with its type, output script and Relay byte encoding, or null. An all-zero hash160 or witness
 * program is refused like the EVM zero address and the Solana System Program: coins sent there can never be spent.
 */
export function parseBitcoinAddress(value: unknown): BitcoinAddress | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text !== value || text.length === 0) return null;
  if (/^bc1/i.test(text)) {
    const segwit = decodeSegwit(text);
    if (!segwit) return null;
    const { version, program } = segwit, address = text.toLowerCase(), body = hex(program);
    if (program.every(byte => byte === 0)) return null;
    const relayBytes = '0x' + version.toString(16).padStart(2, '0') + body;
    if (version === 0) return { address, type: program.length === 20 ? 'P2WPKH' : 'P2WSH', scriptPubKey: '00' + program.length.toString(16).padStart(2, '0') + body, relayBytes };
    if (version === 1 && program.length === 32 && isSecp256k1XOnlyKey(program)) return { address, type: 'P2TR', scriptPubKey: '5120' + body, relayBytes };
    return null;
  }
  const payload = base58CheckPayload(text);
  if (!payload) return null;
  const version = payload[0], hash = hex(payload.slice(1));
  if (payload.slice(1).every(byte => byte === 0)) return null;
  if (version === 0x00) return { address: text, type: 'P2PKH', scriptPubKey: '76a914' + hash + '88ac', relayBytes: '0xff00' + hash };
  if (version === 0x05) return { address: text, type: 'P2SH', scriptPubKey: 'a914' + hash + '87', relayBytes: '0xff05' + hash };
  return null;
}
export const isBitcoinMainnetAddress = (value: unknown): value is string => parseBitcoinAddress(value) !== null;
/** Why a text is not a usable Bitcoin Mainnet address (stable codes the surfaces localize). */
export function bitcoinAddressRefusal(value: unknown): 'BITCOIN_ADDRESS_REQUIRED' | 'BITCOIN_ADDRESS_TESTNET' | 'BITCOIN_ADDRESS_NOT_BITCOIN' | 'BITCOIN_ADDRESS_INVALID' | null {
  if (typeof value !== 'string' || value.trim() === '') return 'BITCOIN_ADDRESS_REQUIRED';
  if (parseBitcoinAddress(value)) return null;
  const text = value.trim();
  if (/^(tb1|bcrt1|sb1)/i.test(text) || /^[mn2][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(text)) return 'BITCOIN_ADDRESS_TESTNET';
  if (/^0x[0-9a-fA-F]{40}$/.test(text) || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text) && (text.length > 35 || !/^[13]/.test(text))) return 'BITCOIN_ADDRESS_NOT_BITCOIN';
  return 'BITCOIN_ADDRESS_INVALID';
}
