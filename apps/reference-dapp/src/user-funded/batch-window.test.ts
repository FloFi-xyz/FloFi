// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P04): the outcome of a wallet batch whose answer was lost, from the account's own history in the batch's window.
 *
 * The two production incidents, sanitized: two batches of one Smart Account, each a deadline guard and one native transfer to the same recipient, never
 * answered; the account's only transaction since was a plain transfer of the SECOND amount, inside the second window. Neither could be told before: native
 * value leaves no log, and the existing proof needs an account that did nothing. MOCKED chain with history; synthetic accounts and amounts.
 */
import { describe, expect, it } from 'vitest';
import { eip5792, erc4337, erc7710 } from '@defi-workflow-engine/reference-compiler';
import type { ChainTransport } from '../delegation/chains.ts';
import { MAX_WINDOW_TRANSACTIONS, observeBatchWindow } from './batch-window.ts';
import { evmCallsOf, type EvmGroupCalls } from './evm-calls.ts';
import { SUPERSEDED_WALLET_BATCH_LIMIT } from './groups.ts';

const address = (byte: string) => '0x' + byte.repeat(20), OWNER = address('11'), ROUTER = address('22'), PAYEE = address('33'), OTHER = address('44'), TOKEN = address('55');
const DELEGATED = '0xef0100' + erc4337.DELEGATOR_IMPLEMENTATION.slice(2).toLowerCase(), hex = (n: number | bigint) => '0x' + BigInt(n).toString(16), pad = (n: number) => '0x' + n.toString(16).padStart(64, '0');
const T0 = 1_760_000_000, PREPARED = 5_000, NONCE = 61;
type Sent = { block: number; nonce: number; to: string; value?: bigint; input?: string; status?: '0x0' | '0x1'; type?: string; authorizationList?: { nonce: string; address: string }[]; from?: string };

/** `amount` of ETH to PAYEE behind a deadline guard, prepared at block PREPARED and valid for 300 blocks (2 s each). */
function batch(amount: bigint, options: { from?: number; blocks?: number; calls?: EvmGroupCalls['calls'] } = {}) {
  const from = options.from ?? PREPARED, deadline = String(T0 + (from + (options.blocks ?? 300)) * 2);
  const group: EvmGroupCalls = { chain: 'eip155:8453', chainId: 8453, owner: OWNER, steps: [], calls: options.calls ?? [{ kind: 'DEADLINE_GUARD', deadline, router: ROUTER }, { kind: 'NATIVE_TRANSFER', to: PAYEE, amount: amount.toString() }] };
  return { kind: 'EVM_WALLET_BATCH', owner: OWNER, group, request: eip5792.sendCallsRequest(8453, OWNER, evmCallsOf(group), '0x' + 'ab'.repeat(32)), fromBlock: String(from) };
}
const callData = (p: { group: EvmGroupCalls }) => erc4337.batchCallData(evmCallsOf(p.group));
function chain(sent: readonly Sent[] = [], options: { head?: number; code?: (block: number) => string; logs?: readonly { block: number; topic: string }[]; dead?: string; extraNonces?: readonly number[] } = {}) {
  const head = options.head ?? 9_000, reads: string[] = [];
  const txs = sent.map((t, i) => ({ ...t, hash: pad(0xaaa0 + i) }));
  const rpc: ChainTransport['rpc'] = async (method, params) => {
    reads.push(method);
    if (options.dead === method) throw new Error('PUBLIC_RPC_HISTORY_UNAVAILABLE');
    const at = (tag: unknown) => tag === 'finalized' ? head : Number(BigInt(String(tag)));
    switch (method) {
      case 'eth_getBlockByNumber': { const n = at(params[0]); if (n > head) return null;
        const mine = txs.filter(t => t.block === n);
        return { number: hex(n), hash: pad(n), timestamp: hex(T0 + n * 2), transactions: params[1] ? mine.map(t => ({ hash: t.hash, from: t.from ?? OWNER, to: t.to, value: hex(t.value ?? 0n), input: t.input ?? '0x', nonce: hex(t.nonce),
          type: t.type ?? '0x2', ...t.authorizationList ? { authorizationList: t.authorizationList } : {} })) : mine.map(t => t.hash) }; }
      case 'eth_getTransactionCount': { const n = at(params[1]);
        return hex(NONCE + txs.filter(t => (t.from ?? OWNER) === OWNER && t.block <= n).length + (options.extraNonces ?? []).filter(b => b <= n).length); }
      case 'eth_getCode': return options.code?.(at(params[1])) ?? DELEGATED;
      case 'eth_getTransactionReceipt': { const t = txs.find(x => x.hash === params[0])!; return { transactionHash: t.hash, blockHash: pad(t.block), status: t.status ?? '0x1' }; }
      case 'eth_getLogs': { const f = params[0] as { fromBlock: string; toBlock: string; topics: (string | null)[] };
        return (options.logs ?? []).filter(l => l.block >= Number(f.fromBlock) && l.block <= Number(f.toBlock) && l.topic === f.topics[0]); }
      default: throw new Error('UNEXPECTED ' + method);
    }
  };
  return { transport: { chain: 'eip155:8453', provenance: 'MOCKED', rpc } as ChainTransport, reads };
}

describe('a batch whose answer was lost', () => {
  it('is found as the account\'s own transaction with exactly its calldata: the answer the wallet never gave', async () => {
    const p = batch(7n * 10n ** 15n);
    const simple = '0xef0100' + erc4337.SIMPLE_7702_ACCOUNT_V0_8.slice(2).toLowerCase();
    for (const [input, code] of [[callData(p), DELEGATED], [erc4337.simple7702CallData(evmCallsOf(p.group)), simple]] as const)
      expect(await observeBatchWindow(chain([{ block: 5_040, nonce: 61, to: OWNER, input }], { code: () => code }).transport, p)).toEqual({ state: 'EXECUTED', transactionHash: pad(0xaaa0), reverted: false, block: '5040', blockHash: pad(5_040) });
    // Among other transactions of the account, and with the upgrade that some wallets sign in the same transaction.
    const busy = chain([{ block: 5_010, nonce: 61, to: OTHER, value: 5n }, { block: 5_040, nonce: 62, to: OWNER, input: callData(p), type: '0x4',
      authorizationList: [{ nonce: hex(63), address: erc4337.DELEGATOR_IMPLEMENTATION }] }], { extraNonces: [5_040], code: b => b < 5_040 ? '0x' : DELEGATED });
    expect(await observeBatchWindow(busy.transport, p)).toMatchObject({ state: 'EXECUTED', transactionHash: pad(0xaaa1) });
  });
  it('that reverted is told as such, unless a later copy of it ran', async () => {
    const p = batch(7n * 10n ** 15n), failed: Sent = { block: 5_040, nonce: 61, to: OWNER, input: callData(p), status: '0x0' };
    expect(await observeBatchWindow(chain([failed]).transport, p)).toMatchObject({ state: 'EXECUTED', reverted: true, transactionHash: pad(0xaaa0) });
    expect(await observeBatchWindow(chain([failed, { ...failed, block: 5_050, nonce: 62, status: '0x1' }]).transport, p)).toMatchObject({ state: 'EXECUTED', reverted: false, transactionHash: pad(0xaaa1) });
  });
});

/**
 * BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P01): the same two incidents as production really holds them (read on Base, 2026-12-28): the account had no code, and the
 * public endpoint answers its whole history and refuses every log query. The proof asked for logs all the same, so neither could ever be told.
 */
describe('an account without code needs no logs', () => {
  const plain: Sent = { block: 5_120, nonce: 61, to: PAYEE, value: 2n * 10n ** 15n }, bare = { code: () => '0x', dead: 'eth_getLogs' };
  it('proves that the batch never ran while every log query is refused, and asks for none', async () => {
    const nothing = chain([], bare), other = chain([plain], bare);
    expect(await observeBatchWindow(nothing.transport, batch(7n * 10n ** 15n))).toMatchObject({ state: 'NOT_EXECUTED', transactions: 0, elsewhere: null });
    expect(await observeBatchWindow(other.transport, batch(7n * 10n ** 15n))).toMatchObject({ state: 'NOT_EXECUTED', transactions: 1, elsewhere: null });
    for (const read of [nothing, other]) expect(read.reads).not.toContain('eth_getLogs');
  });
  it('the same payment made on its own is still told, never read as the batch', async () => {
    expect(await observeBatchWindow(chain([plain], bare).transport, batch(2n * 10n ** 15n))).toMatchObject({ state: 'NOT_EXECUTED', elsewhere: pad(0xaaa0) });
  });
  it('an account that has code, or had an authorization take effect inside the window, still needs its logs', async () => {
    const p = batch(7n * 10n ** 15n), through = { block: 5_040, topic: erc4337.USER_OPERATION_EVENT_TOPIC };
    // It is a pinned delegate throughout.
    expect(await observeBatchWindow(chain([], { dead: 'eth_getLogs' }).transport, p)).toEqual({ state: 'UNPROVEN', reason: 'BATCH_WINDOW_RPC_UNAVAILABLE', final: false });
    // No code at either end, but delegated and cleared again in between: an authorization used one of its numbers.
    const between = { code: (b: number) => b >= 5_030 && b < 5_060 ? DELEGATED : '0x' };
    const cycle: Sent[] = [{ block: 5_030, nonce: 61, to: OTHER, type: '0x4', authorizationList: [{ nonce: hex(62), address: erc4337.DELEGATOR_IMPLEMENTATION }] },
      { block: 5_060, nonce: 63, to: OTHER, type: '0x4', authorizationList: [{ nonce: hex(64), address: address('00') }] }];
    const extraNonces = [5_030, 5_060];
    for (const logs of [[], [through]]) {
      const seen = await observeBatchWindow(chain(cycle, { ...between, extraNonces, logs }).transport, p);
      expect(seen.state).not.toBe('EXECUTED');
      if (logs.length) expect(seen).toMatchObject({ state: 'UNPROVEN' });
    }
    expect(await observeBatchWindow(chain(cycle, { ...between, extraNonces, dead: 'eth_getLogs' }).transport, p)).toMatchObject({ state: 'UNPROVEN' });
    // The same with every number explained: the clearing hides beside an authorization of a pinned delegate that did not take effect. Only the logs can tell.
    const hidden: Sent[] = [cycle[0]!, { ...cycle[1]!, authorizationList: [{ nonce: hex(64), address: address('00') }, { nonce: hex(64), address: erc4337.DELEGATOR_IMPLEMENTATION }] }];
    expect(await observeBatchWindow(chain(hidden, { ...between, extraNonces, logs: [through] }).transport, p)).toEqual({ state: 'UNPROVEN', reason: 'BATCH_WINDOW_ACCOUNT_OPERATION_FOUND', final: true });
    expect(await observeBatchWindow(chain(hidden, { ...between, extraNonces, dead: 'eth_getLogs' }).transport, p)).toEqual({ state: 'UNPROVEN', reason: 'BATCH_WINDOW_RPC_UNAVAILABLE', final: false });
  });
});

describe('the two incidents (sanitized)', () => {
  // One plain transfer of 0.002 ETH, in the second request's window only.
  const plain: Sent = { block: 5_520, nonce: 61, to: PAYEE, value: 2n * 10n ** 15n };
  it('the first request (0.007 ETH) provably never ran: its window closed on an account that had sent nothing', async () => {
    expect(await observeBatchWindow(chain([plain]).transport, batch(7n * 10n ** 15n))).toEqual({ state: 'NOT_EXECUTED', fromBlock: '5000', provenAtBlock: '5301', blockHash: pad(5_301), transactions: 0, elsewhere: null });
  });
  it('the same when that other transfer falls inside its window too: another amount is another payment', async () => {
    expect(await observeBatchWindow(chain([{ ...plain, block: 5_100 }]).transport, batch(7n * 10n ** 15n))).toMatchObject({ state: 'NOT_EXECUTED', transactions: 1, elsewhere: null });
  });
  it('the second request (0.002 ETH) never ran as a request, and the same payment, made on its own in its window, is told and never attributed', async () => {
    expect(await observeBatchWindow(chain([plain]).transport, batch(2n * 10n ** 15n, { from: 5_400 }))).toMatchObject({ state: 'NOT_EXECUTED', transactions: 1, elsewhere: pad(0xaaa0) });
    // A reverted copy paid nobody.
    expect(await observeBatchWindow(chain([{ ...plain, status: '0x0' }]).transport, batch(2n * 10n ** 15n, { from: 5_400 }))).toMatchObject({ state: 'NOT_EXECUTED', elsewhere: null });
  });
});

describe('what the chain does not settle stays unknown', () => {
  const p = batch(7n * 10n ** 15n), unproven = (reason: string, final: boolean) => ({ state: 'UNPROVEN', reason, final });
  it('a window that has not closed in a finalized block, or a read nobody answers, decides nothing yet', async () => {
    expect(await observeBatchWindow(chain([], { head: 5_300 }).transport, p)).toEqual(unproven('BATCH_WINDOW_OPEN', false));
    for (const dead of ['eth_getTransactionCount', 'eth_getLogs', 'eth_getCode', 'eth_getBlockByNumber']) expect(await observeBatchWindow(chain([], { dead }).transport, p)).toEqual(unproven('BATCH_WINDOW_RPC_UNAVAILABLE', false));
    expect(await observeBatchWindow(chain([{ block: 5_010, nonce: 61, to: OTHER }], { dead: 'eth_getTransactionReceipt' }).transport, p)).toEqual(unproven('BATCH_WINDOW_RPC_UNAVAILABLE', false));
    expect(await observeBatchWindow(null, p)).toEqual(unproven('BATCH_WINDOW_RPC_UNAVAILABLE', false));
  });
  it('anything done for the account by somebody else, an account call FloFi cannot read, or a number nothing explains', async () => {
    for (const topic of [erc4337.USER_OPERATION_EVENT_TOPIC, erc7710.REDEEMED_DELEGATION_TOPIC])
      expect(await observeBatchWindow(chain([], { logs: [{ block: 5_100, topic }] }).transport, p)).toEqual(unproven('BATCH_WINDOW_ACCOUNT_OPERATION_FOUND', true));
    expect(await observeBatchWindow(chain([{ block: 5_100, nonce: 61, to: OWNER, input: '0xe9ae5c53' }]).transport, p)).toEqual(unproven('BATCH_WINDOW_ACCOUNT_CALL_UNKNOWN', true));
    expect(await observeBatchWindow(chain([], { extraNonces: [5_100] }).transport, p)).toEqual(unproven('BATCH_WINDOW_NONCE_UNEXPLAINED', true));
    // An upgrade to a contract nobody pinned explains nothing.
    expect(await observeBatchWindow(chain([{ block: 5_100, nonce: 61, to: OTHER, type: '0x4', authorizationList: [{ nonce: hex(62), address: OTHER }] }], { extraNonces: [5_100] }).transport, p))
      .toEqual(unproven('BATCH_WINDOW_NONCE_UNEXPLAINED', true));
  });
  it('an account whose code acts by other means, or one too active to read', async () => {
    expect(await observeBatchWindow(chain([], { code: () => '0xef0100' + OTHER.slice(2) }).transport, p)).toEqual(unproven('BATCH_WINDOW_ACCOUNT_CODE_UNKNOWN', true));
    expect(await observeBatchWindow(chain([], { code: b => b > 5_200 ? '0x6001' : DELEGATED }).transport, p)).toEqual(unproven('BATCH_WINDOW_ACCOUNT_CODE_UNKNOWN', true));
    const many = Array.from({ length: Number(MAX_WINDOW_TRANSACTIONS) + 1 }, (_, i): Sent => ({ block: 5_010 + i, nonce: 61 + i, to: OTHER }));
    expect(await observeBatchWindow(chain(many).transport, p)).toEqual(unproven('BATCH_WINDOW_ACCOUNT_TOO_ACTIVE', true));
  });
  it('an artifact that is not atomic, carries no deadline, was paid by FloFi or names a replaced block', async () => {
    expect(await observeBatchWindow(chain().transport, { ...p, request: { ...p.request, atomicRequired: false } })).toEqual(unproven('DECLINE_PROOF_NOT_ATOMIC', true));
    expect(await observeBatchWindow(chain().transport, batch(1n, { calls: [{ kind: 'NATIVE_TRANSFER', to: PAYEE, amount: '1' }] }))).toEqual(unproven('DECLINE_PROOF_NO_DEADLINE', true));
    expect(await observeBatchWindow(chain().transport, { ...p, sponsorship: { grantId: 'g', paymaster: OTHER } })).toEqual(unproven('DECLINE_PROOF_SPONSORED', true));
    expect(await observeBatchWindow(chain().transport, { ...p, fromBlockHash: pad(1) })).toEqual(unproven('BATCH_WINDOW_ANCHOR_CHANGED', true));
    expect(await observeBatchWindow(chain().transport, null)).toMatchObject({ state: 'UNPROVEN', final: true });
  });
});

describe('requests of one group prepared more than once', () => {
  it('are one question: any of them found is the answer, and all their windows have to close', async () => {
    const first = batch(7n * 10n ** 15n), again = { ...batch(7n * 10n ** 15n, { from: 5_400 }), superseded: [{ group: first.group, fromBlock: '5000' }] };
    expect(await observeBatchWindow(chain([{ block: 5_040, nonce: 61, to: OWNER, input: callData(first) }]).transport, again)).toMatchObject({ state: 'EXECUTED', block: '5040' });
    expect(await observeBatchWindow(chain().transport, again)).toMatchObject({ state: 'NOT_EXECUTED', fromBlock: '5000', provenAtBlock: '5701' });
  });
  it('a token payment made on its own is recognized the same way', async () => {
    const deadline = String(T0 + 5_300 * 2), p = batch(0n, { calls: [{ kind: 'DEADLINE_GUARD', deadline, router: ROUTER }, { kind: 'ERC20_TRANSFER', token: TOKEN, to: PAYEE, amount: '250000' }] });
    const [, transfer] = evmCallsOf(p.group);
    expect(await observeBatchWindow(chain([{ block: 5_100, nonce: 61, to: TOKEN, input: transfer!.data }]).transport, p)).toMatchObject({ state: 'NOT_EXECUTED', elsewhere: pad(0xaaa0) });
  });
});

describe('a transaction that carries the batch is not yet a batch that ran', () => {
  const p = batch(7n * 10n ** 15n), self: Sent = { block: 5_040, nonce: 61, to: OWNER, input: callData(p) };
  it('a self-call to an address without code succeeds and does nothing: never an execution', async () => {
    expect(await observeBatchWindow(chain([self], { code: () => '0x' }).transport, p)).toMatchObject({ state: 'NOT_EXECUTED', transactions: 1, elsewhere: null });
    // An authorization that did not take effect (its number never moved) changes nothing about that.
    expect(await observeBatchWindow(chain([{ ...self, type: '0x4', authorizationList: [{ nonce: hex(70), address: erc4337.DELEGATOR_IMPLEMENTATION }] }], { code: () => '0x' }).transport, p)).toMatchObject({ state: 'NOT_EXECUTED' });
  });
  it('nor is one read by another account than the calldata is written for, or one whose code went away again', async () => {
    const simple = '0xef0100' + erc4337.SIMPLE_7702_ACCOUNT_V0_8.slice(2).toLowerCase(), unread = { state: 'UNPROVEN', reason: 'BATCH_WINDOW_ACCOUNT_CALL_UNKNOWN', final: true };
    expect(await observeBatchWindow(chain([self], { code: () => simple }).transport, p)).toEqual(unread);
    expect(await observeBatchWindow(chain([{ ...self, input: erc4337.simple7702CallData(evmCallsOf(p.group)) }], { code: () => simple }).transport, p)).toMatchObject({ state: 'EXECUTED', reverted: false });
    expect(await observeBatchWindow(chain([self], { code: b => b < 5_040 ? DELEGATED : '0x' }).transport, p)).toEqual(unread);
  });
  it('the account acting through the Delegation Manager or an EntryPoint itself is not "something else"', async () => {
    for (const to of [erc7710.DELEGATION_FRAMEWORK_V1_3.delegationManager, erc4337.ENTRY_POINT_V0_7, erc4337.ENTRY_POINT_V0_8])
      expect(await observeBatchWindow(chain([{ block: 5_100, nonce: 61, to: to.toLowerCase(), input: '0xcef6d209' }]).transport, p)).toEqual({ state: 'UNPROVEN', reason: 'BATCH_WINDOW_ACCOUNT_CALL_UNKNOWN', final: true });
  });
  it('a number explained by a pinned authorization still needs the account to be that delegate afterwards', async () => {
    const lists = chain([{ block: 5_100, nonce: 61, to: OTHER, type: '0x4', authorizationList: [{ nonce: hex(62), address: OTHER }, { nonce: hex(62), address: erc4337.DELEGATOR_IMPLEMENTATION }] }],
      { extraNonces: [5_100], code: b => b === 5_100 ? '0xef0100' + OTHER.slice(2) : DELEGATED });
    expect(await observeBatchWindow(lists.transport, p)).toEqual({ state: 'UNPROVEN', reason: 'BATCH_WINDOW_ACCOUNT_CODE_UNKNOWN', final: true });
  });
  it('a copy that reverted never hides the same payment made on its own, or an earlier request FloFi no longer keeps', async () => {
    const failed: Sent = { ...self, status: '0x0' }, alone: Sent = { block: 5_050, nonce: 62, to: PAYEE, value: 7n * 10n ** 15n };
    expect(await observeBatchWindow(chain([failed, alone]).transport, p)).toMatchObject({ state: 'NOT_EXECUTED', elsewhere: pad(0xaaa1) });
    const again = { ...p, superseded: Array.from({ length: SUPERSEDED_WALLET_BATCH_LIMIT }, () => ({ group: p.group, fromBlock: '5000' })) };
    expect(await observeBatchWindow(chain([failed]).transport, again)).toEqual({ state: 'UNPROVEN', reason: 'BATCH_WINDOW_PREPARED_TOO_OFTEN', final: true });
  });
});

describe('what a wallet may do with a request besides sending it as asked', () => {
  const deadline = String(T0 + 5_300 * 2), swap = batch(0n, { calls: [{ kind: 'ERC20_APPROVE', token: TOKEN, spender: ROUTER, amount: '250000' },
    { kind: 'UNISWAP_V3_EXACT_INPUT_SINGLE', router: ROUTER, tokenIn: TOKEN, tokenOut: OTHER, fee: 500, amountIn: '250000', quotedAmountOut: '100', amountOutMinimum: '99', deadline }] as never });
  it('sent one by one by a wallet that ignores atomicity, any of its calls makes the request more than "never ran"', async () => {
    const [approve, exactInput] = evmCallsOf(swap.group);
    const both: Sent[] = [{ block: 5_100, nonce: 61, to: TOKEN, input: approve!.data }, { block: 5_101, nonce: 62, to: ROUTER, input: exactInput!.data }];
    expect(await observeBatchWindow(chain(both).transport, swap)).toMatchObject({ state: 'NOT_EXECUTED', elsewhere: pad(0xaaa0) });
    expect(await observeBatchWindow(chain([{ ...both[1]!, nonce: 61 }]).transport, swap)).toMatchObject({ state: 'NOT_EXECUTED', elsewhere: pad(0xaaa0) });
    expect(await observeBatchWindow(chain([{ block: 5_100, nonce: 61, to: ROUTER, input: '0x12345678' }]).transport, swap)).toMatchObject({ state: 'NOT_EXECUTED', elsewhere: null });
  });
  it('two requests of the group that both ran are never reported as one', async () => {
    const first = batch(7n * 10n ** 15n), again = { ...batch(7n * 10n ** 15n, { from: 5_100 }), superseded: [{ group: first.group, fromBlock: '5000' }] };
    const twice: Sent[] = [{ block: 5_040, nonce: 61, to: OWNER, input: callData(first) }, { block: 5_140, nonce: 62, to: OWNER, input: callData(again) }];
    expect(await observeBatchWindow(chain(twice).transport, again)).toEqual({ state: 'UNPROVEN', reason: 'BATCH_WINDOW_EXECUTED_TWICE', final: true });
  });
});

describe('providers that keep only part of the answer', () => {
  const p = batch(7n * 10n ** 15n);
  /** `history` answers everything but logs; `logs` has no account history. Each is asked through the deployment's pool. */
  const pooled = (sent: readonly Sent[], logsBlock = (n: number) => pad(n), cap = 5_000) => {
    const full = chain(sent).transport.rpc, spans: number[] = [];
    const history: ChainTransport['rpc'] = async (method, params) => { if (method === 'eth_getLogs') throw new Error('PUBLIC_RPC_UNAVAILABLE'); return full(method, params); };
    const logs: ChainTransport['rpc'] = async (method, params) => {
      if (method === 'eth_getTransactionCount' || method === 'eth_getCode') throw new Error('PUBLIC_RPC_HISTORY_UNAVAILABLE');
      if (method === 'eth_getLogs') { const f = params[0] as { fromBlock: string; toBlock: string }, span = Number(f.toBlock) - Number(f.fromBlock) + 1;
        if (span > cap) throw Object.assign(new Error('PUBLIC_RPC_UNAVAILABLE'), { rpcErrorCode: -32600, rpcRangeRefused: true }); spans.push(span); }
      const answer = await full(method, params);
      return method === 'eth_getBlockByNumber' ? { ...answer as object, hash: logsBlock(Number((answer as { number: string }).number)) } : answer;
    };
    const within: NonNullable<ChainTransport['withReadProvider']> = async (_key, observe) => { let last: unknown; for (const rpc of [history, logs]) try { return await observe(rpc); } catch (cause) { last = cause; } throw last; };
    return { transport: { chain: 'eip155:8453', provenance: 'MOCKED', rpc: history, withReadProvider: within } as ChainTransport, spans };
  };
  it('answer it together when they hold the same final block, also in narrow ranges', async () => {
    const narrow = pooled([], undefined, 100);
    expect(await observeBatchWindow(narrow.transport, p)).toMatchObject({ state: 'NOT_EXECUTED', transactions: 0 });
    expect(Math.max(...narrow.spans)).toBeLessThanOrEqual(100);
  });
  it('and prove nothing when they do not', async () => {
    expect(await observeBatchWindow(pooled([], n => pad(n + 1)).transport, p)).toEqual({ state: 'UNPROVEN', reason: 'BATCH_WINDOW_RPC_UNAVAILABLE', final: false });
  });
});
