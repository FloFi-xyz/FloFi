// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): one scheduled Solana payment as the main wallet signs it, in advance and whole. Pure: no key, no network, no clock.
 *
 * No key is delegated. Every limit is in bytes only the owner can sign, or in a program that runs with them:
 *
 *   0  AdvanceNonceAccount     its own nonce account: the payment can happen once, and never after the owner takes the nonce account back
 *   1  compute unit limit      ┐ the network fee, fixed when it is signed. Both are there so that a wallet has none to add
 *   2  compute unit price      ┘
 *   3  Lighthouse, not before  the network's own clock. Lighthouse has no upgrade authority: nobody can change what it checks
 *   4  Lighthouse, not after
 *   5  CreateIdempotent        a token only: the paid account still belongs to the recipient (it can be signed away), and is opened when it is not there
 *   6  the payment             System `Transfer` or `TransferChecked`: this recipient, this amount
 *
 * THE SEAL. A wallet may rewrite what it is asked to sign: Phantom documents that it adds checks of today's balances, which would make a payment of next month fail, and Solflare was seen reordering the
 * accounts (docs/builds/evidence/automation-solana-003). Both leave a transaction that already has a signature as it is. So a key made for this plan alone signs each payment first, and is thrown away. It is a read-only signer of instruction 3, holds nothing and authorizes nothing; it only makes any change visible.
 */
import { SOLANA_MAINNET_TRANSFER } from '@defi-workflow-engine/action-registry';
import { base58Encode, compileMessageV0, fromBase64, parseTransaction, publicKeyBytes, serializeMessageV0, serializeSignedTransaction, solanaNonce, toBase64, u32Bytes, u64Bytes, verifyEd25519, type SolanaInstruction } from '@defi-workflow-engine/reference-compiler';
import { createHash } from 'node:crypto';
import { accountOf, openAccount, solanaAsset, solanaRecipient, transferSol, transferToken } from '../delegation/automation-wallet-solana.ts';

const P = SOLANA_MAINNET_TRANSFER.programs;
export const LIGHTHOUSE = 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95';
/** What a payment may use and bid for each unit, in micro-lamports. It cannot be raised on the day, so it is above what is usual: 0.000012 SOL at most, besides the two signatures. */
export const PAYMENT_UNITS = 60_000, PAYMENT_UNIT_PRICE = 200_000n, SIGNATURE_FEE = 5_000n;
export const PAYMENT_FEE = 2n * SIGNATURE_FEE + (BigInt(PAYMENT_UNITS) * PAYMENT_UNIT_PRICE + 999_999n) / 1_000_000n;
/** What a nonce account sets aside while it exists; the owner takes all of it back. */
export const NONCE_DEPOSIT = 1_447_680n;
export const MOST_PAYMENTS = 12;
/** The network's 1,232 bytes, as base64 characters. */
export const WIRE_CHARACTERS = 1_644;
/** Nonce accounts opened, or taken back, in one transaction: within its 1,232 bytes. */
export const OPENED_AT_ONCE = 4, TAKEN_BACK_AT_ONCE = 12;
/** The most the network takes for a transaction that opens or takes back nonce accounts. */
export const SETUP_FEE = PAYMENT_FEE;

/** `mint` null: SOL. Amounts are native units. Times are Unix seconds: `from` included, `until` not. */
export type PaymentTerms = { readonly owner: string; readonly recipient: string; readonly mint: string | null; readonly decimals: number; readonly amount: string };
export type PaymentWindow = { readonly from: number; readonly until: number };
export type PaymentNonce = { readonly account: string; readonly value: string };
const fail = (code: string): never => { throw new Error(code); };

/** Terms that a payment can be made of, or a closed refusal. */
export function checkedTerms(terms: PaymentTerms): PaymentTerms {
  if (solanaRecipient(terms.owner) !== terms.owner) fail('SCHEDULED_PAYMENT_OWNER_INVALID');
  if (solanaRecipient(terms.recipient) !== terms.recipient || terms.recipient === terms.owner) fail('SCHEDULED_PAYMENT_RECIPIENT_INVALID');
  if (terms.mint === null ? terms.decimals !== 9 : !solanaAsset(terms.mint, terms.decimals)) fail('SCHEDULED_PAYMENT_ASSET_UNSUPPORTED');
  if (!/^[1-9][0-9]{0,18}$/.test(terms.amount) || BigInt(terms.amount) >= 2n ** 63n) fail('SCHEDULED_PAYMENT_AMOUNT_INVALID');
  return terms;
}
/** `createAccountWithSeed` of the owner's own address, so no other key is needed to open it, and it can always be found again. */
export const nonceSeed = (planId: string, index: number): string => `${planId}-${index}`;
export const nonceAccount = (owner: string, planId: string, index: number): string => base58Encode(createHash('sha256').update(publicKeyBytes(owner)).update(nonceSeed(planId, index)).update(publicKeyBytes(P.system)).digest());

const text = (value: string): number[] => { const bytes = [...new TextEncoder().encode(value)]; return [...u64Bytes(BigInt(bytes.length)), ...bytes]; };
/** Opens the nonce accounts `indexes`, each under the owner's authority alone. */
export const openNonces = (owner: string, planId: string, indexes: readonly number[]): SolanaInstruction[] => indexes.flatMap(index => { const account = nonceAccount(owner, planId, index), seed = nonceSeed(planId, index);
  if (seed.length > 32) fail('SCHEDULED_PAYMENT_PLAN_INVALID');
  return [{ programId: P.system, accounts: [{ pubkey: owner, isSigner: true, isWritable: true }, { pubkey: account, isSigner: false, isWritable: true }],
    data: Uint8Array.from([...u32Bytes(3), ...publicKeyBytes(owner), ...text(seed), ...u64Bytes(NONCE_DEPOSIT), ...u64Bytes(BigInt(solanaNonce.NONCE_ACCOUNT_SIZE)), ...publicKeyBytes(P.system)]) }, solanaNonce.initializeNonceAccountInstruction(account, owner)]; });
/** Takes everything in them back to the owner. A nonce account that is gone makes its signed payment impossible: this is also the revocation. */
export const takeBackNonces = (owner: string, accounts: readonly { readonly account: string; readonly lamports: bigint }[]): SolanaInstruction[] => accounts.map(item => solanaNonce.withdrawNonceAccountInstruction(item.account, owner, owner, item.lamports));

/** `AssertSysvarClock { UnixTimestamp { value, operator } }`: instruction 15, no log, field 4; operator 4 is "at least" and 3 "less than". */
const clock = (seconds: number, operator: 4 | 3, signer?: string): SolanaInstruction => ({ programId: LIGHTHOUSE, accounts: signer ? [{ pubkey: signer, isSigner: true, isWritable: false }] : [], data: Uint8Array.from([15, 0, 4, ...u64Bytes(BigInt(seconds)), operator]) });
const budget = (code: 2 | 3, bytes: Iterable<number>): SolanaInstruction => ({ programId: P.computeBudget, accounts: [], data: Uint8Array.from([code, ...bytes]) });

/** The one message of one payment: the same terms, window, nonce and seal always give the same bytes, which is how what comes back from a wallet is checked. */
export function paymentMessage(terms: PaymentTerms, window: PaymentWindow, nonce: PaymentNonce, seal: string): Uint8Array {
  const { owner, recipient, mint, decimals } = checkedTerms(terms), amount = BigInt(terms.amount);
  if (!Number.isSafeInteger(window.from) || !Number.isSafeInteger(window.until) || window.from <= 0 || window.until <= window.from) fail('SCHEDULED_PAYMENT_WINDOW_INVALID');
  if ([owner, recipient, nonce.account].includes(seal)) fail('SCHEDULED_PAYMENT_SEAL_INVALID');
  const pay = mint === null ? [transferSol(owner, recipient, amount)]
    : [openAccount(owner, { address: accountOf(recipient, mint), owner: recipient, mint }), transferToken(accountOf(owner, mint), mint, accountOf(recipient, mint), owner, amount, decimals)];
  return serializeMessageV0(compileMessageV0(owner, [solanaNonce.advanceNonceAccountInstruction(nonce.account, owner), budget(2, u32Bytes(PAYMENT_UNITS)), budget(3, u64Bytes(PAYMENT_UNIT_PRICE)),
    clock(window.from, 4, seal), clock(window.until, 3), ...pay], nonce.value, {}));
}
/** A transaction the owner signs now (opening the nonce accounts, or taking them back), sealed the same way and good for minutes. */
export function setupMessage(owner: string, instructions: readonly SolanaInstruction[], blockhash: string, seal: string, until: number): Uint8Array {
  return serializeMessageV0(compileMessageV0(owner, [budget(2, u32Bytes(PAYMENT_UNITS)), budget(3, u64Bytes(PAYMENT_UNIT_PRICE)), clock(until, 3, seal), ...instructions], blockhash, {}));
}
/** What the wallet is given: the message with the seal's signature, and the place of the owner's left empty. The owner pays the fee, so theirs is the first. */
export const sealedForWallet = (message: Uint8Array, seal: Uint8Array): string => toBase64(serializeSignedTransaction([null, seal], message));
/** The signed transaction, or a refusal: exactly this message, sealed by `seal` and signed by `owner`. A wallet that changed one byte is refused, whatever it meant by it. */
export function ownerSigned(raw: unknown, message: Uint8Array, owner: string, seal: string): { readonly raw: string; readonly signature: string } {
  let parsed: ReturnType<typeof parseTransaction>;
  try { parsed = parseTransaction(fromBase64(raw, WIRE_CHARACTERS)); } catch { return fail('SCHEDULED_PAYMENT_SIGNATURE_INVALID'); }
  if (parsed.message.length !== message.length || parsed.message.some((byte, i) => byte !== message[i])) return fail('SCHEDULED_PAYMENT_CHANGED_BY_WALLET');
  const [mine, sealed, ...others] = parsed.signatures;
  if (others.length || !mine || !sealed || !verifyEd25519(mine, message, owner) || !verifyEd25519(sealed, message, seal)) return fail('SCHEDULED_PAYMENT_SIGNATURE_INVALID');
  return { raw: toBase64(serializeSignedTransaction([mine, sealed], message)), signature: base58Encode(mine) };
}
