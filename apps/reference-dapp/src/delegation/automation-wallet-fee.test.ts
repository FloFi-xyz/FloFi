// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-003: the bytes of an automatic swap with the FloFi fee, and when that fee may still be charged. What a policy refuses is in `automation-wallet.pg.test.ts`. */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { encodeSwapWithPlatformFee, erc7710 } from '@defi-workflow-engine/reference-compiler';
import { automaticFeeOf } from '../platform-fee/integrated-leg.ts';
import { PLATFORM_FEE_POLICY_ID, platformFeeAmounts } from '../platform-fee/policy.ts';
import { AAVE_V3_LENDING_PROFILES } from '@defi-workflow-engine/action-registry';
import { AUTOMATION_WALLET_CHAINS, checksum, isSolana, policyOf, type AutomationWalletScope } from './automation-wallet.ts';
import { acceptanceOf } from './automation-wallet-acceptance.ts';
import { feeProblem } from './automation-wallet-fee.ts';
import { automationWalletDriver } from './automation-wallet-driver.ts';
import { boughtIn, encodeSwap, FEE_MULTICALL, feeFits, feeSignature, feeWords, NATIVE_ETHER, poolOf, readSwap, SWAP_VENUES, type SwapCall, type SwapFee } from './automation-wallet-swap.ts';
import { allows } from './automation-wallet.test-harness.ts';
import type { StepContext } from './drivers.ts';
import { evmWallet } from './evm-wallet.test-harness.ts';

const D = erc7710, OWNER = '0x' + 'a1'.repeat(20), TOKEN = '0x' + 'b2'.repeat(20), TREASURY = '0x52908400098527886E0F7030069857D2E4169EE7', treasury = TREASURY.toLowerCase(), LAST = 1_798_675_200n; // 2026-12-31T00:00:00Z
type Charged = SwapCall & { readonly fee: SwapFee };
const swap = (chain: string, native: boolean, amount = 100_000_000n): Charged => ({ kind: 'UNISWAP_V3_SWAP', router: SWAP_VENUES[chain]!.router, tokenIn: native ? SWAP_VENUES[chain]!.weth : TOKEN, tokenOut: native ? TOKEN : SWAP_VENUES[chain]!.weth, recipient: OWNER,
  amount: amount.toString(), minimum: '7', native, fee: { policyId: PLATFORM_FEE_POLICY_ID, treasury, amount: platformFeeAmounts(amount, 'DEDUCTED').fee.toString() } });
const without = <T extends object, K extends keyof T>(from: T, ...keys: K[]): Omit<T, K> => { const rest = { ...from }; for (const key of keys) delete rest[key]; return rest; };
const EVM = AUTOMATION_WALLET_CHAINS.filter(chain => !isSolana(chain));
/** What a contract reads: each call by its own offset and length. */
const inner = (data: string) => { const hex = data.slice(10), at = (byte: number) => Number(BigInt('0x' + hex.slice(byte * 2, byte * 2 + 64))), base = at(32) + 32;
  return Array.from({ length: at(at(32)) }, (_, i) => { const start = base + at(base + 32 * i); return '0x' + hex.slice((start + 32) * 2, (start + 32 + at(start)) * 2); }); };

describe('an automatic swap with the FloFi fee', () => {
  it('is the router\'s own multicall, with the very calls a manual swap signs, on every network', () => {
    expect(EVM).toEqual(['eip155:1', 'eip155:8453', 'eip155:42161']);
    for (const chain of EVM) for (const native of [false, true]) {
      const call = swap(chain, native), made = encodeSwap(call, 3000, 9n, LAST), net = BigInt(call.amount) - BigInt(call.fee.amount);
      const manual = '0x' + Buffer.from(encodeSwapWithPlatformFee({ tokenIn: call.tokenIn, tokenOut: call.tokenOut, fee: 3000, recipient: OWNER, amountIn: net, amountOutMinimum: 9n, sqrtPriceLimitX96: 0n, deadline: LAST, platformFee: { amount: BigInt(call.fee.amount), treasury }, ...native ? { native: 'INPUT' as const, weth: call.tokenIn } : {} })).toString('hex');
      expect(D.selectorOf(feeSignature(call))).toBe(FEE_MULTICALL); expect(D.selectorOf('multicall(uint256,bytes[])')).toBe(FEE_MULTICALL); expect(made.data.slice(0, 10)).toBe(FEE_MULTICALL);
      expect(inner(made.data)).toEqual(inner(manual)); expect(inner(made.data)).toHaveLength(3);
      expect(made).toMatchObject({ to: call.router, value: native ? BigInt(call.amount) : 0n }); expect(readSwap(call, made)).toEqual({ fee: 3000, minimum: 9n, deadline: LAST });
      // Read back as anything else, it is not this swap.
      for (const other of [{ ...made, data: made.data + '0'.repeat(64) }, { ...made, data: manual }, { ...made, to: TOKEN }, { ...made, value: made.value + 1n }]) expect(readSwap(call, other)).toBeNull();
      expect(readSwap({ ...call, fee: { ...call.fee, treasury: '0x' + 'd4'.repeat(20) } }, made)).toBeNull();
    }
  });
  it('is only the canonical fee of exactly that amount, to an address that is no part of the swap', () => {
    const call = swap('eip155:8453', false), { fee } = call, rest = without(call, 'fee', 'minimum');
    expect([fee.amount, feeFits(rest, fee)]).toEqual(['800000', true]);
    for (const patch of [{ amount: '800001' }, { amount: '799999' }, { amount: '0' }, { treasury: OWNER }, { treasury: call.router }, { treasury: TOKEN }, { treasury: TREASURY }, { treasury: '0x' + '0'.repeat(40) }, { treasury: '0x' + '0'.repeat(39) + '2' }]) {
      expect(feeFits(rest, { ...fee, ...patch }), JSON.stringify(patch)).toBe(false); expect(() => encodeSwap({ ...call, fee: { ...fee, ...patch } }, 500, 9n, LAST)).toThrow('PLATFORM_FEE_CHANGED');
    }
    expect(() => encodeSwap(call, 500, 6n, LAST)).toThrow('SWAP_BELOW_MINIMUM'); expect(() => encodeSwap(call, 501, 9n, LAST)).toThrow('PLATFORM_FEE_CHANGED');
  });
  it('the policy stays inside what Privy documents, and its deadline is the last instant of the permission', () => {
    for (const native of [false, true]) {
      const call = swap('eip155:8453', native), policy = policyOf({ mechanism: 'EVM_PRIVY_AUTOMATION_WALLET_V1', kind: 'AUTOMATION_WALLET', chain: 'eip155:8453', workflowHash: '0x' + '1'.repeat(64), maxNetworkFee: '1', validFrom: '2026-12-01T00:00:00Z', expiresAt: '2026-12-31T00:00:00Z', calls: [call] }, 'grt_x') as unknown as { rules: { name: string; conditions: { field: string; operator: string; value: unknown; abi?: { inputs: unknown[] }[] }[] }[] };
      expect(policy.rules).toHaveLength(1);
      const [rule] = policy.rules, words = rule!.conditions.filter(c => c.abi);
      expect(rule!.name.length).toBeLessThanOrEqual(50); expect(words[0]!.abi![0]!.inputs).toHaveLength(native ? 22 : 24);
      // Every word but the pool's has a condition of its own.
      expect(new Set(words.map(c => c.field)).size).toBe(native ? 21 : 23); expect(words).toHaveLength(native ? 21 : 23);
      expect(words.filter(c => c.operator === 'lte').map(c => [c.field.split('.')[1], c.value])).toEqual([['deadline', String(Date.parse('2026-12-31T00:00:00Z') / 1000)]]);
    }
  });
  it('the cases a deployment\'s owner asks Privy are the ones the policy decides here, on every network', () => {
    for (const chain of EVM) for (const sold of [TOKEN, 'ETH']) {
      const kit = acceptanceOf({ chain, sold, bought: sold === 'ETH' ? TOKEN : SWAP_VENUES[chain]!.weth, amount: '100000000', minimum: '7', owner: OWNER, treasury: TREASURY, expiresAt: '2026-12-31T00:00:00Z' }), now = Date.parse('2026-12-01T00:00:00Z') / 1000;
      expect(kit).toMatchObject({ swapped: '99200000', fee: { amount: '800000', treasury } }); expect(kit.cases.filter(c => c.expect === 'DENY').length).toBeGreaterThan(40); expect(new Set(kit.cases.map(c => c.id)).size).toBe(kit.cases.length);
      const decided = (at: number, c: typeof kit.cases[number]) => allows(kit.policy as unknown as Record<string, unknown>, 'eth_signTransaction', { ...c.transaction, to: checksum(c.transaction.to) }, at) ? 'ALLOW' : 'DENY';
      for (const c of kit.cases) { expect(decided(now, c), `${chain} ${c.id}`).toBe(c.expect); expect(decided(Number(LAST) + 1, c)).toBe('DENY'); }
    }
  });
  it('reads what was bought from the first of three results, and takes no other answer for one', () => {
    const w = (...v: bigint[]) => '0x' + v.map(x => x.toString(16).padStart(64, '0')).join(''), call = swap('eip155:8453', false), plain = without(call, 'fee');
    expect(boughtIn(call, w(32n, 3n, 96n, 160n, 192n, 32n, 77n, 0n, 0n))).toBe(77n); expect(boughtIn(plain, w(77n))).toBe(77n);
    for (const answer of ['0x', w(77n), w(32n, 1n, 32n, 32n, 77n), w(32n, 3n, 96n, 160n, 192n, 0n, 0n, 0n)]) expect(boughtIn(call, answer)).toBeNull();
  });
});

describe('whether the fee an owner accepted may still be charged', () => {
  const now = new Date('2026-12-01T10:00:00Z'), env = { FLOFI_PLATFORM_FEE_ACCOUNTING_FROM: '2026-11-30T00:00:00Z', FLOFI_PLATFORM_FEE_COLLECTION: 'on', FLOFI_PLATFORM_FEE_POLICY_APPROVAL: 'test-003', FLOFI_PLATFORM_FEE_TREASURY_EVM: TREASURY, FLOFI_PLATFORM_FEE_TREASURY_SOLANA: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' };
  const scope = (call: SwapCall): Pick<AutomationWalletScope, 'calls'> => ({ calls: [call] }), call = swap('eip155:8453', false);
  it('only while the same policy, treasury and switch are in force', () => {
    expect(feeProblem(scope(call), now, env)).toBeNull();
    for (const patch of [{ FLOFI_PLATFORM_FEE_COLLECTION: 'off' }, { FLOFI_PLATFORM_FEE_TREASURY_EVM: '0x8617E340B3D01FA5F11F306F4090FD50E238070D' }, { FLOFI_PLATFORM_FEE_TREASURY_EVM: '' }, { FLOFI_PLATFORM_FEE_POLICY_APPROVAL: '' }, { FLOFI_PLATFORM_FEE_ACCOUNTING_FROM: '2027-01-01T00:00:00Z' }])
      expect(feeProblem(scope(call), now, { ...env, ...patch }), JSON.stringify(patch)).toBe('PLATFORM_FEE_CHANGED');
    expect(feeProblem(scope({ ...call, fee: { ...call.fee, policyId: 'flofi-platform-fee/v2-80bps' } }), now, env)).toBe('PLATFORM_FEE_CHANGED');
    const plain = without(call, 'fee'); expect(feeProblem(scope(plain), now, env)).toBeNull(); expect(feeProblem(scope(plain), now, {})).toBeNull();
  });
  it('counts a fee only from evidence that a settled step proved', () => {
    const platformFee = { chain: 'eip155:8453', address: TOKEN, decimals: 6, amount: '800000', policyId: PLATFORM_FEE_POLICY_ID, treasury, transactionHash: '0x' + 'e'.repeat(64), verified: true };
    expect(automaticFeeOf({ evidence: { platformFee } })).toMatchObject({ amount: '800000' });
    for (const bad of [null, {}, { evidence: {} }, ...[{ verified: false }, { verified: 'true' }, { amount: '0' }, { amount: 800000 }, { transactionHash: '0x1' }, { decimals: '6' }].map(patch => ({ evidence: { platformFee: { ...platformFee, ...patch } } }))]) expect(automaticFeeOf(bad)).toBeNull();
  });
  it('the command of the runbook runs on plain Node, with none of FloFi\'s variables, and prints the same', () => {
    const told = (sold: string) => JSON.parse(execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', fileURLToPath(new URL('./automation-wallet-acceptance.ts', import.meta.url)), 'eip155:8453', sold, TOKEN, '100000000', '7', OWNER, TREASURY, '2026-12-31T00:00:00Z'], { env: { NODE_ENV: 'test' }, encoding: 'utf8' })) as { swapped: string; fee: { amount: string }; cases: unknown[] };
    for (const sold of [SWAP_VENUES['eip155:8453']!.weth, 'ETH']) { const made = told(sold); expect([made.swapped, made.fee.amount]).toEqual(['99200000', '800000']); expect(made.cases).toHaveLength(sold === 'ETH' ? 50 : 56); }
  });
  /**
   * What each network's own router, pool and wrapped ether wrote for these very bytes: read with `eth_simulateV1` on 2026-12-27 from public nodes, with invented addresses and balances, nothing signed
   * or sent. Arbitrum One's wrapped ether tells a wrap and an unwrap as transfers from and to the zero address; the others have events for them.
   */
  const BOUGHT: Readonly<Record<string, Readonly<Record<'USDC' | 'WETH' | 'ETH', bigint>>>> = {
    'eip155:1': { USDC: 62278980173671710n, WETH: 15785073n, ETH: 15785073n },
    'eip155:8453': { USDC: 62256541285696671n, WETH: 15790710n, ETH: 15790710n },
    'eip155:42161': { USDC: 62276020933269288n, WETH: 15785804n, ETH: 15785804n },
  };
  type Log = readonly [string, 'Transfer' | 'Deposit' | 'Withdrawal', ...(string | bigint)[]];
  const seen = (chain: string, sold: 'USDC' | 'WETH' | 'ETH', bought: bigint): Log[] => {
    const net = sold === 'USDC' ? 99_200_000n : 9_920_000_000_000_000n, fee = sold === 'USDC' ? 800_000n : 80_000_000_000_000n, out: Log = [sold === 'USDC' ? 'WETH' : 'USDC', 'Transfer', 'pool', 'owner', bought];
    if (sold !== 'ETH') return [out, [sold, 'Transfer', 'wallet', 'pool', net], [sold, 'Transfer', 'wallet', 'router', fee], [sold, 'Transfer', 'router', 'treasury', fee]];
    const wrap = (amount: bigint): Log => chain === 'eip155:42161' ? ['WETH', 'Transfer', 'zero', 'router', amount] : ['WETH', 'Deposit', 'router', amount];
    return [out, wrap(net), ['WETH', 'Transfer', 'router', 'pool', net], wrap(fee), chain === 'eip155:42161' ? ['WETH', 'Transfer', 'router', 'zero', fee] : ['WETH', 'Withdrawal', 'router', fee]];
  };
  async function settle(chain: string, sold: 'USDC' | 'WETH' | 'ETH', edit: (logs: Log[]) => Log[] = logs => logs, fee?: string) {
    const key = await evmWallet(), v = SWAP_VENUES[chain]!, native = sold === 'ETH', amount = sold === 'USDC' ? 100_000_000n : 10n ** 16n, usdc = AAVE_V3_LENDING_PROFILES.find(r => r.chain === chain && r.symbol === 'USDC')!.asset;
    const base = swap(chain, native, amount), call: Charged = { ...base, tokenIn: sold === 'USDC' ? usdc : v.weth, tokenOut: sold === 'USDC' ? v.weth : usdc, fee: { ...base.fee, ...fee ? { amount: fee } : {} } }, pool = poolOf(v, call, 500);
    const data = FEE_MULTICALL + feeWords(call, { pool: 500, minimum: 7n, deadline: LAST }).map(w => BigInt(w.value).toString(16).padStart(64, '0')).join('');
    const { raw, hash } = await key.signTransaction({ chainId: BigInt(chain.slice(7)), nonce: 0n, maxPriorityFeePerGas: 1n, maxFeePerGas: 10n, gasLimit: 400_000n, to: call.router, value: native ? amount : 0n, data });
    const who: Record<string, string> = { wallet: key.address, owner: OWNER, treasury, router: v.router, pool, zero: '0x' + '0'.repeat(40), USDC: usdc, WETH: v.weth }, topic = (name: string) => '0x' + who[name]!.slice(2).toLowerCase().padStart(64, '0');
    const logs = edit(seen(chain, sold, BOUGHT[chain]![sold])).map(([token, event, ...rest]) => ({ address: who[token]!, topics: [D.keccakHex(event === 'Transfer' ? 'Transfer(address,address,uint256)' : `${event}(address,uint256)`), ...rest.slice(0, -1).map(n => topic(String(n)))], data: '0x' + BigInt(rest.at(-1)!).toString(16).padStart(64, '0') }));
    // A node may write a hash in capitals. The proof is kept as everything else reads it.
    const block = '0x' + 'b'.repeat(64), receipt = { transactionHash: '0x' + hash.slice(2).toUpperCase(), from: key.address, status: '0x1', blockNumber: '0x10', blockHash: block, gasUsed: '0x1', effectiveGasPrice: '0x1', l1Fee: '0x0', logs };
    const answers: Record<string, unknown> = { eth_chainId: '0x' + BigInt(chain.slice(7)).toString(16), eth_getTransactionReceipt: receipt, eth_getBlockByNumber: { number: '0x10', hash: block } };
    const need = { kind: 'AUTOMATION_WALLET_CALLS', asset: native ? NATIVE_ETHER : call.tokenIn, amount, recipient: OWNER, calls: [call] };
    const ctx = { step: { chain }, binding: { walletAddress: key.address, need }, transport: { chain, provenance: 'MOCKED', rpc: async (method: string) => answers[method] } } as unknown as StepContext;
    return { hash, made: await automationWalletDriver.reconcile(ctx, { txs: [{ raw, hash, nonce: '0', method: 'swap' }] }, {}) };
  }
  it('is settled on every network from what its own contracts write, and only when they show the exact fee', async () => {
    for (const chain of EVM) for (const sold of ['USDC', 'WETH', 'ETH'] as const) {
      const { hash, made } = await settle(chain, sold), amount = sold === 'USDC' ? 100_000_000n : 10n ** 16n;
      expect(made, `${chain} ${sold}`).toMatchObject({ status: 'CONFIRMED', spent: [{ amount }], received: [{ amount: BOUGHT[chain]![sold] }] });
      expect(automaticFeeOf(made)).toMatchObject({ chain, treasury, decimals: sold === 'USDC' ? 6 : 18, amount: sold === 'USDC' ? '800000' : '80000000000000', transactionHash: hash });
      // The fee not taken, not given, taken twice, or another amount.
      for (const edit of [(l: Log[]) => l.slice(0, -1), (l: Log[]) => l.filter((_, i) => i !== l.length - 2), (l: Log[]) => [...l, l.at(-2)!], (l: Log[]) => l.map((x, i) => i < l.length - 2 ? x : [...x.slice(0, -1), BigInt(x.at(-1)!) - 1n] as unknown as Log)])
        await expect(settle(chain, sold, edit), `${chain} ${sold}`).rejects.toThrow('RECONCILIATION_MISMATCH');
    }
  });
  it('is settled for the fee its owner accepted even when FloFi charges another one by then, but no longer signed or sent', async () => {
    // As if the rate had been 0.79% when this was signed.
    const old = (l: Log[]) => l.map(x => x.at(-1) === 99_200_000n ? [...x.slice(0, -1), 99_210_000n] : x.at(-1) === 800_000n ? [...x.slice(0, -1), 790_000n] : x) as unknown as Log[];
    expect(automaticFeeOf((await settle('eip155:8453', 'USDC', old, '790000')).made)).toMatchObject({ amount: '790000' });
    const call = swap('eip155:8453', false), on = { FLOFI_PLATFORM_FEE_ACCOUNTING_FROM: '2026-11-30T00:00:00Z', FLOFI_PLATFORM_FEE_COLLECTION: 'on', FLOFI_PLATFORM_FEE_POLICY_APPROVAL: 'test-003', FLOFI_PLATFORM_FEE_TREASURY_EVM: TREASURY, FLOFI_PLATFORM_FEE_TREASURY_SOLANA: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' };
    expect([call, { ...call, fee: { ...call.fee, amount: '790000' } }].map(c => feeProblem({ calls: [c] }, new Date('2026-12-05T00:00:00Z'), on))).toEqual([null, 'PLATFORM_FEE_CHANGED']);
  });
});
