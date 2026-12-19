// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { parseCopilotIntentV2, parseCopilotOutputV2, v1MissingFields } from './copilot-intent-v2';
import { act, CHANGES, intent, NO_TARGET } from './copilot-session.test-harness';

const supply = act.lending('SUPPLY', { network: 'BASE_SEPOLIA', asset: 'USDC', amount: '5' });
const accepts = (value: unknown) => expect(parseCopilotIntentV2(value)).toEqual(value);
const rejects = (value: unknown, code = 'COPILOT_INTENT_INVALID') => expect(() => parseCopilotIntentV2(value)).toThrow(code);

describe('CopilotIntentV2 strict parsing', () => {
  it('accepts every declared kind exactly as given', () => {
    accepts(intent.action(supply));
    accepts(intent.action(supply, 'PT', { from: NO_TARGET, fields: ['network', 'amount'] }));
    accepts(intent.composition([act.lending('SUPPLY'), act.lending('BORROW'), act.swap()]));
    accepts(intent.edit({ amount: '2' }));
    accepts(intent.edit({ rangeUnit: 'PRICE', lower: '2000', upper: '4000' }, { step: 'LIQUIDITY' }));
    accepts(intent.edit({ deposits: [{ asset: 'USDC', maxAmount: '50' }] }));
    accepts(intent.repeat());
    accepts(intent.repeat({ amount: '2' }, { step: 'SWAP', ordinal: 'LAST' }));
    accepts(intent.remove({ ordinal: 'SECOND' }, 'PT'));
    accepts(intent.insert('BEFORE', { step: 'BORROW' }, act.lending('SUPPLY', { amount: '5' })));
    accepts(intent.question('WORKFLOW_OVERVIEW'));
    accepts(intent.question('STEP_DETAIL', { ordinal: 'FIRST' }, 'PT'));
    accepts(intent.clarify(['target', 'amount'], 'Which step, and how much?', ['Step 2']));
    accepts(intent.unsupported('Staking is not supported.'));
    expect(parseCopilotOutputV2({ intent: intent.edit({ amount: '2' }) })).toEqual(intent.edit({ amount: '2' }));
  });
  it('rejects V1 shapes, missing language, unknown kinds and invented fields', () => {
    rejects({ version: '1', kind: 'ACTION', action: supply, reuse: null, language: 'EN' });
    const { language: _language, ...noLanguage } = intent.edit({ amount: '2' });
    void _language;
    rejects(noLanguage);
    rejects({ ...intent.edit({ amount: '2' }), language: 'ES' });
    rejects({ version: '2', language: 'EN', kind: 'EXECUTE', transaction: {} });
    rejects({ version: '2', language: 'EN', kind: 'SIGN' });
    rejects({ ...intent.edit({ amount: '2' }), calldata: '0xa9059cbb' });
    rejects({ ...intent.edit({ amount: '2' }), changes: { ...CHANGES, amount: '2', data: '0x00' } });
    rejects({ ...intent.edit({ amount: '2' }), target: { ...NO_TARGET, nodeId: 'node-002' } });
    // BUILD-BASE-001: TRANSFER is a step kind now; an undeclared kind is still refused.
    rejects({ ...intent.edit({ amount: '2' }), target: { step: 'STAKE', ordinal: null } });
    rejects({ ...intent.edit({ amount: '2' }), target: { step: null, ordinal: 'NINTH' } }); // P02: SIXTH–EIGHTH are valid (eight-step limit); beyond it is invented
    rejects(intent.question('SEND_FUNDS'));
    // BUILD-FLOFI-INTELLIGENCE-001: an explanation is a bounded string or null (its grounding is checked where the facts are, `domain/intelligence/grounding.ts`).
    rejects({ ...intent.question('PROTOCOLS'), answer: 42 });
    rejects({ ...intent.question('PROTOCOLS'), answer: 'x'.repeat(901) });
    rejects({ ...intent.question('PROTOCOLS'), answer: 'Aave\u202epays' });
    rejects({ ...intent.question('PROTOCOLS'), answer: null, extra: 'x' });
    rejects({ intent: intent.edit({ amount: '2' }), extra: true }, 'COPILOT_INTENT_INVALID');
    const hidden = intent.edit({ amount: '2' });
    Object.defineProperty(hidden, 'execute', { value: true, enumerable: false });
    rejects(hidden);
    rejects(Object.assign(Object.create({ inherited: 1 }), intent.edit({ amount: '2' })));
  });
  it('requires at least one change for an edit, a whole range, and bounded reuse and deposits', () => {
    rejects(intent.edit({}));
    rejects(intent.edit({ rangeUnit: 'PRICE', lower: '2000' }));
    rejects(intent.edit({ deposits: [{ asset: 'USDC', maxAmount: '1' }, { asset: 'WETH', maxAmount: '1' }, { asset: 'SOL', maxAmount: '1' }] }));
    rejects(intent.edit({ deposits: [{ asset: 'USDC', maxAmount: 'all' }] }));
    rejects(intent.action(supply, 'EN', { from: NO_TARGET, fields: [] }));
    rejects(intent.action(supply, 'EN', { from: NO_TARGET, fields: ['network', 'network'] }));
    rejects(intent.action(supply, 'EN', { from: NO_TARGET, fields: ['calldata'] }));
    rejects(intent.composition([act.lending('SUPPLY'), act.lending('BORROW'), ...Array(7).fill(act.swap())]), 'COPILOT_TOO_MANY_ACTIONS');
    rejects(intent.composition([act.lending('SUPPLY')]));
  });
  it('keeps V1 value patterns: no words for amounts, no malformed addresses or slippage', () => {
    rejects(intent.edit({ amount: 'all' }));
    rejects(intent.edit({ amount: '1e3' }));
    rejects(intent.edit({ slippageBps: '0.5' }));
    rejects(intent.edit({ recipient: '0x1234' }));
    expect((parseCopilotIntentV2(intent.edit({ recipient: '0xABCDEF0000000000000000000000000000000001' })) as { changes: { recipient: string } }).changes.recipient)
      .toBe('0xabcdef0000000000000000000000000000000001');
  });
  it('bounds displayed prose and refuses control and bidirectional characters', () => {
    rejects(intent.clarify(['amount'], 'x'.repeat(301)));
    rejects(intent.clarify(['amount'], 'How much?', ['a', 'b', 'c', 'd', 'e']));
    rejects(intent.unsupported('No\u202e.'));
    rejects(intent.unsupported('   '));
    rejects(intent.clarify(['amount', 'amount'], 'How much?'));
    expect(v1MissingFields(['target', 'amount', 'network'])).toEqual(['amount', 'network']);
  });
  it('PR B: takes funding and percentage ranges as optional keys, and the position kind, strictly', () => {
    const percent = act.liquidity({ deposits: [{ asset: 'SOL', maxAmount: '0.05' }], rangeUnit: 'PERCENT', lower: null, upper: '10' });
    accepts(intent.action(percent));
    accepts(intent.action({ ...percent, funding: 'SWAP_OUTPUT' }));
    accepts(intent.action({ ...percent, funding: null, feeTier: null }));
    rejects(intent.action({ ...percent, funding: 'WALLET_BALANCE' }));
    accepts(intent.edit({ rangeUnit: 'PERCENT', upper: '5' }));
    rejects(intent.edit({ rangeUnit: 'PERCENT', lower: '-5', upper: '5' }));
    rejects(intent.edit({ rangeUnit: 'PERCENT' }));
    accepts(intent.position('DECREASE', '50'));
    accepts(intent.position('EXIT', null, 'PT', { protocol: 'ORCA', network: 'SOLANA_DEVNET' }));
    rejects(intent.position('DECREASE', '-5'));
    rejects(intent.position('OPEN' as 'EXIT'));
    rejects({ ...intent.position('EXIT'), positionMint: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' });
  });
  it('BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the position lifecycle operations, a percentage only for DECREASE, and a selection that never names an id', () => {
    const position = (operation: string, percent: string | null = null, extra: Record<string, unknown> = {}) =>
      ({ version: '2', language: 'EN', kind: 'POSITION', operation, protocol: null, network: null, percent, ...extra });
    for (const operation of ['LIST', 'INSPECT', 'COLLECT', 'EXIT', 'CLOSE']) accepts(position(operation));
    accepts(position('DECREASE', '50'));
    accepts(position('DECREASE', '12.5', { protocol: 'UNISWAP_V3', network: 'ARBITRUM' }));
    // Recorded (older) answers without `select` stay valid; a current answer carries it (null or an ordinal and the pair's symbols).
    accepts(position('COLLECT', null, { select: null }));
    accepts(position('DECREASE', '50', { select: { ordinal: 'SECOND', assets: [] } }));
    accepts(position('EXIT', null, { select: { ordinal: null, assets: ['WETH', 'USDC'] } }));
    accepts({ ...position('LIST'), language: 'PT' });
    // A percentage belongs to a partial removal only: never to a collection, an exit, a close or a read.
    for (const operation of ['LIST', 'INSPECT', 'COLLECT', 'EXIT', 'CLOSE']) rejects(position(operation, '50'));
    rejects(position('DECREASE', '-5'));
    rejects(position('REBALANCE'));
    rejects(position('OPEN'));
    // Never an id, a token id, a mint or an address from the model; at most the pair's two symbols, each once.
    for (const id of ['123456', '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', '0x4200000000000000000000000000000000000006', '#123456', 'OTHER', 'WETH/USDC', ''])
      rejects(position('COLLECT', null, { select: { ordinal: null, assets: [id] } }));
    rejects(position('COLLECT', null, { select: { ordinal: null, assets: ['WETH', 'USDC', 'DAI'] } }));
    rejects(position('COLLECT', null, { select: { ordinal: null, assets: ['USDC', 'usdc'] } }));
    rejects(position('COLLECT', null, { select: { ordinal: 'TENTH', assets: [] } }));
    rejects(position('COLLECT', null, { select: { ordinal: null, assets: [], positionId: '123456' } }));
    rejects(position('COLLECT', null, { select: { ordinal: null } }));
    rejects(position('COLLECT', null, { positionId: '123456' }));
    rejects(position('COLLECT', null, { tokenId: '123456', select: null }));
  });
});
