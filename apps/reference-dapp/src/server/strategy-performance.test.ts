// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001 (P02): one read for the wallets of a session. No wallet is taken from a caller, one that fails takes nothing from the others, and a price nobody could read is said.
import { describe, expect, it, vi } from 'vitest';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { STRATEGY_CLOSES, STRATEGY_FACTS, STRATEGY_NOW } from '../test-utils/strategy-fixture';
import type { PriceHistoryPort } from './price-history';
import { readStrategies, STRATEGY_READ_LIMITS } from './strategy-performance';

const evm: WorkflowOwner = { namespace: 'eip155', address: `0x${'1'.repeat(40)}` }, solana: WorkflowOwner = { namespace: 'solana', address: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' };
const daily = vi.fn(async (subject: { asset: string }) => ({ ok: true as const, closes: STRATEGY_CLOSES.get(subject.asset)! })), history = { daily } as unknown as PriceHistoryPort;
const facts = async (owner: WorkflowOwner) => owner === evm || owner.namespace === 'eip155' ? { ok: true as const, value: { strategies: [STRATEGY_FACTS.eth, STRATEGY_FACTS.idle] } } : { ok: true as const, value: { strategies: [STRATEGY_FACTS.sol] } };

describe('the strategies of a session', () => {
  it('reads each wallet of the session once, each asset\'s closes once, and keeps whose each strategy is', async () => {
    daily.mockClear(); const read = await readStrategies({ principals: async () => [evm, solana], facts, history, now: STRATEGY_NOW });
    expect(read).toMatchObject({ ok: true, value: { wallets: 2, unread: 0, strategies: [{ name: 'Weekly ETH', owner: evm, status: 'MEASURED', figures: { investedUsd: '200', value: { usd: '300' } } }, { name: 'Monthly BTC', owner: evm, status: 'NONE' }, { name: 'SOL dips', owner: solana, figures: { value: { usd: '90' } } }] } });
    expect(daily.mock.calls.map(call => call as unknown as [{ asset: string }, string]).map(([subject, priority]) => `${subject.asset} ${priority}`).sort()).toEqual(['BTC OPEN', 'ETH OPEN', 'SOL OPEN']);
  });
  it('a wallet that did not answer is counted, and the others are there; when none did, that is the answer', async () => {
    const some = await readStrategies({ principals: async () => [evm, solana], facts: async owner => { if (owner.namespace === 'solana') throw new Error('network'); return facts(owner); }, history, now: STRATEGY_NOW });
    expect(some).toMatchObject({ ok: true, value: { unread: 1, strategies: [{ name: 'Weekly ETH' }, { name: 'Monthly BTC' }] } });
    expect(await readStrategies({ principals: async () => [evm], facts: async () => ({ ok: false, code: 'AUTOMATIONS_NOT_ENABLED' }), history })).toEqual({ ok: false, code: 'AUTOMATIONS_NOT_ENABLED' });
  });
  it('without a price it still says what was put in, and that the price is what is missing', async () => {
    for (const none of [null, { daily: async () => ({ ok: false, code: 'X' }) }, { daily: async () => { throw new Error('down'); } }]) {
      const read = await readStrategies({ principals: async () => [evm], facts, history: none as unknown as PriceHistoryPort | null, now: STRATEGY_NOW });
      expect(read).toMatchObject({ ok: true, value: { pricesUnread: true, strategies: [{ status: 'MEASURED', figures: { investedUsd: '200', value: null }, benchmark: null }, { status: 'NONE' }] } });
    }
  });
  it('one price missing among several is said too', async () => {
    const some = { daily: async (subject: { asset: string }) => subject.asset === 'SOL' ? { ok: false, code: 'X' } : { ok: true, closes: STRATEGY_CLOSES.get(subject.asset)! } } as unknown as PriceHistoryPort;
    expect(await readStrategies({ principals: async () => [evm, solana], facts, history: some, now: STRATEGY_NOW })).toMatchObject({ ok: true, value: { pricesUnread: true, strategies: [{ figures: { value: { usd: '300' } } }, {}, { figures: { value: null } }] } });
  });
  it('a session without a wallet, or whose strategies did nothing, asks for no price', async () => {
    daily.mockClear(); expect(await readStrategies({ principals: async () => [], facts, history })).toEqual({ ok: true, value: { strategies: [], wallets: 0, unread: 0 } });
    expect(await readStrategies({ principals: async () => [evm], facts: async () => ({ ok: true, value: { strategies: [STRATEGY_FACTS.idle, STRATEGY_FACTS.pays], more: true } }), history })).toMatchObject({ ok: true, value: { more: true, strategies: [{ status: 'NONE' }, { status: 'NOT_MEASURED' }] } }); expect(daily).not.toHaveBeenCalled();
  });
  it('wallets past the limit are counted as not read', async () => {
    const many = Array.from({ length: STRATEGY_READ_LIMITS.wallets + 2 }, (_, i): WorkflowOwner => ({ namespace: 'eip155', address: `0x${String(i).repeat(40)}` })), asked = vi.fn(async () => ({ ok: true as const, value: { strategies: [] } }));
    expect(await readStrategies({ principals: async () => many, facts: asked, history })).toMatchObject({ ok: true, value: { wallets: STRATEGY_READ_LIMITS.wallets, unread: 2 } }); expect(asked).toHaveBeenCalledTimes(STRATEGY_READ_LIMITS.wallets);
  });
});
