// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { BITCOIN_TXID, parseBitcoinTransaction } from '@defi-workflow-engine/reference-compiler';
import { BITCOIN_CORE_DUST_SATOSHIS, BITCOIN_MAXIMUM_SATOSHIS, parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';

/** Bitcoin Core's transaction relay policy, measured in weight units. */
const MAX_STANDARD_WEIGHT = 400_000;
const MAX_SELECTION_STATES = 25_000;
/** Witness item count, signature with hash type, and compressed public key, with their lengths. */
const INPUT_WITNESS_WEIGHT = 1 + 1 + 73 + 1 + 33;
const EMPTY = Buffer.of(0);
export const PSBT_MAGIC = Buffer.from('70736274ff', 'hex');
export const BITCOIN_SIGHASH_ALL = 1;

export type BitcoinTransferUtxo = {
  readonly txid: string;
  readonly vout: number;
  readonly valueSats: string;
  readonly scriptPubKey: string;
  readonly confirmations: number;
  readonly coinbase: boolean;
};

export type BitcoinTransferPlanInput = {
  readonly owner: string;
  readonly recipient: string;
  readonly amountSats: string;
  readonly feeRateSatPerVbyte: number;
  readonly maximumFeeSats: string;
  /** Confirmed outpoints verified independently, eligible for spending and clear of an active reservation. */
  readonly utxos: readonly BitcoinTransferUtxo[];
  /**
   * BUILD-BITCOIN-CROSSCHAIN-004: data for one OP_RETURN output (hex, 1–75 bytes, value 0) placed right after the payment — a provider order's
   * binding (Relay: the ASCII text `0x<orderId>`). Its weight is part of the fee; it carries no value.
   */
  readonly memo?: string;
};

type TransferOutput = { readonly valueSats: string; readonly scriptPubKey: string };
export type BitcoinTransferPlan = {
  readonly owner: string;
  readonly recipient: string;
  readonly inputs: readonly BitcoinTransferUtxo[];
  readonly outputs: readonly TransferOutput[];
  readonly amountSats: string;
  readonly changeSats: string;
  readonly feeSats: string;
  readonly feeRateSatPerVbyte: number;
  readonly maximumFeeSats: string;
  readonly virtualSizeUpperBound: number;
  readonly psbt: string;
  /** P2WPKH witnesses never change the transaction identifier. */
  readonly txid: string;
  readonly commitment: string;
  /** BUILD-BITCOIN-CROSSCHAIN-004: the OP_RETURN data the plan carries (present only when it carries one; a transfer plan never does). */
  readonly memo?: string;
};

const fail = (code: string): never => { throw new Error(code); };
function amount(value: unknown, code: string): bigint {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,15}$/.test(value)) return fail(code);
  const sats = BigInt(value);
  return sats <= BITCOIN_MAXIMUM_SATOSHIS ? sats : fail(code);
}

export function bitcoinUint32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}

export function bitcoinUint64(value: bigint): Buffer {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(value);
  return bytes;
}

export function bitcoinCompactSize(value: number): Buffer {
  if (value < 0xfd) return Buffer.of(value);
  if (value <= 0xffff) return Buffer.of(0xfd, value & 0xff, value >>> 8);
  return Buffer.concat([Buffer.of(0xfe), bitcoinUint32(value)]);
}

export const bitcoinVarBytes = (value: Buffer): Buffer => Buffer.concat([bitcoinCompactSize(value.length), value]);
export const bitcoinOutpoint = (utxo: BitcoinTransferUtxo): Buffer => Buffer.concat([Buffer.from(utxo.txid, 'hex').reverse(), bitcoinUint32(utxo.vout)]);
export const bitcoinTxOutput = (output: TransferOutput): Buffer => Buffer.concat([
  bitcoinUint64(BigInt(output.valueSats)), bitcoinVarBytes(Buffer.from(output.scriptPubKey, 'hex')),
]);

/** Version 2, sequence 0xfffffffe (no replacement signal or relative lock), locktime 0. */
export function bitcoinTransferBytes(inputs: readonly BitcoinTransferUtxo[], outputs: readonly TransferOutput[]) {
  const version = bitcoinUint32(2), sequence = bitcoinUint32(0xfffffffe), locktime = bitcoinUint32(0);
  const outpoints = inputs.map(bitcoinOutpoint);
  const serializedOutputs = Buffer.concat(outputs.map(bitcoinTxOutput));
  const body = Buffer.concat([bitcoinCompactSize(inputs.length), ...outpoints.map(outpoint => Buffer.concat([outpoint, EMPTY, sequence])),
    bitcoinCompactSize(outputs.length), serializedOutputs]);
  return { version, sequence, locktime, outpoints, serializedOutputs, body, unsigned: Buffer.concat([version, body, locktime]) };
}

function psbtField(type: number, value: Buffer): Buffer {
  return Buffer.concat([Buffer.of(1, type), bitcoinVarBytes(value)]);
}

function buildPsbt(unsigned: Buffer, inputs: readonly BitcoinTransferUtxo[], outputs: readonly TransferOutput[]): string {
  const maps = inputs.map(utxo => Buffer.concat([
    psbtField(1, bitcoinTxOutput(utxo)), psbtField(3, bitcoinUint32(BITCOIN_SIGHASH_ALL)), EMPTY,
  ]));
  return Buffer.concat([PSBT_MAGIC, psbtField(0, unsigned), EMPTY, ...maps, ...outputs.map(() => EMPTY)]).toString('base64');
}

const outpointId = (utxo: BitcoinTransferUtxo): string => `${utxo.txid}:${utxo.vout}`;

function spendable(utxos: readonly BitcoinTransferUtxo[], script: string): readonly BitcoinTransferUtxo[] {
  const seen = new Set<string>();
  let total = 0n;
  for (const utxo of utxos) {
    if (!utxo || typeof utxo.txid !== 'string' || !BITCOIN_TXID.test(utxo.txid) || !Number.isInteger(utxo.vout) || utxo.vout < 0 || utxo.vout >= 0xffffffff
      || utxo.scriptPubKey !== script || !Number.isSafeInteger(utxo.confirmations) || utxo.confirmations < 0 || typeof utxo.coinbase !== 'boolean') {
      return fail('BITCOIN_TRANSFER_UTXO_INVALID');
    }
    const key = outpointId(utxo);
    if (seen.has(key)) return fail('BITCOIN_TRANSFER_UTXO_DUPLICATE');
    seen.add(key);
    total += amount(utxo.valueSats, 'BITCOIN_TRANSFER_UTXO_INVALID');
    if (total > BITCOIN_MAXIMUM_SATOSHIS) return fail('BITCOIN_TRANSFER_UTXO_INVALID');
  }
  return utxos.filter(utxo => utxo.confirmations >= (utxo.coinbase ? 100 : 1)).sort((left, right) => {
    const a = BigInt(left.valueSats), b = BigInt(right.valueSats);
    if (a !== b) return a > b ? -1 : 1;
    return left.txid < right.txid ? -1 : left.txid > right.txid ? 1 : left.vout - right.vout;
  });
}

function transactionWeight(count: number, recipientScript: string, changeScript?: string, memoScript?: string): number {
  const outputBytes = (script: string) => 8 + bitcoinCompactSize(script.length / 2).length + script.length / 2;
  const stripped = 4 + bitcoinCompactSize(count).length + count * 41 + 1 + outputBytes(recipientScript) + (memoScript ? outputBytes(memoScript) : 0)
    + (changeScript ? outputBytes(changeScript) : 0) + 4;
  return stripped * 4 + 2 + count * INPUT_WITNESS_WEIGHT;
}

/** Builds an unsigned payment and, when needed, one change output to the independently proven owner address. */
export function planBitcoinTransfer(input: BitcoinTransferPlanInput): BitcoinTransferPlan {
  const owner = parseBitcoinAddress(input.owner), recipient = parseBitcoinAddress(input.recipient);
  if (owner?.type !== 'P2WPKH' || !recipient) return fail('BITCOIN_TRANSFER_ADDRESS_UNSUPPORTED');
  if (input.memo !== undefined && (typeof input.memo !== 'string' || !/^(?:[0-9a-f]{2}){1,75}$/.test(input.memo))) return fail('BITCOIN_TRANSFER_MEMO_INVALID');
  const memoScript = input.memo === undefined ? undefined : '6a' + (input.memo.length / 2).toString(16).padStart(2, '0') + input.memo;
  const weightOf = (count: number, changeScript?: string) => transactionWeight(count, recipient.scriptPubKey, changeScript, memoScript);
  if (!Number.isSafeInteger(input.feeRateSatPerVbyte) || input.feeRateSatPerVbyte < 1) return fail('BITCOIN_TRANSFER_FEE_RATE_INVALID');
  const rate = BigInt(input.feeRateSatPerVbyte), maximumFee = amount(input.maximumFeeSats, 'BITCOIN_TRANSFER_FEE_LIMIT_INVALID');
  const max = input.amountSats === 'MAX';
  const requested = max ? 0n : amount(input.amountSats, 'BITCOIN_TRANSFER_AMOUNT_INVALID');
  const recipientDust = BigInt(BITCOIN_CORE_DUST_SATOSHIS[recipient.type]);
  if (!max && requested < recipientDust) return fail('BITCOIN_TRANSFER_OUTPUT_DUST');

  const changeDust = BigInt(BITCOIN_CORE_DUST_SATOSHIS.P2WPKH);
  const fixedPayment = (total: bigint, count: number, baseFee: bigint, baseSize: number) => {
    if (baseFee > maximumFee || total < requested + baseFee) return null;
    const changeWeight = weightOf(count, owner.scriptPubKey);
    const changeSize = Math.ceil(changeWeight / 4), changeFee = BigInt(changeSize) * rate;
    const possibleChange = total - requested - changeFee;
    if (changeWeight <= MAX_STANDARD_WEIGHT && changeFee <= maximumFee && possibleChange >= changeDust) {
      return { fee: changeFee, change: possibleChange, virtualSize: changeSize };
    }
    // The remainder may be folded into the fee only within the reviewed ceiling and where the additional output would be dust.
    if (possibleChange >= changeDust || total - requested > maximumFee) return null;
    return { fee: total - requested, change: 0n, virtualSize: baseSize };
  };

  const eligible = spendable(input.utxos, owner.scriptPubKey);
  type FundedPayment = NonNullable<ReturnType<typeof fixedPayment>>;
  let choice: (FundedPayment & { count: number; explicitInputs?: readonly BitcoinTransferUtxo[]; sent: bigint }) | null = null;
  let total = 0n;
  for (let index = 0; index < eligible.length; index++) {
    const count = index + 1, weight = weightOf(count);
    const virtualSize = Math.ceil(weight / 4), fee = BigInt(virtualSize) * rate;
    if (weight > MAX_STANDARD_WEIGHT || fee > maximumFee) break;
    total += BigInt(eligible[index]!.valueSats);
    if (max) {
      // All inputs have the same script weight. For each input count the largest prefix funds the largest output.
      // Check every eligible count because rounding can make two inputs favorable together when the first is neutral.
      const sent = total - fee;
      if (sent > (choice?.sent ?? 0n)) choice = { count, sent, fee, change: 0n, virtualSize };
      continue;
    }
    const payment = fixedPayment(total, count, fee, virtualSize);
    if (!payment) continue;
    choice = { count, sent: requested, ...payment };
    break;
  }

  if (!max && !choice) {
    // A smaller single input can fit the ceiling when a larger one needs a change output.
    const size = Math.ceil(weightOf(1) / 4), baseFee = BigInt(size) * rate;
    for (let index = eligible.length - 1; index > 0; index--) {
      const payment = fixedPayment(BigInt(eligible[index]!.valueSats), 1, baseFee, size);
      if (!payment) continue;
      choice = { count: 1, explicitInputs: [eligible[index]!], sent: requested, ...payment };
      break;
    }
  }

  if (!max && !choice && eligible.length > 2) {
    // A smaller pair can meet a tight fee ceiling even when the largest pair needs change.
    const size = Math.ceil(weightOf(2) / 4), baseFee = BigInt(size) * rate;
    for (let first = 0, second = eligible.length - 1; baseFee <= maximumFee && first < second;) {
      const inputs = [eligible[first]!, eligible[second]!];
      const value = BigInt(inputs[0]!.valueSats) + BigInt(inputs[1]!.valueSats);
      const payment = fixedPayment(value, 2, baseFee, size);
      if (payment) { choice = { count: 2, explicitInputs: inputs, sent: requested, ...payment }; break; }
      // Below the funding floor, try a larger second input. Otherwise this pair exceeds the fee ceiling.
      if (value < requested + baseFee) second--;
      else first++;
    }
  }

  if (!max && !choice && eligible.length > 3) {
    // At a fixed input count the largest prefix would have funded any viable change output.
    // Search smaller subsets only for a valid remainder that can be paid as the reviewed fee.
    const sums = [0n];
    for (const utxo of eligible) sums.push(sums.at(-1)! + BigInt(utxo.valueSats));
    let remainingStates = MAX_SELECTION_STATES;
    for (let count = 3; count < eligible.length; count++) {
      const weight = weightOf(count);
      const size = Math.ceil(weight / 4), baseFee = BigInt(size) * rate;
      if (weight > MAX_STANDARD_WEIGHT || baseFee > maximumFee) break;
      const low = requested + baseFee;
      const changeFee = BigInt(Math.ceil(weightOf(count, owner.scriptPubKey) / 4)) * rate;
      const largestRemainder = changeFee + changeDust - 1n;
      const high = requested + (largestRemainder < maximumFee ? largestRemainder : maximumFee);
      const selected: BitcoinTransferUtxo[] = [];
      function search(index: number, left: number, sum: bigint): bigint | null {
        if (--remainingStates < 0) return fail('BITCOIN_TRANSFER_SELECTION_LIMIT');
        if (left === 0) return sum >= low && sum <= high ? sum : null;
        const end = eligible.length;
        if (index + left > end || sum + sums[index + left]! - sums[index]! < low || sum + sums[end]! - sums[end - left]! > high) return null;
        for (let next = index; next <= end - left; next++) {
          selected.push(eligible[next]!);
          const found = search(next + 1, left - 1, sum + sums[next + 1]! - sums[next]!);
          if (found !== null) return found;
          selected.pop();
        }
        return null;
      }
      const funded = search(0, count, 0n);
      if (funded === null) continue;
      choice = { count, explicitInputs: selected, sent: requested, fee: funded - requested, change: 0n, virtualSize: size };
      break;
    }
  }

  if (!choice) return fail('BITCOIN_TRANSFER_FUNDS_OR_FEE_LIMIT');
  const { count, explicitInputs, sent, fee, change, virtualSize } = choice;
  const selected = explicitInputs ?? eligible.slice(0, count);
  if (sent < recipientDust) return fail('BITCOIN_TRANSFER_OUTPUT_DUST');
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P08): recipient, change, then the order marker — the output order of Relay's own deposit PSBT. Relay's
  // documentation does not state whether its indexer depends on it, so a bridge deposit keeps the provider's order (an ordinary transfer has no marker).
  const outputs = [{ scriptPubKey: recipient.scriptPubKey, valueSats: sent.toString() },
    ...change > 0n ? [{ scriptPubKey: owner.scriptPubKey, valueSats: change.toString() }] : [], ...memoScript ? [{ scriptPubKey: memoScript, valueSats: '0' }] : []];
  const unsigned = bitcoinTransferBytes(selected, outputs).unsigned;
  const psbt = buildPsbt(unsigned, selected, outputs), { txid } = parseBitcoinTransaction(unsigned.toString('hex'));
  const commitment = createHash('sha256').update('flofi/bitcoin-transfer/v1\n').update(JSON.stringify([psbt, input.feeRateSatPerVbyte, maximumFee.toString()])).digest('hex');
  return { owner: owner.address, recipient: recipient.address, inputs: selected, outputs, amountSats: sent.toString(), changeSats: change.toString(),
    feeSats: fee.toString(), feeRateSatPerVbyte: input.feeRateSatPerVbyte, maximumFeeSats: maximumFee.toString(), virtualSizeUpperBound: virtualSize, psbt, txid, commitment,
    ...input.memo !== undefined ? { memo: input.memo } : {} };
}
