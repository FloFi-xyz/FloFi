// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002 (WS04): one MCP request reads each deployment fact (a flow's mode, its info, the
 * sequence facts) at most once. The memo lives in the request that created it and nowhere else: another request, another principal or a
 * later call reads again, and nothing owner-scoped (a run, a record, an evidence, a journal, a preview) is ever remembered.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STRATEGY_EXAMPLES } from '../engine/strategy-examples';
import { BASE_MAINNET_HARNESS } from '../server/base-mainnet';
import { BASE_TOKEN_LIST_TEXT } from '../server/base-mainnet.test-harness';
import { credential, gatewayEnv, session } from './gateway.test-harness';
import { requestFacts, type McpRuntime } from './runtime';
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';

const example = (id: string) => STRATEGY_EXAMPLES.find(e => e.id === id)!.strategy;
/** A runtime that records every deployment-fact read and every owner-scoped read. */
function counting(overrides: Partial<McpRuntime> = {}) {
  const calls: string[] = [];
  const runtime = { kind: 'embedded',
    mode: async (flow: string) => { calls.push('mode:' + flow); return 'harness'; },
    info: async (flow: string) => { calls.push('info:' + flow); return { executionEnabled: true }; },
    sequences: async () => { calls.push('sequences'); return { enabled: true, delegation: null, userFunded: null }; },
    preview: async () => { calls.push('preview'); return { ok: false, code: 'UNUSED' }; },
    run: async (_id: string, owner: string) => { calls.push('run:' + owner); return { ok: true, value: null }; },
    journal: async () => { calls.push('journal'); return { ok: true, value: null }; },
    evidence: async () => { calls.push('evidence'); return { ok: true, value: null }; },
    record: async () => { calls.push('record'); return { ok: true, value: null }; },
    ...overrides } as unknown as McpRuntime;
  const count = (label: string) => calls.filter(call => call === label).length;
  return { runtime, calls, count };
}

describe('requestFacts: deployment facts are read once per request', () => {
  it('reads a flow\'s mode, its info and the sequence facts once, however often the request asks', async () => {
    const c = counting(), facts = requestFacts(c.runtime);
    expect(await Promise.all([facts.mode('base-swap'), facts.mode('base-swap'), facts.mode('ethereum-swap')])).toEqual(['harness', 'harness', 'harness']);
    expect(await facts.mode('base-swap')).toBe('harness');
    await facts.info!('base-swap'); await facts.info!('base-swap');
    await facts.sequences!(); await facts.sequences!(); await facts.sequences!();
    expect(c.calls).toEqual(['mode:base-swap', 'mode:ethereum-swap', 'info:base-swap', 'sequences']);
  });

  it('never remembers an owner-scoped read: runs, records, evidence, journals and previews are read every time', async () => {
    const c = counting(), facts = requestFacts(c.runtime);
    for (let i = 0; i < 2; i += 1) {
      await facts.run('run-1', 'A'); await facts.record!('base-swap', 'run-1', 'A'); await facts.evidence('base-swap', 'run-1', 'A');
      await facts.journal('run-1', 'A', null, 25); await facts.preview('base-swap', []);
    }
    expect(c.calls).toEqual(['run:A', 'record', 'evidence', 'journal', 'preview', 'run:A', 'record', 'evidence', 'journal', 'preview']);
  });

  it('`off` and unknown are not remembered either: that is also how a failed read answers, so the next ask reads again', async () => {
    const modes: ('off' | null | 'live')[] = ['off', null, 'live'], infos: ({ executionEnabled: boolean } | null)[] = [null, { executionEnabled: true }];
    const c = counting({ mode: async () => modes.length ? modes.shift()! : 'live', info: async () => infos.length ? infos.shift()! : null } as Partial<McpRuntime>);
    const facts = requestFacts(c.runtime);
    expect([await facts.mode('base-swap'), await facts.mode('base-swap'), await facts.mode('base-swap'), await facts.mode('base-swap')]).toEqual(['off', null, 'live', 'live']);
    expect(modes).toEqual([]);
    expect([await facts.info!('base-swap'), await facts.info!('base-swap'), await facts.info!('base-swap')]).toEqual([null, { executionEnabled: true }, { executionEnabled: true }]);
  });

  it('a failed read is not remembered: the next ask reads again, as it did before', async () => {
    let attempt = 0;
    const c = counting({ mode: async () => { attempt += 1; if (attempt === 1) throw new Error('MCP_REQUEST_TIMEOUT'); return 'live'; } });
    const facts = requestFacts(c.runtime);
    await expect(facts.mode('base-swap')).rejects.toThrow('MCP_REQUEST_TIMEOUT');
    expect(await facts.mode('base-swap')).toBe('live');
    expect(await facts.mode('base-swap')).toBe('live');
    expect(attempt).toBe(2);
  });

  it('two requests share nothing: each has its own memo and reads again', async () => {
    let mode: 'harness' | 'off' = 'harness';
    const c = counting({ mode: async flow => { c.calls.push('mode:' + flow); return mode; } });
    const first = requestFacts(c.runtime), second = requestFacts(c.runtime);
    expect(await first.mode('base-swap')).toBe('harness');
    // The operator turns the flow off between two requests: the second request sees it, the first keeps what it read for its own lifetime.
    mode = 'off';
    expect(await second.mode('base-swap')).toBe('off');
    expect(await first.mode('base-swap')).toBe('harness');
    expect(c.count('mode:base-swap')).toBe(2);
  });

  it('a runtime without info or sequence facts gains none', async () => {
    const bare = Object.fromEntries(Object.entries(counting().runtime).filter(([name]) => name !== 'info' && name !== 'sequences')) as unknown as McpRuntime;
    const facts = requestFacts(bare);
    expect(await facts.mode('base-swap')).toBe('harness');
    expect(facts.info).toBeUndefined();
    expect(facts.sequences).toBeUndefined();
  });
});

describe('the MCP gateway reads each deployment fact once per request', () => {
  const alice = { principal: 'mcp-alice', token: credential(), wallets: ['0x' + '1'.repeat(40)] };
  const bob = { principal: 'mcp-bob', token: credential(), wallets: ['0x' + '2'.repeat(40)] };
  const env = gatewayEnv([alice, bob]);

  // Exercise the real catalog parser without depending on a running loopback server.
  beforeEach(() => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url !== BASE_MAINNET_HARNESS.tokenList) throw new Error('Unexpected catalog request');
      return new Response(BASE_TOKEN_LIST_TEXT);
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('review_strategy of a catalog-backed swap reads the flow\'s mode once (before: twice, once for the catalog and once for the review)', async () => {
    const c = counting();
    const result = await session({ env, token: alice.token, runtime: c.runtime }).callTool('review_strategy', { strategy: example('swap-base') });
    expect(result.isError).toBe(false);
    expect(c.calls).toEqual(['mode:base-swap']);
  });

  it('get_capabilities reads the sequence facts once (before: five times) and every flow\'s mode and info once', async () => {
    const c = counting();
    const result = await session({ env, token: alice.token, runtime: c.runtime }).callTool('get_capabilities', {});
    expect(result.isError).toBe(false);
    expect(c.count('sequences')).toBe(1);
    expect(new Set(c.calls).size).toBe(c.calls.length);
    expect(c.count('mode:bitcoin-transfer')).toBe(1);
    expect(c.count('info:bitcoin-transfer')).toBe(1);
    // Avalanche, where the build registers it, adds the mode of its three flows.
    expect(c.calls).toHaveLength(75 + 3 * whereAvalanche('avalanche').length);
  });

  it('each request reads again, for the same principal and for another one', async () => {
    const c = counting();
    for (const token of [alice.token, alice.token, bob.token]) {
      expect((await session({ env, token, runtime: c.runtime }).callTool('review_strategy', { strategy: example('swap-base') })).isError).toBe(false);
    }
    expect(c.calls).toEqual(['mode:base-swap', 'mode:base-swap', 'mode:base-swap']);
    // Two calls of one session are two requests too.
    const one = session({ env, token: alice.token, runtime: c.runtime });
    await one.callTool('review_strategy', { strategy: example('swap-base') }); await one.callTool('review_strategy', { strategy: example('swap-base') });
    expect(c.count('mode:base-swap')).toBe(5);
  });
});
