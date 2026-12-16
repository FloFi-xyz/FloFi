// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Test-only Bitcoin fixtures (BUILD-BITCOIN-WALLET-003): an in-memory secp256k1 key that signs synthetic outpoints, and two in-memory
 * Esplora indexers serving synthetic funding transactions with self-consistent headers and Merkle proofs. Nothing here touches a network;
 * the headers carry no real proof of work, so the reader runs in the loopback harness's MOCKED proof-of-work mode.
 */
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { parseBitcoinHeader, parseBitcoinTransaction } from '@defi-workflow-engine/reference-compiler';
import { encodeSegwitAddress, parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';
import { createBitcoinReader } from '../server/universal-router/bitcoin-chain';
import { bitcoinTransferBytes, bitcoinUint64, bitcoinVarBytes, type BitcoinTransferPlan } from '../server/bitcoin-wallet/transfer-plan';

const CURVE_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest();
const doubleHash = (bytes: Buffer) => hash(hash(bytes));

function derInteger(bytes: Buffer): Buffer {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start++;
  const magnitude = bytes.subarray(start);
  const positive = magnitude[0]! < 0x80 ? magnitude : Buffer.concat([Buffer.of(0), magnitude]);
  return Buffer.concat([Buffer.of(2, positive.length), positive]);
}

/** A fixture P2WPKH key: signs a plan exactly as a wallet would (BIP143, SIGHASH_ALL, low S), as raw, PSBT and finalized PSBT. */
export function fixtureBitcoinSigner() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'secp256k1' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const pubkey = Buffer.concat([Buffer.of(2 + (Buffer.from(y!, 'base64url').at(-1)! & 1)), Buffer.from(x!, 'base64url')]);
  const keyHash = createHash('ripemd160').update(hash(pubkey)).digest();
  const owner = encodeSegwitAddress(0, keyHash);
  const scriptPubKey = parseBitcoinAddress(owner)!.scriptPubKey;

  function signPlan(plan: Pick<BitcoinTransferPlan, 'inputs' | 'outputs'>, hashType = 1) {
    const tx = bitcoinTransferBytes(plan.inputs, plan.outputs);
    const scriptCode = Buffer.from(`1976a914${keyHash.toString('hex')}88ac`, 'hex');
    const signatures = plan.inputs.map((input, i) => {
      const preimage = Buffer.concat([tx.version, doubleHash(Buffer.concat(tx.outpoints)),
        doubleHash(Buffer.concat(plan.inputs.map(() => tx.sequence))), tx.outpoints[i]!, scriptCode,
        bitcoinUint64(BigInt(input.valueSats)), tx.sequence, doubleHash(tx.serializedOutputs), tx.locktime, Buffer.of(hashType, 0, 0, 0)]);
      const compact = sign('sha256', hash(preimage), { key: privateKey, dsaEncoding: 'ieee-p1363' });
      const s = BigInt(`0x${compact.subarray(32).toString('hex')}`);
      const lowS = s > CURVE_ORDER / 2n ? CURVE_ORDER - s : s;
      const encoded = Buffer.concat([derInteger(compact.subarray(0, 32)), derInteger(Buffer.from(lowS.toString(16).padStart(64, '0'), 'hex'))]);
      return Buffer.concat([Buffer.of(0x30, encoded.length), encoded, Buffer.of(hashType)]);
    });
    const witnesses = signatures.map(signature => Buffer.concat([Buffer.of(2), bitcoinVarBytes(signature), bitcoinVarBytes(pubkey)]));
    const raw = Buffer.concat([tx.version, Buffer.of(0, 1), tx.body, ...witnesses, tx.locktime]);
    const global = Buffer.concat([Buffer.from('70736274ff0100', 'hex'), bitcoinVarBytes(tx.unsigned), Buffer.of(0)]);
    const inputs = signatures.map(signature => Buffer.concat([Buffer.of(34, 2), pubkey, bitcoinVarBytes(signature), Buffer.of(0)]));
    const psbt = Buffer.concat([global, ...inputs, Buffer.alloc(plan.outputs.length)]);
    const finalizedInputs = witnesses.map(witness => Buffer.concat([Buffer.of(1, 8), bitcoinVarBytes(witness), Buffer.of(0)]));
    const finalizedPsbt = Buffer.concat([global, ...finalizedInputs, Buffer.alloc(plan.outputs.length)]);
    return { raw: raw.toString('hex'), psbt: psbt.toString('base64'), finalizedPsbt: finalizedPsbt.toString('hex') };
  }
  return { owner, scriptPubKey, signPlan };
}

export const FIXTURE_TIP_HEIGHT = 900_000;
export const FIXTURE_TIP_HASH = 'ab'.repeat(32);
export const FIXTURE_PRIMARY = 'https://primary.example/api';
export const FIXTURE_SECONDARY = 'https://secondary.example/api';

/** A synthetic confirmed transaction paying `values` to `script`, mined at `height`, with its block header and Merkle proof. */
export function fixtureFunding(script: string, values: readonly string[], options: { height?: number; seed?: number } = {}) {
  const height = options.height ?? FIXTURE_TIP_HEIGHT - 10;
  const input = { txid: (options.seed ?? 18).toString(16).padStart(2, '0').repeat(32), vout: 0, scriptPubKey: script, confirmations: 1, valueSats: '1', coinbase: false };
  const outputs = values.map(valueSats => ({ scriptPubKey: script, valueSats }));
  const raw = bitcoinTransferBytes([input], outputs).unsigned.toString('hex');
  const { txid } = parseBitcoinTransaction(raw);
  const header = Buffer.concat([Buffer.alloc(36), Buffer.from(txid, 'hex').reverse(), Buffer.alloc(12)]).toString('hex');
  const blockHash = parseBitcoinHeader(header).hash;
  const rows = outputs.map(({ valueSats }, vout) => ({ txid, vout, value: Number(valueSats), status: { confirmed: true, block_height: height, block_hash: blockHash } }));
  const evidence: Record<string, unknown> = {
    [`/block-height/${height}`]: blockHash,
    [`/block/${blockHash}/header`]: header,
    [`/tx/${txid}/hex`]: raw,
    [`/tx/${txid}/merkle-proof`]: { block_height: height, pos: 0, merkle: [] },
    ...Object.fromEntries(rows.map(row => [`/tx/${txid}/outspend/${row.vout}`, { spent: false }])),
  };
  return { rows, evidence, txid, blockHash, height };
}

/** A block holding `rawHex` at `height` (header and proof consistent), for observation tests. */
export function fixtureBlock(rawHex: string, height: number) {
  const { txid } = parseBitcoinTransaction(rawHex);
  const header = Buffer.concat([Buffer.alloc(36), Buffer.from(txid, 'hex').reverse(), Buffer.alloc(12)]).toString('hex');
  const blockHash = parseBitcoinHeader(header).hash;
  return { txid, blockHash, routes: {
    [`/tx/${txid}/status`]: { confirmed: true, block_height: height, block_hash: blockHash },
    [`/block-height/${height}`]: blockHash, [`/block/${blockHash}/header`]: header, [`/tx/${txid}/hex`]: rawHex,
    [`/tx/${txid}/merkle-proof`]: { block_height: height, pos: 0, merkle: [] } } };
}

/**
 * Another transaction spending `input` (a double spend of a reviewed input), mined at `height`: its bytes, block header and Merkle proof, and the
 * `outspend` answer naming it, for conflict-observation tests.
 */
export function fixtureConflict(input: BitcoinTransferPlan['inputs'][number], height: number) {
  const raw = bitcoinTransferBytes([input], [{ scriptPubKey: input.scriptPubKey, valueSats: String(BigInt(input.valueSats) - 500n) }]).unsigned.toString('hex');
  const block = fixtureBlock(raw, height);
  return { txid: block.txid, blockHash: block.blockHash, routes: { ...block.routes,
    [`/tx/${input.txid}/outspend/${input.vout}`]: { spent: true, txid: block.txid, status: { confirmed: true, block_height: height, block_hash: block.blockHash } } } };
}

/**
 * Two in-memory Esplora indexers. Routes are plain objects (mutable by a test); a missing route is HTTP 404. POST /tx is recorded and answered by
 * `broadcastReply` (default: the txid of the posted bytes).
 */
export function fixtureEsplora(address: string, fundings: readonly ReturnType<typeof fixtureFunding>[], options: { finalConfirmations?: number } = {}) {
  const base: Record<string, unknown> = {
    '/blocks/tip/height': String(FIXTURE_TIP_HEIGHT), [`/block-height/${FIXTURE_TIP_HEIGHT}`]: FIXTURE_TIP_HASH,
    [`/address/${address}/utxo`]: fundings.flatMap(funding => funding.rows), '/fee-estimates': { 1: 12.4, 3: 5.2, 6: 3.1 },
    ...Object.assign({}, ...fundings.map(funding => funding.evidence)),
  };
  const primary: Record<string, unknown> = { ...base }, secondary: Record<string, unknown> = { ...base, '/fee-estimates': { 2: 6.6, 6: 2 } };
  const posted: string[] = [];
  let broadcastReply: (raw: string) => Response = raw => new Response(parseBitcoinTransaction(raw).txid);
  const fetcher = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const text = String(url);
    const [routes, path] = text.startsWith(FIXTURE_PRIMARY) ? [primary, text.slice(FIXTURE_PRIMARY.length)] : [secondary, text.slice(FIXTURE_SECONDARY.length)];
    if (init?.method === 'POST' && path === '/tx') { posted.push(String(init.body)); return broadcastReply(String(init.body)); }
    const value = routes[path];
    if (value === undefined) return new Response(null, { status: 404 });
    return typeof value === 'string' ? new Response(value) : Response.json(value);
  };
  const reader = createBitcoinReader([FIXTURE_PRIMARY, FIXTURE_SECONDARY], { proofOfWork: 'MOCKED', finalConfirmations: options.finalConfirmations ?? 6,
    fetcher: fetcher as typeof fetch });
  /** Applies `routes` to both indexers. */
  const set = (routes: Record<string, unknown>) => { Object.assign(primary, routes); Object.assign(secondary, routes); };
  /** Moves both indexers' tip (and names its block). */
  const tip = (height: number, hash = FIXTURE_TIP_HASH) => set({ '/blocks/tip/height': String(height), [`/block-height/${height}`]: hash });
  return { primary, secondary, posted, fetcher: fetcher as typeof fetch, reader, set, tip,
    replyToBroadcast: (reply: (raw: string) => Response) => { broadcastReply = reply; } };
}
