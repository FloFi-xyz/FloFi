// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003 (ADR-0010): how a network fee reads when the owner may pay it in a token — presentation only.
 *
 *   amounts   a native fee in wei reads in its network's coin, in lamports as SOL, a token fee in its own symbol and decimals — never a token amount as ETH.
 *             A fee (a ceiling, or what was paid) is shown at six significant digits rounded UP, never below itself; a non-zero fee never reads 0.
 *   reasons   why the token-paid alternative (Circle) was not offered for a group whose owner lacks native gas, in plain words (the closed codes
 *             come from `user-funded/circle-gas.ts`; any other code reads as "not available here").
 */
import { shortTokenDecimal } from './token-amount-display';
import { ETHER } from '@defi-workflow-engine/workflow-contracts';
import { nativeUnitOf } from './network-registry';

/**
 * A fee's amount as text: `unit` 'wei' | 'lamports' | 'token' (with `token`); anything else is shown raw with its unit, never as ETH. `chain`: the network a 'wei' amount was charged on, whose own coin it is in
 * (every EVM network counts its fee in base units called wei, whatever the coin).
 */
export function feeAmountText(amount: string, unit: string, token?: { readonly symbol: string; readonly decimals: number } | null, round: 'up' | 'down' = 'up', chain?: string): string {
  if (!/^(0|[1-9][0-9]{0,77})$/.test(amount)) return '—';
  const known = unit === 'wei' ? chain === undefined ? ETHER : nativeUnitOf(chain) : unit === 'lamports' ? { symbol: 'SOL', decimals: 9 }
    : unit === 'token' && token && Number.isInteger(token.decimals) && token.decimals >= 0 && token.decimals <= 36 ? token : null;
  if (!known) return `${amount} ${unit}`;
  // BUILD-FLOFI-LIQUIDITY-RELIABILITY-GLOBAL-PRECISION-001: six significant digits (the global rule), rounded by purpose.
  return `${shortTokenDecimal({ units: amount, decimals: known.decimals }, round)} ${known.symbol}`;
}

/** Native fees of several groups, one amount for each coin: what two networks charge is added only when they charge in the same one. */
export function nativeFeeTotals(fees: readonly { readonly chain: string; readonly wei: string }[]): readonly { readonly chain: string; readonly wei: string }[] {
  const totals = new Map<string, { readonly chain: string; readonly wei: string }>();
  for (const { chain, wei } of fees) { const { symbol } = nativeUnitOf(chain), had = totals.get(symbol); totals.set(symbol, { chain: had?.chain ?? chain, wei: (BigInt(had?.wei ?? '0') + BigInt(wei)).toString() }); }
  return [...totals.values()];
}

/** Plain words for why paying the fee in USDC through Circle is not available for a group (shown with the native-fee shortfall). */
export const CIRCLE_UNAVAILABLE_REASON: Readonly<Record<string, string>> = {
  CIRCLE_SMART_ACCOUNT_REQUIRED: 'this wallet is not a smart account on this network',
  CIRCLE_ACCOUNT_ENTRYPOINT_UNSUPPORTED: 'Circle does not support this smart-account version on this network',
  CIRCLE_ACCOUNT_UNSUPPORTED: 'this smart-account type is not supported',
  // Final review (P3): FloFi Wallet pays in USDC through /approve in groups (after the upgrade); everywhere else its fee is paid in ETH.
  CIRCLE_WALLET_UNSUPPORTED: 'FloFi Wallet pays it in USDC only in a workflow authorized in groups through a FloFi approval link (/approve)',
  CIRCLE_WALLET_UNKNOWN: 'the wallet that would sign it was not identified',
  CIRCLE_BUNDLER_ENTRY_POINT_UNSUPPORTED: 'the service that relays it does not support this smart-account version on this network',
  CIRCLE_INSUFFICIENT_USDC: 'this wallet does not hold enough USDC for the steps and the fee',
  CIRCLE_PRICE_UNAVAILABLE: 'no verified ETH price is available right now',
  CIRCLE_PAYMASTER_UNVERIFIED: 'Circle\'s contract could not be verified on this network',
  CIRCLE_NATIVE_VALUE_UNCOVERED: 'this request also sends ETH that this wallet does not hold',
  CIRCLE_ACCOUNT_NONCE_PENDING: 'this wallet has a transaction still pending on this network',
  USER_OPERATION_BUNDLER_UNAVAILABLE: 'the service that relays it is not available on this network',
  USER_FUNDED_SIMULATION_UNAVAILABLE: 'this network cannot simulate the whole request',
  USER_FUNDED_RPC_UNAVAILABLE: 'the network could not be read just now',
};
/** The plain reason for one closed code (a generic one for any code not listed). */
export const circleUnavailableReason = (code: string): string => CIRCLE_UNAVAILABLE_REASON[code.split(':')[0]!] ?? 'it is not available here';

/**
 * MASTER-003 (P08): a Circle-paid operation no finalized block includes past its calls' own deadline (`user-funded/groups.ts`), by its group's code
 * (`circleLeftOutReason`). Its steps can never run any more. NOT_INCLUDED: it may still be included, which charges its fee in USDC and applies the address
 * upgrade that travels with it, if any (`_UPGRADE`). INCLUDED_LATE: that happened. CANCELLED: its owner used its nonce, so it no longer can.
 * NUMBER_USED: one of those two happened, too many blocks ago to find which.
 */
export const CIRCLE_LEFT_OUT: Readonly<Record<string, string>> = {
  CIRCLE_OPERATION_NOT_INCLUDED: 'The network did not include this request before its time window ended, so its steps did not run and can no longer run. If the network still includes it, its network fee is charged in USDC.',
  CIRCLE_OPERATION_NOT_INCLUDED_UPGRADE: 'The network did not include this request before its time window ended, so its steps did not run and can no longer run. If the network still includes it, your address is upgraded and its network fee is charged in USDC.',
  CIRCLE_OPERATION_INCLUDED_LATE: 'The network included this request only after its time window ended, so its steps did not run and can no longer run. Its network fee was charged in USDC.',
  CIRCLE_OPERATION_INCLUDED_LATE_UPGRADE: 'The network included this request only after its time window ended, so its steps did not run and can no longer run. Your address was upgraded and its network fee was charged in USDC.',
  CIRCLE_OPERATION_CANCELLED: 'The network did not include this request before its time window ended, so its steps did not run and can no longer run. You cancelled it, so its network fee can no longer be charged.',
  CIRCLE_OPERATION_NUMBER_USED: 'The network did not include this request before its time window ended, so its steps did not run and can no longer run. Since then either you cancelled it, or the network included it and charged its network fee in USDC: FloFi could not find which.',
  CIRCLE_OPERATION_NUMBER_USED_UPGRADE: 'The network did not include this request before its time window ended, so its steps did not run and can no longer run. Since then either you cancelled it, or the network included it, upgraded your address and charged its network fee in USDC: FloFi could not find which.',
};
/** The entry of `CIRCLE_LEFT_OUT` a group reads with; null for any other code. */
export const circleLeftOutReason = (code: string | null | undefined, upgradesAddress: boolean): string | null =>
  !code || !CIRCLE_LEFT_OUT[code] ? null : upgradesAddress && CIRCLE_LEFT_OUT[`${code}_UPGRADE`] ? `${code}_UPGRADE` : code;
/** The same not included operation on /approve, beside its cancellation ({0}: its steps). */
export const CIRCLE_NOT_INCLUDED_CANCEL = {
  FEE: 'The network did not include {0}: that request did not run and can no longer run. Its network fee could still be charged in USDC until you cancel it with one transaction from your own wallet.',
  UPGRADE: 'The network did not include {0}: that request did not run and can no longer run. Your address could still be upgraded, and its network fee charged in USDC, until you cancel it with one transaction from your own wallet.',
} as const;

/** Refusals of a Circle-paid request in plain words (the Editor's and /approve's refusal tables): each one is before anything is relayed. */
export const CIRCLE_REFUSAL: Readonly<Record<string, string>> = {
  CIRCLE_PERMIT_INVALID: 'Your USDC permit for the network fee could not be verified, so nothing was sent. Try again.',
  CIRCLE_PERMIT_EXPIRED: 'Another USDC permit from this wallet replaced the one for this network fee, so it can no longer pay it. Nothing was sent.',
  CIRCLE_PERMIT_CAP_EXCEEDED: 'The network fee rose above the USDC amount you approved, so nothing was sent. Ask again for a request with the new fee.',
  CIRCLE_PERMIT_REQUIRED: 'Sign the USDC permit for the network fee first. Nothing was sent.',
  CIRCLE_PERMIT_STAGE_INVALID: 'This request already moved on. Nothing was sent; load it again.',
  CIRCLE_PERMIT_MISMATCH: 'What your wallet would sign did not match the network fee FloFi showed, so your wallet was not asked. Nothing was sent.',
  CIRCLE_WALLET_UNSUPPORTED: 'FloFi Wallet pays network fees in USDC only in a workflow authorized in groups through a FloFi approval link (/approve), after its one-time smart-account upgrade. Here, add ETH on this network to this wallet to pay the network fee. Nothing was sent.',
  CIRCLE_PAYMASTER_REFUSED: 'Circle declined to take this network fee in USDC just now. Nothing was sent; try again later. ETH on this network can pay it instead, except for the first Batch Payment of a FloFi Wallet address.',
  CIRCLE_INSUFFICIENT_USDC: 'This wallet does not hold enough USDC for the steps and the network fee. Nothing was sent.',
  CIRCLE_PAYMASTER_GAS_INVALID: 'The network fee of this request could not be bounded, so nothing was sent. Try again.',
  CIRCLE_OPERATION_INVALID: 'The prepared request did not match what you approved, so nothing was sent.',
  // The server refused the authorization: the preparation expired and the group is planned again, so authorizing again prepares it with the fee
  // as it is paid now (shown before the wallet is asked). The Editor, whose whole-workflow Review bound the mechanism, words its own path.
  GAS_MECHANISM_CHANGED_REVIEW_REQUIRED: 'How the network fee is paid changed since it was shown to you: your ETH on this network now covers it, or no longer does. Nothing was sent. Authorize again to see the request with the fee as it is paid now.',
  // Review C2: never (re)sent at or after its calls' deadline minus a margin; review C3: a bundler that cannot carry the account's operation.
  CIRCLE_OPERATION_DEADLINE_PASSED: 'FloFi did not send this request after its time window ended (it would only have failed and still cost you the network fee in USDC). It did not execute, and no network fee was taken.',
  USER_OPERATION_ENTRY_POINT_UNSUPPORTED: 'The service that relays this request does not support this smart-account version on this network, so nothing was sent. Load the request again to see how the network fee can be paid.',
  // Owner requirement (FloFi Wallet + Circle): the EIP-7702 upgrade of a FloFi Wallet address inside its first Circle-paid operation.
  CIRCLE_UPGRADE_DECLINED: 'You did not agree to the smart-account upgrade, so nothing was signed or sent. Add ETH on this network to pay the network fee instead.',
  CIRCLE_UPGRADE_CONSENT_REQUIRED: 'Agree to the smart-account upgrade first. Nothing was signed or sent.',
  CIRCLE_AUTHORIZATION_INVALID: 'The smart-account upgrade signature could not be verified, so nothing was sent. Try again.',
  CIRCLE_AUTHORIZATION_STALE: 'This wallet changed since your review (another transaction or upgrade), so the upgrade was not used and nothing was sent. Load the request again.',
  CIRCLE_AUTHORIZATION_STAGE_INVALID: 'This request already moved on. Nothing was sent; load it again.',
  CIRCLE_UPGRADE_NOT_PREPARED: 'This request has no smart-account upgrade to agree to. Nothing was signed or sent.',
  // P05: the answer named another preparation than the group's current one (prepared again in another tab, or after an expiry).
  CIRCLE_CONSENT_OUTDATED: 'This request was prepared again after you read it, so your answer was not used and nothing was sent. Read the new request, then answer again.',
  // "Not now" on the consent card: refused for a request already signed in part, or one that is not a FloFi Wallet group's Circle fee.
  CIRCLE_DECLINE_ALREADY_SIGNED: 'You already signed part of this request, so FloFi keeps it as it is. Nothing more was signed or sent.',
  CIRCLE_DECLINE_NOT_APPLICABLE: 'This request has no network fee in USDC to decline. Nothing was signed or sent.',
  // Final review (P1): FloFi Wallet is asked once per signature of a prepared request (the single-use claim); a cancel there, or an answer that
  // never arrived, spends it. A new preparation is a new request (its own claim): the way forward is to let this one expire and continue.
  FLOFI_WALLET_ALREADY_SIGNED: 'FloFi Wallet was already asked for this signature once (if you cancelled it there, nothing was signed), so FloFi does not ask it again for this request. Nothing was sent. This request expires within a few minutes; then continue, and FloFi prepares a new one for you to sign.',
  // P05: why a FloFi Wallet Batch Payment cannot be prepared (its one atomic path is a Circle-paid operation). For any other group these reasons are
  // shown beside the native-fee shortfall instead (CIRCLE_UNAVAILABLE_REASON), never as a refusal of their own.
  CIRCLE_ACCOUNT_UNSUPPORTED: 'This address already uses another smart-account contract on this network, which FloFi Wallet cannot use for a Batch Payment. Nothing was signed or sent.',
  CIRCLE_ACCOUNT_ENTRYPOINT_UNSUPPORTED: 'Circle does not support this smart account on this network, so FloFi Wallet cannot send this Batch Payment here. Nothing was signed or sent.',
  CIRCLE_ACCOUNT_NONCE_PENDING: 'This wallet has a transaction still pending on this network. Wait until it is confirmed, then try again. Nothing was signed or sent.',
  CIRCLE_BUNDLER_ENTRY_POINT_UNSUPPORTED: 'The service that relays this request does not support this smart-account version on this network. Nothing was signed or sent.',
  CIRCLE_PRICE_UNAVAILABLE: 'No verified ETH price is available right now, so the network fee in USDC could not be fixed. Nothing was signed or sent. Try again in a moment.',
  CIRCLE_PAYMASTER_UNVERIFIED: 'Circle\'s contract could not be verified on this network, so nothing was signed or sent. Try again in a moment.',
  CIRCLE_NATIVE_VALUE_UNCOVERED: 'This wallet does not hold enough ETH for these payments. Nothing was signed or sent.',
  FLOFI_WALLET_SIGNATURE_UNKNOWN: 'FloFi Wallet may have signed, but FloFi did not receive the signature, so nothing was sent. This request expires within a few minutes; then continue, and FloFi prepares a new one for you to sign.',
  // MASTER-002 (P02): a first operation paid in ETH.
  FIRST_USE_MAXIMUM_EXCEEDED: 'This operation needs a higher network fee than the maximum you agreed to, so nothing was sent. Authorize again to see the new maximum.',
  FIRST_USE_DEADLINE_PASSED: 'FloFi did not send this request after its time window ended (it would only have failed and still cost you the network fee). It did not execute, and no network fee was taken.',
  CIRCLE_OPERATION_NOT_INCLUDED: CIRCLE_LEFT_OUT.CIRCLE_OPERATION_NOT_INCLUDED!,
  USER_OPERATION_CANCELLED: 'You cancelled this request from your wallet, so its steps did not run and can no longer run.',
  FIRST_USE_NOT_INCLUDED: 'The network did not include this request before its time window ended, so its payments did not run and can no longer run. If the network still includes it, it can only cost its network fee.',
};
/**
 * Review UX1: the Editor's whole-workflow Review bound who pays group 1's network fee (ETH, or USDC through Circle). The run prepared it with the
 * other mechanism (the owner's ETH now covers the fee, or no longer does): nothing switches silently, and this run cannot be reviewed again in
 * place, so the way forward is to end it (nothing of it was signed) and review the workflow again.
 */
export const EDITOR_MECHANISM_CHANGED = 'How the network fee is paid changed since your review: your ETH on this network now covers it, or no longer does. Nothing was sent. End this workflow and review it again to see how the fee is paid now.';
/**
 * Final review (P3): the same change, found by Authorize before the first group was prepared (the Review's mechanism travels with it): nothing of
 * the run was stored or asked of the wallet, and the run was ended at once, so the way forward is only to review again.
 */
export const EDITOR_MECHANISM_CHANGED_NOT_STARTED = 'How the network fee is paid changed since your review: your ETH on this network now covers it, or no longer does. Nothing was signed or sent, and this workflow was not started. Review it again to see how the fee is paid now.';
/**
 * Review UX1: the USDC cap of a Circle-paid request rose above the one the owner accepted (both are computed from the live gas price and the
 * verified ETH/USD price, so any upward move between Review and Authorize raises it). Never a refusal and never applied silently: the new cap is
 * shown beside the reviewed one and the owner confirms it before the wallet is asked (the Editor's confirm-update step, like a lower minimum).
 * A cap at or below the accepted one needs no confirmation (the owner pays at most what they accepted).
 */
export const CIRCLE_FEE_CAP_ROSE_CONFIRM = 'CIRCLE_FEE_CAP_ROSE_CONFIRM';
/** The confirm-update line of a Circle fee: {0} the new cap, {1} the reviewed one (rose), or the cap alone when this tab never showed one. */
export const CIRCLE_FEE_CONFIRM: Readonly<Record<'ROSE' | 'NEW', string>> = {
  ROSE: 'Network fee, at most {0} — paid from your USDC through Circle (reviewed {1}: the network fee or the ETH price moved since your review)',
  NEW: 'Network fee, at most {0} — paid from your USDC through Circle',
};
/**
 * Review B1/LQ1 (ADR-0010 §2, `gas-abstraction/native-later.ts`): one visible warning per chain, before the first signature, when a later step
 * there needs the native coin for its network fee after an earlier step whose fee may be paid in a token: {0} the network, {1} ETH or SOL, {2}
 * the later steps ("step 3 (Add liquidity)"). It never cancels the design and never claims the owner's balance.
 */
export const NATIVE_LATER: Readonly<Record<'ONE' | 'MANY' | 'STEP', string>> = {
  ONE: 'A later step on {0} needs {1} for its network fee: {2}. Add {1} before starting, or the run will stop there.',
  MANY: 'Later steps on {0} need {1} for their network fee: {2}. Add {1} before starting, or the run will stop there.',
  STEP: 'step {0} ({1})',
};
/** The warning in the reader's language: `tr` translates, `action` names a step's action (translated). */
export function nativeLaterMessage(warning: { readonly network: string; readonly symbol: string; readonly steps: readonly { readonly index: number; readonly action: string }[] },
  tr: (key: string, ...parameters: string[]) => string, action: (action: string) => string): string {
  const steps = warning.steps.map(step => tr(NATIVE_LATER.STEP, String(step.index + 1), action(step.action))).join(', ');
  return tr(warning.steps.length === 1 ? NATIVE_LATER.ONE : NATIVE_LATER.MANY, tr(warning.network), warning.symbol, steps);
}
/**
 * Final review (P3, ADR-0010 §4): a Kora transaction whose answer was lost, whose blockhash expired, and whose window in the owner's history holds
 * more transactions than FloFi's recovery scan reads: it can never be decided, and it may have landed (KORA_RECOVERY_INCOMPLETE; the run needs
 * attention). Never "nothing was sent".
 */
export const KORA_RECOVERY_INCOMPLETE = 'KORA_RECOVERY_INCOMPLETE';
export const KORA_RECOVERY_INCOMPLETE_TEXT = 'FloFi could not confirm whether a Solana transaction whose network fee Pimlico (Kora) paid landed: this wallet made more transactions in that short period than FloFi can check. It may have executed. Check your wallet\'s activity; FloFi never sends it again.';
/** The Circle refusals the browser itself raises before any wallet request: nothing was sent. */
export const CIRCLE_NOTHING_SENT: readonly string[] = Object.freeze(['CIRCLE_WALLET_UNSUPPORTED', 'CIRCLE_PERMIT_MISMATCH', 'CIRCLE_UPGRADE_DECLINED']);

/**
 * Owner requirement (FloFi Wallet + Circle): FloFi's own consent card (`components/circle-consent-card.tsx`), shown on /approve before FloFi Wallet
 * is asked anything for a group whose network fee would be paid in USDC through Circle. Privy shows no confirmation screen for an EIP-7702
 * authorization, so this card is the owner's explicit confirmation of the upgrade (the signing gate refuses the authorization until it was
 * recorded). `{0}`: the network. The first use upgrades the address (three signatures); once upgraded, the card asks about the fee alone (two).
 */
export const CIRCLE_UPGRADE_CONSENT: Readonly<Record<'TITLE' | 'WHAT' | 'UNCHANGED' | 'STAYS' | 'SIGNATURES' | 'AGREE', string>> = {
  TITLE: 'Upgrade this FloFi Wallet address to pay the network fee in USDC',
  WHAT: 'The upgrade is an EIP-7702 delegation of this FloFi Wallet address on {0} to the open-source Simple7702Account contract, so the network fee can be paid in USDC.',
  UNCHANGED: 'Your address, balances and control do not change.',
  STAYS: 'The upgrade stays until you replace it.',
  SIGNATURES: 'Three signatures follow this first time: the upgrade, a USDC permit, then the operation.',
  AGREE: 'Upgrade and continue',
};
export const CIRCLE_FEE_CONSENT: Readonly<Record<'TITLE' | 'WHAT' | 'SIGNATURES' | 'AGREE', string>> = {
  TITLE: 'Pay this network fee in USDC through Circle',
  WHAT: 'Your ETH on {0} does not cover this network fee. FloFi Wallet can pay it from your USDC through Circle instead.',
  SIGNATURES: 'Two signatures follow: a USDC permit, then the operation.',
  AGREE: 'Pay in USDC and continue',
};
/**
 * P05: the same card for a FloFi Wallet Batch Payment. This wallet has no atomic batch, so its one way to pay every recipient together is this
 * operation, whatever ETH it holds; declining it sends no payment (never one by one).
 */
export const CIRCLE_PAYMENT_CONSENT: Readonly<Record<'UPGRADE_TITLE' | 'UPGRADE_WHAT' | 'WHAT' | 'NOTE' | 'DONE', string>> = {
  UPGRADE_TITLE: 'Upgrade this FloFi Wallet address to send this Batch Payment',
  UPGRADE_WHAT: 'The upgrade is an EIP-7702 delegation of this FloFi Wallet address on {0} to the open-source Simple7702Account contract, so every payment runs in one operation (all of them or none) with its network fee paid in USDC.',
  WHAT: 'FloFi Wallet sends this Batch Payment on {0} as one operation: all of the payments or none. Its network fee is paid from your USDC through Circle.',
  NOTE: 'Choosing Not now signs nothing and sends no payment. FloFi never splits a Batch Payment into separate transfers.',
  DONE: 'FloFi withdrew the request: nothing of it is sent or used, and no payment is made one by one. Authorize it again when you are ready, or end the workflow.',
};
/**
 * MASTER-002 (P02): the same card where the payment is the address's first operation and its fee is paid in ETH (Circle cannot carry it here). `{0}`: the network.
 * DEPOSIT: the EntryPoint gives back nothing to the wallet; what the fee did not use stays there for this address. FloFi's later batches are the address's own transactions, which never use it.
 */
export const FIRST_USE_CONSENT: Readonly<Record<'WHAT' | 'DEPOSIT' | 'SIGNATURES' | 'FEE' | 'ROBINHOOD', string>> = {
  WHAT: 'The upgrade is an EIP-7702 delegation of this FloFi Wallet address on {0} to the open-source Simple7702Account contract, so every payment runs in one operation (all of them or none). You pay its network fee in ETH.',
  DEPOSIT: 'The part of this maximum that the fee does not use is not returned to your balance: it stays as this address\'s deposit in the EntryPoint contract, and FloFi does not withdraw it.',
  SIGNATURES: 'Two signatures follow this first time: the upgrade, then the operation.',
  FEE: 'Network fee, at most {0}, from your ETH',
  ROBINHOOD: 'After the upgrade, swaps from this address on Robinhood Chain need ETH for their network fee.',
};
/** MASTER-002 (P02): how such a group is authorized. */
export const FIRST_USE_HOW = 'One operation signed in FloFi Wallet (all payments or none); its network fee is paid from your ETH';
export const FIRST_USE_SIGNATURES = 'Two signatures: the smart-account upgrade, then the operation';
/** P05: how a FloFi Wallet Batch Payment group is authorized, before it is prepared (its signatures are then counted: two, or three the first time). */
export const FLOFI_PAYMENT_HOW = 'One request signed in FloFi Wallet (all payments or none); its network fee is paid from your ETH, or from your USDC through Circle when your ETH cannot pay it';
/** MASTER-003 (P07): the signatures of a group whose fee is paid in USDC through Circle, as its own plan counts them: the upgrade only the first time. */
export const CIRCLE_SIGNATURES: Readonly<Record<2 | 3, string>> = {
  2: 'Two signatures: a USDC permit for the fee, then the operation',
  3: 'Three signatures: the smart-account upgrade, a USDC permit for the fee, then the operation',
};
/**
 * MASTER-003 (P02): the consent card where a plain address upgrades itself in its own first batch. `{0}`: the network. LASTING: a reverted transaction undoes its
 * payments but not its upgrade (EIP-7702), so the owner is told before agreeing.
 */
export const FIRST_BATCH_CONSENT: Readonly<Record<'WHAT' | 'SIGNATURES' | 'LASTING' | 'FEE_TODAY', string>> = {
  WHAT: 'The upgrade is an EIP-7702 delegation of this FloFi Wallet address on {0} to the open-source Simple7702Account contract, so every payment runs in one transaction (all of them or none). You pay its network fee in ETH.',
  SIGNATURES: 'Two signatures follow this first time: the upgrade you agree to here, then the transaction, which FloFi Wallet shows you. Later batches ask for one.',
  LASTING: 'If the payments fail on the network, none of them is made, but the upgrade stays.',
  FEE_TODAY: 'About {0} in network fees, from your ETH (up to {1} at today\'s prices)',
};
export const FIRST_BATCH_SIGNATURES = 'Two signatures: the smart-account upgrade, then the transaction';
/** MASTER-002 (P01): the fee of FloFi Wallet's own batch where an L1 data fee is added to what FloFi fixed. */
export const OWN_BATCH_FEE_TODAY = 'about {0} in network fees, from your ETH (up to {1} at today\'s prices)';
/**
 * Owner requirement (FloFi Wallet + Circle), the Editor's step-by-step Review (`EditorExecutionReview.circleOnApproval`): where paying the fee in USDC
 * with FloFi Wallet is really available (a user-funded run approved on /approve), and that every step run here pays its network fee in ETH.
 */
export const CIRCLE_ON_APPROVAL = 'Paying the network fee in USDC through Circle with FloFi Wallet is available when a workflow is approved through a FloFi approval link (/approve) and authorized in groups. Here each step runs on its own and pays its network fee in ETH.';
/**
 * Both cards' way out, what it does, and what /approve says once it was chosen (`{0}`: the step number). Final review (P3): DONE never says
 * "nothing was signed" — the owner may have agreed earlier to this same request and FloFi Wallet may have been asked (its answer never reached
 * FloFi); what is true either way is that FloFi withdrew it and never sends or uses anything of it.
 */
export const CIRCLE_CONSENT_DECLINE: Readonly<Record<'ACTION' | 'NOTE' | 'DONE', string>> = {
  ACTION: 'Not now',
  NOTE: 'Choosing Not now signs nothing: the step continues through its own review, which pays its network fee in ETH.',
  DONE: 'FloFi withdrew the request to pay this network fee in USDC: nothing of it is sent or used. Step {0} continues through its own review, which pays its network fee in ETH.',
};
