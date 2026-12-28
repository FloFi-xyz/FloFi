// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P02): what one turn of the bridges' read queue carries, on fetch doubles (no network). The pace of the queue is unchanged;
 * the reads waiting for a turn share it, each still judged as a read of its own, and an endpoint that cannot answer envelopes or answers nothing never makes
 * a bridge fail where single reads, or another endpoint, would have answered.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBaseSepoliaReviewContext } from '@defi-workflow-engine/reference-linter';
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { editorReducer, initialEditor } from '../domain/editor';
import { createRouterHarness, ROUTER_MOCK_CODE_PINS, ROUTER_OWNER } from '../../e2e/router-harness';
import { failoverReadRpc } from './bridge-read-rpc';
import { createPooledReadRpc } from './public-testnet-rpc';
import type { Rpc } from './public-testnet-service';
import { ROUTER_ARBITRUM_RPC_METHODS, ROUTER_BASE_RPC_METHODS } from './router-runtime';
import { createRouterService } from './router-service';

type Item = { id: number; method: string; params: unknown[] };
type Reply = { result: unknown } | { error: { code: number; message: string } };
const METHODS = ['eth_chainId', 'eth_getBlockByNumber', 'eth_call', 'eth_getBalance', 'eth_getTransactionReceipt', 'eth_getLogs'];
/** Endpoints by URL. Each records what every request carried; `whole` may answer a request itself (a status, a body, or a rejection). */
function endpoints(nodes: Record<string, { answer: (item: Item) => Reply | Promise<Reply>; whole?: (body: Item | Item[]) => number | object | 'DOWN' | undefined }>) {
  const sent: Record<string, (Item | Item[])[]> = Object.fromEntries(Object.keys(nodes).map(url => [url, []]));
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as Item | Item[], node = nodes[url]!;
    sent[url]!.push(body);
    const whole = node.whole?.(body);
    if (whole === 'DOWN') throw new TypeError('fetch failed');
    if (typeof whole === 'number') return new Response('{}', { status: whole });
    const one = async (item: Item) => ({ jsonrpc: '2.0', id: item.id, ...await node.answer(item) });
    return Response.json(whole ?? (Array.isArray(body) ? (await Promise.all(body.map(one))).reverse() : await one(body)));
  });
  return sent;
}
const echo = (item: Item): Reply => ({ result: `${item.method}:${JSON.stringify(item.params)}` });
const client = (url: string, chainId = 42161, pacing = {}) => createPooledReadRpc(url, chainId, { minIntervalMs: 0, ...pacing }, METHODS, 3_000);
const methods = (sent: (Item | Item[])[]) => sent.map(body => Array.isArray(body) ? body.map(item => item.method) : body.method);
const balance = (rpc: Rpc, who: string) => rpc('eth_getBalance', [who, '0x1']);
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('one turn of the bridges\' read queue', () => {
  it('reads asked together share one envelope, answered by id; the same read asked twice is sent once', async () => {
    const sent = endpoints({ a: { answer: echo } }), rpc = client('a');
    const answers = await Promise.all([balance(rpc, 'x'), rpc('eth_call', [{ to: 't' }, '0x1']), balance(rpc, 'x'), balance(rpc, 'y')]);
    expect(answers).toEqual(['eth_getBalance:["x","0x1"]', 'eth_call:[{"to":"t"},"0x1"]', 'eth_getBalance:["x","0x1"]', 'eth_getBalance:["y","0x1"]']);
    expect(methods(sent.a!)).toEqual([['eth_getBalance', 'eth_call', 'eth_getBalance']]);
  });
  it('a read that arrives while the queue waits for its turn joins that turn; one asked after it left takes the next', async () => {
    vi.useFakeTimers();
    const sent = endpoints({ a: { answer: echo } }), rpc = client('a', 42161, { minIntervalMs: 250 });
    const first = balance(rpc, 'x');
    await vi.advanceTimersByTimeAsync(10);
    const second = balance(rpc, 'y');
    await vi.advanceTimersByTimeAsync(100);
    const third = balance(rpc, 'z');
    await vi.advanceTimersByTimeAsync(500);
    await Promise.all([first, second, third]);
    expect(sent.a!.map(body => Array.isArray(body) ? body.map(item => item.params[0]) : body.params[0])).toEqual(['x', ['y', 'z']]);
  });
  it('receipts, logs and full blocks travel alone; public Base carries five reads at most', async () => {
    const sent = endpoints({ a: { answer: echo } }), rpc = client('a', 8453);
    await Promise.all([rpc('eth_getTransactionReceipt', ['h']), rpc('eth_getLogs', [{}]), rpc('eth_getBlockByNumber', ['0x1', true]), ...['1', '2', '3', '4', '5', '6'].map(who => balance(rpc, who))]);
    expect(methods(sent.a!).map(turn => Array.isArray(turn) ? turn.length : turn)).toEqual(['eth_getTransactionReceipt', 'eth_getLogs', 'eth_getBlockByNumber', 5, 'eth_getBalance']);
  });
  it('a revert or missing history is the answer of that read alone; an item the endpoint rate-limited is asked again once, alone', async () => {
    let limited = true;
    const sent = endpoints({ a: { answer: item => item.params[0] === 'revert' ? { error: { code: 3, message: 'execution reverted' } }
      : item.params[0] === 'old' ? { error: { code: -32000, message: 'missing trie node' } }
      : item.params[0] === 'busy' && limited ? (limited = false, { error: { code: 429, message: 'too many requests' } }) : echo(item) } }), rpc = client('a');
    const settled = await Promise.allSettled(['revert', 'old', 'busy', 'fine'].map(who => balance(rpc, who)));
    expect(settled.map(entry => entry.status === 'fulfilled' ? entry.value : (entry.reason as Error).message))
      .toEqual(['PUBLIC_RPC_RESPONSE_INVALID', 'PUBLIC_RPC_HISTORY_UNAVAILABLE', 'eth_getBalance:["busy","0x1"]', 'eth_getBalance:["fine","0x1"]']);
    expect(sent.a).toHaveLength(2);
  });
  it.each<[string, (body: Item | Item[]) => number | object | undefined]>([
    ['HTTP 429', body => Array.isArray(body) ? 429 : undefined], ['HTTP 405', body => Array.isArray(body) ? 405 : undefined],
    ['one error for the whole envelope', body => Array.isArray(body) ? { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'batch not supported' } } : undefined],
    ['a missing item', body => Array.isArray(body) ? body.slice(1).map(item => ({ jsonrpc: '2.0', id: item.id, result: '0xbad' })) : undefined],
  ])('an endpoint that refuses envelopes (%s): no item is used, every read is asked alone, and envelopes pause there', async (_name, whole) => {
    const sent = endpoints({ a: { answer: echo, whole } }), rpc = client('a');
    expect(await Promise.all([balance(rpc, 'x'), balance(rpc, 'y')])).toEqual(['eth_getBalance:["x","0x1"]', 'eth_getBalance:["y","0x1"]']);
    await Promise.all([balance(rpc, 'z'), balance(rpc, 'w')]);
    expect(sent.a!.filter(Array.isArray)).toHaveLength(1);
    expect(sent.a!.filter(body => !Array.isArray(body))).toHaveLength(4);
  });
  it('an endpoint that does not answer is left at once: the pool\'s next endpoint answers every read, again in one turn', async () => {
    const chain = (item: Item): Reply => item.method === 'eth_chainId' ? { result: '0xa4b1' } : echo(item);
    let up = true;
    const sent = endpoints({ a: { answer: chain, whole: () => up ? undefined : 'DOWN' }, b: { answer: chain } });
    const rpc = failoverReadRpc([client('a'), client('b')], 42161);
    await balance(rpc, 'first');
    up = false;
    expect(await Promise.all(['x', 'y', 'z'].map(who => balance(rpc, who)))).toHaveLength(3);
    expect(sent.a!.slice(2)).toHaveLength(1);
    expect(methods(sent.b!)).toEqual(['eth_chainId', ['eth_getBalance', 'eth_getBalance', 'eth_getBalance']]);
  });
  it('an endpoint that fails envelopes with a status or a silence of its own fails once, then is asked read by read (nothing else would ever get through)', async () => {
    for (const failure of [403, 500, 'DOWN'] as const) {
      const sent = endpoints({ a: { answer: echo, whole: body => Array.isArray(body) ? failure : undefined } }), rpc = client('a');
      expect((await Promise.allSettled([balance(rpc, 'x'), balance(rpc, 'y')])).map(entry => entry.status)).toEqual(['rejected', 'rejected']);
      expect(await Promise.all([balance(rpc, 'x'), balance(rpc, 'y')])).toEqual(['eth_getBalance:["x","0x1"]', 'eth_getBalance:["y","0x1"]']);
      expect(methods(sent.a!)).toEqual([['eth_getBalance', 'eth_getBalance'], 'eth_getBalance', 'eth_getBalance']);
    }
  });
  it('two flows that read the same endpoint share its pace; another endpoint has its own', async () => {
    vi.useFakeTimers();
    const sent = endpoints({ a: { answer: echo }, b: { answer: echo } }), pace = { minIntervalMs: 250 };
    const reads = [balance(client('a', 8453, pace), 'x'), balance(client('a', 8453, pace), 'y'), balance(client('b', 8453, pace), 'z')];
    await vi.advanceTimersByTimeAsync(100);
    expect([sent.a!.length, sent.b!.length]).toEqual([1, 1]);
    await vi.advanceTimersByTimeAsync(250);
    await Promise.all(reads);
    expect(sent.a!).toHaveLength(2);
  });
  it('read by read, the first read nobody answers ends the rest: a dead endpoint never holds the queue for each of them', async () => {
    const sent = endpoints({ a: { answer: echo, whole: body => Array.isArray(body) ? 405 : 'DOWN' } }), rpc = client('a');
    const settled = await Promise.allSettled(['1', '2', '3', '4', '5', '6', '7', '8'].map(who => balance(rpc, who)));
    expect(settled.every(entry => entry.status === 'rejected' && (entry.reason as Error).message === 'PUBLIC_RPC_UNAVAILABLE')).toBe(true);
    expect(sent.a).toHaveLength(2);
  });
  it('reads of different callers never share an envelope with a caller that may leave; an abandoned read is never sent', async () => {
    const sent = endpoints({ a: { answer: echo } }), rpc = client('a'), gone = new AbortController();
    gone.abort();
    await expect(rpc('eth_getBalance', ['x', '0x1'], { signal: gone.signal })).rejects.toThrow('RPC_READ_ABANDONED');
    const mine = new AbortController().signal;
    await Promise.all([rpc('eth_getBalance', ['x', '0x1'], { signal: mine }), rpc('eth_getBalance', ['y', '0x1'], { signal: mine }), balance(rpc, 'z')]);
    expect(methods(sent.a!).map(turn => Array.isArray(turn) ? turn.length : 1)).toEqual([2, 1]);
    await expect(rpc('eth_sendRawTransaction', ['0x'])).rejects.toThrow('PUBLIC_RPC_METHOD_DENIED');
  });
});

describe('the turns a bridge takes (production, 2026-12-28: 33 for each begin, 7 for each hand-off, one every 250 ms)', () => {
  let harness: ReturnType<typeof createRouterHarness>;
  beforeEach(() => { harness = createRouterHarness({ autoFillSeconds: null }); });
  it('simulates, prepares the approval and the deposit and hands them off in a third of the turns, with every check in place', async () => {
    const answer = (rpc: Rpc) => async (item: Item): Promise<Reply> => { try { return { result: await rpc(item.method, item.params) }; } catch { return { error: { code: 3, message: 'execution reverted' } }; } };
    const sent = endpoints({ base: { answer: answer(harness.baseRpc) }, arbitrum: { answer: answer(harness.arbitrumRpc) } });
    const pooled = (url: string, chainId: number, allowed: readonly string[]) => failoverReadRpc([createPooledReadRpc(url, chainId, { minIntervalMs: 0 }, allowed, 3_000)], chainId);
    const service = createRouterService({ storage: createFileExecutionStorage(await mkdtemp(join(tmpdir(), 'flofi-turns-')), 'ROUTER_BUSY'), sourceRpc: pooled('base', 8453, ROUTER_BASE_RPC_METHODS),
      destinationRpc: pooled('arbitrum', 42161, ROUTER_ARBITRUM_RPC_METHODS), providers: harness.providers, provenance: 'MOCKED', executionEnabled: true, now: harness.clock, mockedCodePins: ROUTER_MOCK_CODE_PINS });
    const workflow = structuredClone(editorReducer(initialEditor(), { type: 'ADD_ROUTER_BRIDGE', input: { source: 'Base', destination: 'Arbitrum', token: 'USDC', amount: '10', recipient: '', slippage: '50', routing: 'AUTO' },
      source: 'CANVAS', baseRevision: 0 }, createBaseSepoliaReviewContext()).workflow) as unknown as SemanticWorkflow;
    const turns = async <T>(work: () => Promise<T>) => { const before = sent.base!.length + sent.arbitrum!.length, value = await work(); return { value, turns: sent.base!.length + sent.arbitrum!.length - before }; };
    const run = await turns(() => service.simulate(workflow, ROUTER_OWNER));
    expect(run.turns).toBeLessThanOrEqual(12);
    await service.review(run.value.id, run.value.review.commitment, workflow);
    for (const step of ['APPROVAL', 'DEPOSIT']) {
      const seen = sent.base!.length, begun = await turns(() => service.begin(run.value.id, ROUTER_OWNER, workflow));
      expect(begun.value.attempt.step).toBe(step); expect(begun.turns).toBeLessThanOrEqual(10);
      // Nothing the request was checked against is left out: the contracts' code, the pause switch, the balances, both nonces, the simulation and the fee estimate.
      const asked = sent.base!.slice(seen).flat();
      expect(asked.filter(item => item.method === 'eth_getCode')).toHaveLength(4);
      expect(new Set(asked.map(item => item.method))).toEqual(new Set(['eth_chainId', 'eth_getBlockByNumber', 'eth_getCode', 'eth_getStorageAt', 'eth_call', 'eth_getBalance', 'eth_getTransactionCount', 'eth_simulateV1',
        'eth_estimateGas']));
      expect((await turns(() => service.handoff(run.value.id))).turns).toBeLessThanOrEqual(3);
      await service.report(run.value.id, { kind: 'HASH', hash: harness.wallet.send(begun.value.transaction, {}) });
      harness.advance(4);
      expect((await service.observe(run.value.id)).attempts.at(-1)).toMatchObject({ step, state: 'CONFIRMED' });
    }
  });
});
