// SPDX-License-Identifier: AGPL-3.0-only
/**
 * P0 workflow execution: the whole user-funded EVM batch simulated BEFORE the owner is asked to sign it — read-only, from the owner's own
 * account, at the latest block, in order (`eth_simulateV1`). The wallet later executes exactly these calls atomically; this proves now that
 * they would succeed and what they would leave behind:
 *
 *   every call     must succeed in order (an approval returns true or nothing, a swap returns at least its signed minimum)
 *   swap output    the OWNER's balance of the output token must grow by AT LEAST what the router reports the pool sent (its amountOut) —
 *                  read with balanceOf immediately before and after the swap, in the SIMULATED sequence only (the batch the wallet sends
 *                  never carries these reads). Comparing the receipt with the signed minimum would not do: the simulation runs at today's
 *                  price, where the pool sends about the full quote, so a transfer fee smaller than the slippage headroom passes it; on
 *                  chain the same batch may legally execute with the pool sending exactly the minimum, the owner then receives
 *                  minimum × (1 − fee), and a later bound call that spends the guaranteed minimum takes the shortfall from the owner's
 *                  unrelated balance. Full receipt proves the SIMULATED pool→owner transfer took no fee. Fail closed: a rebasing token
 *                  that loses a wei on transfer is refused too (a due group then halts and is resumed step by step; at Review the Editor
 *                  offers the step-by-step path). A fee that depends on time, amount or party (switched on later, tiered, or charged only
 *                  on the minimum) is not provable by any simulation: the router's own minimum is then the only guarantee on chain.
 *   Aave borrow    the owner's Aave account read AFTER the whole batch (`getUserAccountData`) must keep a health factor of at least 2.0 —
 *                  the same minimum the owner-signed Borrow flow enforces (reference-compiler `BORROW_MINIMUM_HEALTH_FACTOR`). It is read
 *                  from the protocol itself after the batch's supplies, so collateral enablement, prices, caps and liquidity are Aave's own.
 *   Aave withdraw  the same 2.0 minimum after the whole batch (the owner-signed Withdraw flow's `WITHDRAW_UNSAFE_HEALTH_FACTOR`); an account
 *                  without debt reports the maximum health factor, so withdrawing from it is never refused for its health. A reserve that is
 *                  not collateral when its withdrawal runs backs no debt, so the minimum does not apply to it (`estimateWithdraw`): the account's
 *                  configuration is read right before each withdrawal, in the simulated sequence only. An unread one counts as collateral.
 *   bridge         P0 hotfix (E1): an Across deposit must emit exactly ONE FundsDeposited of its pinned origin SpokePool matching what the
 *                  batch records field by field (depositor and recipient = the owner, tokens, amounts, destination chain, quote time, fill
 *                  deadline, exclusive relayer, empty message), and debit the owner exactly its input — the Router's own `depositMatches`
 *                  (`server/across-route.ts`). Anything else refuses before the wallet is asked (SIMULATION_BRIDGE_DEPOSIT_MISMATCH)
 *   gas            each call's simulated gas, for the fee the review shows (the wallet still shows and charges the final fee)
 *
 * Nothing is signed, sent or stored. A transport without `eth_simulateV1` is reported as UNAVAILABLE: the caller decides (a batch that
 * borrows is then refused, never signed blind). Every proof above, the swap-output one included, exists only when this simulation ran: a
 * batch the caller offers without it (`groups.ts`: no Aave call, and no swap output spent by a later call of the batch) carries the router's
 * on-chain minimums alone.
 */
import { BORROW_MINIMUM_HEALTH_FACTOR, erc4337, reserveBits, type erc7710 } from '@defi-workflow-engine/reference-compiler';
import type { RouterLog } from '@defi-workflow-engine/reference-compiler';
import { ETHEREUM_USDT } from '../domain/price-assets.ts';
import type { ChainTransport } from '../delegation/chains.ts';
import { delegationAaveReserve } from '../delegation/profiles.ts';
import { READ_ABANDONED, RPC_METHOD_UNAVAILABLE } from '../server/public-testnet-rpc.ts';
import { depositMatches } from '../server/across-route.ts';
import { acrossPairOf, depositExpectationOf } from './bridge-calls.ts';
import type { EvmGroupCalls, UserCall } from './evm-calls.ts';

/** `getUserAccountData(address)` of an Aave V3 Pool. */
const GET_USER_ACCOUNT_DATA = '0xbf92857c';
/** `getUserConfiguration(address)` of an Aave V3 Pool: two bits per reserve, borrowing and collateral. */
const GET_USER_CONFIGURATION = '0x4417a583';
/** `balanceOf(address)` of an ERC-20. */
const BALANCE_OF = '0x70a08231';
const TRANSFER_TRUE = '0x' + '1'.padStart(64, '0');
// Ethereum USDT's existing transfer contract returns no value. Absent or malformed RPC data is never success.
const transferSucceeded = (chain: string, token: string, result: unknown) =>
  result === TRANSFER_TRUE || (result === '0x' && chain === 'eip155:1' && token.toLowerCase() === ETHEREUM_USDT);
const word = (address: string) => address.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const hex = (v: bigint) => '0x' + v.toString(16);
const uint = (v: unknown) => { if (typeof v !== 'string' || !/^0x[0-9a-fA-F]*$/.test(v)) throw new Error('USER_FUNDED_SIMULATION_INVALID'); return v === '0x' ? 0n : BigInt(v); };

export type BatchSimulation = {
  readonly method: 'eth_simulateV1'; readonly block: string;
  /** Gas each call used, in order. */ readonly gasUsed: readonly string[];
  /** A swap's simulated output (raw units), null for other calls. */ readonly outputs: readonly (string | null)[];
  /** The owner's Aave health factor (1e18) after the batch, per Pool the batch touches; absent when it touches none. */
  readonly healthFactorAfter: Readonly<Record<string, string>>;
};
export type BatchSimulationResult = { readonly ok: true; readonly value: BatchSimulation } | { readonly ok: false; readonly code: string; readonly callIndex: number | null }
  | { readonly ok: false; readonly code: 'USER_FUNDED_SIMULATION_UNAVAILABLE'; readonly callIndex: null };

/** The Aave Pools a group calls (supply/borrow), lower-case. */
const AAVE_KINDS: ReadonlySet<UserCall['kind']> = new Set(['AAVE_V3_SUPPLY', 'AAVE_V3_BORROW', 'AAVE_V3_REPAY', 'AAVE_V3_WITHDRAW']);
/** Whether a call's safety depends on Aave state (health factor, caps, liquidity, debt): it is never offered without a whole-batch simulation. */
export const isAaveCall = (c: UserCall) => AAVE_KINDS.has(c.kind);
export const aavePoolsOf = (calls: readonly UserCall[]) => [...new Set(calls.flatMap(c => c.kind === 'AAVE_V3_SUPPLY' || c.kind === 'AAVE_V3_BORROW' || c.kind === 'AAVE_V3_REPAY'
  || c.kind === 'AAVE_V3_WITHDRAW' ? [c.pool.toLowerCase()] : []))];
/**
 * A JSON-RPC answer that means "this node does not offer the method" (as opposed to a simulation that ran and failed). Method-level refusals
 * only: a node that lags (a header or block it has not seen yet) is a transient RPC failure, never "this RPC cannot simulate".
 */
const lagging = (message: string) => /(?:header|block) (?:not found|unavailable)|unknown block|block not (?:yet )?(?:available|synced)/i.test(message);
const unsupported = (message: string) => message === RPC_METHOD_UNAVAILABLE || !lagging(message)
  && /method not found|unknown method|unsupported method|(?:method|eth_simulateV1)[^.]*(?:not supported|unsupported|does not exist|is not available)|DELEGATION_RPC_METHOD_FORBIDDEN/i.test(message);

/** The first word returned by the single inner call of a SwapRouter02 `multicall(deadline, [call])` (its `bytes[]` result). */
function multicallFirstWord(returned: string): bigint {
  const words = returned.replace(/^0x/, ''), at = (i: number) => uint('0x' + words.slice(i * 64, i * 64 + 64));
  if (words.length < 5 * 64 || at(0) !== 32n || at(1) !== 1n) throw new Error('USER_FUNDED_SIMULATION_INVALID');
  const element = 2 + Number(at(2) / 32n);
  if (at(element) < 32n) throw new Error('USER_FUNDED_SIMULATION_INVALID');
  return at(element + 1);
}
/** Exposed for tests: the classification of a failed `eth_simulateV1` answer. */
export const simulationFailureKind = (message: string) => unsupported(message) ? 'UNSUPPORTED' : lagging(message) ? 'LAGGING' : 'OTHER';

/** Without eth_simulateV1, independent eth_calls all see the same funds. Track what earlier calls spend at that block.
 * This is only a precheck. The prepared artifact still records no whole-batch simulation. */
export async function checkBatchPaymentTokens(t: ChainTransport, group: EvmGroupCalls, calls: readonly erc7710.Call[]) {
  const tokens = new Set(group.calls.flatMap(c => c.kind === 'ERC20_TRANSFER' ? [c.token.toLowerCase()] : []));
  if (!tokens.size) return null;
  const check = async (rpc: ChainTransport['rpc']) => {
    const block = await rpc('eth_blockNumber', []);
    if (typeof block !== 'string' || !/^0x[0-9a-fA-F]+$/.test(block)) return { code: 'USER_FUNDED_RPC_UNAVAILABLE', callIndex: null };
    const remaining = new Map<string, bigint>();
    for (const [i, c] of group.calls.entries()) {
      if (c.kind !== 'ERC20_TRANSFER' && c.kind !== 'UNISWAP_V3_EXACT_INPUT_SINGLE') continue;
      const token = (c.kind === 'ERC20_TRANSFER' ? c.token : c.tokenIn).toLowerCase();
      if (!tokens.has(token)) continue;
      let balance = remaining.get(token);
      if (balance === undefined) {
        const raw = await rpc('eth_call', [{ to: token, data: BALANCE_OF + word(group.owner) }, block]);
        if (typeof raw !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(raw)) return { code: 'USER_FUNDED_SIMULATION_INVALID', callIndex: i };
        balance = BigInt(raw);
      }
      const amount = BigInt(c.kind === 'ERC20_TRANSFER' ? c.amount : c.amountIn);
      if (amount > balance) return { code: 'TRANSFER_INSUFFICIENT_TOKEN_BALANCE', callIndex: i };
      if (c.kind === 'ERC20_TRANSFER') {
        const call = calls[i]!;
        const result = await rpc('eth_call', [{ from: group.owner, to: call.target, data: call.data, value: '0x0' }, block]);
        if (!transferSucceeded(group.chain, token, result)) return { code: 'SIMULATION_REVERTED', callIndex: i };
      }
      remaining.set(token, c.kind === 'ERC20_TRANSFER' && c.to === group.owner ? balance : balance - amount);
    }
    return null;
  };
  try { return await (t.withReadProvider ? t.withReadProvider('batch-payment-tokens', check) : check(t.rpc)); }
  catch { return { code: 'USER_FUNDED_RPC_UNAVAILABLE', callIndex: null }; }
}

/** `entryPoint()` of the ERC-4337 account a plain address is about to become: only its own code, running at the address, answers it. */
const ENTRY_POINT_CALL = '0xb0d691fe';
/**
 * MASTER-003 (P02): the gas of a plain address's FIRST batch as the one transaction it will be, simulated with the address already delegated (`code`, its EIP-7702
 * designator) and nothing else changed. The address is first asked who its EntryPoint is, because a call to an address that runs no code succeeds and does
 * nothing: only the right answer shows that this chain follows the designator and has the pinned contract. UNAVAILABLE: this chain or RPC cannot show it, so
 * the address is never upgraded here this way. The authorization's own cost is the caller's to add.
 */
export async function simulateFirstBatch(t: ChainTransport, owner: string, code: string, data: string): Promise<{ readonly ok: true; readonly gas: bigint } | { readonly ok: false; readonly code: 'UNAVAILABLE' | 'SIMULATION_REVERTED' | 'USER_FUNDED_RPC_UNAVAILABLE' }> {
  let raw: unknown;
  try {
    raw = await t.rpc('eth_simulateV1', [{ blockStateCalls: [{ stateOverrides: { [owner]: { code } }, calls: [ENTRY_POINT_CALL, data].map(d => ({ from: owner, to: owner, data: d, value: '0x0' })) }],
      validation: false, traceTransfers: false, returnFullTransactions: false }, 'latest']);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '';
    return { ok: false, code: ['DELEGATION_RPC_UNAVAILABLE', 'PUBLIC_RPC_UNAVAILABLE', READ_ABANDONED].includes(message) || lagging(message) ? 'USER_FUNDED_RPC_UNAVAILABLE' : 'UNAVAILABLE' };
  }
  const calls = Array.isArray(raw) && raw.length === 1 ? (raw[0] as { calls?: unknown } | null)?.calls : null;
  if (!Array.isArray(calls) || calls.length !== 2) return { ok: false, code: 'UNAVAILABLE' };
  const [account, batch] = calls as ({ status?: unknown; returnData?: unknown; gasUsed?: unknown } | null)[];
  if (account?.status !== '0x1' || String(account.returnData).toLowerCase() !== '0x' + word(erc4337.ENTRY_POINT_V0_8)) return { ok: false, code: 'UNAVAILABLE' };
  if (batch?.status !== '0x1') return { ok: false, code: 'SIMULATION_REVERTED' };
  const gas = typeof batch.gasUsed === 'string' && /^0x[0-9a-fA-F]{1,16}$/.test(batch.gasUsed) ? BigInt(batch.gasUsed) : 0n;
  return gas > 0n && gas <= 30_000_000n ? { ok: true, gas } : { ok: false, code: 'UNAVAILABLE' };
}

export async function simulateWalletBatch(t: ChainTransport, group: EvmGroupCalls, calls: readonly erc7710.Call[], batchPayment = false): Promise<BatchSimulationResult> {
  if (calls.length !== group.calls.length || !calls.length) return { ok: false, code: 'USER_FUNDED_SIMULATION_INVALID', callIndex: null };
  const pools = aavePoolsOf(group.calls);
  // The simulated sequence: every call of the batch in order, each swap between two read-only balanceOf(owner) reads of its output token, then
  // the Aave account reads. `at[i]` is where call i of the batch sits in it (its result, its gas); the swap's reads sit right before and after. Each withdrawal has its read right before it.
  type Simulated = { readonly from: string; readonly to: string; readonly data: string; readonly value: string };
  const sequence: Simulated[] = [], at: number[] = [];
  const balanceRead = (token: string): Simulated => ({ from: group.owner, to: token, data: BALANCE_OF + word(group.owner), value: '0x0' });
  for (const [i, c] of calls.entries()) {
    const call = group.calls[i]!, swap = call.kind === 'UNISWAP_V3_EXACT_INPUT_SINGLE';
    if (swap) sequence.push(balanceRead(call.tokenOut));
    if (call.kind === 'AAVE_V3_WITHDRAW') sequence.push({ from: group.owner, to: call.pool, data: GET_USER_CONFIGURATION + word(group.owner), value: '0x0' });
    at.push(sequence.length);
    sequence.push({ from: group.owner, to: c.target, data: c.data, value: hex(c.value) });
    if (swap) sequence.push(balanceRead(call.tokenOut));
  }
  const accountReads = sequence.length;
  sequence.push(...pools.map(pool => ({ from: group.owner, to: pool, data: GET_USER_ACCOUNT_DATA + word(group.owner), value: '0x0' })));
  let raw: unknown, block: string;
  try {
    const simulate = async (rpc: ChainTransport['rpc']) => {
      // The sampled height is the lower bound for this provider's simulation of latest state.
      const height = String(await rpc('eth_blockNumber', []));
      const result = await rpc('eth_simulateV1', [{ blockStateCalls: [{ calls: sequence }], validation: false, traceTransfers: false, returnFullTransactions: false }, 'latest']);
      return { height, result };
    };
    const observed = await (t.withReadProvider ? t.withReadProvider('wallet-batch-simulation', simulate) : simulate(t.rpc));
    block = observed.height;
    raw = observed.result;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '';
    if (unsupported(message)) return { ok: false, code: 'USER_FUNDED_SIMULATION_UNAVAILABLE', callIndex: null };
    return { ok: false, code: ['DELEGATION_RPC_UNAVAILABLE', 'PUBLIC_RPC_UNAVAILABLE', 'PUBLIC_RPC_HISTORY_UNAVAILABLE', READ_ABANDONED].includes(message)
      || lagging(message) ? 'USER_FUNDED_RPC_UNAVAILABLE' : 'USER_FUNDED_SIMULATION_FAILED', callIndex: null };
  }
  const blocks = Array.isArray(raw) ? raw : null, results = blocks?.length === 1 && blocks[0] && typeof blocks[0] === 'object' ? (blocks[0] as { calls?: unknown }).calls : null;
  if (!Array.isArray(results) || results.length !== sequence.length) return { ok: false, code: 'USER_FUNDED_SIMULATION_INVALID', callIndex: null };
  /** One read of the simulated sequence: exactly one word, or null (the simulation cannot prove what the owner held). */
  const wordAt = (index: number): bigint | null => {
    const r = results[index] as { status?: unknown; returnData?: unknown } | null;
    return r && r.status === '0x1' && typeof r.returnData === 'string' && /^0x[0-9a-fA-F]{64}$/.test(r.returnData) ? BigInt(r.returnData) : null;
  };
  const gasUsed: string[] = [], outputs: (string | null)[] = [];
  for (const [i, call] of group.calls.entries()) {
    const r = results[at[i]!] as { status?: unknown; returnData?: unknown; gasUsed?: unknown } | null;
    if (!r || r.status !== '0x1') return { ok: false, code: 'SIMULATION_REVERTED', callIndex: i };
    const returned = typeof r.returnData === 'string' ? r.returnData : '0x';
    if (batchPayment && call.kind === 'ERC20_TRANSFER' && !transferSucceeded(group.chain, call.token, r.returnData)) return { ok: false, code: 'SIMULATION_REVERTED', callIndex: i };
    if (call.kind === 'ERC20_APPROVE' && returned !== '0x' && uint(returned) !== 1n) return { ok: false, code: 'SIMULATION_REVERTED', callIndex: i };
    let output: string | null = null;
    if (call.kind === 'UNISWAP_V3_EXACT_INPUT_SINGLE') {
      const out = call.deadline === undefined ? uint(returned.slice(0, 66)) : multicallFirstWord(returned);
      if (out < BigInt(call.amountOutMinimum)) return { ok: false, code: 'SWAP_MINIMUM_NOT_MET', callIndex: i };
      // The owner must receive at least what the pool sent, not merely the signed minimum: at today's price a small transfer fee hides inside the
      // slippage headroom, while on chain the pool may send exactly the minimum and the owner would then hold less than later bound calls spend.
      const before = wordAt(at[i]! - 1), after = wordAt(at[i]! + 1);
      if (before === null || after === null) return { ok: false, code: 'USER_FUNDED_SIMULATION_INVALID', callIndex: i };
      if (after - before < out) return { ok: false, code: 'SIMULATION_SWAP_OUTPUT_SHORT', callIndex: i };
      output = out.toString();
    }
    if (call.kind === 'ACROSS_DEPOSIT') {
      // The deposit the chain would record is exactly the one the batch carries (and the owner is debited exactly its input), or nothing is offered.
      const logs = Array.isArray((r as { logs?: unknown }).logs) ? ((r as { logs: unknown[] }).logs.filter(l => l && typeof l === 'object') as RouterLog[]) : [];
      try { depositMatches(acrossPairOf(call, group.chain, group.chainId), depositExpectationOf(call), logs, group.owner); }
      catch { return { ok: false, code: 'SIMULATION_BRIDGE_DEPOSIT_MISMATCH', callIndex: i }; }
    }
    const gas = uint(r.gasUsed);
    if (gas <= 0n || gas > 30_000_000n) return { ok: false, code: 'USER_FUNDED_SIMULATION_INVALID', callIndex: i };
    gasUsed.push(gas.toString()); outputs.push(output);
  }
  const healthFactorAfter: Record<string, string> = {};
  for (const [k, pool] of pools.entries()) {
    const r = results[accountReads + k] as { status?: unknown; returnData?: unknown } | null;
    if (!r || r.status !== '0x1' || typeof r.returnData !== 'string' || r.returnData.length < 2 + 6 * 64) return { ok: false, code: 'USER_FUNDED_SIMULATION_INVALID', callIndex: null };
    healthFactorAfter[pool] = BigInt('0x' + r.returnData.slice(2 + 5 * 64, 2 + 6 * 64)).toString();
  }
  // A batch that BORROWS must leave the owner's Aave account at or above the owner-signed Borrow flow's minimum health factor.
  for (const [i, call] of group.calls.entries()) if (call.kind === 'AAVE_V3_BORROW' && BigInt(healthFactorAfter[call.pool.toLowerCase()] ?? '0') < BORROW_MINIMUM_HEALTH_FACTOR)
    return { ok: false, code: 'BORROW_UNSAFE_HEALTH_FACTOR', callIndex: i };
  // A batch that WITHDRAWS collateral must leave the same minimum (the owner-signed Withdraw flow's rule).
  const takesCollateral = (pool: string, asset: string, index: number) => {
    const reserve = delegationAaveReserve(group.chain, pool, asset), configuration = wordAt(index);
    return !reserve || configuration === null || (configuration & reserveBits(reserve).collateral) !== 0n;
  };
  for (const [i, call] of group.calls.entries()) if (call.kind === 'AAVE_V3_WITHDRAW' && BigInt(healthFactorAfter[call.pool.toLowerCase()] ?? '0') < BORROW_MINIMUM_HEALTH_FACTOR
    && takesCollateral(call.pool, call.asset, at[i]! - 1))
    return { ok: false, code: 'WITHDRAW_UNSAFE_HEALTH_FACTOR', callIndex: i };
  return { ok: true, value: { method: 'eth_simulateV1', block, gasUsed, outputs, healthFactorAfter } };
}
