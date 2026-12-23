// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-003D independent reconciler and Evidence Bundle builder (filled in phase P3). */
export const REFERENCE_RECONCILER_PACKAGE = '@defi-workflow-engine/reference-reconciler';
export { decodeSignedTransaction, verifySignedPayload } from './raw-transaction.js';
export { reconcileModeA, TRANSFER_TOPIC, APPROVAL_TOPIC } from './reconcile.js';
export { buildEvidenceBundle } from './evidence.js';
export { reconcileWithScriptedTransport } from './reconcile.js';
export type { ReconcileScriptQuery, ReconcileScriptTransport, ReconcileStaticInput } from './reconcile.js';
export { decodeModeBSignedTransaction, reconcileModeB } from './mode-b.js';
export type { ModeBChainEvidence, ModeBReconciliation, ModeBOutcome, ModeBSignedTransaction } from './mode-b.js';

export { verifyCowSignature, verifyCowDigestSignature, reconcileCowSettlement } from './cow.js';
export type { CowTrade, CowSettlementObservation, CowReconciliation } from './cow.js';

export * from "./liquidity.js";
export * from './composition.js';

export * from './bridge.js';

export * from './cross-chain-liquidity.js';

export * from './supply.js';

export * from './jupiter.js';
export * from './kora.js';
// MASTER-003 P03: the one rule that proves a Solana transaction never ran and never can.
export { proveSolanaAbsence, type SolanaAbsence, type SolanaAbsenceQuery } from './solana-absence.js';
export * from './solana-transfer.js';
// KAN-20: pure reconciliation of one atomic Solana Batch Payment transaction.
export * from './solana-batch-payment.js';
export * from './borrow.js';

export * from './repay.js';
export * from './orca-liquidity.js';
export * from './solana-composition.js';
export * from './robinhood-network.js';
export * from './withdraw.js';

export * from './lending-composition.js';
export * from './native-transfer.js';
export * from './erc4626-deposit.js';
export * from './robinhood-transfer-verifier.js';
// BUILD-JOURNEY-001: wallet sign-in verification (no signing).
export { checksumAddress, personalSignDigest, recoverPersonalSigner } from './personal-sign.js';
export * from './solana-lending.js';
export * from './jupiter-perps.js';
