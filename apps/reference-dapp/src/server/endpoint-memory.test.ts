// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AVALANCHE-RPC-FEE-ALIGNMENT-001 (P02): what an endpoint is not asked twice, and everything that still is. */
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { MULTICALL3, rememberingRpc } from './endpoint-memory';
import type { Rpc } from './public-testnet-service';

const FACTORY = '0x' + 'fa'.repeat(20), ACCOUNT = '0x' + 'ab'.repeat(20), CODE = '0x6080', PIN = createHash('sha256').update(Buffer.from('6080', 'hex')).digest('hex');
function client(answers: Record<string, unknown>, { chain = true, env = {} as Record<string, string | undefined>, endpoint = 'https://a.example', chainId = 8453 } = {}) {
  const rpc = vi.fn<Rpc>(async (method, params) => { const value = answers[method === 'eth_getCode' ? String(params[0]).toLowerCase() : method]; if (value instanceof Error) throw value; return value; });
  let at = 1_000_000;
  const read = rememberingRpc(rpc, { chainId, endpoint, chain, contracts: { [MULTICALL3]: null, [FACTORY]: PIN } }, env, () => at);
  return { read, rpc, answers, later: (ms: number) => { at += ms; } };
}
describe('what an endpoint is not asked twice', () => {
  it('its chain, for a minute, and the code of a named immutable contract, for ten, whatever the block', async () => {
    const c = client({ eth_chainId: '0x2105', [MULTICALL3]: CODE, [FACTORY]: CODE });
    for (let i = 0; i < 3; i++) { expect(await c.read('eth_chainId', [])).toBe('0x2105'); expect(await c.read('eth_getCode', [MULTICALL3, `0x${i}`])).toBe(CODE); expect(await c.read('eth_getCode', [FACTORY.toUpperCase().replace('0X', '0x'), 'latest'])).toBe(CODE); }
    expect(c.rpc.mock.calls.filter(([method]) => method === 'eth_chainId')).toHaveLength(1); expect(c.rpc.mock.calls.filter(([, params]) => params[0] === MULTICALL3)).toHaveLength(1);
    c.later(60_000); await c.read('eth_chainId', []); await c.read('eth_getCode', [MULTICALL3, '0x9']); expect(c.rpc.mock.calls.filter(([method]) => method === 'eth_chainId')).toHaveLength(2); expect(c.rpc.mock.calls.filter(([, params]) => params[0] === MULTICALL3)).toHaveLength(1);
    c.later(540_000); await c.read('eth_getCode', [MULTICALL3, '0x9']); expect(c.rpc.mock.calls.filter(([, params]) => params[0] === MULTICALL3)).toHaveLength(2);
  });
  it('never keeps another chain, a failure, no code, code that is not the pinned one or a delegated account, and passes each answer on as it came', async () => {
    const c = client({ eth_chainId: '0x1', [MULTICALL3]: '0x', [FACTORY]: '0x6081' });
    for (let i = 0; i < 2; i++) { expect(await c.read('eth_chainId', [])).toBe('0x1'); expect(await c.read('eth_getCode', [MULTICALL3, '0x1'])).toBe('0x'); expect(await c.read('eth_getCode', [FACTORY, '0x1'])).toBe('0x6081'); }
    expect(c.rpc).toHaveBeenCalledTimes(6);
    c.answers.eth_chainId = new Error('PUBLIC_RPC_UNAVAILABLE'); await expect(c.read('eth_chainId', [])).rejects.toThrow('PUBLIC_RPC_UNAVAILABLE'); c.answers.eth_chainId = '0x2105'; expect(await c.read('eth_chainId', [])).toBe('0x2105'); expect(c.rpc).toHaveBeenCalledTimes(8);
    c.answers[MULTICALL3] = '0xef0100' + '11'.repeat(20); await c.read('eth_getCode', [MULTICALL3, '0x1']); await c.read('eth_getCode', [MULTICALL3, '0x1']); expect(c.rpc).toHaveBeenCalledTimes(10);
  });
  it('asks for everything else every time: an account\'s code, a balance, a call, a block', async () => {
    const c = client({ [ACCOUNT]: CODE, eth_getBalance: '0x1', eth_call: '0x1', eth_blockNumber: '0x1' });
    for (let i = 0; i < 2; i++) for (const [method, params] of [['eth_getCode', [ACCOUNT, '0x1']], ['eth_getBalance', [ACCOUNT, '0x1']], ['eth_call', [{ to: MULTICALL3 }, '0x1']], ['eth_blockNumber', []]] as const) await c.read(method, params);
    expect(c.rpc).toHaveBeenCalledTimes(8);
  });
  it('a client that may authorize something is asked for its chain every time', async () => {
    const c = client({ eth_chainId: '0x2105', [MULTICALL3]: CODE }, { chain: false });
    for (let i = 0; i < 2; i++) { await c.read('eth_chainId', []); await c.read('eth_getCode', [MULTICALL3, '0x1']); }
    expect(c.rpc.mock.calls.map(([method]) => method)).toEqual(['eth_chainId', 'eth_getCode', 'eth_chainId']);
  });
  it('is kept by endpoint and network, and GRYLOO_DEPLOYMENT_FACT_CACHE=off turns it off', async () => {
    const answers = () => ({ eth_chainId: '0x2105' }), shared = { env: process.env as Record<string, string | undefined> };
    const first = client(answers(), { ...shared, endpoint: 'https://memory-one.example' }); await first.read('eth_chainId', []);
    const same = client(answers(), { ...shared, endpoint: 'https://memory-one.example' }), other = client(answers(), { ...shared, endpoint: 'https://memory-two.example' }), chain = client({ eth_chainId: '0x1' }, { ...shared, endpoint: 'https://memory-one.example', chainId: 1 });
    for (const c of [same, other, chain]) await c.read('eth_chainId', []);
    expect([same, other, chain].map(c => c.rpc.mock.calls.length)).toEqual([0, 1, 1]);
    const off = client(answers(), { env: { GRYLOO_DEPLOYMENT_FACT_CACHE: 'off' } }); await off.read('eth_chainId', []); await off.read('eth_chainId', []); expect(off.rpc).toHaveBeenCalledTimes(2);
  });
});
