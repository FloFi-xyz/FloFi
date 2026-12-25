// SPDX-License-Identifier: AGPL-3.0-only
import { parseBitcoinTransaction } from '@defi-workflow-engine/reference-compiler';
import { bitcoinOwnerScript, type BitcoinOwnerScript } from './owner-script.ts';
import { validBitcoinInputSignature, type BitcoinInputSignature } from './sighash.ts';
import { BITCOIN_SIGHASH_ALL, PSBT_MAGIC, bitcoinCompactSize, bitcoinFeeAt, bitcoinScriptSig, bitcoinTransferBytes, bitcoinTxOutput, bitcoinUint32, bitcoinUint64,
  bitcoinVarBytes, planBitcoinTransfer, type BitcoinTransferPlan } from './transfer-plan.ts';

const MAX_PSBT_BYTES = 400_000;
const SEGWIT_MARKER = Buffer.of(0, 1);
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

/** An ECDSA witness is the signature and its key; a Taproot key-path witness is the signature alone (an annex or a script path is refused). */
const readWitness = (input: ReturnType<typeof reader>, owner: BitcoinOwnerScript): BitcoinInputSignature => {
  const taproot = owner.internalKey !== null;
  if (input.compact() !== (taproot ? 1 : 2)) return invalid();
  return { signature: input.value(), pubkey: taproot ? null : input.value() };
};

function decodeArtifact(value: unknown): Buffer {
  if (typeof value !== 'string' || value.length > MAX_PSBT_BYTES * 2 || !value.length) return invalid();
  if (/^(?:[a-fA-F0-9]{2})+$/.test(value)) return Buffer.from(value, 'hex');
  const base64 = Buffer.from(value, 'base64');
  if (base64.length > MAX_PSBT_BYTES || base64.toString('base64') !== value) return invalid();
  return base64;
}

function psbtWitnesses(artifact: ReturnType<typeof reader>, unsigned: Buffer, plan: BitcoinTransferPlan, owner: BitcoinOwnerScript): readonly BitcoinInputSignature[] {
  const global = artifact.map(), version = global.get('fb'), scriptSig = bitcoinScriptSig(owner), taproot = owner.internalKey !== null;
  if (!global.get('00')?.equals(unsigned) || version && !version.equals(bitcoinUint32(0))) return invalid();
  const witnesses = plan.inputs.map(utxo => {
    const fields = artifact.map(), finalScriptSig = fields.get('07'), finalWitness = fields.get('08'), witnessUtxo = fields.get('01'), sighash = fields.get('03'), redeem = fields.get('04');
    if ((finalScriptSig?.length && !finalScriptSig.equals(scriptSig)) || (witnessUtxo && !witnessUtxo.equals(bitcoinTxOutput(utxo))) ||
      (redeem && redeem.toString('hex') !== owner.redeemScript) ||
      (sighash && !sighash.equals(bitcoinUint32(BITCOIN_SIGHASH_ALL)) && !(taproot && sighash.equals(bitcoinUint32(0))))) return invalid();
    const signatures = [...fields].filter(([key]) => taproot ? key === '13' : key.startsWith('02'));
    if (finalWitness) {
      if (signatures.length) return invalid();
      const final = reader(finalWitness), witness = readWitness(final, owner);
      final.done();
      return witness;
    }
    if (signatures.length !== 1) return invalid();
    const [key, signature] = signatures[0]!;
    return { signature, pubkey: taproot ? null : Buffer.from(key.slice(2), 'hex') };
  });
  for (let index = 0; index < plan.outputs.length; index++) artifact.map();
  artifact.done();
  return witnesses;
}

function rawWitnesses(artifact: ReturnType<typeof reader>, tx: ReturnType<typeof bitcoinTransferBytes>, plan: BitcoinTransferPlan, owner: BitcoinOwnerScript): readonly BitcoinInputSignature[] {
  if (!artifact.read(tx.version.length).equals(tx.version) || !artifact.read(SEGWIT_MARKER.length).equals(SEGWIT_MARKER) ||
    !artifact.read(tx.body.length).equals(tx.body)) return invalid();
  const witnesses = plan.inputs.map(() => readWitness(artifact, owner));
  if (!artifact.read(tx.locktime.length).equals(tx.locktime)) return invalid();
  artifact.done();
  return witnesses;
}

export type VerifiedBitcoinTransfer = { readonly rawHex: string; readonly txid: string; readonly feeSats: string; readonly virtualSize: number };

/** Use only the server's previously reviewed and reserved plan. The wallet input is untrusted signature evidence. */
export function verifySignedBitcoinTransfer(plan: BitcoinTransferPlan, signedArtifact: unknown): VerifiedBitcoinTransfer {
  try {
    const reviewed = planBitcoinTransfer({ ...plan, utxos: plan.inputs }), owner = bitcoinOwnerScript(reviewed.owner, reviewed.publicKey) ?? invalid();
    const sameInputs = reviewed.inputs.length === plan.inputs.length && reviewed.inputs.every((input, index) =>
      input.txid === plan.inputs[index]?.txid && input.vout === plan.inputs[index]?.vout);
    const sameOutputs = reviewed.outputs.length === plan.outputs.length && reviewed.outputs.every((output, index) =>
      output.scriptPubKey === plan.outputs[index]?.scriptPubKey && output.valueSats === plan.outputs[index]?.valueSats);
    if (!sameInputs || !sameOutputs || reviewed.owner !== plan.owner || reviewed.recipient !== plan.recipient ||
      reviewed.commitment !== plan.commitment || reviewed.txid !== plan.txid || reviewed.psbt !== plan.psbt || reviewed.feeSats !== plan.feeSats ||
      reviewed.changeSats !== plan.changeSats || reviewed.virtualSizeUpperBound !== plan.virtualSizeUpperBound) return invalid();
    const tx = bitcoinTransferBytes(reviewed.inputs, reviewed.outputs, { replaceable: reviewed.replaceable, scriptSig: bitcoinScriptSig(owner) });
    const bytes = decodeArtifact(signedArtifact), artifact = reader(bytes);
    const witnesses = bytes.subarray(0, PSBT_MAGIC.length).equals(PSBT_MAGIC)
      ? (artifact.read(PSBT_MAGIC.length), psbtWitnesses(artifact, tx.unsigned, reviewed, owner)) : rawWitnesses(artifact, tx, reviewed, owner);
    const prevouts = reviewed.inputs.map(input => ({ amount: bitcoinUint64(BigInt(input.valueSats)), script: bitcoinVarBytes(Buffer.from(input.scriptPubKey, 'hex')) }));
    if (!witnesses.every((witness, index) => validBitcoinInputSignature(owner, { ...tx, prevouts }, index, witness))) return invalid();
    const witnessBytes = Buffer.concat(witnesses.map(({ signature, pubkey }) => Buffer.concat([bitcoinCompactSize(pubkey ? 2 : 1), bitcoinVarBytes(signature), ...pubkey ? [bitcoinVarBytes(pubkey)] : []])));
    const raw = Buffer.concat([tx.version, SEGWIT_MARKER, tx.body, witnessBytes, tx.locktime]);
    const virtualSize = Math.ceil((tx.identity.length * 4 + SEGWIT_MARKER.length + witnessBytes.length) / 4);
    if (virtualSize > reviewed.virtualSizeUpperBound || BigInt(reviewed.feeSats) < bitcoinFeeAt(virtualSize, reviewed.feeRateSatPerVbyte)) return invalid();
    const rawHex = raw.toString('hex'), { txid } = parseBitcoinTransaction(rawHex);
    if (txid !== reviewed.txid) return invalid();
    return { rawHex, txid, feeSats: reviewed.feeSats, virtualSize };
  } catch { return invalid(); }
}
