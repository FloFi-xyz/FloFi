// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 (ADR-0012): how one step runs from an automation wallet. The same six moves as every step driver (`drivers.ts`), on plain
 * transactions of the wallet itself: it is the sender, the payer of the network fee and the source of the funds.
 *
 *   simulate    everything read again now: chain, that the wallet is a plain account with nothing pending, token and ETH balances, Aave's reserve, the node's own run of
 *               the call, and the fee in the worst case. Anything short, stale or unreadable stops here
 *   authorize   the bytes are the grant's calls, one by one, and no others
 *   sign        Privy signs under the policy; the answer is compared with what was asked (`privy-wallet-signer.ts`)
 *   broadcast   the stored bytes, and only while the owner still lets the automation run (`mayBroadcast`)
 *   reconcile   the token's own Transfer event, of exactly this amount, from this wallet, to whom it was for
 *
 * A swap (BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-002) adds a price. It is quoted in every pool of the pair at each run, takes the one that pays most, and asks the router for that quote less the
 * automation's slippage, never for less than the owner's own minimum. Its approval and the swap leave together: one waiting for the other to be mined would only let the price move in between.
 *
 * Where the FloFi fee is collected (BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-003) it is in the swap's own transaction, and what is quoted, swapped and held against the minimum is the net amount.
 * It counts as received only when that transaction's own events show it reached the treasury: a swap that failed has none, and reading the same receipt again finds the same one.
 */
import { AAVE_V3_POOL_UPGRADES, EVM_NETWORKS } from '@defi-workflow-engine/action-registry';
import { assertSupplyCap, erc7710, readSupplyState, reserveFlags, type SupplyRpc } from '@defi-workflow-engine/reference-compiler';
import { assertExecutionEnabled } from '../server/execution-guard.ts';
import { feeOfCalls, maxFeeOf, SUPPLY_GAS, SWAP_GAS, withMargin, AUTOMATION_WALLET, automationReserve, chainIdOf, encodeCall, isSolana, targetOf, type AutomationWalletNeed } from './automation-wallet.ts';
import { isSolanaCall } from './automation-wallet-solana.ts';
import { bestQuote, boughtIn, encodeSwap, minimumOf, NATIVE_ETHER, netOf, poolOf, readSwap, SWAP_VENUES, type SwapCall } from './automation-wallet-swap.ts';
import { enrollmentOf } from './automation-wallet-adapter.ts';
import { wrappedNativeOf } from '../server/universal-router/wrapped-native.ts';
import { domainDigest } from './canonical.ts';
import type { ChainTransport } from './chains.ts';
import type { Reconciled, StepContext, StepDriver } from './drivers.ts';
import type { StepPlan } from './policy.ts';
import { assetKey } from './steps.ts';

const D = erc7710;
const fail = (code: string): never => { throw new Error(code); };
const TRANSFER = D.keccakHex('Transfer(address,address,uint256)');
const GAS_ORACLE = '0x420000000000000000000000000000000000000f', L1_FEE_BOUND = D.selectorOf('getL1FeeUpperBound(uint256)');
/** The largest signed transaction this driver makes is far below this many bytes; with the FloFi fee in it a swap is some 900. */
const l1Bytes = (need: AutomationWalletNeed) => feeOfCalls(need.calls) ? 1_024n : 512n, OP_STACK: ReadonlySet<string> = new Set(EVM_NETWORKS.profiles.filter(({ fees }) => fees.model === 'OP_STACK').map(({ chain }) => chain));
/** An Aave deposit before its approval is mined cannot be estimated; this covers it with the parent-chain data cost of Arbitrum One. */
const GAS_CEILING = 5_000_000n;
/** Signed bytes are first sent within this time of the reading they rest on. */
export const SEND_WINDOW_MS = 10 * 60_000;
/** A swap with the FloFi fee carries a deadline the router checks: the send window, and time to be mined after it. Never past the grant's own last instant, which the policy holds. */
const DEADLINE_SECONDS = 30 * 60;
type Prepared = { readonly calls: readonly { readonly to: string; readonly data: string; readonly method: string; readonly gas: string; readonly value?: string }[]; readonly maxFeePerGas: string; readonly maxPriorityFeePerGas: string; readonly nonce: string;
  readonly before: { readonly token: string; readonly native: string }; readonly notAfter: number };
type Sent = { readonly raw: string; readonly hash: string; readonly nonce: string; readonly method: string };
type Receipt = { readonly blockHash?: string; readonly transactionHash?: string; readonly from?: string; readonly status?: string; readonly blockNumber?: string; readonly gasUsed?: string; readonly effectiveGasPrice?: string; readonly l1Fee?: string | null; readonly logs?: readonly { readonly address: string; readonly topics: readonly string[]; readonly data: string }[] };
const mined = (receipt: Receipt, hash: string, wallet: string) => receipt.transactionHash?.toLowerCase() === hash && receipt.from?.toLowerCase() === wallet &&
  ['0x0', '0x1'].includes(receipt.status ?? '') && [receipt.blockNumber, receipt.gasUsed, receipt.effectiveGasPrice].every(v => v && /^0x[0-9a-f]+$/i.test(v) && BigInt(v) > 0n);
const needOf = (ctx: Pick<StepContext, 'binding'>): AutomationWalletNeed => ctx.binding.need.kind === 'AUTOMATION_WALLET_CALLS' ? ctx.binding.need : fail('DRIVER_STEP_MISMATCH');
const big = (v: unknown) => BigInt(String(v));
const topicAddress = (t: unknown) => typeof t === 'string' && /^0x0{24}[0-9a-f]{40}$/i.test(t) ? '0x' + t.slice(26).toLowerCase() : null;
const balanceOf = async (t: ChainTransport, token: string, who: string) => big(String(await t.rpc('eth_call', [{ to: token, data: D.selectorOf('balanceOf(address)') + who.slice(2).padStart(64, '0') }, 'latest'])).slice(0, 66));

/**
 * The FloFi fee of a mined swap, from that transaction's own events. A token goes from the wallet to the router, exactly the fee, and from the router to the treasury. ETH is wrapped by the router,
 * exactly the fee, and unwrapped again to be paid out; the address it is paid to is in the signed bytes, and the transaction undoes whole if that payment fails. The router hands over all it holds of
 * the asset, so the treasury may get more than the fee where a stranger left something there. What is recorded is the fee.
 */
function feeReceived(chain: string, swap: SwapCall, receipt: Receipt, wallet: string) {
  const fee = swap.fee!, amount = BigInt(fee.amount), zero = '0x' + '0'.repeat(40), own = (receipt.logs ?? []).filter(l => l.address.toLowerCase() === swap.tokenIn);
  const moved = (from: string, to: string) => own.filter(l => l.topics[0] === TRANSFER && topicAddress(l.topics[1]) === from && topicAddress(l.topics[2]) === to).map(l => BigInt(l.data));
  const said = (event: string) => own.filter(l => l.topics[0] === D.keccakHex(event) && topicAddress(l.topics[1]) === swap.router).map(l => BigInt(l.data)), burns = wrappedNativeOf(chain, swap.tokenIn)?.events === 'MINT_BURN';
  const taken = !swap.native ? moved(wallet, swap.router) : (burns ? moved(zero, swap.router) : said('Deposit(address,uint256)')).slice(1), given = !swap.native ? moved(swap.router, fee.treasury) : burns ? moved(swap.router, zero) : said('Withdrawal(address,uint256)');
  if (taken.length !== 1 || taken[0] !== amount || given.length !== 1 || given[0]! < amount) fail('RECONCILIATION_MISMATCH');
  const reserve = automationReserve(chain, swap.tokenIn) ?? fail('DRIVER_PROFILE_MISSING');
  return { ...fee, chain, address: swap.native ? NATIVE_ETHER : swap.tokenIn, decimals: reserve.decimals, principal: swap.amount, transactionHash: receipt.transactionHash!.toLowerCase(), verified: true as const };
}

type Planned = { readonly to: string; readonly data: string; readonly method: string; readonly value: bigint };
const hex = (v: bigint) => `0x${v.toString(16)}`;
const swapOf = (need: AutomationWalletNeed): SwapCall | null => { const last = need.calls.at(-1); return last?.kind === 'UNISWAP_V3_SWAP' ? last : null; };
/** Arbitrum One charges what it costs to post a transaction on Ethereum as gas of its own, on top of running it. A simulation leaves that part out; the network's own estimator gives it. */
const ARBITRUM = 'eip155:42161', NODE_INTERFACE = '0x00000000000000000000000000000000000000c8';
export async function postingGas(t: ChainTransport, chain: string, call: { readonly to: string; readonly data: string }): Promise<bigint> {
  if (chain !== ARBITRUM) return 0n;
  const bytes = call.data.slice(2), size = bytes.length / 2, word = (n: number) => n.toString(16).padStart(64, '0');
  const answer = String(await t.rpc('eth_call', [{ to: NODE_INTERFACE, data: D.selectorOf('gasEstimateL1Component(address,bool,bytes)') + call.to.slice(2).padStart(64, '0') + word(0) + word(96) + word(size) + bytes.padEnd(Math.ceil(size / 32) * 64, '0') }, 'latest']));
  return /^0x[0-9a-f]{192}$/i.test(answer) ? BigInt(answer.slice(0, 66)) : fail('DELEGATION_RPC_UNAVAILABLE');
}
/** A node that says it has no such method, in the words the common ones use. */
const lacks = (cause: unknown): boolean => /method|unsupported|not (?:supported|available|whitelisted)|METHOD_FORBIDDEN/i.test([cause, cause instanceof Error ? cause.cause : null].map(c => c instanceof Error ? c.message : '').join(' '));
/** Whether a node runs several calls together. Where it does not, a run sets aside the most a swap can take. */
export const simulatesTogether = (t: ChainTransport): Promise<boolean> => t.rpc('eth_simulateV1', [{ blockStateCalls: [{ calls: [] }], validation: false }, 'latest']).then(() => true, cause => !lacks(cause));
/** The gas of calls that depend on each other, run in order by the node on the state of now and then discarded. Null where a node does not offer it, which is not the same as one that did not answer. */
async function dryRun(t: ChainTransport, wallet: string, calls: readonly (Pick<Planned, 'to' | 'data' | 'value'> & { readonly gasLimit?: bigint })[]): Promise<readonly bigint[] | null> {
  let answer: unknown;
  try { answer = await t.rpc('eth_simulateV1', [{ blockStateCalls: [{ calls: calls.map(c => ({ from: wallet, to: c.to, data: c.data, value: hex(c.value), ...c.gasLimit ? { gas: hex(c.gasLimit) } : {} })) }], validation: false, traceTransfers: false }, 'latest']); }
  catch (cause) {
    if (lacks(cause)) return null;
    return fail(cause instanceof Error && cause.message === 'DELEGATION_RPC_UNAVAILABLE' ? 'DELEGATION_RPC_UNAVAILABLE' : 'SIMULATION_REVERTED');
  }
  const results = (answer as { calls?: { status?: string; gasUsed?: string }[] }[] | null)?.[0]?.calls;
  if (!Array.isArray(results) || results.length !== calls.length) return null;
  return results.some(r => r.status !== '0x1') ? fail('SIMULATION_REVERTED') : results.map(r => big(r.gasUsed));
}
/**
 * A node's answer that is not about the transaction (a rate limit, a header it does not have yet) is no verdict: only a refusal to run the call is. Everything else is asked again later.
 */
const patient = (t: ChainTransport): ChainTransport => ({ ...t, rpc: (method, params, context) => (context ? t.rpc(method, params, context) : t.rpc(method, params)).catch((cause: unknown) => {
  const text = cause instanceof Error ? cause.message : '';
  throw /^[A-Z][A-Z0-9_]{2,80}$/.test(text) || /revert|out of gas|invalid opcode|insufficient funds|exceeds (?:allowance|balance)/i.test(text) ? cause : new Error('DELEGATION_RPC_UNAVAILABLE', { cause });
}) });
export const automationWalletDriver: StepDriver = {
  id: 'AUTOMATION_WALLET',
  supports: ({ binding }) => binding.mechanism === AUTOMATION_WALLET && binding.need.kind === 'AUTOMATION_WALLET_CALLS' && !isSolana(binding.chain),
  async simulate(ctx) {
    const need = needOf(ctx), t = patient(ctx.transport), chain = ctx.step.chain, wallet = ctx.binding.walletAddress, now = ctx.now().getTime(), key = assetKey({ chain, address: need.asset }), swap = swapOf(need);
    if (big(await t.rpc('eth_chainId', [])) !== BigInt(chainIdOf(chain))) fail('WRONG_PROVIDER_CHAIN');
    const [code, latest, pending, native, token, gasPrice, tip] = await Promise.all([t.rpc('eth_getCode', [wallet, 'latest']), t.rpc('eth_getTransactionCount', [wallet, 'latest']), t.rpc('eth_getTransactionCount', [wallet, 'pending']),
      t.rpc('eth_getBalance', [wallet, 'latest']), swap?.native ? t.rpc('eth_getBalance', [wallet, 'latest']).then(big) : balanceOf(t, need.asset, wallet), t.rpc('eth_gasPrice', []), t.rpc('eth_maxPriorityFeePerGas', [])]);
    if (!['0x', '0x0'].includes(String(code).toLowerCase())) fail('AUTOMATION_WALLET_CODE_PRESENT');
    // Something of this wallet is on its way (its owner taking funds back, for one). Its outcome changes every balance read here.
    if (big(pending) !== big(latest)) fail('AUTOMATION_WALLET_NONCE_PENDING');
    if (token < need.amount) fail('AUTOMATION_WALLET_BALANCE_LOW');
    const until = Math.floor(Date.parse(ctx.grant.scope.expiresAt) / 1000), deadline = BigInt(Math.min(Math.floor(now / 1000) + DEADLINE_SECONDS, until));
    const quote = swap && (await bestQuote(t.rpc, chain, swap) ?? fail('SWAP_QUOTE_UNAVAILABLE')), minimum = swap && quote && (minimumOf(swap, quote.out, ctx.step.slippageBps ?? 0) ?? fail('SWAP_BELOW_MINIMUM'));
    let calls: Planned[] = need.calls.map(call => call.kind === 'UNISWAP_V3_SWAP' ? encodeSwap(call, quote!.fee, minimum!, deadline) : isSolanaCall(call) ? fail('DRIVER_STEP_MISMATCH') : { ...encodeCall(call), value: 0n });
    const last = need.calls.at(-1)!;
    // An approval an earlier run left unused is for exactly this router and is spent first.
    if (swap && calls.length > 1 && big(await t.rpc('eth_call', [{ to: swap.tokenIn, data: D.selectorOf('allowance(address,address)') + wallet.slice(2).padStart(64, '0') + swap.router.slice(2).padStart(64, '0') }, 'latest'])) >= need.amount) calls = calls.slice(-1);
    if (last.kind === 'AAVE_V3_SUPPLY') {
      const reserve = automationReserve(chain, need.asset) ?? fail('DRIVER_PROFILE_MISSING'), rpc: SupplyRpc = (method, params) => t.rpc(method, params);
      const state = await readSupplyState(rpc, reserve, wallet, last.onBehalfOf);
      if (state.reserveConfiguration === undefined || reserveFlags(state.reserveConfiguration).frozen) fail('SUPPLY_RESERVE_UNAVAILABLE');
      assertSupplyCap(reserve, state, need.amount.toString());
      // An approval that landed without its deposit is still there, for exactly this. Approving again would cost a fee, and some tokens (USDT) refuse to change one that is not zero.
      if (big(state.allowance) >= need.amount) calls = calls.slice(-1);
      // The original USDC markets predate the expanded registry's checks. Complete the same checks
      // at the pinned block before spending even an approval fee, without changing manual Supply.
      if (!('validateSupplyCap' in reserve)) {
        const tag = '0x' + state.block.toString(16);
        const call = (to: string, data: string) => t.rpc('eth_call', [{ to, data }, tag]);
        if (!('poolRevision' in reserve)) {
          const pin = AAVE_V3_POOL_UPGRADES.find(p => p.chain === chain) ?? fail('SUPPLY_DEPLOYMENT_MISMATCH');
          const [slot, code, provider, oracle, revision] = await Promise.all([
            t.rpc('eth_getStorageAt', [reserve.pool, '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc', tag]),
            t.rpc('eth_getCode', [pin.to, tag]), call(reserve.pool, D.selectorOf('ADDRESSES_PROVIDER()')),
            call(reserve.provider, D.selectorOf('getPriceOracle()')), call(reserve.pool, D.selectorOf('POOL_REVISION()'))]);
          if (big(slot) !== BigInt(pin.to) || !/^0x[0-9a-f]{2,}$/i.test(String(code)) || big(provider) !== BigInt(reserve.provider) ||
            !('oracle' in reserve) || big(oracle) !== BigInt(reserve.oracle) || big(revision) !== BigInt(pin.revision)) fail('SUPPLY_DEPLOYMENT_MISMATCH');
        }
        const cap = big(state.reserveConfiguration) >> 116n & (1n << 36n) - 1n;
        if (cap) {
          const data = String(await call(reserve.pool, D.selectorOf('getReserveData(address)') + reserve.asset.slice(2).padStart(64, '0')));
          if (!/^0x[0-9a-f]{832,}$/i.test(data)) fail('SUPPLY_CAP_STATE_UNAVAILABLE');
          const treasury = BigInt('0x' + data.slice(2 + 12 * 64, 2 + 13 * 64)), scaled = big(await call(reserve.aToken, D.selectorOf('scaledTotalSupply()')));
          const ray = 10n ** 27n, usage = ((scaled + treasury) * big(state.index) + ray / 2n) / ray;
          if (usage + need.amount > cap * 10n ** BigInt(reserve.decimals)) fail('SUPPLY_CAP_EXCEEDED');
        }
        if ((await t.rpc('eth_getBlockByNumber', [tag, false]) as { hash?: string })?.hash !== state.blockHash) fail('SUPPLY_REORG');
      }
    }
    const gas: bigint[] = [], together = swap && calls.length > 1 ? await dryRun(t, wallet, calls) : null;
    for (const [i, call] of calls.entries()) {
      // Only the first call can be run now: what follows needs its approval mined first.
      if (i > 0) { gas.push(!swap ? SUPPLY_GAS : together ? withMargin(together[i]! + await postingGas(t, chain, call)) : SWAP_GAS); continue; }
      let estimate: bigint;
      try { estimate = big(await t.rpc('eth_estimateGas', [{ from: wallet, to: call.to, value: hex(call.value), data: call.data }])); }
      catch (cause) { if (cause instanceof Error && cause.message === 'DELEGATION_RPC_UNAVAILABLE') throw cause; estimate = fail('SIMULATION_REVERTED'); }
      // A token that answers `false` instead of reverting would be paid for and move nothing.
      const answer = String(await t.rpc('eth_call', [{ from: wallet, to: call.to, data: call.data, ...call.value ? { value: hex(call.value) } : {} }, 'latest']));
      if (call.method === 'swap' ? (boughtIn(swap!, answer) ?? -1n) < minimum! : answer !== '0x' && !/^0x0{63}1$/.test(answer)) fail('SIMULATION_REVERTED');
      gas.push(withMargin(estimate));
    }
    if (gas.some(g => g > GAS_CEILING)) fail('GAS_ESTIMATE_EXCESSIVE');
    const maxFeePerGas = maxFeeOf(big(gasPrice), big(tip));
    const posting = OP_STACK.has(chain) ? big(await t.rpc('eth_call', [{ to: GAS_ORACLE, data: L1_FEE_BOUND + l1Bytes(need).toString(16).padStart(64, '0') }, 'latest'])) * 2n * BigInt(calls.length) : 0n;
    const networkFee = gas.reduce((sum, g) => sum + g * maxFeePerGas, 0n) + posting;
    if (big(native) - (swap?.native ? need.amount : 0n) < networkFee) fail('AUTOMATION_WALLET_FEE_LOW');
    const prepared: Prepared = { calls: calls.map((c, i) => ({ to: c.to, data: c.data, method: c.method, gas: gas[i]!.toString(), ...c.value ? { value: c.value.toString() } : {} })), maxFeePerGas: maxFeePerGas.toString(), maxPriorityFeePerGas: big(tip).toString(), nonce: big(latest).toString(),
      before: { token: token.toString(), native: big(native).toString() }, notAfter: now + SEND_WINDOW_MS };
    const plan: StepPlan = { stepIndex: ctx.step.index, chain, actionType: ctx.step.actionTypes[0] ?? 'unknown', adapterId: ctx.step.adapterId ?? 'unknown', targets: [...new Set(calls.map(c => c.to))], spend: [{ asset: key, amount: need.amount }],
      expectedReceive: quote ? [{ asset: assetKey(ctx.step.outputs[0]!), amount: quote.out }] : [], minimumReceive: quote ? [{ asset: assetKey(ctx.step.outputs[0]!), amount: minimum! }] : [], recipient: `${chain}:${need.recipient}`, slippageBps: swap ? ctx.step.slippageBps ?? 0 : 0, quotedAt: now, destinationChain: null, healthFactorAfter: null, networkFee: networkFee.toString(), ...swap?.fee ? { platformFee: { asset: key, ...swap.fee } } : {},
      provenance: t.provenance === 'MOCKED' ? 'MOCKED' : 'PUBLIC_READ_ONLY', simulationHash: domainDigest('flofi.automation-wallet-simulation.v1', { calls: calls.map(({ value, ...c }) => value ? { ...c, value } : c), networkFee, at: now }) };
    return { plan, prepared };
  },
  async authorize(ctx, prepared) {
    const { scope } = enrollmentOf(ctx.grant), { calls } = prepared as unknown as Prepared;
    /** One planned call is the grant's call in that place: byte for byte, or for a swap in everything the owner fixed. */
    const is = (c: Prepared['calls'][number], at: number): boolean => {
      const call = scope.calls[at], value = BigInt(c.value ?? '0');
      if (!call || isSolanaCall(call) || c.to !== targetOf(call)) return false;
      if (call.kind === 'UNISWAP_V3_SWAP') { const read = readSwap(call, { to: c.to, data: c.data, value }); return read !== null && (read.deadline === null || read.deadline * 1000n <= BigInt(Date.parse(scope.expiresAt))); }
      return value === 0n && c.data === encodeCall(call).data;
    }, allowed = scope.calls;
    // The whole of it, or its last call alone when the approval before it is already on the chain.
    const from = allowed.length - calls.length;
    return calls.length > 0 && (from === 0 || calls.length === 1) && calls.every((c, i) => is(c, from + i)) ? null : 'GRANT_SCOPE_EXCEEDED';
  },
  async sign(ctx, prepared) {
    const p = prepared as unknown as Prepared, signer = ctx.walletSigner ?? fail('AUTOMATION_WALLET_KEY_MISSING'), { enrollment } = enrollmentOf(ctx.grant), wallet = ctx.binding.walletAddress, chainId = chainIdOf(ctx.step.chain);
    // Never behind a nonce this grant already used: those bytes may still land.
    const base = ctx.grant.evmNextNonce !== null && ctx.grant.evmNextNonce > BigInt(p.nonce) ? fail('AUTOMATION_WALLET_NONCE_PENDING') : BigInt(p.nonce);
    const txs: Sent[] = [];
    for (const [i, c] of p.calls.entries()) {
      if (i > 0 && !await ctx.mayBroadcast?.()) fail('SUBMISSION_WITHHELD');
      const tx: erc7710.Eip1559 = { chainId: BigInt(chainId), nonce: base + BigInt(i), maxPriorityFeePerGas: BigInt(p.maxPriorityFeePerGas), maxFeePerGas: BigInt(p.maxFeePerGas), gasLimit: BigInt(c.gas), to: c.to, value: BigInt(c.value ?? '0'), data: c.data };
      const signed = await signer.signAutomationTransaction({ walletId: enrollment.walletId, address: wallet }, tx, `${ctx.grant.grantId}-${D.eip1559SigningHash(tx).slice(2, 34)}`);
      txs.push({ ...signed, nonce: tx.nonce.toString(), method: c.method });
    }
    return { submission: { kind: 'AUTOMATION_WALLET_TRANSACTIONS', chainId, from: wallet, txs, hashes: txs.map(x => x.hash), before: p.before, notAfter: p.notAfter }, calls: txs.length, nextNonce: base + BigInt(txs.length) };
  },
  async broadcast(ctx, submission) {
    if (big(await ctx.transport.rpc('eth_chainId', [])) !== BigInt(chainIdOf(ctx.step.chain))) fail('WRONG_PROVIDER_CHAIN');
    const late = ctx.now().getTime() > Number(submission.notAfter);
    let waiting = false, leaving = false;
    const sent = (submission.txs ?? []) as readonly Sent[], swap = swapOf(needOf(ctx));
    for (const [index, tx] of sent.entries()) {
      // What the chain already has is only watched. The rest is new to it: it needs the owner's permission as it is now, not as it was when signed.
      const seen = await ctx.transport.rpc('eth_getTransactionReceipt', [tx.hash]) as Receipt | null;
      if (seen) {
        if (!mined(seen, tx.hash, ctx.binding.walletAddress)) fail('RECONCILIATION_MISMATCH');
        continue;
      }
      if (await ctx.transport.rpc('eth_getTransactionByHash', [tx.hash])) { waiting = true; continue; }
      if (late) fail('SUBMISSION_STALE');
      if (index > 0 && !leaving) {
        const previous = sent[index - 1]!, receipt = await ctx.transport.rpc('eth_getTransactionReceipt', [previous.hash]) as Receipt | null;
        if (!receipt) return;
        if (receipt.status !== '0x1' || !mined(receipt, previous.hash, ctx.binding.walletAddress)) fail('SUBMISSION_WITHHELD');
      }
      // A restart, a slow signer or an approval can separate simulation from submission. Recheck the remaining
      // calls using the mined allowance and the fees of the exact signed bytes, including any earlier approval.
      // A swap right behind the approval that just left was checked with it.
      if (!leaving) await recheck(index);
      if (!await ctx.mayBroadcast?.()) fail('SUBMISSION_WITHHELD');
      if (ctx.now().getTime() > Number(submission.notAfter)) fail('SUBMISSION_STALE');
      assertExecutionEnabled();
      try { await ctx.transport.rpc('eth_sendRawTransaction', [tx.raw]); }
      catch (cause) {
        if (await ctx.transport.rpc('eth_getTransactionByHash', [tx.hash]).catch(() => null)) { leaving = swap !== null; continue; }
        throw new Error(cause instanceof Error && /nonce/i.test(cause.message) ? 'SUBMISSION_NONCE_CONFLICT' : 'SUBMISSION_BROADCAST_FAILED', { cause });
      }
      leaving = swap !== null;
    }
    // The network has it and does not take it: its fee fell behind. FloFi signs no other, so its owner is told and can replace it.
    if (waiting && late) fail('SUBMISSION_UNCONFIRMED');
    async function recheck(index: number): Promise<void> {
      const fresh = await automationWalletDriver.simulate(ctx), p = fresh.prepared as unknown as Prepared;
      const decoded = sent.map(s => D.decodeSignedEip1559(s.raw)), { scope } = enrollmentOf(ctx.grant);
      if (p.calls.length !== sent.length - index || await automationWalletDriver.authorize(ctx, fresh.prepared)) fail('SUBMISSION_WITHHELD');
      // A swap's signed bytes themselves, with the gas and the pool they name, on the state of now.
      const t = patient(ctx.transport), rest = decoded.slice(index).map(s => s.tx), ran = swap === null ? null : await dryRun(t, ctx.binding.walletAddress, rest).catch((cause: unknown) => fail(cause instanceof Error && cause.message === 'DELEGATION_RPC_UNAVAILABLE' ? cause.message : 'SUBMISSION_WITHHELD'));
      const needs = ran && await Promise.all(rest.map(async (x, i) => ran[i]! + await postingGas(t, ctx.step.chain, x)));
      let remaining = 0n, total = 0n;
      for (const [i, signed] of decoded.entries()) {
        const c = p.calls[i - index], x = signed.tx;
        if (signed.hash !== sent[i]!.hash || signed.from !== ctx.binding.walletAddress || x.chainId !== BigInt(chainIdOf(ctx.step.chain)) ||
          x.nonce !== BigInt(p.nonce) + BigInt(i - index) || i < index && x.value !== 0n || i >= index &&
          (!c || x.to !== c.to || x.value !== BigInt(c.value ?? '0') || (c.method === 'swap' ? !stillFair(x, fresh.plan) : x.data !== c.data) || (needs ? x.gasLimit < needs[i - index]! : !enough(x.gasLimit, BigInt(c.gas))))) fail('SUBMISSION_WITHHELD');
        total += x.gasLimit * x.maxFeePerGas;
        if (i >= index) remaining += x.gasLimit * x.maxFeePerGas;
      }
      const posting = OP_STACK.has(ctx.step.chain) ? big(await ctx.transport.rpc('eth_call', [{ to: GAS_ORACLE, data: L1_FEE_BOUND + l1Bytes(needOf(ctx)).toString(16).padStart(64, '0') }, 'latest'])) * 2n : 0n;
      if (total + posting * BigInt(sent.length) > BigInt(scope.maxNetworkFee) || remaining + posting * BigInt(p.calls.length) + (swap?.native ? BigInt(swap.amount) : 0n) > BigInt(p.before.native)) fail('SUBMISSION_WITHHELD');
    }
    /** Signed with room over an estimate that moves a little with every block (on Arbitrum One it carries the parent chain's cost): it has to cover the one of now, not repeat it. */
    function enough(signed: bigint, planned: bigint): boolean { return signed * 30n >= planned * 22n; }
    /** The minimum that was signed can still be met, and is not left far under the price of now: at most the automation's slippage once more. */
    function stillFair(x: { readonly to: string; readonly data: string; readonly value: bigint }, plan: StepPlan): boolean {
      const read = swap && readSwap(swap, x), out = plan.expectedReceive[0]?.amount ?? 0n, least = plan.minimumReceive[0]?.amount ?? 0n;
      return !!read && read.minimum <= out && read.minimum * 10_000n >= least * BigInt(10_000 - plan.slippageBps);
    }
  },
  async reconcile(ctx, submission): Promise<Reconciled> {
    const need = needOf(ctx), t = patient(ctx.transport), wallet = ctx.binding.walletAddress, key = assetKey({ chain: ctx.step.chain, address: need.asset }), swap = swapOf(need), sent = (submission.txs ?? []) as readonly Sent[];
    /**
     * Its place in the wallet's order went to another transaction, so this one can never happen. That is final and releases the budget, so it is not concluded from two nodes a block apart: the
     * place has to be taken in a finalized block, and the receipt is asked for once more after that. A node that cannot say what is final proves nothing.
     */
    if (big(await t.rpc('eth_chainId', [])) !== BigInt(chainIdOf(ctx.step.chain))) fail('WRONG_PROVIDER_CHAIN');
    const replaced = async (tx: Sent): Promise<boolean> => {
      const settled = await t.rpc('eth_getTransactionCount', [wallet, 'finalized']).then(big, () => null);
      if (settled === null || settled <= BigInt(tx.nonce)) return false;
      const [receipt, known] = await Promise.all([t.rpc('eth_getTransactionReceipt', [tx.hash]), t.rpc('eth_getTransactionByHash', [tx.hash])]);
      return receipt === null && known === null;
    };
    const receipts: (Receipt | null)[] = [];
    for (const tx of sent) {
      const receipt = await t.rpc('eth_getTransactionReceipt', [tx.hash]) as Receipt | null;
      if (!receipt && !await replaced(tx)) return { status: 'PENDING', spent: [], received: [], evidence: { pending: tx.hash } };
      if (receipt) {
        if (!mined(receipt, tx.hash, wallet) || !/^0x[0-9a-f]{64}$/i.test(receipt.blockHash ?? '') ||
          OP_STACK.has(ctx.step.chain) && !/^0x[0-9a-f]+$/i.test(receipt.l1Fee ?? '')) fail('RECONCILIATION_MISMATCH');
        // A reorg can undo a revert too. Hold the reservation until the receipt belongs to the finalized chain.
        const finalized = await t.rpc('eth_getBlockByNumber', ['finalized', false]) as { number?: string } | null;
        const block = await t.rpc('eth_getBlockByNumber', [receipt.blockNumber, false]) as { hash?: string } | null;
        if (!finalized?.number || big(finalized.number) < big(receipt.blockNumber) || block?.hash !== receipt.blockHash)
          return { status: 'PENDING', spent: [], received: [], evidence: { pending: tx.hash } };
      }
      receipts.push(receipt);
    }
    const fee = receipts.reduce((sum, r) => r ? sum + big(r.gasUsed ?? '0x0') * big(r.effectiveGasPrice ?? '0x0') + big(r.l1Fee ?? '0x0') : sum, 0n);
    const evidence = { txs: receipts.map((r, i) => ({ hash: sent[i]!.hash, method: sent[i]!.method, status: r ? r.status ?? null : 'REPLACED', block: r?.blockNumber ?? null })), payer: wallet, networkFee: fee.toString(), provenance: t.provenance };
    const action = receipts.at(-1), to = need.calls.at(-1)!.kind === 'AAVE_V3_SUPPLY' ? automationReserve(ctx.step.chain, need.asset)?.aToken.toLowerCase() ?? fail('DRIVER_PROFILE_MISSING') : need.recipient;
    if (!action) return { status: 'REVERTED', spent: [], received: [], evidence, code: 'SUBMISSION_REPLACED' };
    if (action.status !== '0x1') return { status: 'REVERTED', spent: [], received: [], evidence };
    if (swap) {
      // The pool's own transfers: the exact amount in (less the FloFi fee), and what it sent to the owner, which is what was received.
      const asked = readSwap(swap, D.decodeSignedEip1559(sent.at(-1)!.raw).tx) ?? fail('RECONCILIATION_MISMATCH'), pool = poolOf(SWAP_VENUES[ctx.step.chain] ?? fail('DRIVER_PROFILE_MISSING'), swap, asked.fee);
      const transfers = (token: string, from: string, to: string) => (action.logs ?? []).filter(l => l.address.toLowerCase() === token && l.topics[0] === TRANSFER && topicAddress(l.topics[1]) === from && topicAddress(l.topics[2]) === to).map(l => BigInt(l.data));
      const paid = transfers(swap.tokenIn, swap.native ? swap.router : wallet, pool), got = transfers(swap.tokenOut, pool, swap.recipient);
      if (paid.length !== 1 || paid[0] !== netOf(swap) || got.length !== 1 || got[0]! < asked.minimum) fail('RECONCILIATION_MISMATCH');
      const platformFee = swap.fee ? { platformFee: feeReceived(ctx.step.chain, swap, action, wallet) } : {};
      return { status: 'CONFIRMED', spent: [{ asset: key, amount: need.amount }], received: [{ asset: `${ctx.step.chain}/erc20:${swap.tokenOut}`, amount: got[0]! }], evidence: { ...evidence, pool, minimum: asked.minimum.toString(), ...platformFee } };
    }
    // The payment itself, not a balance: the owner may have moved funds in the same block.
    const moved = (action.logs ?? []).filter(l => l.address.toLowerCase() === need.asset && l.topics[0] === TRANSFER && topicAddress(l.topics[1]) === wallet);
    if (moved.length !== 1 || topicAddress(moved[0]!.topics[2]) !== to || BigInt(moved[0]!.data) !== need.amount) fail('RECONCILIATION_MISMATCH');
    const supply = need.calls.at(-1)!;
    if (supply.kind === 'AAVE_V3_SUPPLY' && !action.logs?.some(l => l.address.toLowerCase() === supply.pool &&
      l.topics[0] === D.keccakHex('Supply(address,address,address,uint256,uint16)') && topicAddress(l.topics[1]) === need.asset &&
      topicAddress(l.topics[2]) === supply.onBehalfOf && l.topics[3] === '0x' + '0'.repeat(64) &&
      l.data.toLowerCase() === '0x' + wallet.slice(2).padStart(64, '0') + need.amount.toString(16).padStart(64, '0'))) fail('RECONCILIATION_MISMATCH');
    return { status: 'CONFIRMED', spent: [{ asset: key, amount: need.amount }], received: [], evidence };
  },
};
