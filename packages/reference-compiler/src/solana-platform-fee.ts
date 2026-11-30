// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (WS01): the FloFi platform fee as ONE more owner debit inside the Solana transaction the owner already
 * signs (no second signature, no separate payment, no custody, no allowance, no program of FloFi's own).
 *
 *   native SOL    System Program `Transfer` owner → treasury wallet
 *   SPL token     the token program's own `TransferChecked` (mint and decimals enforced) to the treasury's EXISTING associated token account (the
 *                 owner never pays FloFi's account rent; a closed treasury account fails the whole transaction atomically)
 *
 * The leg is atomic with the operation: the transaction either lands with both or with neither, so a failed, rejected or expired execution
 * never pays the fee. What the leg moves is decided by the caller (the app's canonical policy module computes the amount; the trusted server
 * configuration names the treasury); this module only validates it, composes it, and gives the exact delta every simulation and reconciliation
 * must then prove. The treasury is never the owner or the operation's own counterparty, so no delta can be confused with another.
 */
import { solanaAddress, solanaKeyOnCurve, u64Bytes, type SolanaInstruction } from './solana.js';

/** What the caller asks for: the treasury wallet (trusted server configuration only), the fee in the operation asset's native units, the policy. */
export type SolanaPlatformFeeRequest = { readonly treasury: string; readonly amount: string; readonly policyId: string };
/** The reviewed leg (bound into the Review commitment and the exact message bytes). */
export type SolanaPlatformFeeLeg = {
  readonly policyId: string; readonly treasury: string; readonly amount: string;
  readonly asset: { readonly mint: string | null; readonly decimals: number; readonly program: 'native' | 'spl-token' | 'token-2022' };
  /** SPL: the treasury's associated token account (credited), its program id and its amount when simulated. Native: null. */
  readonly treasuryAccount: string | null; readonly tokenProgramId: string | null;
  /** The treasury's balance in the fee asset at the simulated slot (lamports or token units). */
  readonly treasuryBalanceBefore: string;
};
/** The verified on-chain collection of a leg (reconciliation output; collected revenue is recorded only from this). */
export type SolanaPlatformFeeCollection = { readonly policyId: string; readonly treasury: string; readonly treasuryAccount: string | null; readonly amount: string;
  readonly asset: SolanaPlatformFeeLeg['asset']; readonly signature: string; readonly slot: number; readonly verified: true };

const POLICY = /^flofi-platform-fee\/[a-z0-9.-]{1,40}$/, AMOUNT = /^[1-9][0-9]{0,19}$/;
/** A closed refusal of the fee leg (the caller may offer the operation without collection, and must say so). */
export class SolanaPlatformFeeRefusal extends Error {
  constructor(readonly code: string) { super(code); this.name = 'SolanaPlatformFeeRefusal'; }
}
const refuse = (code: string): never => { throw new SolanaPlatformFeeRefusal(`PLATFORM_FEE_${code}`); };

/** Validates a request against the operation's own parties: an on-curve treasury wallet that is neither the owner nor the counterparty. */
export function solanaPlatformFeeRequest(request: SolanaPlatformFeeRequest, parties: { readonly owner: string; readonly counterparties: readonly string[] }):
  SolanaPlatformFeeRequest {
  let treasury: string;
  try { treasury = solanaAddress(request.treasury); } catch { return refuse('TREASURY_INVALID'); }
  if (treasury !== request.treasury || !solanaKeyOnCurve(treasury) || /^1{32}$/.test(treasury)) refuse('TREASURY_INVALID');
  if (treasury === parties.owner || parties.counterparties.includes(treasury)) refuse('TREASURY_IS_PARTY');
  if (!AMOUNT.test(request.amount) || BigInt(request.amount) >= 2n ** 64n) refuse('AMOUNT_INVALID');
  if (!POLICY.test(request.policyId)) refuse('POLICY_INVALID');
  return { treasury, amount: request.amount, policyId: request.policyId };
}

/** The leg's instructions, placed right after the operation's own instructions (before any Kora repayment, which must stay last). */
export function solanaPlatformFeeInstructions(leg: Pick<SolanaPlatformFeeLeg, 'treasury' | 'amount' | 'asset' | 'treasuryAccount' | 'tokenProgramId'>, owner: string,
  sourceAccount: string | null, programs: { readonly system: string }): SolanaInstruction[] {
  const amount = BigInt(leg.amount);
  if (leg.asset.program === 'native') return [{ programId: programs.system, accounts: [{ pubkey: owner, isSigner: true, isWritable: true },
    { pubkey: leg.treasury, isSigner: false, isWritable: true }], data: Uint8Array.from([2, 0, 0, 0, ...u64Bytes(amount)]) }];
  if (!leg.asset.mint || !leg.treasuryAccount || !leg.tokenProgramId || !sourceAccount) return refuse('LEG_INVALID');
  // No CreateIdempotent: were the treasury's account closed after Review, an idempotent creation would charge the owner its rent; without it the
  // whole transaction fails atomically instead (the owner loses only the network fee, the operation does not happen, no fee is paid).
  return [{ programId: leg.tokenProgramId, data: Uint8Array.from([12, ...u64Bytes(amount), leg.asset.decimals]), accounts: [
    { pubkey: sourceAccount, isSigner: false, isWritable: true }, { pubkey: leg.asset.mint, isSigner: false, isWritable: false },
    { pubkey: leg.treasuryAccount, isSigner: false, isWritable: true }, { pubkey: owner, isSigner: true, isWritable: false }] }];
}

/** The leg's extra owner debit in its own asset (zero when there is no leg). */
export const solanaPlatformFeeDebit = (leg: Pick<SolanaPlatformFeeLeg, 'amount'> | null | undefined): bigint => leg ? BigInt(leg.amount) : 0n;
