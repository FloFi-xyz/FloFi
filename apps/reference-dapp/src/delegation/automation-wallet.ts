// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 (ADR-0012): the automation wallet, the one mechanism behind "Automatic within limits". Swaps are in `automation-wallet-swap.ts`, Solana in
 * `automation-wallet-solana.ts` (BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-002).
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
import { AAVE_V3_LENDING_PROFILES, solanaTokenOn, type AaveLendingProfile } from '@defi-workflow-engine/action-registry';
import { eip712, erc7710, verifyEd25519 } from '@defi-workflow-engine/reference-compiler';
import { resolveNetworkAsset } from '../domain/asset-catalogs.ts';
import { canonicalJson, domainDigest } from './canonical.ts';
import type { StepRequirement, WorkflowRequirement } from './steps.ts';
import { feeAbi, feeFits, feeShape, feeWords, FLAT, NATIVE_ETHER, SWAP_ABI, SWAP_VENUES, withFee, type SwapCall, type SwapFee } from './automation-wallet-swap.ts';
import { isSolanaCall, SOL_MINT, SOLANA_CHAIN, solanaAsset, solanaRecipient, solanaRules, type SolanaCall, type SolanaCondition } from './automation-wallet-solana.ts';
import { nativeCoinOf } from '../domain/network-registry.ts';

const D = erc7710;
const fail = (code: string): never => { throw new Error(code); };
/** One mechanism: a wallet of the owner at Privy under a policy they own. The name is from its first version, which was EVM alone; it is stored and signed, so it stays. A grant's `chain` says which kind of wallet it is. */
export const AUTOMATION_WALLET = 'EVM_PRIVY_AUTOMATION_WALLET_V1' as const;
/** The EVM mainnets this mechanism is implemented for: the ones with an Aave V3 market in the registry, whose reserves are also the tokens it can move. */
export const AUTOMATION_WALLET_CHAINS: readonly string[] = Object.freeze(['eip155:1', 'eip155:8453', 'eip155:42161']);
export const isSolana = (chain: string): boolean => chain === SOLANA_CHAIN;
/** What pays the network fee, and how many decimals its amounts have. */
export const feeAsset = (chain: string): { readonly symbol: string; readonly decimals: number } => { const coin = nativeCoinOf(chain) ?? fail('AUTOMATION_WALLET_CHAIN_UNSUPPORTED'); return { symbol: coin.symbol, decimals: coin.decimals }; };
/** One wallet written the way its network compares it. */
export const walletKey = (chain: string, value: string): string => isSolana(chain) ? value : value.toLowerCase();

/** One exact call the wallet may sign. Amounts are native units, addresses lowercase. */
export type AutomationWalletCall =
  | { readonly kind: 'ERC20_TRANSFER'; readonly token: string; readonly recipient: string; readonly amount: string }
  | { readonly kind: 'ERC20_APPROVE'; readonly token: string; readonly spender: string; readonly amount: string }
  | { readonly kind: 'AAVE_V3_SUPPLY'; readonly pool: string; readonly asset: string; readonly amount: string; readonly onBehalfOf: string }
  | SwapCall | SolanaCall;
/** What this deployment runs from automation wallets: the networks, and whether swaps are turned on (BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-002; off unless said). */
export type AutomationWalletServe = { readonly chains: readonly string[]; readonly swaps?: boolean };
/** What one step needs of its automation wallet. `recipient`: who ends up with the value (the payee, or the owner's own wallet, which Aave credits and a swap pays). */
export type AutomationWalletNeed = { readonly kind: 'AUTOMATION_WALLET_CALLS'; readonly asset: string; readonly amount: bigint; readonly recipient: string;
  readonly calls: readonly AutomationWalletCall[] };
/** What one grant covers: one workflow, by its hash, and nothing another automation could use. Immutable once stored. */
export type AutomationWalletScope = { readonly mechanism: typeof AUTOMATION_WALLET; readonly kind: 'AUTOMATION_WALLET'; readonly chain: string; readonly workflowHash: string;
  readonly calls: readonly AutomationWalletCall[]; /** Highest network fee of one execution, in wei or lamports, every transaction of it added up. */ readonly maxNetworkFee: string;
  /** Solana only: the wallet itself, because what it may touch there is named by its own token accounts. */ readonly wallet?: string;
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
 * and a swap pays it, and no other, so what the wallet spends comes back to the owner. `minimum`: the least one swap may bring, in native units of what is bought, which only the owner can say.
 * `fee`: the FloFi fee an EVM swap carries, null where none is collected. Whether it is still the one of now is asked apart (`automation-wallet-fee.ts`).
 */
export function automationWalletNeed(step: StepRequirement, owner: string, serve: AutomationWalletServe, minimum: string | null = null, fee: SwapFee | null = null): AutomationWalletCapability {
  const refuse = (code: string): AutomationWalletCapability => ({ ok: false, code });
  if (step.namespace === 'solana') return solanaNeed(step, owner, serve, minimum);
  if (step.namespace !== 'eip155') return refuse('AUTOMATION_WALLET_EVM_ONLY');
  if (!AUTOMATION_WALLET_CHAINS.includes(step.chain)) return refuse('AUTOMATION_WALLET_CHAIN_UNSUPPORTED');
  if (!serve.chains.includes(step.chain)) return refuse('AUTOMATION_WALLET_CHAIN_OFF');
  if (step.action === 'swap') return swapNeed(step, owner, serve, minimum, fee);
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
/**
 * A swap of two registered tokens, or of ETH into one, on the pinned router and into the owner's wallet. Buying ETH itself is refused: the router hands over wrapped ether, and unwrapping it takes
 * another shape of call, which no policy here has. The owner chooses WETH, and nothing is swapped for something else.
 */
function swapNeed(step: StepRequirement, owner: string, serve: AutomationWalletServe, minimum: string | null, fee: SwapFee | null): AutomationWalletCapability {
  const refuse = (code: string): AutomationWalletCapability => ({ ok: false, code });
  if (!serve.swaps) return refuse('AUTOMATION_WALLET_SWAPS_OFF');
  const venue = SWAP_VENUES[step.chain], [input] = step.inputs, [output] = step.outputs, bps = step.slippageBps;
  // A WETH9 conversion is priced by nothing and has its own calls; `uniswap.v3` is what the engine names the router's pools.
  if (!venue || step.adapterId !== 'uniswap.v3' || step.inputs.length !== 1 || step.outputs.length !== 1 || !input || !output || input.amount <= 0n || bps === null) return refuse('AUTOMATION_WALLET_ACTION_UNSUPPORTED');
  if (bps < 1 || bps > 1_000) return refuse('AUTOMATION_WALLET_SLIPPAGE');
  if (output.address === NATIVE_ETHER) return refuse('AUTOMATION_WALLET_NATIVE_OUTPUT');
  const native = input.address === NATIVE_ETHER, bought = automationReserve(step.chain, output.address), sold = automationReserve(step.chain, native ? venue.weth : input.address);
  if (!sold || sold.decimals !== input.decimals || !bought || bought.decimals !== output.decimals) return refuse('AUTOMATION_WALLET_PAIR_UNSUPPORTED');
  if (sold.asset === bought.asset) return refuse('AUTOMATION_WALLET_ACTION_UNSUPPORTED');
  if (minimum === null || !/^[1-9][0-9]{0,77}$/.test(minimum)) return refuse('MANIFEST_MINIMUM_REQUIRED');
  const amount = input.amount.toString(), swap: SwapCall = { kind: 'UNISWAP_V3_SWAP', router: venue.router, tokenIn: sold.asset, tokenOut: bought.asset, recipient: owner.toLowerCase(), amount, minimum, native, ...fee ? { fee } : {} };
  if (fee && !feeFits(swap, fee)) return refuse('PLATFORM_FEE_CHANGED');
  return { ok: true, need: { kind: 'AUTOMATION_WALLET_CALLS', asset: input.address, amount: input.amount, recipient: swap.recipient,
    calls: native ? [swap] : [{ kind: 'ERC20_APPROVE', token: sold.asset, spender: venue.router, amount }, swap] } };
}
/** The same on Solana: a payment of SOL or a listed token to one wallet, or a swap through Jupiter that ends in the owner's own wallet. */
function solanaNeed(step: StepRequirement, owner: string, serve: AutomationWalletServe, minimum: string | null): AutomationWalletCapability {
  const refuse = (code: string): AutomationWalletCapability => ({ ok: false, code }), [input] = step.inputs;
  if (!isSolana(step.chain)) return refuse('AUTOMATION_WALLET_CHAIN_UNSUPPORTED');
  if (!serve.chains.includes(step.chain)) return refuse('AUTOMATION_WALLET_EVM_ONLY');
  if (step.action !== 'transfer' && step.action !== 'swap') return refuse('AUTOMATION_WALLET_ACTION_UNSUPPORTED');
  if (step.action === 'swap' && !serve.swaps) return refuse('AUTOMATION_WALLET_SWAPS_OFF');
  if (step.inputs.length !== 1 || !input || input.amount <= 0n || input.amount >= 1n << 64n) return refuse('AUTOMATION_WALLET_ACTION_UNSUPPORTED');
  const spent = solanaAsset(input.address, input.decimals), amount = input.amount.toString(), need = (recipient: string, call: SolanaCall): AutomationWalletCapability => ({ ok: true, need: { kind: 'AUTOMATION_WALLET_CALLS', asset: input.address, amount: input.amount, recipient, calls: [call] } });
  if (step.action === 'transfer') {
    // SOL and its wrapped token share an address here, and are not the same payment: the workflow says which one it is.
    if (!spent || step.adapterId !== (spent.mint === SOL_MINT ? 'solana.system-transfer' : 'solana.spl-transfer')) return refuse('AUTOMATION_WALLET_ASSET_UNSUPPORTED');
    const to = solanaRecipient((step.strategy as { readonly recipient?: unknown }).recipient);
    if (!to || to === spent.mint) return refuse('AUTOMATION_PLAN_RECIPIENT_REQUIRED');
    return need(to, spent.mint === SOL_MINT ? { kind: 'SOL_TRANSFER', recipient: to, amount } : { kind: 'SPL_TRANSFER', mint: spent.mint, decimals: spent.decimals, recipient: to, amount });
  }
  const [output] = step.outputs, bought = output && solanaAsset(output.address, output.decimals), bps = step.slippageBps, home = solanaRecipient(owner);
  if (step.adapterId !== 'jupiter.swap-v2' || step.outputs.length !== 1 || bps === null || !home) return refuse('AUTOMATION_WALLET_ACTION_UNSUPPORTED');
  if (bps < 1 || bps > 1_000) return refuse('AUTOMATION_WALLET_SLIPPAGE');
  if (!spent || !bought || spent.mint === bought.mint) return refuse('AUTOMATION_WALLET_PAIR_UNSUPPORTED');
  if (minimum === null || !/^[1-9][0-9]{0,18}$/.test(minimum)) return refuse('MANIFEST_MINIMUM_REQUIRED');
  return need(home, { kind: 'JUPITER_SWAP', inputMint: spent.mint, outputMint: bought.mint, recipient: home, amount, minimum, slippageBps: bps });
}
/** The least a grant's swap may bring, as its owner fixed it; null for what is not a swap. */
export const minimumOfCalls = (calls: readonly AutomationWalletCall[]): string | null => { const last = calls.at(-1); return last && 'minimum' in last ? last.minimum : null; };
/** The FloFi fee a grant's swap carries, as its owner accepted it; null for what carries none. */
export const feeOfCalls = (calls: readonly AutomationWalletCall[]): SwapFee | null => { const last = calls.at(-1); return last?.kind === 'UNISWAP_V3_SWAP' ? last.fee ?? null : null; };
/** One automation, one wallet, one step: with a second step, what the first one leaves would need limits of its own. */
export function automationWalletWorkflow(requirement: WorkflowRequirement, owner: string, serve: AutomationWalletServe, minimum: string | null = null, fee: SwapFee | null = null): AutomationWalletCapability {
  const [step] = requirement.steps;
  return requirement.steps.length !== 1 || !step ? { ok: false, code: 'AUTOMATION_WALLET_ONE_STEP_ONLY' } : automationWalletNeed(step, owner, serve, minimum, fee);
}
/** A token as a person reads it. `native`: it is the network's own coin, which is also what pays the fees. */
export type ScopeAsset = { readonly address: string; readonly symbol: string; readonly decimals: number; readonly native: boolean };
const listed = (chain: string, at: string): ScopeAsset | null => {
  if (isSolana(chain)) { const token = solanaTokenOn(chain, at); return token && { address: at, symbol: token.symbol, decimals: token.decimals, native: at === SOL_MINT }; }
  const reserve = automationReserve(chain, at);
  // By the name its network's catalog gives this contract, as in the manifest: Aave calls Arbitrum's USDT0 by another.
  return reserve && { address: reserve.asset, symbol: resolveNetworkAsset(chain, { address: reserve.asset })?.symbol ?? reserve.symbol, decimals: reserve.decimals, native: false };
};
/** What one run of a grant spends, and how much of it; and what a swap brings, with the least of it. Read from the calls the grant fixed, never from a label. */
export function spentOf(scope: Pick<AutomationWalletScope, 'chain' | 'calls'>): (ScopeAsset & { readonly amount: string }) | null {
  const call = scope.calls.at(-1);
  if (!call) return null;
  const at = call.kind === 'UNISWAP_V3_SWAP' ? call.tokenIn : call.kind === 'JUPITER_SWAP' ? call.inputMint : call.kind === 'SOL_TRANSFER' ? SOL_MINT : call.kind === 'SPL_TRANSFER' ? call.mint : call.kind === 'AAVE_V3_SUPPLY' ? call.asset : call.token;
  const asset: ScopeAsset | null = call.kind === 'UNISWAP_V3_SWAP' && call.native ? { address: NATIVE_ETHER, ...feeAsset(scope.chain), native: true } : listed(scope.chain, at);
  return asset && { ...asset, amount: call.amount };
}
export function boughtOf(scope: Pick<AutomationWalletScope, 'chain' | 'calls'>): (ScopeAsset & { readonly minimum: string }) | null {
  const call = scope.calls.at(-1), asset = call?.kind === 'UNISWAP_V3_SWAP' ? listed(scope.chain, call.tokenOut) : call?.kind === 'JUPITER_SWAP' ? listed(scope.chain, call.outputMint) : null;
  return asset && call && 'minimum' in call ? { ...asset, minimum: call.minimum } : null;
}
export const sameCalls = (a: readonly AutomationWalletCall[], b: readonly AutomationWalletCall[]): boolean => domainDigest('flofi.automation-wallet-calls.v1', a) === domainDigest('flofi.automation-wallet-calls.v1', b);

// ── The calls, as bytes ────────────────────────────────────────────────────────────────────────────────────────────────────────
const word = (v: bigint) => v.toString(16).padStart(64, '0');
const addr = (a: string) => address(a).slice(2).padStart(64, '0');
export type EncodedCall = { readonly to: string; readonly data: string; readonly method: 'transfer' | 'approve' | 'supply' };
/** The contract, or on Solana the program, a call reaches. */
export const targetOf = (call: AutomationWalletCall): string => isSolanaCall(call) ? { SOL_TRANSFER: '11111111111111111111111111111111', SPL_TRANSFER: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', JUPITER_SWAP: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4' }[call.kind] : address(call.kind === 'UNISWAP_V3_SWAP' ? call.router : call.kind === 'AAVE_V3_SUPPLY' ? call.pool : call.token);
/** The bytes of a call the scope fixes whole. A swap is not one: its pool and its minimum belong to the moment (`encodeSwap`). */
export function encodeCall(call: Exclude<AutomationWalletCall, SwapCall | SolanaCall>): EncodedCall {
  const amount = word(BigInt(call.amount));
  if (call.kind === 'ERC20_TRANSFER') return { to: address(call.token), method: 'transfer', data: D.ERC20_TRANSFER_METHOD + addr(call.recipient) + amount };
  if (call.kind === 'ERC20_APPROVE') return { to: address(call.token), method: 'approve', data: D.APPROVE_METHOD + addr(call.spender) + amount };
  return { to: address(call.pool), method: 'supply', data: D.AAVE_V3_SUPPLY_METHOD + addr(call.asset) + amount + addr(call.onBehalfOf) + word(0n) };
}

// ── The policy Privy enforces ──────────────────────────────────────────────────────────────────────────────────────────────────
type AbiInput = { readonly name: string; readonly type: string };
export type PolicyCondition = { readonly field_source: 'ethereum_transaction' | 'ethereum_calldata' | 'system'; readonly field: string; readonly operator: 'eq' | 'lt' | 'lte' | 'gte' | 'in';
  readonly value: string | readonly string[]; readonly abi?: readonly unknown[] };
export type PolicyRule = { readonly name: string; readonly method: 'eth_signTransaction' | 'signTransaction'; readonly action: 'ALLOW'; readonly conditions: readonly (PolicyCondition | SolanaCondition)[] };
export type AutomationWalletPolicy = { readonly version: '1.0'; readonly chain_type: 'ethereum' | 'solana'; readonly name: string; readonly rules: readonly PolicyRule[] };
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
const number = (field: string, operator: 'eq' | 'lte' | 'gte', amount: string, of: readonly unknown[]): PolicyCondition => ({ field_source: 'ethereum_calldata', field, operator, value: BigInt(amount).toString(), abi: of });
const atMost = (field: string, amount: string, of: readonly unknown[]): PolicyCondition => number(field, 'lte', amount, of);
const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);
/**
 * The whole policy of a grant. Every condition of a rule must hold, a request no rule allows is refused, and there is a rule for `eth_signTransaction` alone, so
 * every other thing a wallet can sign is refused too. On Solana the method is `signTransaction` and the rules are per instruction: each one of a transaction needs a rule of its own.
 */
export function policyOf(scope: AutomationWalletScope, grantId: string): AutomationWalletPolicy {
  if (isSolana(scope.chain)) {
    const [call] = scope.calls, last: PolicyCondition = { field_source: 'system', field: 'current_unix_timestamp', operator: 'lt', value: String(seconds(scope.expiresAt)) };
    if (scope.calls.length !== 1 || !call || !isSolanaCall(call) || !scope.wallet) return fail('CREDENTIAL_SCOPE_INVALID');
    return { version: '1.0', chain_type: 'solana', name: `FloFi ${grantId}`, rules: solanaRules(call, scope.wallet).map(r => ({ name: r.name, method: 'signTransaction', action: 'ALLOW', conditions: [...r.conditions, last] })) };
  }
  const chainId = String(chainIdOf(scope.chain)), until = String(seconds(scope.expiresAt));
  const rule = (name: string, to: string, own: readonly PolicyCondition[], value = '0x0'): PolicyRule => ({ name, method: 'eth_signTransaction', action: 'ALLOW', conditions: [
    isAddress('ethereum_transaction', 'to', to), { field_source: 'ethereum_transaction', field: 'chain_id', operator: 'eq', value: chainId },
    { field_source: 'ethereum_transaction', field: 'value', operator: 'eq', value }, ...own, { field_source: 'system', field: 'current_unix_timestamp', operator: 'lt', value: until }] });
  /** With a fee every word of the call is held: the three the run chooses by their bound or the pair, all the others by their value. */
  const feeRule = (call: SwapCall & { readonly fee: SwapFee }): PolicyRule => {
    const abi = feeAbi(call), name = (word: string) => `${feeShape(call)}.${word}`;
    return rule('Swap', call.router, feeWords(call, { pool: 0, minimum: BigInt(call.minimum), deadline: BigInt(until) }).flatMap(w => w.is === 'pool' ? [] : typeof w.value === 'string' ? [isAddress('ethereum_calldata', name(w.name), w.value, abi)]
      : [number(name(w.name), w.is === 'minimum' ? 'gte' : w.is === 'deadline' ? 'lte' : 'eq', w.value.toString(), abi)]), call.native ? `0x${BigInt(call.amount).toString(16)}` : '0x0');
  };
  return { version: '1.0', chain_type: 'ethereum', name: `FloFi ${grantId}`, rules: scope.calls.map(call =>
    isSolanaCall(call) ? fail('CREDENTIAL_SCOPE_INVALID') : call.kind === 'ERC20_TRANSFER' ? rule('Send', call.token, [isAddress('ethereum_calldata', 'transfer.to', call.recipient, TRANSFER_ABI), atMost('transfer.amount', call.amount, TRANSFER_ABI)])
      : call.kind === 'ERC20_APPROVE' ? rule('Approve', call.token, [isAddress('ethereum_calldata', 'approve.spender', call.spender, APPROVE_ABI), atMost('approve.amount', call.amount, APPROVE_ABI)])
        : call.kind === 'AAVE_V3_SUPPLY' ? rule('Deposit', call.pool, [isAddress('ethereum_calldata', 'supply.asset', call.asset, SUPPLY_ABI), atMost('supply.amount', call.amount, SUPPLY_ABI),
          isAddress('ethereum_calldata', 'supply.onBehalfOf', call.onBehalfOf, SUPPLY_ABI)])
          : withFee(call) ? feeRule(call)
          // ETH sent beyond what is swapped would stay in the router for anyone to take. So with ETH both amounts are the exact one, and never with a price to stop at, which would swap only a part.
          : rule('Swap', call.router, [isAddress('ethereum_calldata', `${FLAT}.tokenIn`, call.tokenIn, SWAP_ABI), isAddress('ethereum_calldata', `${FLAT}.tokenOut`, call.tokenOut, SWAP_ABI), isAddress('ethereum_calldata', `${FLAT}.recipient`, call.recipient, SWAP_ABI),
            number(`${FLAT}.amountIn`, call.native ? 'eq' : 'lte', call.amount, SWAP_ABI), number(`${FLAT}.amountOutMinimum`, 'gte', call.minimum, SWAP_ABI), number(`${FLAT}.sqrtPriceLimitX96`, 'eq', '0', SWAP_ABI)], call.native ? `0x${BigInt(call.amount).toString(16)}` : '0x0')) };
}
export const policyHash = (policy: AutomationWalletPolicy): string => domainDigest('flofi.automation-wallet-policy.v1', policy);

/** What Privy answers about a wallet, its owner and a policy. Every field is read, none is assumed. */
export type WalletFacts = { readonly walletId: string; readonly address: string; readonly ownerId: string | null; readonly signers: readonly { readonly signerId: string; readonly policyIds: readonly string[] }[] };
/** Who controls a wallet or a policy at Privy. `user`: the one person, when it is exactly one. */
export type OwnerFacts = { readonly ownerId: string; readonly users: number; readonly user: string | null; readonly keys: number; readonly quorums: number };
export type PolicyFacts = { readonly policyId: string; readonly ownerId: string | null; readonly version: unknown; readonly chainType: unknown; readonly rules: unknown };
const record = (v: unknown): Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const list = (v: unknown): readonly unknown[] => Array.isArray(v) ? v : [];
/** What an IDL says about reading an instruction: names, order and types. Notes and flags a provider may keep or drop are left out; they decode nothing. */
const idlText = (value: unknown): string => { const { instructions, types } = record(value); return canonicalJson({ instructions: list(instructions).map(i => { const x = record(i); return { name: x.name, discriminator: x.discriminator, accounts: list(x.accounts).map(a => record(a).name), args: list(x.args).map(a => ({ name: record(a).name, type: record(a).type })) }; }),
  types: list(types).map(i => ({ name: record(i).name, type: record(i).type })) }); };
/** One rule as its meaning alone: ids and the order of its conditions say nothing. Anything this does not recognize stays in the text and makes it differ. */
function ruleText(value: unknown): string {
  const r = record(value);
  const conditions = list(r.conditions).map(item => {
    const c = record(item), { field_source, field, operator, value: against, abi: of, idl, ...rest } = c;
    return JSON.stringify([field_source, field, operator, Array.isArray(against) ? [...against].map(String).sort() : against, of === undefined ? null
      : list(of).map(entry => { const f = record(entry), inputs = (x: unknown) => list(x).map(i => [record(i).name ?? '', record(i).type]); return [f.type, f.name, inputs(f.inputs)]; }), rest, ...idl === undefined ? [] : [idlText(idl)]]);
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
/** The same statement as text, for a Solana wallet, which signs messages. The policy has no rule for `signMessage`, so FloFi's key cannot produce it either. */
export function grantMessage(g: GrantStatement): string {
  return ['FloFi automation wallet', '', 'Let FloFi run one automation from this wallet, within its limits, until I revoke it.', '', `Owner: ${g.owner}`, `Automation wallet: ${g.wallet}`, `Permission: ${g.grantId}`, `Workflow: ${g.scope.workflowHash}`,
    `Policy: ${policyHash(policyOf(g.scope, g.grantId))}`, `Policy id: ${g.policyId}`, `Signer id: ${g.signerId}`, `Highest network fee per run (lamports): ${g.scope.maxNetworkFee}`, `Valid until (Unix time): ${seconds(g.scope.expiresAt)}`, `Passkey: ${g.anchor}`].join('\n');
}
export const grantDigest = (g: GrantStatement): string => isSolana(g.scope.chain) ? domainDigest('flofi.automation-wallet-statement.v1', grantMessage(g)) : eip712.hashTypedData(grantTypedData(g));
/** The statement, recomputed from what is stored, and signed by the wallet itself. */
export function grantSigned(g: GrantStatement, signature: unknown): boolean {
  try {
    if (isSolana(g.scope.chain)) return typeof signature === 'string' && /^0x[0-9a-f]{128}$/.test(signature) && verifyEd25519(Uint8Array.from(Buffer.from(signature.slice(2), 'hex')), new TextEncoder().encode(grantMessage(g)), g.wallet);
    return typeof signature === 'string' && D.recoverDigestSigner(grantDigest(g), signature) === address(g.wallet);
  } catch { return false; }
}

// ── What a run may cost ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** The gas a deposit is given. It cannot be estimated before its approval is mined. */
export const SUPPLY_GAS = 1_500_000n;
/** The gas a swap is given where the node cannot run it after its approval (`eth_simulateV1`): a crossing of several ticks, with the parent-chain cost of Arbitrum One. */
export const SWAP_GAS = 1_000_000n;
/** What a swap usually takes, alone and with the FloFi fee in it, for the network fee shown before anyone chooses a ceiling. */
export const SWAP_GAS_USUAL = 180_000n, FEE_SWAP_GAS_USUAL = 220_000n;
/** Room over an estimate, and over the price of the moment. The owner's fee ceiling is held against these, and the screen that asks for a ceiling shows the same sum. */
export const withMargin = (estimate: bigint): bigint => estimate * 3n / 2n;
export const maxFeeOf = (gasPrice: bigint, tip: bigint): bigint => gasPrice * 2n + tip;

// ── Whether it still stands ────────────────────────────────────────────────────────────────────────────────────────────────────
export type WalletVerdict = { readonly state: 'ACTIVE' } | { readonly state: 'REVOKED' | 'UNCERTAIN'; readonly reason: string };
/**
 * What Privy says now against what the owner granted. REVOKED only when FloFi's key is off the wallet. Everything else that differs (another signer, another
 * policy, an owner that is not one person) is UNCERTAIN: nothing is signed, and nobody is told it was revoked.
 */
export function walletVerdict(expected: { readonly chain: string; readonly wallet: string; readonly signerId: string; readonly policyId: string; readonly policy: AutomationWalletPolicy }, wallet: WalletFacts, owner: OwnerFacts | null,
  policy: PolicyFacts | null): WalletVerdict {
  const differs = (reason: string): WalletVerdict => ({ state: 'UNCERTAIN', reason });
  if (walletKey(expected.chain, wallet.address) !== expected.wallet) return differs('AUTOMATION_WALLET_MISMATCH');
  if (!wallet.signers.some(s => s.signerId === expected.signerId)) return { state: 'REVOKED', reason: 'AUTOMATION_SIGNER_REMOVED' };
  // A signer without a policy of its own could sign anything. A second signer is an authority nobody reviewed here.
  const [signer] = wallet.signers;
  if (wallet.signers.length !== 1 || signer!.policyIds.length !== 1 || signer!.policyIds[0] !== expected.policyId) return differs('AUTOMATION_SIGNER_UNEXPECTED');
  if (!wallet.ownerId || !owner || owner.ownerId !== wallet.ownerId || owner.users !== 1 || owner.keys !== 0 || owner.quorums !== 0) return differs('AUTOMATION_WALLET_OWNER_UNEXPECTED');
  // Only the wallet's own owner may change the policy: one the app alone could loosen limits nobody.
  if (!policy || policy.policyId !== expected.policyId || policy.ownerId !== wallet.ownerId) return differs('AUTOMATION_POLICY_OWNER_UNEXPECTED');
  return samePolicy(policy, expected.policy) ? { state: 'ACTIVE' } : differs('AUTOMATION_POLICY_CHANGED');
}
