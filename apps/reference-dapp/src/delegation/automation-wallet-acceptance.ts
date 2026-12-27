// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-003: what a deployment's owner asks Privy before automatic swaps are turned on (docs/deploy/AUTOMATION-WALLETS.md §4). It prints the exact policy FloFi would
 * create for one swap with the FloFi fee, and the unsigned transactions Privy has to sign (ALLOW) or refuse (DENY) under it, each a single change of the good one. It reads no variable, no key and no
 * network, and it sends nothing. The owner runs the cases in an app and with a wallet of their own, which must hold nothing: what Privy signs is a valid transaction.
 *
 *   node --experimental-strip-types src/delegation/automation-wallet-acceptance.ts <chain> <sold token, or ETH> <bought token> <amount> <minimum> <owner> <treasury> <last instant>
 *
 * Amounts are native units. From apps/reference-dapp, for 100 USDC on Base: eip155:8453 0x8335…2913 0x4200…0006 100000000 1 0x… 0x… 2026-12-31T00:00:00Z
 */
import { pathToFileURL } from 'node:url';
import { encodeSwapWithPlatformFee, erc7710, type PlatformFeeSwapArguments } from '@defi-workflow-engine/reference-compiler';
import { PLATFORM_FEE_POLICY_ID, platformFeeAmounts } from '../platform-fee/policy.ts';
import { AUTOMATION_WALLET, chainIdOf, policyHash, policyOf } from './automation-wallet.ts';
import { encodeSwap, feeFits, feeWords, NATIVE_ETHER, SWAP_VENUES, type SwapCall, type SwapFee } from './automation-wallet-swap.ts';

export type AcceptanceCase = { readonly id: string; readonly expect: 'ALLOW' | 'DENY'; readonly transaction: { readonly chain_id: number; readonly to: string; readonly value: string; readonly data: string } };
export type AcceptanceInput = { readonly chain: string; readonly sold: string; readonly bought: string; readonly amount: string; readonly minimum: string; readonly owner: string; readonly treasury: string; readonly expiresAt: string };

export function acceptanceOf(input: AcceptanceInput) {
  const venue = SWAP_VENUES[input.chain], lower = (a: string) => /^0x[0-9a-fA-F]{40}$/.test(a) ? a.toLowerCase() : (() => { throw new Error('ADDRESS_INVALID'); })(), native = input.sold === 'ETH';
  if (!venue) throw new Error('CHAIN_UNSUPPORTED');
  const amount = BigInt(input.amount), last = BigInt(Date.parse(input.expiresAt) / 1000), pool = venue.fees[0]!, stranger = '0x' + 'c0'.repeat(20);
  const call: SwapCall & { readonly fee: SwapFee } = { kind: 'UNISWAP_V3_SWAP', router: venue.router, tokenIn: native ? venue.weth : lower(input.sold), tokenOut: lower(input.bought), recipient: lower(input.owner), amount: amount.toString(), minimum: BigInt(input.minimum).toString(), native,
    fee: { policyId: PLATFORM_FEE_POLICY_ID, treasury: lower(input.treasury), amount: platformFeeAmounts(amount, 'DEDUCTED').fee.toString() } };
  if (!feeFits(call, call.fee) || call.tokenIn === call.tokenOut || BigInt(call.minimum) <= 0n) throw new Error('SWAP_INVALID');
  const policy = policyOf({ mechanism: AUTOMATION_WALLET, kind: 'AUTOMATION_WALLET', chain: input.chain, workflowHash: '0x' + '0'.repeat(64), calls: [...native ? [] : [{ kind: 'ERC20_APPROVE' as const, token: call.tokenIn, spender: call.router, amount: call.amount }], call], maxNetworkFee: '1', validFrom: new Date(0).toISOString(), expiresAt: input.expiresAt }, 'acceptance');
  const least = BigInt(call.minimum), good = encodeSwap(call, pool, least, last), word = (v: bigint) => v.toString(16).padStart(64, '0'), address = (a: string) => a.slice(2).padStart(64, '0'), words = good.data.slice(10).match(/.{64}/g)!;
  const of = (id: string, expect: AcceptanceCase['expect'], patch: Partial<AcceptanceCase['transaction']> = {}): AcceptanceCase => ({ id, expect, transaction: { chain_id: chainIdOf(input.chain), to: good.to, value: '0x' + good.value.toString(16), data: good.data, ...patch } });
  const put = (i: number, v: bigint) => ({ data: good.data.slice(0, 10) + words.map((w, k) => k === i ? word(v) : w).join('') });
  // Every word, one up and one down. Only the pool, a higher minimum and an earlier deadline are the run's to choose.
  const changed = feeWords(call, { pool, minimum: least, deadline: last }).flatMap((w, i) => {
    const value = BigInt('0x' + words[i]!), id = `${String(i).padStart(2, '0')}-${w.name}`;
    return [of(`${id}-up`, w.is === 'pool' || w.is === 'minimum' ? 'ALLOW' : 'DENY', put(i, value + 1n)), ...value > 0n ? [of(`${id}-down`, w.is === 'pool' || w.is === 'deadline' ? 'ALLOW' : 'DENY', put(i, value - 1n))] : []];
  });
  const manual = '0x' + Buffer.from(encodeSwapWithPlatformFee({ tokenIn: call.tokenIn, tokenOut: call.tokenOut, fee: pool as PlatformFeeSwapArguments['fee'], recipient: call.recipient, amountIn: amount - BigInt(call.fee.amount), amountOutMinimum: least, sqrtPriceLimitX96: 0n, deadline: last,
    platformFee: { amount: BigInt(call.fee.amount), treasury: call.fee.treasury }, ...native ? { native: 'INPUT' as const, weth: call.tokenIn } : {} })).toString('hex');
  const plain = erc7710.workflowCallData({ kind: 'UNISWAP_V3_EXACT_INPUT_SINGLE', router: call.router, tokenIn: call.tokenIn, tokenOut: call.tokenOut, fee: pool, amountIn: amount, amountOutMinimum: least }, call.recipient).data;
  const token = (method: string, to: string, value: bigint) => ({ to: native ? venue.weth : call.tokenIn, value: '0x0', data: method + address(to) + word(value) });
  const cases: readonly AcceptanceCase[] = [of('swap-with-fee', 'ALLOW'), ...changed, of('same-calls-in-the-usual-layout', 'DENY', { data: manual }), of('swap-without-fee', 'DENY', { data: plain }), of('empty-multicall', 'DENY', { data: '0x5ae401dc' + word(last) + word(64n) + word(0n) }),
    of('fee-alone', 'DENY', token(erc7710.ERC20_TRANSFER_METHOD, call.fee.treasury, BigInt(call.fee.amount))), of('eth-to-the-treasury', 'DENY', { to: call.fee.treasury, value: '0x1', data: '0x' }), of('another-network', 'DENY', { chain_id: chainIdOf(input.chain) === 1 ? 8453 : 1 }), of('another-contract', 'DENY', { to: stranger }),
    of('more-eth', 'DENY', { value: '0x' + (good.value + 1n).toString(16) }), of('another-spender', 'DENY', token(erc7710.APPROVE_METHOD, stranger, amount)), ...native ? [] : [of('exact-approval', 'ALLOW', token(erc7710.APPROVE_METHOD, call.router, amount)), of('larger-approval', 'DENY', token(erc7710.APPROVE_METHOD, call.router, amount + 1n))]];
  return { network: input.chain, sold: native ? NATIVE_ETHER : call.tokenIn, swapped: (amount - BigInt(call.fee.amount)).toString(), fee: call.fee, policyHash: policyHash(policy), policy, cases };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [chain = '', sold = '', bought = '', amount = '', minimum = '', owner = '', treasury = '', expiresAt = ''] = process.argv.slice(2);
  console.log(JSON.stringify(acceptanceOf({ chain, sold, bought, amount, minimum, owner, treasury, expiresAt }), null, 2));
}
