// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P02, P03): what a FloFi Wallet address's FIRST atomic operation carries when its network fee is paid in the owner's own ETH
 * (`prepared.firstUse`), and the pure derivations from it. A plain address runs a Batch Payment as one ERC-4337 operation on EntryPoint v0.8 that upgrades it
 * (EIP-7702) to the pinned `Simple7702Account` v0.8 inside the same bundle, after the owner's recorded consent; the EntryPoint takes the fee from the
 * address itself. No paymaster, no permit: `paymasterAndData` is exactly empty.
 *
 * Prepared only where Circle cannot carry the payment (`first-use.ts`). Circle's operation returns the USDC it did not use; the EntryPoint keeps the ETH an
 * owner-paid operation did not use as that address's own deposit, so the maximum is kept tight and the owner is told before agreeing.
 *
 * It shares Circle's operation machine (consent, authorization, relay window, reconciliation): `StagedFacts` is either artifact, for the code that means
 * "an operation signed in stages"; code that means "Circle pays" keeps asking `circleFactsOf` alone. Pure and shared with the owner's browser.
 */
import { erc4337 } from '@defi-workflow-engine/reference-compiler';
import { CIRCLE_PREPARATION_ID, circleFactsOf, circleOperationOf, type CircleFacts, type CircleUpgrade } from './circle-facts.ts';
import type { GroupStrategy } from '../workflow-runs/execution-groups.ts';

export type FirstUseGas = { readonly verificationGasLimit: string; readonly callGasLimit: string; readonly preVerificationGas: string; readonly maxFeePerGas: string;
  readonly maxPriorityFeePerGas: string };
export type FirstUseFacts = {
  /** AUTHORIZATION: the owner's consent, then the EIP-7702 authorization, come first; OPERATION: both are recorded, the owner signs the operation next. */
  readonly stage: 'AUTHORIZATION' | 'OPERATION';
  readonly accountKind: 'SIMPLE_7702_V0_8'; readonly entryPoint: string;
  readonly nonce: string; readonly callData: string; readonly gas: FirstUseGas;
  /** The most the EntryPoint may take for the fee, in wei, as the owner agreed to it. The final operation needs this much or less, never more. */
  readonly maximum: string;
  /** The ETH the payments themselves send, held beside the fee. */ readonly nativeSpend: string;
  /** The unix second after which the operation's calls are refused on chain (its deadline guard). */ readonly deadline: string;
  readonly upgrade: CircleUpgrade;
  /** This preparation's own identity: its signatures and the owner's answers belong to it alone. */ readonly preparationId: string;
  /** It holds a Batch Payment: never split, never re-decided for another way to pay. */ readonly atomicOnly: true;
  readonly plannedStrategy: 'EVM_USER_OPERATION';
};
const DECIMAL = /^(0|[1-9][0-9]{0,77})$/;
type Artifact = Readonly<Record<string, unknown>> | null | undefined;
const gasOf = (g: FirstUseGas): erc4337.UserOperationGas => ({ verificationGasLimit: BigInt(g.verificationGasLimit), callGasLimit: BigInt(g.callGasLimit),
  preVerificationGas: BigInt(g.preVerificationGas), maxFeePerGas: BigInt(g.maxFeePerGas), maxPriorityFeePerGas: BigInt(g.maxPriorityFeePerGas) });
/** The most the EntryPoint takes from the address for this operation, in wei (its prefund). */
export const firstUseMaxCost = (f: Pick<FirstUseFacts, 'gas'>): bigint => erc4337.maxPrefund(gasOf(f.gas));

/** The first-use facts of a prepared artifact, read back strictly, or null for any other artifact (a Circle-paid one included). */
export function firstUseFactsOf(prepared: Artifact): FirstUseFacts | null {
  const f = prepared && typeof prepared === 'object' && prepared.kind === 'EVM_USER_OPERATION' && prepared.circle === undefined && prepared.firstUse && typeof prepared.firstUse === 'object'
    ? prepared.firstUse as Record<string, unknown> : null;
  if (!f || f.stage !== 'AUTHORIZATION' && f.stage !== 'OPERATION' || f.accountKind !== 'SIMPLE_7702_V0_8' || f.entryPoint !== erc4337.ENTRY_POINT_V0_8 || f.atomicOnly !== true
    || f.plannedStrategy !== 'EVM_USER_OPERATION' || typeof f.callData !== 'string' || !/^0x[0-9a-f]+$/.test(f.callData) || typeof f.deadline !== 'string' || !/^[1-9][0-9]{0,15}$/.test(f.deadline)
    || typeof f.preparationId !== 'string' || !CIRCLE_PREPARATION_ID.test(f.preparationId) || [f.nonce, f.maximum, f.nativeSpend].some(v => typeof v !== 'string' || !DECIMAL.test(v))) return null;
  const g = f.gas && typeof f.gas === 'object' ? f.gas as Record<string, unknown> : null;
  if (!g || ['verificationGasLimit', 'callGasLimit', 'preVerificationGas', 'maxFeePerGas'].some(k => typeof g[k] !== 'string' || !DECIMAL.test(g[k]) || g[k] === '0')
    || typeof g.maxPriorityFeePerGas !== 'string' || !DECIMAL.test(g.maxPriorityFeePerGas) || BigInt(g.maxPriorityFeePerGas) > BigInt(g.maxFeePerGas as string)) return null;
  // The upgrade only ever designates the pinned account, on the artifact's own chain; it is agreed to before it is signed, and signed before the operation.
  const u = f.upgrade && typeof f.upgrade === 'object' ? f.upgrade as Record<string, unknown> : null;
  if (!u || u.delegate !== erc4337.SIMPLE_7702_ACCOUNT_V0_8 || typeof u.chainId !== 'number' || !Number.isSafeInteger(u.chainId) || u.chainId <= 0 || u.chainId !== prepared!.chainId
    || typeof u.nonce !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(u.nonce) || u.consentedAt !== undefined && (typeof u.consentedAt !== 'string' || !Number.isFinite(Date.parse(u.consentedAt)))
    || u.signature !== undefined && (typeof u.signature !== 'string' || !/^0x[0-9a-f]{130}$/.test(u.signature) || u.consentedAt === undefined)
    || (f.stage === 'OPERATION') !== (u.signature !== undefined)) return null;
  return firstUseMaxCost(f as unknown as FirstUseFacts) <= BigInt(f.maximum as string) ? f as unknown as FirstUseFacts : null;
}
/** The operation of these facts: the address to itself through EntryPoint v0.8, carrying the EIP-7702 marker, and no paymaster. */
export const firstUseOperationOf = (f: FirstUseFacts, sender: string, signature = '0x'): erc4337.PackedUserOperation =>
  ({ ...erc4337.packedUserOperation({ sender, nonce: BigInt(f.nonce), callData: f.callData, gas: gasOf(f.gas), signature }), initCode: erc4337.EIP7702_INIT_CODE_MARKER });
/** Refuses anything but such an operation of `owner`: its own sender, exactly the marker, exactly no paymaster, gas words set, the pinned account's calls. */
export function assertFirstUseOperation(op: erc4337.PackedUserOperation, owner: string): void {
  const fail = (code: string): never => { throw new Error(code); };
  if (op.sender.toLowerCase() !== owner.toLowerCase()) fail('CIRCLE_OPERATION_INVALID');
  if (op.initCode.toLowerCase() !== erc4337.EIP7702_INIT_CODE_MARKER) fail('ERC4337_INIT_CODE_REFUSED');
  if (op.paymasterAndData !== '0x') fail('ERC4337_SPONSORED_REFUSED');
  const gas = erc4337.userOperationGas(op);
  if (gas.maxPriorityFeePerGas > gas.maxFeePerGas || [gas.maxFeePerGas, gas.callGasLimit, gas.verificationGasLimit, gas.preVerificationGas].some(v => v === 0n)) fail('ERC4337_GAS_INVALID');
  erc4337.decodeOwnerAccountCallData('SIMPLE_7702_V0_8', op.callData);
}

// ── The machine both artifacts run on ─────────────────────────────────────────────────────
/** An operation the owner signs in stages: Circle's (its fee in USDC), or a first use (its fee in ETH). */
export type StagedFacts = CircleFacts | FirstUseFacts;
export const isFirstUse = (f: StagedFacts): f is FirstUseFacts => !('permitCap' in f);
export const stagedFactsOf = (prepared: Artifact): StagedFacts | null => circleFactsOf(prepared) ?? firstUseFactsOf(prepared);
export const stagedOperationOf = (f: StagedFacts, sender: string, signature = '0x'): erc4337.PackedUserOperation =>
  isFirstUse(f) ? firstUseOperationOf(f, sender, signature) : circleOperationOf(f, sender, signature);
/** The artifact with new facts, in the field its kind keeps them in. */
export const withStagedFacts = (prepared: Readonly<Record<string, unknown>>, facts: StagedFacts): Readonly<Record<string, unknown>> =>
  ({ ...prepared, [isFirstUse(facts) ? 'firstUse' : 'circle']: facts });
/** The strategy a staged preparation was planned with (restored when it expires or must be prepared again), else null. */
export const plannedStrategyOf = (prepared: Artifact): GroupStrategy | null => stagedFactsOf(prepared)?.plannedStrategy ?? null;
