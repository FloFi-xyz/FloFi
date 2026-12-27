// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-002 (ADR-0012, swaps): the one swap an automation wallet may sign on an EVM network, Uniswap v3 `exactInputSingle` on the pinned SwapRouter02,
 * and how a policy that reads named arguments can limit it.
 *
 * The router takes its arguments in a struct, and Privy documents `function.argument` for calldata and nothing about a field inside a struct. Every field of this struct is static, so the ABI
 * encodes it exactly as the same seven arguments side by side: the bytes are the same and only the four-byte selector differs. The policy therefore names a function with those seven arguments
 * whose selector IS the router's (`FLAT`). Nothing undocumented is assumed: a decoder that reads the ABI it is given finds the function by its selector and the arguments in their places. One that does
 * not finds no function, no condition holds, and the request is refused. `automation-wallet.pg.test.ts` holds the two encodings against each other.
 *
 * What the policy fixes: router, network, both tokens, who receives, the amount, and the least that may be received. The last one is what makes the others worth something: without it a key could
 * swap at any price. The pool is not fixed. The router only reaches pools of the pinned factory for this exact pair, and each run takes the one that pays most.
 *
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-003, the FloFi fee: the swap of the net amount and the fee's own two router calls, in the router's `multicall(uint256,bytes[])`, as a manual swap
 * pays it (`encodeSwapWithPlatformFee`). One transaction: a swap that fails pays no fee, and a fee never moves alone. A list of encoded calls is not something a policy can read, so this is not a
 * list to it. Their number, places and lengths are fixed, and each call starts 28 bytes into a word, which ends its length and its selector together at the end of one word and leaves every
 * argument whole in the next ones. Seen so, the whole of it is a row of plain words, which the policy names (`FEE_SHAPES`, again under a name whose selector is the router's) and holds one by one:
 * nothing can be added, taken out, repeated or sent elsewhere. Only the pool, a higher minimum and an earlier deadline are left to the run.
 */
import { UNISWAP_V3_ARBITRUM, UNISWAP_V3_BASE, UNISWAP_V3_ETHEREUM, uniswapV3PoolAddress } from '@defi-workflow-engine/action-registry';
import { erc7710 } from '@defi-workflow-engine/reference-compiler';
import { platformFeeAmounts } from '../platform-fee/policy.ts';

const D = erc7710;
/** The FloFi fee of one run, inside its swap: how much of what is sold, to which treasury, under which policy. */
export type SwapFee = { readonly policyId: string; readonly treasury: string; readonly amount: string };
/**
 * `amount` and `minimum` are native units, addresses lowercase. `native`: the amount is ETH, sent with the call, and `tokenIn` is the wrapped ether the router turns it into. `amount` is all that leaves
 * the wallet: with a `fee`, the swap is of the rest (`netOf`), and `minimum` is what that rest has to bring.
 */
export type SwapCall = { readonly kind: 'UNISWAP_V3_SWAP'; readonly router: string; readonly tokenIn: string; readonly tokenOut: string; readonly recipient: string; readonly amount: string; readonly minimum: string; readonly native: boolean; readonly fee?: SwapFee };
export const netOf = (call: Pick<SwapCall, 'amount' | 'fee'>): bigint => BigInt(call.amount) - BigInt(call.fee?.amount ?? 0);
/** A fee that is the canonical one of exactly this amount, to an address that is no part of the swap. */
export const feeFits = (call: Omit<SwapCall, 'minimum' | 'fee'>, fee: SwapFee): boolean => /^0x[0-9a-f]{40}$/.test(fee.treasury) && !/^0x0{39}[0-2]$/.test(fee.treasury) &&
  ![call.recipient, call.router, call.tokenIn, call.tokenOut].includes(fee.treasury) && BigInt(fee.amount) > 0n && platformFeeAmounts(BigInt(call.amount), 'DEDUCTED').fee === BigInt(fee.amount);
export type SwapVenue = { readonly router: string; readonly quoter: string; readonly factory: string; readonly poolInitCodeHash: string; readonly weth: string; readonly fees: readonly number[] };
const venue = (p: typeof UNISWAP_V3_BASE | typeof UNISWAP_V3_ETHEREUM | typeof UNISWAP_V3_ARBITRUM): SwapVenue => Object.freeze({ router: p.router, quoter: p.quoter, factory: p.factory, poolInitCodeHash: p.poolInitCodeHash, weth: p.weth, fees: p.feeTiers.map(t => t.fee) });
export const SWAP_VENUES: Readonly<Record<string, SwapVenue>> = Object.freeze({ [UNISWAP_V3_BASE.chain]: venue(UNISWAP_V3_BASE), [UNISWAP_V3_ETHEREUM.chain]: venue(UNISWAP_V3_ETHEREUM), [UNISWAP_V3_ARBITRUM.chain]: venue(UNISWAP_V3_ARBITRUM) });
const SWAP_VENUE_FEES: ReadonlySet<number> = new Set(Object.values(SWAP_VENUES).flatMap(v => v.fees));
export const NATIVE_ETHER = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';

/** Found by search: the only thing it stands for is that its selector, with these seven types, is `0x04e45aaf`. */
export const FLAT = 'exactInputSingle_7qks9r0';
const FIELDS = [{ name: 'tokenIn', type: 'address' }, { name: 'tokenOut', type: 'address' }, { name: 'fee', type: 'uint24' }, { name: 'recipient', type: 'address' }, { name: 'amountIn', type: 'uint256' }, { name: 'amountOutMinimum', type: 'uint256' }, { name: 'sqrtPriceLimitX96', type: 'uint160' }] as const;
export const FLAT_SIGNATURE = `${FLAT}(${FIELDS.map(f => f.type).join(',')})`;
export const SWAP_ABI: readonly unknown[] = Object.freeze([{ type: 'function', name: FLAT, stateMutability: 'payable', inputs: FIELDS, outputs: [{ name: 'amountOut', type: 'uint256' }] }]);

const word = (v: bigint) => v.toString(16).padStart(64, '0'), addr = (a: string) => a.slice(2).padStart(64, '0');
// ── The swap with its fee ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** The end of a call's length and the whole of its selector, in one word. */
const head = (bytes: number, method: string): bigint => BigInt(bytes) << 32n | BigInt(method);
const PULL = '0xf2d5d56b', SWEEP = '0xdf2ab5bb', WRAP = '0x1c58db4f', UNWRAP = '0x49404b7c';
export const FEE_MULTICALL = '0x5ae401dc';
/** `eq`: the grant fixes it. The other three are the run's: any pool of the pair, at least the owner's minimum, at most the grant's last instant. */
export type FeeWord = { readonly name: string; readonly type: 'address' | 'uint256'; readonly is: 'eq' | 'pool' | 'minimum' | 'deadline'; readonly value: string | bigint };
type FeeSwap = SwapCall & { readonly fee: SwapFee };
const fixed = (name: string, value: bigint): FeeWord => ({ name, type: 'uint256', is: 'eq', value }), at = (name: string, value: string): FeeWord => ({ name, type: 'address', is: 'eq', value });
/** The one list the bytes, the ABI and the policy are all made from. */
export function feeWords(call: FeeSwap, run: { readonly pool: number; readonly minimum: bigint; readonly deadline: bigint }): readonly FeeWord[] {
  const fee = BigInt(call.fee.amount);
  return [{ name: 'deadline', type: 'uint256', is: 'deadline', value: run.deadline }, fixed('list', 64n), fixed('count', 3n), fixed('first', 124n), fixed('second', 412n), fixed('third', call.native ? 508n : 540n), fixed('gap0', 0n),
    fixed('swap', head(228, D.EXACT_INPUT_SINGLE_METHOD)), at('tokenIn', call.tokenIn), at('tokenOut', call.tokenOut), { name: 'pool', type: 'uint256', is: 'pool', value: BigInt(run.pool) }, at('recipient', call.recipient),
    fixed('amountIn', netOf(call)), { name: 'amountOutMinimum', type: 'uint256', is: 'minimum', value: run.minimum }, fixed('sqrtPriceLimitX96', 0n), fixed('gap1', 0n),
    ...call.native ? [fixed('wrap', head(36, WRAP)), fixed('wrapAmount', fee), fixed('gap2', 0n), fixed('unwrap', head(68, UNWRAP)), fixed('feeAmount', fee), at('treasury', call.fee.treasury)]
      : [fixed('pull', head(68, PULL)), at('pullToken', call.tokenIn), fixed('pullAmount', fee), fixed('gap2', 0n), fixed('sweep', head(100, SWEEP)), at('sweepToken', call.tokenIn), fixed('feeAmount', fee), at('treasury', call.fee.treasury)]];
}
/** Found by search, like `FLAT`: with the types of their words, the selector of both is the router's `multicall(uint256,bytes[])`. */
export const FEE_SHAPES = Object.freeze({ erc20: 'swapWithFee_wre1ddr1', native: 'swapEthWithFee_5o1qxgr1' });
export const feeShape = (call: SwapCall): string => call.native ? FEE_SHAPES.native : FEE_SHAPES.erc20;
export const feeAbi = (call: FeeSwap): readonly unknown[] => [{ type: 'function', name: feeShape(call), stateMutability: 'payable', inputs: feeWords(call, { pool: 0, minimum: 0n, deadline: 0n }).map(({ name, type }) => ({ name, type })), outputs: [] }];
export const feeSignature = (call: FeeSwap): string => `${feeShape(call)}(${feeWords(call, { pool: 0, minimum: 0n, deadline: 0n }).map(w => w.type).join(',')})`;
export const withFee = (call: SwapCall): call is FeeSwap => call.fee !== undefined;

const dataOf = (call: SwapCall, fee: number, minimum: bigint, deadline: bigint): string => withFee(call)
  ? FEE_MULTICALL + feeWords(call, { pool: fee, minimum, deadline }).map(w => typeof w.value === 'string' ? addr(w.value) : word(w.value)).join('')
  : D.workflowCallData({ kind: 'UNISWAP_V3_EXACT_INPUT_SINGLE', router: call.router, tokenIn: call.tokenIn, tokenOut: call.tokenOut, fee, amountIn: BigInt(call.amount), amountOutMinimum: minimum }, call.recipient).data;
const valueOf = (call: SwapCall): bigint => call.native ? BigInt(call.amount) : 0n;
/** The router call of one run: the scope's own terms, the pool of the moment, and a minimum never below the owner's. `deadline`, in Unix seconds, is part of the call only where there is a fee. */
export function encodeSwap(call: SwapCall, fee: number, minimum: bigint, deadline: bigint): { readonly to: string; readonly data: string; readonly method: 'swap'; readonly value: bigint } {
  if (minimum < BigInt(call.minimum)) throw new Error('SWAP_BELOW_MINIMUM');
  if (withFee(call) && (!feeFits(call, call.fee) || !SWAP_VENUE_FEES.has(fee) || deadline <= 0n)) throw new Error('PLATFORM_FEE_CHANGED');
  return { to: call.router, method: 'swap', value: valueOf(call), data: dataOf(call, fee, minimum, deadline) };
}
/**
 * What signed or prepared bytes ask of the router, when they are this grant's swap in everything the owner fixed; null when they are anything else. `deadline` is null for a swap without one.
 * The fee is the grant's, whatever FloFi charges by now: a swap already sent is settled for what it was. Whether it may still be signed or sent is `feeProblem`'s to say.
 */
export function readSwap(call: SwapCall, tx: { readonly to: string; readonly data: string; readonly value: bigint }): { readonly fee: number; readonly minimum: bigint; readonly deadline: bigint | null } | null {
  const words = (tx.data.slice(10).match(/.{64}/g) ?? []).map(w => /^[0-9a-f]{64}$/.test(w) ? BigInt('0x' + w) : -1n);
  const names = withFee(call) ? feeWords(call, { pool: 0, minimum: 0n, deadline: 0n }).map(w => w.is) : ['eq', 'eq', 'pool', 'eq', 'eq', 'minimum', 'eq'];
  if (tx.data.length !== 10 + names.length * 64 || words.length !== names.length) return null;
  const of = (is: string) => words[names.indexOf(is)]!, fee = Number(of('pool')), minimum = of('minimum'), deadline = withFee(call) ? of('deadline') : null;
  if (withFee(call) && (!SWAP_VENUE_FEES.has(fee) || deadline! <= 0n) || minimum < BigInt(call.minimum)) return null;
  try { return call.router === tx.to && valueOf(call) === tx.value && dataOf(call, fee, minimum, deadline ?? 1n) === tx.data ? { fee, minimum, deadline } : null; } catch { return null; }
}
/** What a node says the router would answer: the amount bought, alone or as the first of the multicall's three results. Null for any other answer. */
export function boughtIn(call: SwapCall, answer: string): bigint | null {
  if (!withFee(call)) return /^0x[0-9a-f]{64}$/i.test(answer) ? BigInt(answer) : null;
  try {
    const [results] = D.abiDecode([{ array: 'bytes' }], D.bytesOf(answer)) as [string[]];
    return results.length === 3 && /^0x[0-9a-f]{64}$/i.test(results[0]!) ? BigInt(results[0]!) : null;
  } catch { return null; }
}
/** QuoterV2 `quoteExactInputSingle`, read-only, of what is really swapped. */
export const quoteCall = (call: SwapCall, fee: number): string => D.selectorOf('quoteExactInputSingle((address,address,uint256,uint24,uint160))') + addr(call.tokenIn) + addr(call.tokenOut) + word(netOf(call)) + word(BigInt(fee)) + word(0n);
export const poolOf = (v: SwapVenue, call: SwapCall, fee: number): string => uniswapV3PoolAddress(v.factory, v.poolInitCodeHash, call.tokenIn, call.tokenOut, fee);
/** The least this run accepts: the fresh quote less the slippage of the automation, and never less than the owner's own minimum. Null: the market is below it now. */
export function minimumOf(call: Pick<SwapCall, 'minimum'>, quoted: bigint, slippageBps: number): bigint | null {
  const floor = BigInt(call.minimum), least = (quoted * BigInt(10_000 - slippageBps) + 9_999n) / 10_000n;
  return quoted < floor || least <= 0n ? null : least > floor ? least : floor;
}
/** Where the price of a pool ends. A swap that gets there ran out of liquidity: it took a part of the amount and says nothing about it. */
const EMPTIED: ReadonlySet<bigint> = new Set([4295128740n, 1461446703485210103287273052203988822378723970341n]);
/**
 * The pool of the pair that pays most for this amount now, or null when none can fill it. A pool that is not there reverts and is not a candidate, and neither is one that would only take a part. A
 * node that did not answer is not a pool that cannot: that is thrown on, because a price nobody read is not a price.
 */
export async function bestQuote(rpc: (method: string, params: readonly unknown[]) => Promise<unknown>, chain: string, swap: SwapCall): Promise<{ readonly fee: number; readonly out: bigint } | null> {
  const v = SWAP_VENUES[chain];
  if (!v) return null;
  const quotes = await Promise.all(v.fees.map(async fee => {
    let answer: string;
    try { answer = String(await rpc('eth_call', [{ to: v.quoter, data: quoteCall(swap, fee) }, 'latest'])); }
    catch (cause) { if (cause instanceof Error && /revert|out of gas|invalid opcode/i.test(cause.message)) return null; throw new Error('DELEGATION_RPC_UNAVAILABLE', { cause }); }
    // amountOut, sqrtPriceX96After, initializedTicksCrossed, gasEstimate
    if (!/^0x[0-9a-f]{256}$/i.test(answer)) throw new Error('DELEGATION_RPC_UNAVAILABLE');
    return EMPTIED.has(BigInt('0x' + answer.slice(66, 130))) ? null : { fee, out: BigInt(answer.slice(0, 66)) };
  }));
  return quotes.reduce<{ readonly fee: number; readonly out: bigint } | null>((best, q) => q && q.out > 0n && (!best || q.out > best.out) ? q : best, null);
}
