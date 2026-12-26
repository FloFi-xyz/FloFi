// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 (ADR-0012): the automation wallet, the one mechanism behind "Automatic within limits".
 *
 * An automation wallet is a second embedded wallet of the SAME person at Privy, holding only what they deposited for ONE automation. They let one
 * FloFi server key sign with it, under a Privy policy that Privy's enclave checks before every signature. Who enforces what:
 *
 *   the balance     the total the automation can ever spend, tokens and network fees alike: what is not in the wallet cannot leave it
 *   Privy's enclave the exact calls (`policyOf`): chain, contract, function, recipient or credited wallet, highest amount per call, last instant. No other
 *                   method: no typed data, message, EIP-7702 authorization, native payment or key export
 *   FloFi           how often, the period budget, the network fee ceiling, simulation, one transaction at a time. Off-chain, and said so
 *
 * The wallet pays its own network fee, so S1 (ADR-0008) holds: FloFi funds nothing. This module is pure: what the policy says, what the owner signs, and
 * whether what Privy answered is still exactly that. It holds no key and sends nothing.
 */
import { AAVE_V3_LENDING_PROFILES, type AaveLendingProfile } from '@defi-workflow-engine/action-registry';
import { eip712, erc7710 } from '@defi-workflow-engine/reference-compiler';
import { domainDigest } from './canonical.ts';
import type { StepRequirement, WorkflowRequirement } from './steps.ts';

const D = erc7710;
const fail = (code: string): never => { throw new Error(code); };
export const AUTOMATION_WALLET = 'EVM_PRIVY_AUTOMATION_WALLET_V1' as const;
/** The mainnets this mechanism is implemented for: the ones with an Aave V3 market in the registry, whose reserves are also the tokens it can move. */
export const AUTOMATION_WALLET_CHAINS: readonly string[] = Object.freeze(['eip155:1', 'eip155:8453', 'eip155:42161']);

/** One exact call the wallet may sign. Amounts are native units, addresses lowercase. */
export type AutomationWalletCall =
  | { readonly kind: 'ERC20_TRANSFER'; readonly token: string; readonly recipient: string; readonly amount: string }
  | { readonly kind: 'ERC20_APPROVE'; readonly token: string; readonly spender: string; readonly amount: string }
  | { readonly kind: 'AAVE_V3_SUPPLY'; readonly pool: string; readonly asset: string; readonly amount: string; readonly onBehalfOf: string };
/** What one step needs of its automation wallet. `recipient`: who ends up with the value (the payee, or the wallet Aave credits). */
export type AutomationWalletNeed = { readonly kind: 'AUTOMATION_WALLET_CALLS'; readonly asset: string; readonly amount: bigint; readonly recipient: string;
  readonly calls: readonly AutomationWalletCall[] };
/** What one grant covers: one workflow, by its hash, and nothing another automation could use. Immutable once stored. */
export type AutomationWalletScope = { readonly mechanism: typeof AUTOMATION_WALLET; readonly kind: 'AUTOMATION_WALLET'; readonly chain: string; readonly workflowHash: string;
  readonly calls: readonly AutomationWalletCall[]; /** Highest network fee of one execution, in wei, every transaction of it added up. */ readonly maxNetworkFee: string;
  readonly validFrom: string; readonly expiresAt: string };

const ADDRESS = /^0x[0-9a-f]{40}$/;
const address = (value: unknown): string => typeof value === 'string' && ADDRESS.test(value.toLowerCase()) ? value.toLowerCase() : fail('AUTOMATION_WALLET_ADDRESS_INVALID');
export const chainIdOf = (chain: string): number => { const m = /^eip155:([1-9][0-9]{0,15})$/.exec(chain); return m ? Number(m[1]) : fail('AUTOMATION_WALLET_CHAIN_UNSUPPORTED'); };
/** The registered token of a chain, by its contract: never by a symbol. Its transfers move exactly the amount asked. */
export const automationReserve = (chain: string, asset: string): AaveLendingProfile | null => AAVE_V3_LENDING_PROFILES.find(p => p.chain === chain && p.asset === asset.toLowerCase()) ?? null;

// ── What can run by itself ─────────────────────────────────────────────────────────────────────────────────────────────────────
export type AutomationWalletCapability = { readonly ok: true; readonly need: AutomationWalletNeed } | { readonly ok: false; readonly code: string };
/**
 * Whether one step can run from an automation wallet, and the exact calls it then takes. `owner` is the wallet that owns the automation: an Aave deposit is credited to it
 * and to no other, so what the wallet spends comes back to the owner. A swap is refused: its router takes its arguments in a struct, and nothing Privy
 * documents says its policy can read a recipient inside one. An unproven limit is not a limit.
 */
export function automationWalletNeed(step: StepRequirement, owner: string, chains: readonly string[]): AutomationWalletCapability {
  const refuse = (code: string): AutomationWalletCapability => ({ ok: false, code });
  if (step.namespace !== 'eip155') return refuse('AUTOMATION_WALLET_EVM_ONLY');
  if (!AUTOMATION_WALLET_CHAINS.includes(step.chain)) return refuse('AUTOMATION_WALLET_CHAIN_UNSUPPORTED');
  if (!chains.includes(step.chain)) return refuse('AUTOMATION_WALLET_CHAIN_OFF');
  if (step.action === 'swap') return refuse('AUTOMATION_WALLET_SWAP_UNSUPPORTED');
  if (step.action !== 'transfer' && step.action !== 'supply') return refuse('AUTOMATION_WALLET_ACTION_UNSUPPORTED');
  const input = step.inputs[0], strategy = step.strategy as { readonly recipient?: unknown; readonly beneficiary?: unknown };
  if (step.inputs.length !== 1 || !input || input.amount <= 0n) return refuse('AUTOMATION_WALLET_ACTION_UNSUPPORTED');
  // Native ETH has no contract to pin, and it is also what pays the network fee.
  const reserve = automationReserve(step.chain, input.address), amount = input.amount.toString();
  if (!reserve || reserve.decimals !== input.decimals) return refuse('AUTOMATION_WALLET_ASSET_UNSUPPORTED');
  if (step.action === 'transfer') {
    const to = typeof strategy.recipient === 'string' ? strategy.recipient.toLowerCase() : '';
    if (!ADDRESS.test(to) || /^0x0{40}$/.test(to) || to === reserve.asset) return refuse('AUTOMATION_PLAN_RECIPIENT_REQUIRED');
    return { ok: true, need: { kind: 'AUTOMATION_WALLET_CALLS', asset: reserve.asset, amount: input.amount, recipient: to,
      calls: [{ kind: 'ERC20_TRANSFER', token: reserve.asset, recipient: to, amount }] } };
  }
  if (step.adapterId !== 'aave-v3') return refuse('AUTOMATION_WALLET_ACTION_UNSUPPORTED');
  const credited = typeof strategy.beneficiary === 'string' ? strategy.beneficiary.toLowerCase() : '';
  if (credited !== owner.toLowerCase()) return refuse('AAVE_BENEFICIARY_NOT_CREDENTIAL_WALLET');
  const pool = reserve.pool.toLowerCase();
  return { ok: true, need: { kind: 'AUTOMATION_WALLET_CALLS', asset: reserve.asset, amount: input.amount, recipient: credited,
    calls: [{ kind: 'ERC20_APPROVE', token: reserve.asset, spender: pool, amount }, { kind: 'AAVE_V3_SUPPLY', pool, asset: reserve.asset, amount, onBehalfOf: credited }] } };
}
/** One automation, one wallet, one step: with a second step, what the first one leaves would need limits of its own. */
export function automationWalletWorkflow(requirement: WorkflowRequirement, owner: string, chains: readonly string[]): AutomationWalletCapability {
  const [step] = requirement.steps;
  return requirement.steps.length !== 1 || !step ? { ok: false, code: 'AUTOMATION_WALLET_ONE_STEP_ONLY' } : automationWalletNeed(step, owner, chains);
}
export const sameCalls = (a: readonly AutomationWalletCall[], b: readonly AutomationWalletCall[]): boolean => domainDigest('flofi.automation-wallet-calls.v1', a) === domainDigest('flofi.automation-wallet-calls.v1', b);

// ── The calls, as bytes ────────────────────────────────────────────────────────────────────────────────────────────────────────
const word = (v: bigint) => v.toString(16).padStart(64, '0');
const addr = (a: string) => address(a).slice(2).padStart(64, '0');
export type EncodedCall = { readonly to: string; readonly data: string; readonly method: 'transfer' | 'approve' | 'supply' };
export function encodeCall(call: AutomationWalletCall): EncodedCall {
  const amount = word(BigInt(call.amount));
  if (call.kind === 'ERC20_TRANSFER') return { to: address(call.token), method: 'transfer', data: D.ERC20_TRANSFER_METHOD + addr(call.recipient) + amount };
  if (call.kind === 'ERC20_APPROVE') return { to: address(call.token), method: 'approve', data: D.APPROVE_METHOD + addr(call.spender) + amount };
  return { to: address(call.pool), method: 'supply', data: D.AAVE_V3_SUPPLY_METHOD + addr(call.asset) + amount + addr(call.onBehalfOf) + word(0n) };
}

// ── The policy Privy enforces ──────────────────────────────────────────────────────────────────────────────────────────────────
type AbiInput = { readonly name: string; readonly type: string };
export type PolicyCondition = { readonly field_source: 'ethereum_transaction' | 'ethereum_calldata' | 'system'; readonly field: string; readonly operator: 'eq' | 'lt' | 'lte' | 'in';
  readonly value: string | readonly string[]; readonly abi?: readonly unknown[] };
export type PolicyRule = { readonly name: string; readonly method: 'eth_signTransaction'; readonly action: 'ALLOW'; readonly conditions: readonly PolicyCondition[] };
export type AutomationWalletPolicy = { readonly version: '1.0'; readonly chain_type: 'ethereum'; readonly name: string; readonly rules: readonly PolicyRule[] };
const abi = (name: string, inputs: readonly AbiInput[], outputs: readonly AbiInput[]) => [{ type: 'function', name, stateMutability: 'nonpayable', inputs, outputs }];
const TRANSFER_ABI = abi('transfer', [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }], [{ name: '', type: 'bool' }]);
const APPROVE_ABI = abi('approve', [{ name: 'spender', type: 'address' }, { name: 'amount', type: 'uint256' }], [{ name: '', type: 'bool' }]);
const SUPPLY_ABI = abi('supply', [{ name: 'asset', type: 'address' }, { name: 'amount', type: 'uint256' }, { name: 'onBehalfOf', type: 'address' }, { name: 'referralCode', type: 'uint16' }], []);
/** EIP-55. Privy compares text case-sensitively and does not say which form a decoded address takes, so a condition names both forms of the one address. */
export function checksum(value: string): string {
  const hex = address(value).slice(2), hash = D.keccakHex(hex).slice(2);
  return '0x' + [...hex].map((c, i) => parseInt(hash[i]!, 16) >= 8 ? c.toUpperCase() : c).join('');
}
const isAddress = (source: 'ethereum_transaction' | 'ethereum_calldata', field: string, value: string, of?: readonly unknown[]): PolicyCondition =>
  ({ field_source: source, field, operator: 'in', value: [address(value), checksum(value)], ...of ? { abi: of } : {} });
const atMost = (field: string, amount: string, of: readonly unknown[]): PolicyCondition => ({ field_source: 'ethereum_calldata', field, operator: 'lte', value: BigInt(amount).toString(), abi: of });
const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);
/**
 * The whole policy of a grant. Every condition of a rule must hold, a request no rule allows is refused, and there is a rule for `eth_signTransaction` alone, so
 * every other thing a wallet can sign is refused too.
 */
export function policyOf(scope: AutomationWalletScope, grantId: string): AutomationWalletPolicy {
  const chainId = String(chainIdOf(scope.chain)), until = String(seconds(scope.expiresAt));
  const rule = (name: string, to: string, own: readonly PolicyCondition[]): PolicyRule => ({ name, method: 'eth_signTransaction', action: 'ALLOW', conditions: [
    isAddress('ethereum_transaction', 'to', to), { field_source: 'ethereum_transaction', field: 'chain_id', operator: 'eq', value: chainId },
    { field_source: 'ethereum_transaction', field: 'value', operator: 'eq', value: '0x0' }, ...own, { field_source: 'system', field: 'current_unix_timestamp', operator: 'lt', value: until }] });
  return { version: '1.0', chain_type: 'ethereum', name: `FloFi ${grantId}`, rules: scope.calls.map(call =>
    call.kind === 'ERC20_TRANSFER' ? rule('Send', call.token, [isAddress('ethereum_calldata', 'transfer.to', call.recipient, TRANSFER_ABI), atMost('transfer.amount', call.amount, TRANSFER_ABI)])
      : call.kind === 'ERC20_APPROVE' ? rule('Approve', call.token, [isAddress('ethereum_calldata', 'approve.spender', call.spender, APPROVE_ABI), atMost('approve.amount', call.amount, APPROVE_ABI)])
        : rule('Deposit', call.pool, [isAddress('ethereum_calldata', 'supply.asset', call.asset, SUPPLY_ABI), atMost('supply.amount', call.amount, SUPPLY_ABI),
          isAddress('ethereum_calldata', 'supply.onBehalfOf', call.onBehalfOf, SUPPLY_ABI)])) };
}
export const policyHash = (policy: AutomationWalletPolicy): string => domainDigest('flofi.automation-wallet-policy.v1', policy);

/** What Privy answers about a wallet, its owner and a policy. Every field is read, none is assumed. */
export type WalletFacts = { readonly walletId: string; readonly address: string; readonly ownerId: string | null; readonly signers: readonly { readonly signerId: string; readonly policyIds: readonly string[] }[] };
/** Who controls a wallet or a policy at Privy. `user`: the one person, when it is exactly one. */
export type OwnerFacts = { readonly ownerId: string; readonly users: number; readonly user: string | null; readonly keys: number; readonly quorums: number };
export type PolicyFacts = { readonly policyId: string; readonly ownerId: string | null; readonly version: unknown; readonly chainType: unknown; readonly rules: unknown };
const record = (v: unknown): Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const list = (v: unknown): readonly unknown[] => Array.isArray(v) ? v : [];
/** One rule as its meaning alone: ids and the order of its conditions say nothing. Anything this does not recognize stays in the text and makes it differ. */
function ruleText(value: unknown): string {
  const r = record(value);
  const conditions = list(r.conditions).map(item => {
    const c = record(item), { field_source, field, operator, value: against, abi: of, ...rest } = c;
    return JSON.stringify([field_source, field, operator, Array.isArray(against) ? [...against].map(String).sort() : against, of === undefined ? null
      : list(of).map(entry => { const f = record(entry), inputs = (x: unknown) => list(x).map(i => [record(i).name ?? '', record(i).type]); return [f.type, f.name, inputs(f.inputs)]; }), rest]);
  }).sort();
  return JSON.stringify([r.name, r.method, r.action, conditions]);
}
/** Whether a policy Privy holds is the one compiled here, rule for rule, with none missing and none added. */
export const samePolicy = (held: PolicyFacts, compiled: AutomationWalletPolicy): boolean => held.version === compiled.version && held.chainType === compiled.chain_type
  && JSON.stringify(list(held.rules).map(ruleText).sort()) === JSON.stringify(compiled.rules.map(ruleText).sort());

// ── What the owner signs ───────────────────────────────────────────────────────────────────────────────────────────────────────
export type GrantStatement = { readonly grantId: string; readonly owner: string; readonly wallet: string; readonly policyId: string; readonly signerId: string; readonly anchor: string; readonly scope: AutomationWalletScope };
const GRANT_FIELDS = [{ name: 'purpose', type: 'string' }, { name: 'owner', type: 'address' }, { name: 'automationWallet', type: 'address' }, { name: 'workflow', type: 'bytes32' }, { name: 'policy', type: 'bytes32' },
  { name: 'policyId', type: 'string' }, { name: 'signerId', type: 'string' }, { name: 'maxNetworkFeePerExecution', type: 'uint256' }, { name: 'validUntil', type: 'uint256' }, { name: 'passkey', type: 'bytes32' }] as const;
/**
 * The statement the automation wallet signs once, in Privy's own screen. The policy gives FloFi's key no right to sign typed data, so only the person can have
 * produced it: it ties this wallet to this owner, this workflow, this policy and the passkey that authorizes the limits.
 */
export function grantTypedData(g: GrantStatement): eip712.TypedData {
  return { domain: { name: 'FloFi Automation Wallet', version: '1', chainId: chainIdOf(g.scope.chain) }, primaryType: 'AutomationWalletGrant',
    types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }], AutomationWalletGrant: GRANT_FIELDS },
    message: { purpose: 'Let FloFi run one automation from this wallet, within its limits, until I revoke it', owner: address(g.owner), automationWallet: address(g.wallet), workflow: g.scope.workflowHash,
      policy: policyHash(policyOf(g.scope, g.grantId)), policyId: g.policyId, signerId: g.signerId, maxNetworkFeePerExecution: g.scope.maxNetworkFee, validUntil: String(seconds(g.scope.expiresAt)), passkey: g.anchor } };
}
export const grantDigest = (g: GrantStatement): string => eip712.hashTypedData(grantTypedData(g));
/** The statement, recomputed from what is stored, and signed by the wallet itself. */
export function grantSigned(g: GrantStatement, signature: unknown): boolean {
  try { return typeof signature === 'string' && D.recoverDigestSigner(grantDigest(g), signature) === address(g.wallet); } catch { return false; }
}

// ── What a run may cost ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** The gas a deposit is given. It cannot be estimated before its approval is mined. */
export const SUPPLY_GAS = 1_500_000n;
/** Room over an estimate, and over the price of the moment. The owner's fee ceiling is held against these, and the screen that asks for a ceiling shows the same sum. */
export const withMargin = (estimate: bigint): bigint => estimate * 3n / 2n;
export const maxFeeOf = (gasPrice: bigint, tip: bigint): bigint => gasPrice * 2n + tip;

// ── Whether it still stands ────────────────────────────────────────────────────────────────────────────────────────────────────
export type WalletVerdict = { readonly state: 'ACTIVE' } | { readonly state: 'REVOKED' | 'UNCERTAIN'; readonly reason: string };
/**
 * What Privy says now against what the owner granted. REVOKED only when FloFi's key is off the wallet. Everything else that differs (another signer, another
 * policy, an owner that is not one person) is UNCERTAIN: nothing is signed, and nobody is told it was revoked.
 */
export function walletVerdict(expected: { readonly wallet: string; readonly signerId: string; readonly policyId: string; readonly policy: AutomationWalletPolicy }, wallet: WalletFacts, owner: OwnerFacts | null,
  policy: PolicyFacts | null): WalletVerdict {
  const differs = (reason: string): WalletVerdict => ({ state: 'UNCERTAIN', reason });
  if (wallet.address.toLowerCase() !== expected.wallet) return differs('AUTOMATION_WALLET_MISMATCH');
  if (!wallet.signers.some(s => s.signerId === expected.signerId)) return { state: 'REVOKED', reason: 'AUTOMATION_SIGNER_REMOVED' };
  // A signer without a policy of its own could sign anything. A second signer is an authority nobody reviewed here.
  const [signer] = wallet.signers;
  if (wallet.signers.length !== 1 || signer!.policyIds.length !== 1 || signer!.policyIds[0] !== expected.policyId) return differs('AUTOMATION_SIGNER_UNEXPECTED');
  if (!wallet.ownerId || !owner || owner.ownerId !== wallet.ownerId || owner.users !== 1 || owner.keys !== 0 || owner.quorums !== 0) return differs('AUTOMATION_WALLET_OWNER_UNEXPECTED');
  // Only the wallet's own owner may change the policy: one the app alone could loosen limits nobody.
  if (!policy || policy.policyId !== expected.policyId || policy.ownerId !== wallet.ownerId) return differs('AUTOMATION_POLICY_OWNER_UNEXPECTED');
  return samePolicy(policy, expected.policy) ? { state: 'ACTIVE' } : differs('AUTOMATION_POLICY_CHANGED');
}
