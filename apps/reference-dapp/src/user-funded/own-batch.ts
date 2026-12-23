// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01, P02): FloFi Wallet's own atomic batch, an ordinary transaction of the owner's upgraded address TO ITSELF.
 *
 * An address delegated (EIP-7702) to a reviewed smart account runs that account's code when it calls itself: `executeBatch` for eth-infinitism's
 * `Simple7702Account` v0.8, the ERC-7579 `execute` for MetaMask's DeleGator. Both accept only the account itself (or their EntryPoint) and undo every
 * call when one fails. So one EIP-1559 transaction, signed by the owner's key and paid in the owner's ETH, carries the whole group: no bundler,
 * paymaster, relayer, new contract or new address.
 *
 * MASTER-003 (P02), the FIRST batch: a plain address (no code) makes its first Batch Payment the same way. The same transaction then also carries the
 * owner's EIP-7702 authorization (type 4) that designates the pinned `Simple7702Account` v0.8, so the network upgrades the address and runs its calls in
 * one transaction the owner signs and pays. `prepared.self.upgrade` records it, with the owner's consent (Privy shows no screen for an authorization). The
 * sender's number is spent before its authorizations are read, so the authorization always names the NEXT number: nothing else can ever use it before.
 *
 * The group keeps its strategy and its artifact kind (`EVM_WALLET_BATCH`: the same calls, simulation, EIP-5792 request and reconciliation as any wallet's
 * batch). `prepared.self` adds what only FloFi can fix here, because FloFi Wallet fills nothing by itself: the account's kind and delegate, the
 * transaction number and the exact gas and fee words. The transaction is derived from those facts and the request's calls, by the server's gate
 * and by the owner's browser alike, never taken from either side's word.
 *
 * A self-call to an address that is NOT delegated succeeds and does nothing. So a success status alone never means the batch ran: the gate reads the
 * address's code before the signature, and reconciliation reads it again at the transaction's block.
 *
 * Pure and shared by the server, the plain-Node API and the browser: no server-only import here.
 */
import { erc4337, type eip5792 } from '@defi-workflow-engine/reference-compiler';

/** What binds one preparation of an own batch to one transaction of the owner's address. */
export type OwnBatchFacts = {
  readonly accountKind: erc4337.OwnerAccountKind;
  /** The reviewed smart account the address was delegated to when the batch was prepared (it must still be, at signing and on chain). */
  readonly delegate: string;
  /** The address's next transaction number: two signatures of one number can never both land. */
  readonly nonce: string;
  readonly gas: string; readonly maxFeePerGas: string; readonly maxPriorityFeePerGas: string;
  /** This preparation's own identity: its single signature is claimed under it, so a later preparation of the same number can be signed too. */
  readonly preparationId: string;
  /** MASTER-003 (P02): the address has no code yet and this transaction upgrades it to `delegate` first. Absent: it is a smart account already. */
  readonly upgrade?: OwnBatchUpgrade;
};
/** `nonce`: the authorization's own number, always the transaction's plus one. `consentedAt`: the owner agreed in FloFi, before anything was signed. */
export type OwnBatchUpgrade = { readonly chainId: number; readonly nonce: string; readonly consentedAt?: string };
/**
 * How long before its Review's end (the deadline its calls carry on chain) an own batch is last sent, as a Circle-paid operation is
 * (`CIRCLE_RELAY_MARGIN_SECONDS`): in a later block every call reverts and the owner still pays the network fee.
 */
export const OWN_BATCH_SEND_MARGIN_MS = 60_000;
const DECIMAL = /^(0|[1-9][0-9]{0,77})$/, PREPARATION = /^[0-9a-f]{32}$/;
type Artifact = Readonly<Record<string, unknown>> | null | undefined;

/** The own-batch facts of a prepared artifact, read back strictly, or null for any other artifact (another wallet's batch included). */
export function ownBatchOf(prepared: Artifact): OwnBatchFacts | null {
  const s = prepared && typeof prepared === 'object' && prepared.kind === 'EVM_WALLET_BATCH' && prepared.self && typeof prepared.self === 'object'
    ? prepared.self as Record<string, unknown> : null;
  if (!s || typeof s.accountKind !== 'string' || !Object.hasOwn(erc4337.OWNER_ACCOUNT_KINDS, s.accountKind)) return null;
  const kind = s.accountKind as erc4337.OwnerAccountKind;
  if (s.delegate !== erc4337.OWNER_ACCOUNT_KINDS[kind].delegate.toLowerCase() || typeof s.preparationId !== 'string' || !PREPARATION.test(s.preparationId)
    || [s.nonce, s.gas, s.maxFeePerGas, s.maxPriorityFeePerGas].some(v => typeof v !== 'string' || !DECIMAL.test(v))
    || BigInt(s.gas as string) <= 0n || BigInt(s.maxPriorityFeePerGas as string) > BigInt(s.maxFeePerGas as string)) return null;
  if (s.upgrade === undefined) return s as unknown as OwnBatchFacts;
  const u = s.upgrade && typeof s.upgrade === 'object' ? s.upgrade as Record<string, unknown> : null;
  // An upgrade only ever designates the pinned Simple7702Account, on one named chain (never 0), under exactly the number that follows this transaction's.
  if (!u || kind !== 'SIMPLE_7702_V0_8' || typeof u.chainId !== 'number' || !Number.isSafeInteger(u.chainId) || u.chainId <= 0
    || prepared!.chainId !== undefined && Number(prepared!.chainId) !== u.chainId || u.nonce !== (BigInt(s.nonce as string) + 1n).toString()
    || u.consentedAt !== undefined && (typeof u.consentedAt !== 'string' || !Number.isFinite(Date.parse(u.consentedAt)))) return null;
  return s as unknown as OwnBatchFacts;
}
/** The EIP-7702 tuple a first batch's owner signs, or null when the address is a smart account already. */
export const ownBatchAuthorization = (facts: OwnBatchFacts): erc4337.Eip7702Authorization | null =>
  facts.upgrade ? { chainId: facts.upgrade.chainId, address: facts.delegate, nonce: BigInt(facts.upgrade.nonce) } : null;
/** The owner's consent to a first batch's upgrade, recorded on its preparation (a repeated answer keeps the first time); null for any other artifact. */
export function consentOwnBatchUpgrade(prepared: Readonly<Record<string, unknown>>, now: Date): Readonly<Record<string, unknown>> | null {
  const facts = ownBatchOf(prepared);
  if (!facts?.upgrade) return null;
  return facts.upgrade.consentedAt ? prepared : { ...prepared, self: { ...facts, upgrade: { ...facts.upgrade, consentedAt: now.toISOString() } } };
}
/** The code an address delegated to `delegate` answers `eth_getCode` with. */
export const delegatedCode = (delegate: string): string => '0xef0100' + delegate.slice(2).toLowerCase();

/** The transaction of an own batch: the owner's address to itself, no value of its own (every payment's value leaves from inside the batch). */
export type OwnBatchTransaction = { readonly from: string; readonly to: string; readonly value: string; readonly data: string; readonly chainId: number;
  readonly nonce: string; readonly gas: string; readonly maxFeePerGas: string; readonly maxPriorityFeePerGas: string;
  /** A first batch's one authorization (unsigned): the transaction is then type 4 and carries exactly it. */ readonly authorization?: erc4337.Eip7702Authorization };
/** Rebuilt from the facts and the EIP-5792 request alone. Throws a closed code when the request holds a call this account's batch cannot carry. */
export function ownBatchTransaction(facts: OwnBatchFacts, request: eip5792.SendCallsRequest): OwnBatchTransaction {
  const from = request.from.toLowerCase();
  const calls = request.calls.map(c => ({ target: c.to.toLowerCase(), value: BigInt(c.value), data: (c.data ?? '0x').toLowerCase() }));
  // A call back into the account could nest another batch, or change the account, inside what the owner reads as payments and swaps.
  if (calls.some(c => c.target === from)) throw new Error('WALLET_BATCH_CALLS_ACCOUNT');
  const authorization = ownBatchAuthorization(facts);
  if (authorization && BigInt(authorization.chainId) !== BigInt(request.chainId)) throw new Error('EIP7702_AUTHORIZATION_CHAIN_INVALID');
  return { from, to: from, value: '0', data: erc4337.ownerAccountCallData(facts.accountKind, calls), chainId: Number(BigInt(request.chainId)), nonce: facts.nonce,
    gas: facts.gas, maxFeePerGas: facts.maxFeePerGas, maxPriorityFeePerGas: facts.maxPriorityFeePerGas, ...authorization ? { authorization } : {} };
}
/** What a prepared batch is likely to cost, in wei: its gas at the price expected now (half of the ceiling's), plus the L1 data fee where one is charged. */
export const batchFeeEstimate = (fee: { readonly estimatedGas: string; readonly maxFeePerGas: string; readonly l1FeeUpperBound?: string | undefined; readonly estimatedCost?: string | undefined }): string =>
  fee.estimatedCost ?? (BigInt(fee.estimatedGas) * BigInt(fee.maxFeePerGas) / 2n + BigInt(fee.l1FeeUpperBound ?? '0')).toString();
/** The app capability that carries the reviewed transaction words beside an EIP-5792 request to FloFi Wallet's provider. Its server gate checks each. */
export const OWN_BATCH_CAPABILITY = 'flofi:reviewedTransaction';
