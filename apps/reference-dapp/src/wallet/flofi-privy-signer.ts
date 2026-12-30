// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRIVY-UX-001: what FloFi's own wallet providers (flofi-evm-provider.ts, flofi-solana-wallet.ts) ask when the person's Privy
 * wallet must sign. It replaces the FloFi Wallet pop-up (Turnkey) and keeps every gate of the reviewed flow:
 * 1. a transaction reaches Privy only after FloFi's server matched it to its reviewed attempt and claimed that attempt's single signature
 *    (`floFiSigningGate`: Review → Strategy Manifest → this exact attempt, this account's own Privy wallet, mainnet only); a message only
 *    when it is FloFi's own sign-in message for this host and wallet (`floFiMessageGate`);
 * 2. Privy then shows its own confirmation screen and signs only if the person confirms there (`showWalletUIs` is always on);
 * 3. FloFi alone broadcasts, after re-checking the signed bytes (`floFiEvmBroadcast`; Solana: the flow's own submit).
 * Errors keep the providers' contract (flofi-signing.ts): a cancel in Privy is FLOFI_WALLET_REJECTED (4001: nothing signed); a refusal
 * before Privy was asked is that refusal's code (4100); anything after Privy was asked is unknown and is reconciled, never retried blindly.
 */
import { eip712, erc4337, verifyEd25519 } from '@defi-workflow-engine/reference-compiler';
import { floFiMessageGate, floFiScheduledPaymentGate, floFiSigningGate } from '../app/flofi-wallet-action';
import { currentFloFiPrivy, floFiPrivyWalletIssue, privyErrorCode, type PrivyReview } from '../accounts/privy-context';
import type { SigningSummary } from './flofi-signing';
import { verifySignedEip1559 } from './evm-signed-transaction';
import { ownerSignerSlot, signedSameTransaction } from './flofi-solana-wallet';
import type { FloFiWalletRequest } from './flofi-wallet-channel';
import type { WalletResult } from '../wallet-app/protocol';

const fromBase64 = (text: string) => Uint8Array.from(atob(text), char => char.charCodeAt(0));
/** A request's wire transaction, or null when it is not base64. */
const wireBytes = (text: string): Uint8Array | null => { try { return fromBase64(text); } catch { return null; } };
const toBase64 = (bytes: Uint8Array) => { let text = ''; for (const byte of bytes) text += String.fromCharCode(byte); return btoa(text); };
const toHex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
/** What Privy's confirmation screen states: FloFi's server summary of the reviewed attempt (built from its own Review, never from the page). */
/** A deadline in the person's own clock with its UTC offset (e.g. "09:34:56 UTC-03:00"; "12:34:56 UTC" at offset 0), never a bare UTC time. */
export function localDeadline(iso: string, offsetMinutes = new Date(iso).getTimezoneOffset()): string {
  const east = -offsetMinutes, local = new Date(Date.parse(iso) + east * 60_000).toISOString().slice(11, 19);
  const pad = (n: number) => String(n).padStart(2, '0'), abs = Math.abs(east);
  return east === 0 ? `${local} UTC` : `${local} UTC${east > 0 ? '+' : '-'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}
const PRIVY_DESCRIPTION_MAX = 600;
export function privyReview(summary: SigningSummary, offsetMinutes?: number): PrivyReview {
  // BUILD-FLOFI-EXECUTION-PERFORMANCE-001: the Review's own deadline, so the person knows how long the confirmation stays valid (a confirmation
  // after it is refused at broadcast and reconciled, never sent), in their own clock with its offset.
  const expires = summary.expiresAt && Number.isFinite(Date.parse(summary.expiresAt)) ? `Confirm before ${localDeadline(summary.expiresAt, offsetMinutes)}` : null;
  const head = [`${summary.network}${summary.realFunds ? ' (real funds)' : ''}`, ...expires ? [expires] : []], run = `FloFi run ${summary.runId}`;
  const lines = summary.lines.map(line => `${line.label}: ${line.value}`);
  // P05 (flofi-security review): a fact that does not fit is never cut in half or dropped in silence: the confirmation says how many more FloFi shows.
  const text = (shown: number) => [...head, ...lines.slice(0, shown), ...shown < lines.length ? [`and ${lines.length - shown} more in FloFi`] : [], run].join(' · ');
  let shown = lines.length;
  while (shown > 0 && text(shown).length > PRIVY_DESCRIPTION_MAX) shown--;
  return { title: 'FloFi reviewed strategy', action: summary.action.slice(0, 80), description: text(shown).slice(0, PRIVY_DESCRIPTION_MAX) };
}
/** After Privy was asked: a cancel there signed nothing; anything else may have signed. */
const afterPrivy = (cause: unknown, unknown: string) => new Error(privyErrorCode(cause) === 'PRIVY_USER_CANCELLED' ? 'FLOFI_WALLET_REJECTED' : unknown);

export async function requestThroughPrivy(request: FloFiWalletRequest): Promise<WalletResult> {
  const privy = currentFloFiPrivy();
  // Without a Privy session in this page nothing can be shown or signed: a refusal before any signature.
  if (privy && !privy.ready) throw new Error('FLOFI_WALLET_NOT_READY');
  if (!privy?.authenticated) throw new Error('FLOFI_WALLET_SIGN_IN_REQUIRED');
  // The wallet must be usable in this page before the reviewed attempt's single signature is claimed: otherwise the claim would be spent on
  // a request Privy can never show (an address Privy does not list for this person, or a Solana wallet Privy has not loaded yet).
  const ecosystem = request.op === 'evm_sign_transaction' || request.op === 'evm_sign_message' || request.op === 'evm_sign_typed_data'
    || request.op === 'evm_sign_authorization' ? 'evm' : 'solana';
  if ('address' in request && !privy.canSign(ecosystem, request.address)) throw new Error(floFiPrivyWalletIssue(privy, ecosystem, request.address));
  switch (request.op) {
    case 'evm_sign_transaction': case 'solana_sign_transaction': {
      // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P05): bytes that cannot be read, or that this owner does not sign, never spend the run's single signature.
      const unsigned = request.op === 'solana_sign_transaction' ? wireBytes(request.transaction) : null, slot = unsigned && ownerSignerSlot(unsigned, request.address);
      if (request.op === 'solana_sign_transaction' && slot === null) throw new Error('FLOFI_WALLET_REQUEST_INVALID');
      const gate = await floFiSigningGate(request).catch(() => ({ ok: false as const, code: 'FLOFI_WALLET_REVIEW_UNAVAILABLE' }));
      if (!gate.ok) throw new Error(gate.code);
      if (request.op === 'evm_sign_transaction') {
        const tx = request.tx;
        let signed: string;
        try {
          signed = await privy.signEvmTransaction(request.address, { to: tx.to, value: tx.value, data: tx.data, chainId: Number(BigInt(tx.chainId)),
            nonce: tx.nonce, gas: tx.gas, maxFeePerGas: tx.maxFeePerGas, maxPriorityFeePerGas: tx.maxPriorityFeePerGas, ...tx.authorization ? { authorization: tx.authorization } : {} }, privyReview(gate.value));
        } catch (cause) { throw afterPrivy(cause, 'FLOFI_WALLET_SUBMISSION_UNKNOWN'); }
        // Only the exact approved fields leave this function (MASTER-003 P02: the authorization list included): bytes Privy signed differently are dropped, never broadcast (the attempt's
        // single signature is spent, so the outcome is unknown and reconciled, but nothing was submitted).
        try { return { signedTransaction: verifySignedEip1559(tx, signed) }; } catch { throw new Error('FLOFI_WALLET_SIGNATURE_UNKNOWN'); }
      }
      let signed: Uint8Array;
      try { signed = Uint8Array.from(await privy.signSolanaTransaction(request.address, unsigned!.slice(), privyReview(gate.value))); }
      catch (cause) { throw afterPrivy(cause, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'); }
      // Only the same transaction with this wallet's valid signature in its own slot leaves this function, as for EVM (Privy's own "Retry" signs another
      // blockhash). Anything else is dropped: nothing was submitted.
      const at = 1 + 64 * slot!;
      if (!signedSameTransaction(unsigned!, signed, slot!) || !verifyEd25519(signed.slice(at, at + 64), unsigned!.slice(1 + 64 * unsigned![0]!), request.address))
        throw new Error('FLOFI_WALLET_SIGNATURE_UNKNOWN');
      return { signedTransaction: toBase64(signed) };
    }
    case 'evm_sign_typed_data': {
      // BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: the server re-derives this exact typed data from the reviewed 0x Gasless attempt and claims it.
      const gate = await floFiSigningGate(request).catch(() => ({ ok: false as const, code: 'FLOFI_WALLET_REVIEW_UNAVAILABLE' }));
      if (!gate.ok) throw new Error(gate.code);
      let signature: string;
      try { signature = await privy.signEvmTypedData(request.address, request.typedData, privyReview(gate.value)); }
      catch (cause) { throw afterPrivy(cause, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'); }
      // Only this wallet's signature of exactly the approved typed data leaves this function (anything else is dropped; nothing was submitted).
      try {
        const signer = eip712.recoverTypedDataSigner(eip712.hashTypedData(request.typedData), signature);
        if (signer !== request.address.toLowerCase()) throw new Error('FLOFI_WALLET_SIGNER_MISMATCH');
      } catch { throw new Error('FLOFI_WALLET_SIGNATURE_UNKNOWN'); }
      return { signature: signature.toLowerCase() };
    }
    case 'evm_sign_authorization': {
      // Owner requirement (FloFi Wallet + Circle): the server re-derives this exact tuple from the reviewed Circle group's upgrade, requires the
      // person's consent recorded in FloFi (Privy shows no screen for it) and claims it once, before Privy is asked.
      const gate = await floFiSigningGate(request).catch(() => ({ ok: false as const, code: 'FLOFI_WALLET_REVIEW_UNAVAILABLE' }));
      if (!gate.ok) throw new Error(gate.code);
      const tuple = { chainId: request.authorization.chainId, address: request.authorization.contractAddress, nonce: BigInt(request.authorization.nonce) };
      let signature: string;
      try { signature = await privy.signEvmAuthorization(request.address, { chainId: tuple.chainId, contractAddress: tuple.address, nonce: tuple.nonce }); }
      catch (cause) { throw afterPrivy(cause, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'); }
      // Only this wallet's signature of exactly the approved tuple leaves this function.
      try { erc4337.signedEip7702Authorization(tuple, signature, request.address); } catch { throw new Error('FLOFI_WALLET_SIGNATURE_UNKNOWN'); }
      return { signature: signature.toLowerCase() };
    }
    case 'evm_sign_message': case 'solana_sign_message': {
      let gateMessage = request.message;
      if (ecosystem === 'solana' && request.message.startsWith('CLOAK_VIEWING_KEY_REGISTER')) {
        if (!process.env.FLOFI_CLOAK_REVISION) throw new Error('FLOFI_WALLET_MESSAGE_UNSUPPORTED');
        const { registrationChallenge, VIEWING_REGISTRATION_GATE } = await import('../domain/cloak-wallet-messages');
        if (!registrationChallenge(request.message, request.address)) throw new Error('FLOFI_WALLET_MESSAGE_UNSUPPORTED');
        gateMessage = VIEWING_REGISTRATION_GATE;
      }
      const gate = await floFiMessageGate(ecosystem, request.address, gateMessage).catch(() => ({ ok: false as const, code: 'FLOFI_WALLET_MESSAGE_UNSUPPORTED' }));
      if (!gate.ok) throw new Error(gate.code);
      try {
        return { signature: ecosystem === 'evm' ? await privy.signEvmMessage(request.address, request.message)
          : toHex(await privy.signSolanaMessage(request.address, new TextEncoder().encode(request.message))) };
      } catch (cause) { throw afterPrivy(cause, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'); }
    }
    default: throw new Error('FLOFI_WALLET_METHOD_UNSUPPORTED');
  }
}

/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): one transaction of a scheduled payment plan. FloFi's server says it is one that plan waits for, Privy shows it and the person confirms; only those same bytes with this
 * wallet's signature leave this function. Privy asks for one transaction at a time, so a plan is one confirmation for each payment.
 */
export async function signScheduledTransaction(address: string, planId: string, transaction: string): Promise<string> {
  const privy = currentFloFiPrivy(), unsigned = wireBytes(transaction), slot = unsigned && ownerSignerSlot(unsigned, address);
  if (!privy?.ready || !privy.authenticated || !privy.canSign('solana', address)) throw new Error('FLOFI_WALLET_SIGN_IN_REQUIRED');
  if (!unsigned || slot === null) throw new Error('FLOFI_WALLET_REQUEST_INVALID');
  const gate = await floFiScheduledPaymentGate(address, planId, transaction).catch(() => ({ ok: false as const, code: 'FLOFI_WALLET_REVIEW_UNAVAILABLE' }));
  if (!gate.ok) throw new Error(gate.code);
  let signed: Uint8Array;
  try { signed = Uint8Array.from(await privy.signSolanaTransaction(address, unsigned.slice(), gate.value)); } catch (cause) { throw afterPrivy(cause, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'); }
  const at = 1 + 64 * slot;
  if (!signedSameTransaction(unsigned, signed, slot) || !verifyEd25519(signed.slice(at, at + 64), unsigned.slice(1 + 64 * unsigned[0]!), address)) throw new Error('FLOFI_WALLET_SIGNATURE_UNKNOWN');
  return toBase64(signed);
}

/**
 * The sole alternate reviewed context for Privy Solana transactions. Available only in an enabled privacy build. `prompting` runs right before Privy is
 * asked. `setup`: the transaction is the lookup table this Review may need first, which has its own server gate and its own claim.
 */
export async function signReviewedDeposit(review: import('../server/cloak-deposit').ManagedDeposit, receipt: string,
  transaction: Uint8Array, check: () => void, prompting: () => void = () => {}, setup = false): Promise<Uint8Array> {
  const privy = currentFloFiPrivy();
  const unavailable = () => new Error('CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
  if (!process.env.FLOFI_CLOAK_REVISION || !privy?.ready || !privy.authenticated || !privy.canSign('solana', review.wallet)) throw unavailable();
  const unsigned = Uint8Array.from(transaction), address = review.wallet, deadline = review.expiresAt;
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): every render of Privy's bridge creates its context object again, while the server gate runs or its own modal is
  // shown. What must not change is the person and the wallet they can sign with, never that object: comparing it refused after the single claim was spent.
  const user = privy.userId;
  const connected = () => {
    const current = currentFloFiPrivy();
    return current?.ready && current.authenticated && current.userId === user && current.canSign('solana', address) ? current : null;
  };
  const { floFiDepositSetupGate, floFiDepositSigningGate } = await import('../app/flofi-wallet-action');
  const gate = await (setup ? floFiDepositSetupGate : floFiDepositSigningGate)(review, receipt, toBase64(unsigned))
    .catch(() => ({ ok: false as const, code: 'CLOAK_RPC_UNAVAILABLE' }));
  check();
  if (!gate.ok) throw new Error(gate.code);
  const { expiresAt, ...shown } = gate.value, signer = connected();
  if (!signer || Date.parse(expiresAt) !== deadline || Date.now() >= deadline) throw unavailable();
  let signed: Uint8Array;
  // The deadline is the reviewed one, in the person's own clock with its offset, as on every other FloFi Wallet confirmation.
  const screen = { ...shown, description: shown.description + ' · Confirm before ' + localDeadline(expiresAt) };
  prompting();
  try { signed = Uint8Array.from(await signer.signSolanaTransaction(address, unsigned.slice(), screen)); }
  catch (cause) { throw afterPrivy(cause, 'FLOFI_WALLET_SIGNATURE_UNKNOWN'); }
  check();
  const { signedSameTransaction } = await import('./flofi-solana-wallet');
  const { verifyEd25519 } = await import('@defi-workflow-engine/reference-compiler');
  if (!connected() || Date.now() >= deadline || !signedSameTransaction(unsigned, signed) || !verifyEd25519(signed.slice(1, 65), unsigned.slice(65), address))
    throw new Error('FLOFI_WALLET_SIGNATURE_UNKNOWN');
  return signed;
}
