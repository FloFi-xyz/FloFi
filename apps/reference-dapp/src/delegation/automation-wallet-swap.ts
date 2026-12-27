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
 */
import { UNISWAP_V3_ARBITRUM, UNISWAP_V3_BASE, UNISWAP_V3_ETHEREUM, uniswapV3PoolAddress } from '@defi-workflow-engine/action-registry';
import { erc7710 } from '@defi-workflow-engine/reference-compiler';

const D = erc7710;
/** `amount` and `minimum` are native units, addresses lowercase. `native`: the amount is ETH, sent with the call, and `tokenIn` is the wrapped ether the router turns it into. */
export type SwapCall = { readonly kind: 'UNISWAP_V3_SWAP'; readonly router: string; readonly tokenIn: string; readonly tokenOut: string; readonly recipient: string; readonly amount: string; readonly minimum: string; readonly native: boolean };
export type SwapVenue = { readonly router: string; readonly quoter: string; readonly factory: string; readonly poolInitCodeHash: string; readonly weth: string; readonly fees: readonly number[] };
const venue = (p: typeof UNISWAP_V3_BASE | typeof UNISWAP_V3_ETHEREUM | typeof UNISWAP_V3_ARBITRUM): SwapVenue => Object.freeze({ router: p.router, quoter: p.quoter, factory: p.factory, poolInitCodeHash: p.poolInitCodeHash, weth: p.weth, fees: p.feeTiers.map(t => t.fee) });
export const SWAP_VENUES: Readonly<Record<string, SwapVenue>> = Object.freeze({ [UNISWAP_V3_BASE.chain]: venue(UNISWAP_V3_BASE), [UNISWAP_V3_ETHEREUM.chain]: venue(UNISWAP_V3_ETHEREUM), [UNISWAP_V3_ARBITRUM.chain]: venue(UNISWAP_V3_ARBITRUM) });
export const NATIVE_ETHER = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';

/** Found by search: the only thing it stands for is that its selector, with these seven types, is `0x04e45aaf`. */
export const FLAT = 'exactInputSingle_7qks9r0';
const FIELDS = [{ name: 'tokenIn', type: 'address' }, { name: 'tokenOut', type: 'address' }, { name: 'fee', type: 'uint24' }, { name: 'recipient', type: 'address' }, { name: 'amountIn', type: 'uint256' }, { name: 'amountOutMinimum', type: 'uint256' }, { name: 'sqrtPriceLimitX96', type: 'uint160' }] as const;
export const FLAT_SIGNATURE = `${FLAT}(${FIELDS.map(f => f.type).join(',')})`;
export const SWAP_ABI: readonly unknown[] = Object.freeze([{ type: 'function', name: FLAT, stateMutability: 'payable', inputs: FIELDS, outputs: [{ name: 'amountOut', type: 'uint256' }] }]);

const word = (v: bigint) => v.toString(16).padStart(64, '0'), addr = (a: string) => a.slice(2).padStart(64, '0');
/** The router call of one run: the scope's own terms, the pool of the moment, and a minimum never below the owner's. */
export function encodeSwap(call: SwapCall, fee: number, minimum: bigint): { readonly to: string; readonly data: string; readonly method: 'swap'; readonly value: bigint } {
  if (minimum < BigInt(call.minimum)) throw new Error('SWAP_BELOW_MINIMUM');
  return { to: call.router, method: 'swap', value: call.native ? BigInt(call.amount) : 0n,
    data: D.workflowCallData({ kind: 'UNISWAP_V3_EXACT_INPUT_SINGLE', router: call.router, tokenIn: call.tokenIn, tokenOut: call.tokenOut, fee, amountIn: BigInt(call.amount), amountOutMinimum: minimum }, call.recipient).data };
}
/** What signed or prepared bytes ask of the router, when they are this grant's swap in everything the owner fixed; null when they are anything else. */
export function readSwap(call: SwapCall, tx: { readonly to: string; readonly data: string; readonly value: bigint }): { readonly fee: number; readonly minimum: bigint } | null {
  const words = tx.data.slice(10).match(/.{64}/g) ?? [];
  if (tx.data.length !== 10 + 7 * 64 || words.length !== 7) return null;
  const fee = Number(BigInt('0x' + words[2]!)), minimum = BigInt('0x' + words[5]!);
  try { const same = encodeSwap(call, fee, minimum); return same.to === tx.to && same.data === tx.data && same.value === tx.value ? { fee, minimum } : null; } catch { return null; }
}
/** QuoterV2 `quoteExactInputSingle`, read-only. */
export const quoteCall = (call: SwapCall, fee: number): string => D.selectorOf('quoteExactInputSingle((address,address,uint256,uint24,uint160))') + addr(call.tokenIn) + addr(call.tokenOut) + word(BigInt(call.amount)) + word(BigInt(fee)) + word(0n);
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
