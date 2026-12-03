// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { inOrder, started, withReadScope } from './ordered-reads.ts';
import type { Rpc } from './public-testnet-service.ts';

const turn = () => new Promise<void>(resolve => { setImmediate(resolve); });
const later = <T,>(turns: number, settle: () => T): Promise<T> => (async () => { for (let i = 0; i < turns; i++) await turn(); return settle(); })();
const down = (code: string) => (): never => { throw new Error(code); };

describe('reads started together, judged in written order', () => {
  it('started() never starts a second read and returns the value each time it is judged', async () => {
    let asked = 0;
    const read = started((async () => { asked++; return 7; })());
    expect(await read()).toBe(7);
    expect(await read()).toBe(7);
    expect(asked).toBe(1);
  });

  it('a failure judged late is still thrown, and one never judged is not an unhandled rejection', async () => {
    const unhandled: unknown[] = [], note = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', note);
    try {
      const first = started(later(3, down('FIRST_DOWN'))), second = started(later(0, down('SECOND_DOWN')));
      // The second fails first; the caller judges the first and stops there, as sequential code would.
      await expect(first()).rejects.toThrow('FIRST_DOWN');
      for (let i = 0; i < 10; i++) await turn();
      expect(unhandled).toEqual([]);
      await expect(second()).rejects.toThrow('SECOND_DOWN');
    } finally { process.off('unhandledRejection', note); }
  });

  it('inOrder() returns every value in argument order, plain values included', async () => {
    expect(await inOrder<[number, string, boolean]>([later(2, () => 1), 'two', later(0, () => true)])).toEqual([1, 'two', true]);
  });

  it('inOrder() throws the first failure in argument order, not the first to arrive, without waiting for the reads after it', async () => {
    const unhandled: unknown[] = [], note = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', note);
    try {
      let lastSettled = false;
      const last = later(9, () => { lastSettled = true; throw new Error('LAST_DOWN'); });
      const reads = [later(1, () => 'ok'), later(6, down('EARLIER_IN_ORDER')), later(0, down('ARRIVED_FIRST')), last] as const;
      await expect(inOrder<[string, never, never, never]>(reads)).rejects.toThrow('EARLIER_IN_ORDER');
      // The verdict did not wait for the read after it; that read's own failure is observed, never an unhandled rejection.
      expect(lastSettled).toBe(false);
      for (let i = 0; i < 12; i++) await turn();
      expect(lastSettled).toBe(true);
      expect(unhandled).toEqual([]);
    } finally { process.off('unhandledRejection', note); }
  });

  it('withReadScope() gives every read of the operation one signal and ends it when the operation ends, either way', async () => {
    const seen: AbortSignal[] = [];
    const rpc: Rpc = async (_method, _params, context) => { seen.push(context!.signal!); return 1; };
    await withReadScope(async bind => { const scoped = bind(rpc); await scoped('eth_chainId', []); await scoped('eth_call', []); expect(seen[0]!.aborted).toBe(false); });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(seen[1]);
    expect(seen[0]!.aborted).toBe(true);
    await expect(withReadScope(async bind => { await bind(rpc)('eth_chainId', []); throw new Error('VERDICT'); })).rejects.toThrow('VERDICT');
    expect(seen[2]!.aborted).toBe(true);
    expect(seen[2]).not.toBe(seen[0]);
  });

  it('withReadScope() keeps a caller signal in force and joins it once, so reads still group by one signal', async () => {
    const seen: AbortSignal[] = [], caller = new AbortController();
    const rpc: Rpc = async (_method, _params, context) => { seen.push(context!.signal!); return 1; };
    await withReadScope(async bind => {
      const scoped = bind(rpc);
      await scoped('eth_call', [], { signal: caller.signal }); await scoped('eth_call', [], { signal: caller.signal });
      expect(seen[0]).toBe(seen[1]);
      expect(seen[0]!.aborted).toBe(false);
      caller.abort();
      expect(seen[0]!.aborted).toBe(true);
    });
  });
});
