// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MULTICHAIN-COVERAGE-001 (P01/P02): the Solana-side proof that a Mayan FAST_MCTP CCTP V2 message was redeemed to the run's recipient.
 *
 * Mayan relayers use both v0 and v1 transactions (`getTransaction` refuses them without `maxSupportedTransactionVersion: 1`).
 * FloFi reads the finalized transaction in the RPC's parsed form — instructions, inner instructions, account balances — and never needs its wire
 * layout. A redemption is proven only when ALL hold:
 *  - finalized, without error, invoking the pinned Mayan FAST_MCTP program at top level;
 *  - Circle's MessageTransmitterV2 (pinned) ran exactly one `receive_message` inside the redemption or order registration whose arguments are exactly this run's attested message and
 *    attestation (so Circle's used-nonce account for this message was consumed here, once);
 *  - the recipient's own balance of the expected asset (an SPL mint across every token account it owns, or native SOL lamports) rose by at least
 *    the reviewed minimum in this transaction.
 * The pinned programs themselves are checked by `assertMayanSolanaPins`. Read-only; nothing here can sign or send.
 */
import type { SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { anchor, CIRCLE_SOLANA_TRANSMITTER, MAYAN_FAST_MCTP_PROGRAM, MAYAN_SOURCE_USDC } from './mayan-cctp.ts';

const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function requireProof(ok: unknown, code = 'MAYAN_SOLANA_REDEMPTION_INVALID'): asserts ok {
  if (!ok) throw new Error(code);
}
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** Base58 instruction data of any length (the parsed RPC form of an instruction the RPC does not decode itself); null when not base58. */
export function base58Bytes(text: string): Buffer | null {
  if (typeof text !== 'string' || text.length > 4096) return null;
  let n = 0n;
  for (const char of text) { const digit = ALPHABET.indexOf(char); if (digit < 0) return null; n = n * 58n + BigInt(digit); }
  const hex = n === 0n ? '' : n.toString(16), body = Buffer.from(hex.length % 2 ? '0' + hex : hex, 'hex');
  let zeros = 0;
  while (text[zeros] === '1') zeros++;
  return Buffer.concat([Buffer.alloc(zeros), body]);
}

/** Circle's `receive_message` instruction data for exactly this message and attestation (Anchor discriminator, then two borsh byte vectors). */
export function circleReceiveMessageData(message: string, attestation: string): Buffer {
  requireProof(/^0x(?:[0-9a-f]{2})+$/.test(message) && /^0x(?:[0-9a-f]{2})+$/.test(attestation));
  const m = Buffer.from(message.slice(2), 'hex'), a = Buffer.from(attestation.slice(2), 'hex');
  return Buffer.concat([anchor('receive_message'), u32(m.length), m, u32(a.length), a]);
}

export type MayanSolanaExpectation = { readonly message: string; readonly attestation: string; readonly recipient: string;
  /** The delivered asset: an SPL mint, or null for native SOL. */ readonly mint: string | null; readonly minimum: bigint;
  readonly order?: { readonly registration: string; readonly refundAmount: bigint } };
export type MayanSolanaRedemption = { readonly kind: 'DELIVERED' | 'REFUNDED'; readonly amount: bigint; readonly slot: number; readonly blockTime: number | null;
  readonly mint: string | null };

async function finalized(rpc: SolanaRpc, signature: string) {
  requireProof(SIGNATURE.test(signature));
  const raw = await rpc('getTransaction', [signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 }]);
  if (raw === null) return null;
  requireProof(isObject(raw) && isObject(raw.meta) && isObject(raw.transaction) && Number.isSafeInteger(raw.slot));
  const meta = raw.meta, tx = raw.transaction as Record<string, unknown>, message = isObject(tx.message) ? tx.message : {};
  requireProof(meta.err === null && Array.isArray(tx.signatures) && tx.signatures[0] === signature, 'MAYAN_SOLANA_REDEMPTION_INVALID');
  const keys = Array.isArray(message.accountKeys) ? message.accountKeys.map(k => isObject(k) ? k.pubkey : k) : [];
  const instructions = Array.isArray(message.instructions) ? message.instructions.filter(isObject) : [];
  const program = (ix: Record<string, unknown>) => typeof ix.programId === 'string' ? ix.programId : typeof ix.programIdIndex === 'number' ? keys[ix.programIdIndex] : null;
  const groups = Array.isArray(meta.innerInstructions) ? meta.innerInstructions.filter(isObject) : [];
  const mayan = instructions.flatMap((ix, index) => program(ix) === MAYAN_FAST_MCTP_PROGRAM ? [{ index, ix }] : []);
  requireProof(mayan.length === 1);
  const { index, ix } = mayan[0]!;
  requireProof(Array.isArray(ix.accounts) && typeof ix.data === 'string');
  const discriminator = base58Bytes(ix.data)?.subarray(0, 8);
  const receives = groups.flatMap(g => !Array.isArray(g.instructions) ? [] : g.instructions.filter(isObject).map(inner => ({ group: g.index, inner })))
    .filter(({ inner }) => program(inner) === CIRCLE_SOLANA_TRANSMITTER && typeof inner.data === 'string')
    .filter(({ inner }) => base58Bytes(inner.data as string)?.subarray(0, 8).equals(anchor('receive_message')) === true);
  return { meta, keys, accounts: ix.accounts, discriminator, receives, index, slot: raw.slot as number, blockTime: typeof raw.blockTime === 'number' ? raw.blockTime : null };
}

/** A direct redemption pays in one transaction. An auction consumes the attestation in RegisterOrder, then closes the same order and vault in SettleOrder or RefundOrder. */
export async function verifyMayanSolanaRedemption(rpc: SolanaRpc, signature: string, expect: MayanSolanaExpectation): Promise<MayanSolanaRedemption | null> {
  requireProof(expect.minimum > 0n);
  const payment = await finalized(rpc, signature);
  if (!payment) return null;
  const registration = expect.order ? await finalized(rpc, expect.order.registration) : payment;
  if (!registration) return null;
  const { receives, index } = registration;
  requireProof(receives.length === 1 && receives[0]!.group === index &&
    base58Bytes(receives[0]!.inner.data as string)!.equals(circleReceiveMessageData(expect.message, expect.attestation)), 'MAYAN_ATTESTATION_MISMATCH');
  const { keys, meta, slot, blockTime, accounts, discriminator } = payment;
  const refund = discriminator?.equals(anchor('refund_order')) === true;
  if (expect.order) {
    requireProof(registration.discriminator?.equals(anchor('register_order')) && registration.slot <= slot &&
      accounts.slice(0, 2).length === 2 && [0, 1].every(i => typeof accounts[i] === 'string' && accounts[i] === registration.accounts[i]) &&
      (refund || discriminator?.equals(anchor('settle_order'))) && accounts[refund ? 2 : 6] === expect.recipient);
  } else {
    requireProof(discriminator?.equals(anchor('redeem')) && accounts[0] === expect.recipient, 'MAYAN_MINT_MISMATCH');
  }
  // The recipient's own credit of the asset, in this transaction.
  const credit = (mint: string | null): bigint => {
    if (mint === null) {
      const index = keys.indexOf(expect.recipient), pre = meta.preBalances, post = meta.postBalances;
      if (index < 0 || !Array.isArray(pre) || !Array.isArray(post)) return 0n;
      requireProof(Number.isSafeInteger(pre[index]) && Number.isSafeInteger(post[index]));
      return BigInt(post[index] as number) - BigInt(pre[index] as number);
    }
    const sum = (list: unknown) => (Array.isArray(list) ? list.filter(isObject) : []).filter(b => b.owner === expect.recipient && b.mint === mint)
      .reduce((total, b) => total + BigInt(isObject(b.uiTokenAmount) && typeof b.uiTokenAmount.amount === 'string' ? b.uiTokenAmount.amount : '0'), 0n);
    return sum(meta.postTokenBalances) - sum(meta.preTokenBalances);
  };
  if (refund && expect.order) {
    const amount = credit(MAYAN_SOURCE_USDC);
    requireProof(amount > 0n && amount === expect.order.refundAmount, 'MAYAN_REFUND_MISMATCH');
    return { kind: 'REFUNDED', amount, slot, blockTime, mint: MAYAN_SOURCE_USDC };
  }
  const amount = credit(expect.mint);
  requireProof(amount >= expect.minimum, 'MAYAN_MINT_MISMATCH');
  return { kind: 'DELIVERED', amount, slot, blockTime, mint: expect.mint };
}
