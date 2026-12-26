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
 */
import { assertSupplyCap, erc7710, readSupplyState, reserveFlags, type SupplyRpc } from '@defi-workflow-engine/reference-compiler';
import { assertExecutionEnabled } from '../server/execution-guard.ts';
import { maxFeeOf, SUPPLY_GAS, withMargin, AUTOMATION_WALLET, automationReserve, chainIdOf, encodeCall, type AutomationWalletNeed } from './automation-wallet.ts';
import { enrollmentOf } from './automation-wallet-adapter.ts';
import { domainDigest } from './canonical.ts';
import type { ChainTransport } from './chains.ts';
import type { Reconciled, StepContext, StepDriver } from './drivers.ts';
import type { StepPlan } from './policy.ts';

const D = erc7710;
const fail = (code: string): never => { throw new Error(code); };
const TRANSFER = D.keccakHex('Transfer(address,address,uint256)');
const GAS_ORACLE = '0x420000000000000000000000000000000000000f', L1_FEE_BOUND = D.selectorOf('getL1FeeUpperBound(uint256)');
/** The largest signed transaction this driver makes is far below this many bytes. */
const L1_BYTES = 512n, OP_STACK: ReadonlySet<string> = new Set(['eip155:8453']);
/** An Aave deposit before its approval is mined cannot be estimated; this covers it with the parent-chain data cost of Arbitrum One. */
const GAS_CEILING = 5_000_000n;
/** Signed bytes are first sent within this time of the reading they rest on. */
export const SEND_WINDOW_MS = 10 * 60_000;
type Prepared = { readonly calls: readonly { readonly to: string; readonly data: string; readonly method: string; readonly gas: string }[]; readonly maxFeePerGas: string; readonly maxPriorityFeePerGas: string; readonly nonce: string;
  readonly before: { readonly token: string; readonly native: string }; readonly notAfter: number };
type Sent = { readonly raw: string; readonly hash: string; readonly nonce: string; readonly method: string };
type Receipt = { readonly status?: string; readonly blockNumber?: string; readonly gasUsed?: string; readonly effectiveGasPrice?: string; readonly l1Fee?: string | null; readonly logs?: readonly { readonly address: string; readonly topics: readonly string[]; readonly data: string }[] };
const needOf = (ctx: Pick<StepContext, 'binding'>): AutomationWalletNeed => ctx.binding.need.kind === 'AUTOMATION_WALLET_CALLS' ? ctx.binding.need : fail('DRIVER_STEP_MISMATCH');
const big = (v: unknown) => BigInt(String(v));
const topicAddress = (t: unknown) => typeof t === 'string' && /^0x0{24}[0-9a-f]{40}$/i.test(t) ? '0x' + t.slice(26).toLowerCase() : null;
const balanceOf = async (t: ChainTransport, token: string, who: string) => big(String(await t.rpc('eth_call', [{ to: token, data: D.selectorOf('balanceOf(address)') + who.slice(2).padStart(64, '0') }, 'latest'])).slice(0, 66));

export const automationWalletDriver: StepDriver = {
  id: 'AUTOMATION_WALLET',
  supports: ({ binding }) => binding.mechanism === AUTOMATION_WALLET && binding.need.kind === 'AUTOMATION_WALLET_CALLS',
  async simulate(ctx) {
    const need = needOf(ctx), t = ctx.transport, chain = ctx.step.chain, wallet = ctx.binding.walletAddress, now = ctx.now().getTime(), key = `${chain}/erc20:${need.asset}`;
    if (big(await t.rpc('eth_chainId', [])) !== BigInt(chainIdOf(chain))) fail('WRONG_PROVIDER_CHAIN');
    const [code, latest, pending, native, token, gasPrice, tip] = await Promise.all([t.rpc('eth_getCode', [wallet, 'latest']), t.rpc('eth_getTransactionCount', [wallet, 'latest']), t.rpc('eth_getTransactionCount', [wallet, 'pending']),
      t.rpc('eth_getBalance', [wallet, 'latest']), balanceOf(t, need.asset, wallet), t.rpc('eth_gasPrice', []), t.rpc('eth_maxPriorityFeePerGas', [])]);
    if (!['0x', '0x0'].includes(String(code).toLowerCase())) fail('AUTOMATION_WALLET_CODE_PRESENT');
    // Something of this wallet is on its way (its owner taking funds back, for one). Its outcome changes every balance read here.
    if (big(pending) !== big(latest)) fail('AUTOMATION_WALLET_NONCE_PENDING');
    if (token < need.amount) fail('AUTOMATION_WALLET_BALANCE_LOW');
    const calls = need.calls.map(encodeCall), last = need.calls.at(-1)!;
    if (last.kind === 'AAVE_V3_SUPPLY') {
      const reserve = automationReserve(chain, need.asset) ?? fail('DRIVER_PROFILE_MISSING'), rpc: SupplyRpc = (method, params) => t.rpc(method, params);
      const state = await readSupplyState(rpc, reserve, wallet, last.onBehalfOf);
      if (state.reserveConfiguration === undefined || reserveFlags(state.reserveConfiguration).frozen) fail('SUPPLY_RESERVE_UNAVAILABLE');
      assertSupplyCap(reserve, state, need.amount.toString());
      // Some registered reserves carry no cap check of their own. A deposit over the cap would fail after its approval was paid for, so it is asked here for those.
      const cap = big(state.reserveConfiguration) >> 116n & (1n << 36n) - 1n;
      if (cap && !('validateSupplyCap' in reserve) && big(await t.rpc('eth_call', [{ to: reserve.aToken, data: D.selectorOf('totalSupply()') }, 'latest'])) + need.amount > cap * 10n ** BigInt(reserve.decimals)) fail('SUPPLY_CAP_EXCEEDED');
    }
    const gas: bigint[] = [];
    for (const [i, call] of calls.entries()) {
      // Only the first call can be run now: a deposit needs its approval mined first.
      if (i > 0) { gas.push(SUPPLY_GAS); continue; }
      let estimate: bigint;
      try { estimate = big(await t.rpc('eth_estimateGas', [{ from: wallet, to: call.to, value: '0x0', data: call.data }])); }
      catch (cause) { if (cause instanceof Error && cause.message === 'DELEGATION_RPC_UNAVAILABLE') throw cause; estimate = fail('SIMULATION_REVERTED'); }
      // A token that answers `false` instead of reverting would be paid for and move nothing.
      const answer = String(await t.rpc('eth_call', [{ from: wallet, to: call.to, data: call.data }, 'latest']));
      if (answer !== '0x' && !/^0x0{63}1$/.test(answer)) fail('SIMULATION_REVERTED');
      gas.push(withMargin(estimate));
    }
    if (gas.some(g => g > GAS_CEILING)) fail('GAS_ESTIMATE_EXCESSIVE');
    const maxFeePerGas = maxFeeOf(big(gasPrice), big(tip));
    const posting = OP_STACK.has(chain) ? big(await t.rpc('eth_call', [{ to: GAS_ORACLE, data: L1_FEE_BOUND + L1_BYTES.toString(16).padStart(64, '0') }, 'latest'])) * 2n * BigInt(calls.length) : 0n;
    const networkFee = gas.reduce((sum, g) => sum + g * maxFeePerGas, 0n) + posting;
    if (big(native) < networkFee) fail('AUTOMATION_WALLET_FEE_LOW');
    const prepared: Prepared = { calls: calls.map((c, i) => ({ to: c.to, data: c.data, method: c.method, gas: gas[i]!.toString() })), maxFeePerGas: maxFeePerGas.toString(), maxPriorityFeePerGas: big(tip).toString(), nonce: big(latest).toString(),
      before: { token: token.toString(), native: big(native).toString() }, notAfter: now + SEND_WINDOW_MS };
    const plan: StepPlan = { stepIndex: ctx.step.index, chain, actionType: ctx.step.actionTypes[0] ?? 'unknown', adapterId: ctx.step.adapterId ?? 'unknown', targets: [...new Set(calls.map(c => c.to))], spend: [{ asset: key, amount: need.amount }],
      expectedReceive: [], minimumReceive: [], recipient: `${chain}:${need.recipient}`, slippageBps: 0, quotedAt: now, destinationChain: null, healthFactorAfter: null, networkFee: networkFee.toString(),
      provenance: t.provenance === 'MOCKED' ? 'MOCKED' : 'PUBLIC_READ_ONLY', simulationHash: domainDigest('flofi.automation-wallet-simulation.v1', { calls, networkFee, at: now }) };
    return { plan, prepared };
  },
  async authorize(ctx, prepared) {
    const { scope } = enrollmentOf(ctx.grant), allowed = scope.calls.map(encodeCall), { calls } = prepared as unknown as Prepared;
    return calls.length === allowed.length && calls.every((c, i) => c.to === allowed[i]!.to && c.data === allowed[i]!.data) ? null : 'GRANT_SCOPE_EXCEEDED';
  },
  async sign(ctx, prepared) {
    const p = prepared as unknown as Prepared, signer = ctx.walletSigner ?? fail('AUTOMATION_WALLET_KEY_MISSING'), { enrollment } = enrollmentOf(ctx.grant), wallet = ctx.binding.walletAddress, chainId = chainIdOf(ctx.step.chain);
    // Never behind a nonce this grant already used: those bytes may still land.
    const base = ctx.grant.evmNextNonce !== null && ctx.grant.evmNextNonce > BigInt(p.nonce) ? fail('AUTOMATION_WALLET_NONCE_PENDING') : BigInt(p.nonce);
    const txs: Sent[] = [];
    for (const [i, c] of p.calls.entries()) {
      const tx: erc7710.Eip1559 = { chainId: BigInt(chainId), nonce: base + BigInt(i), maxPriorityFeePerGas: BigInt(p.maxPriorityFeePerGas), maxFeePerGas: BigInt(p.maxFeePerGas), gasLimit: BigInt(c.gas), to: c.to, value: 0n, data: c.data };
      const signed = await signer.signAutomationTransaction({ walletId: enrollment.walletId, address: wallet }, tx, `${ctx.grant.grantId}-${D.eip1559SigningHash(tx).slice(2, 34)}`);
      txs.push({ ...signed, nonce: tx.nonce.toString(), method: c.method });
    }
    return { submission: { kind: 'AUTOMATION_WALLET_TRANSACTIONS', chainId, from: wallet, txs, hashes: txs.map(x => x.hash), before: p.before, notAfter: p.notAfter }, calls: txs.length, nextNonce: base + BigInt(txs.length) };
  },
  async broadcast(ctx, submission) {
    for (const tx of (submission.txs ?? []) as readonly Sent[]) {
      // What the chain already has is only watched. The rest is new to it: it needs the owner's permission as it is now, not as it was when signed.
      if (await ctx.transport.rpc('eth_getTransactionByHash', [tx.hash]).catch(() => null)) continue;
      if (await ctx.transport.rpc('eth_getTransactionReceipt', [tx.hash]).catch(() => null)) continue;
      if (ctx.now().getTime() > Number(submission.notAfter)) fail('SUBMISSION_STALE');
      if (!await ctx.mayBroadcast?.()) fail('SUBMISSION_WITHHELD');
      assertExecutionEnabled();
      try { await ctx.transport.rpc('eth_sendRawTransaction', [tx.raw]); }
      catch (cause) {
        if (await ctx.transport.rpc('eth_getTransactionByHash', [tx.hash]).catch(() => null)) continue;
        throw new Error(cause instanceof Error && /nonce/i.test(cause.message) ? 'SUBMISSION_NONCE_CONFLICT' : 'SUBMISSION_BROADCAST_FAILED', { cause });
      }
    }
  },
  async reconcile(ctx, submission): Promise<Reconciled> {
    const need = needOf(ctx), t = ctx.transport, wallet = ctx.binding.walletAddress, key = `${ctx.step.chain}/erc20:${need.asset}`, sent = (submission.txs ?? []) as readonly Sent[];
    const latest = big(await t.rpc('eth_getTransactionCount', [wallet, 'latest']));
    const receipts: (Receipt | null)[] = [];
    for (const tx of sent) {
      const receipt = await t.rpc('eth_getTransactionReceipt', [tx.hash]) as Receipt | null;
      // Its place in the wallet's order went to another transaction: this one can never happen. A node that still knows it says otherwise.
      const replaced = !receipt && latest > BigInt(tx.nonce) && await t.rpc('eth_getTransactionByHash', [tx.hash]).catch(() => 'UNKNOWN') === null;
      if (!receipt && !replaced) return { status: 'PENDING', spent: [], received: [], evidence: { pending: tx.hash } };
      receipts.push(receipt);
    }
    const fee = receipts.reduce((sum, r) => r ? sum + big(r.gasUsed ?? '0x0') * big(r.effectiveGasPrice ?? '0x0') + big(r.l1Fee ?? '0x0') : sum, 0n);
    const evidence = { txs: receipts.map((r, i) => ({ hash: sent[i]!.hash, method: sent[i]!.method, status: r ? r.status ?? null : 'REPLACED', block: r?.blockNumber ?? null })), payer: wallet, networkFee: fee.toString(), provenance: t.provenance };
    const action = receipts.at(-1), to = need.calls.at(-1)!.kind === 'AAVE_V3_SUPPLY' ? automationReserve(ctx.step.chain, need.asset)?.aToken.toLowerCase() ?? fail('DRIVER_PROFILE_MISSING') : need.recipient;
    if (!action || action.status !== '0x1') return { status: 'REVERTED', spent: [], received: [], evidence };
    // The payment itself, not a balance: the owner may have moved funds in the same block.
    const moved = (action.logs ?? []).filter(l => l.address.toLowerCase() === need.asset && l.topics[0] === TRANSFER && topicAddress(l.topics[1]) === wallet);
    if (moved.length !== 1 || topicAddress(moved[0]!.topics[2]) !== to || BigInt(moved[0]!.data) !== need.amount || receipts.some(r => r?.status !== '0x1')) fail('RECONCILIATION_MISMATCH');
    return { status: 'CONFIRMED', spent: [{ asset: key, amount: need.amount }], received: [], evidence };
  },
};
