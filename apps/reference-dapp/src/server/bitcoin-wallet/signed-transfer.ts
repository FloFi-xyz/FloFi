// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, createPublicKey, verify } from 'node:crypto';
import { parseBitcoinTransaction } from '@defi-workflow-engine/reference-compiler';
import { BITCOIN_SIGHASH_ALL, PSBT_MAGIC, bitcoinCompactSize, bitcoinOutpoint, bitcoinTransferBytes, bitcoinTxOutput, bitcoinUint32, bitcoinUint64,
  bitcoinVarBytes, planBitcoinTransfer, type BitcoinTransferPlan } from './transfer-plan.ts';

const MAX_PSBT_BYTES = 400_000;
const SEGWIT_MARKER = Buffer.of(0, 1);
const SECP256K1_SPKI_PREFIX = Buffer.from('3036301006072a8648ce3d020106052b8104000a032200', 'hex');
const HALF_CURVE_ORDER = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;
const hash256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest();
const hash256d = (bytes: Buffer) => hash256(hash256(bytes));
const invalid = (): never => { throw new Error('BITCOIN_SIGNED_TRANSFER_INVALID'); };

function reader(bytes: Buffer) {
  let offset = 0;
  const read = (size: number): Buffer => {
    if (size > bytes.length - offset) return invalid();
    const value = bytes.subarray(offset, offset + size);
    offset += size;
    return value;
  };
  const compact = (): number => {
    const first = read(1)[0]!;
    if (first < 253) return first;
    const size = first === 253 ? read(2).readUInt16LE() : first === 254 ? read(4).readUInt32LE() : invalid();
    if (size < (first === 253 ? 253 : 65_536) || size > MAX_PSBT_BYTES) return invalid();
    return size;
  };
  const value = () => read(compact());
  const map = () => {
    const fields = new Map<string, Buffer>();
    for (let key = value(); key.length; key = value()) {
      const hex = key.toString('hex');
      if (fields.has(hex)) return invalid();
      fields.set(hex, value());
    }
    return fields;
  };
  const done = () => { if (offset !== bytes.length) invalid(); };
  return { read, compact, value, map, done };
}

type Witness = { readonly signature: Buffer; readonly pubkey: Buffer };
const readWitness = (input: ReturnType<typeof reader>): Witness => {
  if (input.compact() !== 2) return invalid();
  return { signature: input.value(), pubkey: input.value() };
};

function decodeArtifact(value: unknown): Buffer {
  if (typeof value !== 'string' || value.length > MAX_PSBT_BYTES * 2 || !value.length) return invalid();
  if (/^(?:[a-fA-F0-9]{2})+$/.test(value)) return Buffer.from(value, 'hex');
  const base64 = Buffer.from(value, 'base64');
  if (base64.length > MAX_PSBT_BYTES || base64.toString('base64') !== value) return invalid();
  return base64;
}

function psbtWitnesses(artifact: ReturnType<typeof reader>, unsigned: Buffer, plan: BitcoinTransferPlan): readonly Witness[] {
  const global = artifact.map(), version = global.get('fb');
  if (!global.get('00')?.equals(unsigned) || version && !version.equals(bitcoinUint32(0))) return invalid();
  const witnesses = plan.inputs.map(utxo => {
    const fields = artifact.map(), scriptSig = fields.get('07'), finalWitness = fields.get('08'), witnessUtxo = fields.get('01'), sighash = fields.get('03');
    if (scriptSig?.length || (witnessUtxo && !witnessUtxo.equals(bitcoinTxOutput(utxo))) || (sighash && !sighash.equals(bitcoinUint32(BITCOIN_SIGHASH_ALL)))) return invalid();
    const signatures = [...fields].filter(([key]) => key.startsWith('02'));
    if (finalWitness) {
      if (signatures.length) return invalid();
      const final = reader(finalWitness), witness = readWitness(final);
      final.done();
      return witness;
    }
    if (signatures.length !== 1) return invalid();
    const [key, signature] = signatures[0]!;
    return { signature, pubkey: Buffer.from(key.slice(2), 'hex') };
  });
  for (let index = 0; index < plan.outputs.length; index++) artifact.map();
  artifact.done();
  return witnesses;
}

function rawWitnesses(artifact: ReturnType<typeof reader>, tx: ReturnType<typeof bitcoinTransferBytes>, plan: BitcoinTransferPlan): readonly Witness[] {
  if (!artifact.read(tx.version.length).equals(tx.version) || !artifact.read(SEGWIT_MARKER.length).equals(SEGWIT_MARKER) ||
    !artifact.read(tx.body.length).equals(tx.body)) return invalid();
  const witnesses = plan.inputs.map(() => readWitness(artifact));
  if (!artifact.read(tx.locktime.length).equals(tx.locktime)) return invalid();
  artifact.done();
  return witnesses;
}

function validDer(signature: Buffer): boolean {
  // BIP66 requires strict DER. Also enforce low S for standard relay policy and one explicit SIGHASH_ALL byte.
  if (signature.length < 9 || signature.length > 73 || signature.at(-1) !== BITCOIN_SIGHASH_ALL ||
    signature[0] !== 0x30 || signature[1] !== signature.length - 3 || signature[2] !== 2) return false;
  const rLength = signature[3]!, sStart = 4 + rLength;
  if (!rLength || sStart + 2 >= signature.length || signature[sStart] !== 2) return false;
  const sLength = signature[sStart + 1]!;
  if (!sLength || sStart + 2 + sLength + 1 !== signature.length) return false;
  const encoded = (start: number, width: number) => signature[start]! < 0x80 &&
    !(width > 1 && signature[start] === 0 && signature[start + 1]! < 0x80);
  if (!encoded(4, rLength) || !encoded(sStart + 2, sLength)) return false;
  return BigInt(`0x${signature.subarray(sStart + 2, -1).toString('hex')}`) <= HALF_CURVE_ORDER;
}

function verifyWitnesses(witnesses: readonly Witness[], tx: ReturnType<typeof bitcoinTransferBytes>, plan: BitcoinTransferPlan): void {
  const prevouts = hash256d(Buffer.concat(tx.outpoints));
  const sequences = hash256d(Buffer.concat(plan.inputs.map(() => tx.sequence)));
  const outputs = hash256d(tx.serializedOutputs), sighash = bitcoinUint32(BITCOIN_SIGHASH_ALL);
  plan.inputs.forEach((input, index) => {
    const { signature, pubkey } = witnesses[index]!;
    if (pubkey.length !== 33 || (pubkey[0] !== 2 && pubkey[0] !== 3) || !validDer(signature)) return invalid();
    const hash = createHash('ripemd160').update(hash256(pubkey)).digest('hex');
    if (input.scriptPubKey !== `0014${hash}`) return invalid();
    const scriptCode = bitcoinVarBytes(Buffer.from(`76a914${hash}88ac`, 'hex'));
    const firstHash = hash256(Buffer.concat([tx.version, prevouts, sequences, bitcoinOutpoint(input), scriptCode,
      bitcoinUint64(BigInt(input.valueSats)), tx.sequence, outputs, tx.locktime, sighash]));
    const key = createPublicKey({ format: 'der', type: 'spki', key: Buffer.concat([SECP256K1_SPKI_PREFIX, pubkey]) });
    // Node's SHA-256 step supplies the second hash of the BIP143 preimage.
    if (!verify('sha256', firstHash, key, signature.subarray(0, -1))) return invalid();
  });
}

export type VerifiedBitcoinTransfer = { readonly rawHex: string; readonly txid: string; readonly feeSats: string; readonly virtualSize: number };

/** Use only the server's previously reviewed and reserved plan. The wallet input is untrusted signature evidence. */
export function verifySignedBitcoinTransfer(plan: BitcoinTransferPlan, signedArtifact: unknown): VerifiedBitcoinTransfer {
  try {
    const reviewed = planBitcoinTransfer({ ...plan, utxos: plan.inputs });
    const sameInputs = reviewed.inputs.length === plan.inputs.length && reviewed.inputs.every((input, index) =>
      input.txid === plan.inputs[index]?.txid && input.vout === plan.inputs[index]?.vout);
    const sameOutputs = reviewed.outputs.length === plan.outputs.length && reviewed.outputs.every((output, index) =>
      output.scriptPubKey === plan.outputs[index]?.scriptPubKey && output.valueSats === plan.outputs[index]?.valueSats);
    if (!sameInputs || !sameOutputs || reviewed.owner !== plan.owner || reviewed.recipient !== plan.recipient ||
      reviewed.commitment !== plan.commitment || reviewed.txid !== plan.txid || reviewed.psbt !== plan.psbt || reviewed.feeSats !== plan.feeSats ||
      reviewed.changeSats !== plan.changeSats || reviewed.virtualSizeUpperBound !== plan.virtualSizeUpperBound) return invalid();
    const tx = bitcoinTransferBytes(reviewed.inputs, reviewed.outputs), bytes = decodeArtifact(signedArtifact), artifact = reader(bytes);
    const witnesses = bytes.subarray(0, PSBT_MAGIC.length).equals(PSBT_MAGIC)
      ? (artifact.read(PSBT_MAGIC.length), psbtWitnesses(artifact, tx.unsigned, reviewed)) : rawWitnesses(artifact, tx, reviewed);
    verifyWitnesses(witnesses, tx, reviewed);
    const witnessBytes = Buffer.concat(witnesses.map(({ signature, pubkey }) => Buffer.concat([bitcoinCompactSize(2), bitcoinVarBytes(signature), bitcoinVarBytes(pubkey)])));
    const raw = Buffer.concat([tx.version, SEGWIT_MARKER, tx.body, witnessBytes, tx.locktime]);
    const virtualSize = Math.ceil((tx.unsigned.length * 4 + SEGWIT_MARKER.length + witnessBytes.length) / 4);
    if (virtualSize > reviewed.virtualSizeUpperBound || BigInt(reviewed.feeSats) < BigInt(virtualSize) * BigInt(reviewed.feeRateSatPerVbyte)) return invalid();
    const rawHex = raw.toString('hex'), { txid } = parseBitcoinTransaction(rawHex);
    if (txid !== reviewed.txid) return invalid();
    return { rawHex, txid, feeSats: reviewed.feeSats, virtualSize };
  } catch { return invalid(); }
}
