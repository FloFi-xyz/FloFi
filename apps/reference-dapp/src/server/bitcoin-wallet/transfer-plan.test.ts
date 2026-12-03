// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { encodeSegwitAddress, parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';
import { describe, expect, it } from 'vitest';
import { verifySignedBitcoinTransfer } from './signed-transfer';
import { bitcoinTransferBytes, bitcoinUint64, bitcoinVarBytes, planBitcoinTransfer, type BitcoinTransferPlan } from './transfer-plan';

const RECIPIENT = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const OWNER_SCRIPT = parseBitcoinAddress(RECIPIENT)!.scriptPubKey;
const CURVE_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest();
const doubleHash = (bytes: Buffer) => hash(hash(bytes));
const outpoint = (id: number, valueSats: string, scriptPubKey = OWNER_SCRIPT) => ({
  txid: id.toString(16).padStart(64, '0'), vout: 0, valueSats, scriptPubKey, confirmations: 10, coinbase: false,
});

function derInteger(bytes: Buffer): Buffer {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start++;
  const magnitude = bytes.subarray(start);
  const positive = magnitude[0]! < 0x80 ? magnitude : Buffer.concat([Buffer.of(0), magnitude]);
  return Buffer.concat([Buffer.of(2, positive.length), positive]);
}

/** Signs synthetic outpoints with an in-memory fixture key and no Bitcoin network connection. */
function fixtureSigner() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'secp256k1' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const pubkey = Buffer.concat([Buffer.of(2 + (Buffer.from(y!, 'base64url').at(-1)! & 1)), Buffer.from(x!, 'base64url')]);
  const keyHash = createHash('ripemd160').update(hash(pubkey)).digest();
  const owner = encodeSegwitAddress(0, keyHash);
  const scriptPubKey = parseBitcoinAddress(owner)!.scriptPubKey;

  function signPlan(plan: BitcoinTransferPlan, hashType = 1) {
    const tx = bitcoinTransferBytes(plan.inputs, plan.outputs);
    const scriptCode = Buffer.from(`1976a914${keyHash.toString('hex')}88ac`, 'hex');
    const signatures = plan.inputs.map((input, i) => {
      const preimage = Buffer.concat([tx.version, doubleHash(Buffer.concat(tx.outpoints)),
        doubleHash(Buffer.concat(plan.inputs.map(() => tx.sequence))), tx.outpoints[i]!, scriptCode,
        bitcoinUint64(BigInt(input.valueSats)), tx.sequence, doubleHash(tx.serializedOutputs), tx.locktime, Buffer.of(1, 0, 0, 0)]);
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

describe('native Bitcoin transfer planning and signed artifact verification', () => {
  it('finds an eligible single input when the larger input would require change above the reviewed fee ceiling', () => {
    const large = outpoint(1, '20000'), exact = outpoint(2, '10110');
    const plan = planBitcoinTransfer({ owner: RECIPIENT, recipient: RECIPIENT, amountSats: '10000', feeRateSatPerVbyte: 1,
      maximumFeeSats: '110', utxos: [large, exact] });
    expect(plan).toMatchObject({ inputs: [exact], amountSats: '10000', feeSats: '110', changeSats: '0' });
  });

  it('finds a smaller pair under a tight fee ceiling when larger inputs cannot be used', () => {
    const signer = fixtureSigner();
    const [large, first, second] = ['1250', '601', '577'].map((value, i) => outpoint(i + 1, value, signer.scriptPubKey));
    const plan = planBitcoinTransfer({ owner: signer.owner, recipient: RECIPIENT, amountSats: '1000', feeRateSatPerVbyte: 1,
      maximumFeeSats: '180', utxos: [large!, first!, second!] });
    expect(plan).toMatchObject({ inputs: [first, second], amountSats: '1000', feeSats: '178', changeSats: '0' });
    expect(verifySignedBitcoinTransfer(plan, signer.signPlan(plan).psbt).txid).toBe(plan.txid);
  });

  it('calculates MAX and verifies both the exact signed PSBT and the equivalent raw transaction', () => {
    const signer = fixtureSigner();
    const funded = [outpoint(1, '12000', signer.scriptPubKey), outpoint(2, '8000', signer.scriptPubKey)];
    const plan = planBitcoinTransfer({ owner: signer.owner, recipient: RECIPIENT, amountSats: 'MAX', feeRateSatPerVbyte: 1,
      maximumFeeSats: '200', utxos: [...funded, outpoint(3, '10', signer.scriptPubKey)] });
    expect(plan).toMatchObject({ inputs: funded, amountSats: '19822', feeSats: '178', changeSats: '0', virtualSizeUpperBound: 178 });
    const { raw, psbt, finalizedPsbt } = signer.signPlan(plan);
    for (const artifact of [raw, psbt, finalizedPsbt]) {
      expect(verifySignedBitcoinTransfer(plan, artifact)).toMatchObject({ rawHex: raw, txid: plan.txid, feeSats: '178' });
    }
  });

  it('finds a smaller three-input match without raising the reviewed fee ceiling', () => {
    const utxos = ['2000', '1900', '1800', '1500'].map((value, i) => outpoint(i + 1, value));
    const plan = planBitcoinTransfer({ owner: RECIPIENT, recipient: RECIPIENT, amountSats: '5153', feeRateSatPerVbyte: 1,
      maximumFeeSats: '247', utxos });
    expect(plan).toMatchObject({ inputs: [utxos[0], utxos[1], utxos[3]], amountSats: '5153', feeSats: '247', changeSats: '0' });
  });

  it('uses mature confirmed inputs and returns nondust change to the authorized owner script', () => {
    const signer = fixtureSigner();
    const funded = outpoint(1, '20000', signer.scriptPubKey);
    const pending = { ...outpoint(2, '100000', signer.scriptPubKey), confirmations: 0 };
    const immature = { ...outpoint(3, '200000', signer.scriptPubKey), coinbase: true, confirmations: 99 };
    const request = { owner: signer.owner, recipient: RECIPIENT, amountSats: '5000', feeRateSatPerVbyte: 2,
      maximumFeeSats: '282', utxos: [immature, pending, funded] };
    const plan = planBitcoinTransfer(request);
    expect(plan).toMatchObject({ inputs: [funded], feeSats: '282', changeSats: '14718', outputs: [
      { scriptPubKey: OWNER_SCRIPT, valueSats: '5000' }, { scriptPubKey: signer.scriptPubKey, valueSats: '14718' },
    ] });
    expect(verifySignedBitcoinTransfer(plan, signer.signPlan(plan).finalizedPsbt).txid).toBe(plan.txid);
    expect(() => planBitcoinTransfer({ ...request, amountSats: '293' })).toThrow('BITCOIN_TRANSFER_OUTPUT_DUST');
  });

  it('finds the highest MAX amount across virtual size rounding boundaries', () => {
    const signer = fixtureSigner();
    const utxos = ['12000', '8000', '690', '690'].map((value, i) => outpoint(i + 1, value, signer.scriptPubKey));
    const plan = planBitcoinTransfer({ owner: signer.owner, recipient: RECIPIENT, amountSats: 'MAX', feeRateSatPerVbyte: 10,
      maximumFeeSats: '3200', utxos });
    expect(plan).toMatchObject({ inputs: utxos, amountSats: '18230', feeSats: '3150', changeSats: '0' });
    expect(verifySignedBitcoinTransfer(plan, signer.signPlan(plan).psbt).txid).toBe(plan.txid);
  });

  it('refuses changes to reviewed outputs, reserved inputs, fee approval, or wallet sighash', () => {
    const signer = fixtureSigner();
    const utxos = [outpoint(1, '20110', signer.scriptPubKey)];
    const plan = planBitcoinTransfer({ owner: signer.owner, recipient: RECIPIENT, amountSats: '20000', feeRateSatPerVbyte: 1,
      maximumFeeSats: '150', utxos });
    const { raw, psbt } = signer.signPlan(plan);
    for (const revised of [
      { ...plan, commitment: '0'.repeat(64) },
      { ...plan, maximumFeeSats: '151' },
      { ...plan, inputs: [...plan.inputs, outpoint(2, '1000', signer.scriptPubKey)] },
      { ...plan, outputs: [{ ...plan.outputs[0]!, valueSats: '19999' }] },
    ]) expect(() => verifySignedBitcoinTransfer(revised, psbt)).toThrow('BITCOIN_SIGNED_TRANSFER_INVALID');

    const changed = planBitcoinTransfer({ ...plan, amountSats: '19999', utxos });
    expect(() => verifySignedBitcoinTransfer(plan, signer.signPlan(changed).raw)).toThrow('BITCOIN_SIGNED_TRANSFER_INVALID');
    expect(() => verifySignedBitcoinTransfer(plan, signer.signPlan(plan, 0x81).psbt)).toThrow('BITCOIN_SIGNED_TRANSFER_INVALID');
    expect(verifySignedBitcoinTransfer(plan, raw).txid).toBe(plan.txid);
  });
});
