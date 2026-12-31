// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P02, P03): a Batch Payment from a FloFi Wallet address that was never upgraded, paid in its own ETH: one operation on EntryPoint
 * v0.8 that upgrades the address to the pinned `Simple7702Account` v0.8 and makes every payment, or none (`first-use-facts.ts`).
 *
 *   when         only where Circle cannot carry the payment (`circleCannotCarry`): Circle's operation is asked first, always. The address has NO code
 *                (a delegated one sends its own batch, `own-batch.ts`), nothing of it is pending, the chain's bundler serves EntryPoint v0.8, both pinned
 *                contracts have code there, and its ETH covers the maximum fee beside the payments.
 *   maximum      what the owner agrees to: conservative limits (nothing can be estimated before the authorization exists) at one and a half times the gas
 *                price. The EntryPoint keeps what is left of the fee it took as this address's own deposit, so the price is not doubled as a wallet
 *                transaction's is: the operation is relayed within minutes or never, and 1.5 still admits three full blocks in a row on Ethereum
 *                (1.125 each). The final operation is estimated by the bundler with the owner's authorization, and only ever needs less.
 *   stages       the owner's recorded consent, the EIP-7702 authorization (verified; still applying), then the operation: Circle's machine without its permit.
 *   submission   S1 without any sponsorship, the balance and the upgrade read again, the bundler's estimate inside every signed limit; recorded, then
 *                relayed once, never inside the relay margin before its deadline.
 *
 * Nothing here holds a key, signs or pays.
 */
import { erc4337 } from '@defi-workflow-engine/reference-compiler';
import type { ChainTransport } from '../delegation/chains.ts';
import { circleUserOpHash, circleOperationTypedData, newCirclePreparationId, verifyCircleOperationSignature } from './circle-facts.ts';
import { CIRCLE_ESTIMATION_SIGNATURE, entryPointSequence, floFiWalletAccount, phase1Gas, upgradeSend, verifyUpgradeAuthorization, type CircleAttemptInput, type CircleResult,
  type CircleRuntimeDeps, type CircleSend } from './circle-gas.ts';
import { assertFirstUseOperation, firstUseFactsOf, firstUseMaxCost, firstUseOperationOf, type FirstUseFacts, type FirstUseGas } from './first-use-facts.ts';
import { assertUserFundedSubmission } from './gas-payer.ts';
import { EVM_NETWORKS } from '@defi-workflow-engine/action-registry';

/** The first use's maximum fee price over the gas price, in percent (see the header). */
export const FIRST_USE_FEE_PERCENT = 150n;
/** Nitro charges a transaction's L1 data as gas, inside the pre-verification gas: allowed for before the bundler can say how much (Arbitrum One, Robinhood Chain). */
const NITRO_L1_ALLOWANCE = 400_000n;
type Artifact = Readonly<Record<string, unknown>>;
const no = (code: string): CircleResult<never> => ({ ok: false, code });
const codeOf = (cause: unknown, fallback: string) => cause instanceof Error && /^[A-Z][A-Z0-9_:]{2,100}$/.test(cause.message) ? cause.message : fallback;

/**
 * Circle's refusals that say Circle itself cannot carry this payment here: not offered on the chain, no paymaster or no USDC there for it, or its price or
 * contract cannot be verified. Every other one (the account, a pending transaction, the bundler, the calls, a failed read) would stop a first use too.
 */
const CANNOT_CARRY: ReadonlySet<string> = new Set(['TOKEN_GAS_CHAIN_UNSUPPORTED', 'CIRCLE_ACCOUNT_ENTRYPOINT_UNSUPPORTED', 'CIRCLE_INSUFFICIENT_USDC', 'CIRCLE_PRICE_UNAVAILABLE',
  'CIRCLE_PAYMASTER_UNVERIFIED']);
export const circleCannotCarry = (considered: boolean, code: string): boolean => !considered || CANNOT_CARRY.has(code);

const VERIFIED_MS = 3_600_000, verifiedUntil = new Map<number, number>();
/** Whether both pinned contracts have code on this chain. Only a success is remembered (public transports), as `verifyCircleContracts`. */
async function contractsDeployed(t: ChainTransport, chainId: number, now: Date): Promise<boolean | null> {
  if (t.provenance === 'PUBLIC' && (verifiedUntil.get(chainId) ?? 0) > now.getTime()) return true;
  try {
    const codes = await Promise.all([erc4337.ENTRY_POINT_V0_8, erc4337.SIMPLE_7702_ACCOUNT_V0_8].map(address => t.rpc('eth_getCode', [address, 'latest'])));
    if (codes.some(code => typeof code !== 'string' || code.length <= 2)) return false;
  } catch { return null; }
  if (t.provenance === 'PUBLIC') verifiedUntil.set(chainId, now.getTime() + VERIFIED_MS);
  return true;
}
/** Test seam: forgets every remembered verification (a process restart does the same). */
export function forgetFirstUseVerifications(): void { verifiedUntil.clear(); }

const covers = async (rpc: ChainTransport['rpc'], owner: string, f: Pick<FirstUseFacts, 'gas' | 'nativeSpend'>): Promise<boolean> =>
  BigInt(String(await rpc('eth_getBalance', [owner, 'latest']))) >= firstUseMaxCost(f) + BigInt(f.nativeSpend);
/** What the owner is shown: the most the fee may take, and about what it costs at the current price (the maximum is one and a half times it). */
const feeOf = (owner: string, f: FirstUseFacts, maximum: bigint) => ({ payer: owner, unit: 'wei', maxFeePerGas: f.gas.maxFeePerGas, maxCost: maximum.toString(),
  estimatedCost: (maximum * 100n / FIRST_USE_FEE_PERCENT).toString(), estimatedGas: (maximum / BigInt(f.gas.maxFeePerGas)).toString(), l1FeeUpperBound: '0', estimated: false });

/** `short`: the address could run this way and only lacks ETH for it (its balance and what the maximum and the payments need). */
export type FirstUseAttempt = { readonly ok: true; readonly prepared: Artifact } | { readonly ok: false; readonly code: string; readonly short?: { readonly maximum: bigint } };
/** The first-use artifact for exactly these calls (stage AUTHORIZATION: nothing was agreed to or signed), or why this address cannot run them so. */
export async function firstUseAttempt(deps: CircleRuntimeDeps, input: CircleAttemptInput): Promise<FirstUseAttempt> {
  const refuse = (code: string): FirstUseAttempt => ({ ok: false, code });
  const t = deps.evm(input.chain), bundler = deps.bundler(input.chain), group = input.group, owner = group.owner.toLowerCase(), chainId = group.chainId;
  if (!t || !bundler?.estimateFirstUse || !bundler.sendFirstUse || !bundler.servesEntryPoint || input.wallet !== 'FLOFI_WALLET' || input.atomicOnly !== true)
    return refuse('BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE');
  if (!input.simulation) return refuse('USER_FUNDED_SIMULATION_UNAVAILABLE');
  // A call back into the owner's own account could nest another batch inside what the owner reads (`own-batch.ts`).
  if (input.calls.some(c => c.target.toLowerCase() === owner)) return refuse('WALLET_BATCH_CALLS_ACCOUNT');
  const account = await floFiWalletAccount(t.rpc, owner, chainId, false);
  if (!account.ok) return refuse(account.code);
  if (!account.upgrade) return refuse('BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE');
  let served: boolean;
  try { served = await bundler.servesEntryPoint(erc4337.ENTRY_POINT_V0_8); }
  catch (cause) { return refuse(codeOf(cause, '') === 'USER_OPERATION_ENTRY_POINT_UNSUPPORTED' ? 'BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE' : 'USER_OPERATION_BUNDLER_UNAVAILABLE'); }
  if (!served) return refuse('BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE');
  const deployed = await contractsDeployed(t, chainId, input.now);
  if (deployed !== true) return refuse(deployed === null ? 'USER_FUNDED_RPC_UNAVAILABLE' : 'BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE');
  const maxFeePerGas = (input.fees.gasPrice * FIRST_USE_FEE_PERCENT + 99n) / 100n, priority = input.fees.priority < maxFeePerGas ? input.fees.priority : maxFeePerGas;
  if (maxFeePerGas <= 0n) return refuse('USER_FUNDED_RPC_UNAVAILABLE');
  const limits = phase1Gas(input, true), key = erc4337.nonceKeyOf(`${input.runId}:g${input.groupIndex}`);
  const gas: FirstUseGas = { verificationGasLimit: limits.verificationGasLimit.toString(), callGasLimit: limits.callGasLimit.toString(),
    preVerificationGas: (limits.preVerificationGas + (EVM_NETWORKS.of(chainId)?.fees.model === 'NITRO' ? NITRO_L1_ALLOWANCE : 0n)).toString(), maxFeePerGas: maxFeePerGas.toString(), maxPriorityFeePerGas: priority.toString() };
  const maximum = firstUseMaxCost({ gas });
  if (input.fees.balance < maximum + input.nativeSpend) return { ok: false, code: 'USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE', short: { maximum } };
  let sequence: bigint | null, fromBlock: string, callData: string;
  try { [sequence, fromBlock] = await Promise.all([entryPointSequence(t.rpc, erc4337.ENTRY_POINT_V0_8, owner, key), t.rpc('eth_blockNumber', []).then(v => BigInt(String(v)).toString())]); }
  catch { return refuse('USER_FUNDED_RPC_UNAVAILABLE'); }
  if (sequence === null) return refuse('USER_FUNDED_RPC_UNAVAILABLE');
  try { callData = erc4337.ownerAccountCallData('SIMPLE_7702_V0_8', input.calls); } catch (cause) { return refuse(codeOf(cause, 'USER_FUNDED_GROUP_NOT_PREPARABLE')); }
  const facts: FirstUseFacts = { stage: 'AUTHORIZATION', accountKind: 'SIMPLE_7702_V0_8', entryPoint: erc4337.ENTRY_POINT_V0_8, nonce: erc4337.userOpNonce(key, sequence).toString(), callData, gas,
    maximum: maximum.toString(), nativeSpend: input.nativeSpend.toString(), deadline: String(input.deadline), upgrade: account.upgrade, preparationId: newCirclePreparationId(), atomicOnly: true,
    plannedStrategy: 'EVM_USER_OPERATION' };
  return { ok: true, prepared: { kind: 'EVM_USER_OPERATION', chainId, owner, group, upgraded: true, simulation: input.simulation, fromBlock, firstUse: facts, fee: feeOf(owner, facts, maximum) } };
}

/**
 * The owner agreed (recorded) and signed the EIP-7702 authorization: it is verified and must still apply, the bundler estimates the final operation
 * with it, and what that needs, with headroom, must stay within the maximum the owner agreed to (FIRST_USE_MAXIMUM_EXCEEDED: nothing is asked beyond
 * it). Returns the artifact at stage OPERATION with the operation's typed data, its fee now the final maximum.
 */
export async function finalizeFirstUseAuthorization(deps: CircleRuntimeDeps, prepared: Artifact, signature: string): Promise<CircleResult<Artifact>> {
  const verified = await verifyUpgradeAuthorization(deps, prepared, firstUseFactsOf(prepared), signature);
  if (!verified.ok) return verified;
  const chainId = Number(prepared.chainId), owner = String(prepared.owner).toLowerCase(), bundler = deps.bundler(`eip155:${chainId}`), { send, rpc } = verified.value;
  if (!bundler?.estimateFirstUse) return no('USER_OPERATION_BUNDLER_UNAVAILABLE');
  const agreed: FirstUseFacts = { ...verified.value.facts, stage: 'OPERATION' };
  let need: ReturnType<typeof erc4337.bundlerGasEstimate>;
  try { need = await bundler.estimateFirstUse(firstUseOperationOf(agreed, owner, CIRCLE_ESTIMATION_SIGNATURE), send.auth, send.upgrade); }
  catch (cause) { return no(codeOf(cause, 'USER_OPERATION_REJECTED')); }
  const facts: FirstUseFacts = { ...agreed, gas: { ...agreed.gas, verificationGasLimit: (need.verificationGasLimit * 12n / 10n).toString(), callGasLimit: (need.callGasLimit * 12n / 10n).toString(),
    preVerificationGas: (need.preVerificationGas * 11n / 10n).toString() } };
  const cost = firstUseMaxCost(facts);
  if (cost > BigInt(facts.maximum)) return no('FIRST_USE_MAXIMUM_EXCEEDED');
  let op: erc4337.PackedUserOperation;
  try { op = firstUseOperationOf(facts, owner); assertFirstUseOperation(op, owner); } catch (cause) { return no(codeOf(cause, 'CIRCLE_OPERATION_INVALID')); }
  try { if (!await covers(rpc, owner, facts)) return no('USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE'); } catch { return no('USER_FUNDED_RPC_UNAVAILABLE'); }
  return { ok: true, value: { ...prepared, firstUse: facts, fee: feeOf(owner, facts, cost),
    op: { sender: op.sender, nonce: op.nonce.toString(), callData: op.callData, accountGasLimits: op.accountGasLimits, preVerificationGas: op.preVerificationGas.toString(), gasFees: op.gasFees,
      paymasterAndData: op.paymasterAndData },
    userOpHash: circleUserOpHash(facts, chainId, op), typedData: circleOperationTypedData(facts, chainId, op) } };
}
/** The owner's signature of exactly the operation of these facts, as the upgraded account validates it (pure; `groups.ts` `authorizeGroup`). */
export function authorizeFirstUseOperation(prepared: Artifact, signature: string, owner: string): CircleResult<null> {
  const f = firstUseFactsOf(prepared);
  if (!f || f.stage !== 'OPERATION') return no('CIRCLE_AUTHORIZATION_STAGE_INVALID');
  if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature)) return no('USER_OPERATION_SIGNATURE_INVALID');
  const op = firstUseOperationOf(f, owner.toLowerCase());
  try { assertFirstUseOperation(op, owner); } catch (cause) { return no(codeOf(cause, 'CIRCLE_OPERATION_INVALID')); }
  return String(prepared.owner).toLowerCase() === owner.toLowerCase() && verifyCircleOperationSignature(f, Number(prepared.chainId), op, signature) ? { ok: true, value: null } : no('USER_OPERATION_SIGNER_MISMATCH');
}
/** Before anything is relayed: S1 with no sponsorship of any kind, the operation again, the owner's ETH and the upgrade as they are now. */
export async function checkFirstUseSubmission(deps: CircleRuntimeDeps, prepared: Artifact, op: erc4337.PackedUserOperation,
  owner: string): Promise<CircleResult<{ readonly facts: FirstUseFacts; readonly send: CircleSend }>> {
  const f = firstUseFactsOf(prepared), t = deps.evm(`eip155:${String(prepared.chainId)}`);
  if (!f || f.stage !== 'OPERATION') return no('CIRCLE_AUTHORIZATION_STAGE_INVALID');
  try {
    assertUserFundedSubmission({ kind: 'EVM_USER_OPERATION', feePayer: op.sender, ownerWallet: owner, sponsorship: op.paymasterAndData });
    assertFirstUseOperation(op, owner);
  } catch (cause) { return no(codeOf(cause, 'CIRCLE_OPERATION_INVALID')); }
  if (!t) return no('USER_FUNDED_RPC_UNAVAILABLE');
  try { if (!await covers(t.rpc, owner.toLowerCase(), f)) return no('USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE'); } catch { return no('USER_FUNDED_RPC_UNAVAILABLE'); }
  const send = await upgradeSend(t.rpc, f, owner);
  return send.ok ? { ok: true, value: { facts: f, send: send.value } } : send;
}
