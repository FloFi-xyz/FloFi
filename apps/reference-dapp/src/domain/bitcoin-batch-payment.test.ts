// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-005 (P04): several people paid in native BTC by one transaction, from every place that authors it: the Canvas card, the exact command,
 * the agent's guided call, a channel, the strategy of MCP and the Developer API. The model is scripted; no wallet, network or provider is reached.
 */
import { describe, expect, it } from 'vitest';
import { composeWorkflow, reviewComposition } from '../engine/strategy-engine';
import { executionPlan } from '../mcp/execution';
import { isBitcoinApproval } from '../platform/approvals';
import { batchPaymentViews } from '../platform/strategy';
import { editorWorkflowStrategy } from '../editor/workflow-strategy';
import { guidedChannelTurn } from '../channels/core/guided-flows';
import { strategyOfCommand } from '../channels/core/strategy';
import { BATCH_PAYMENT_NETWORKS, batchPaymentAssetChoices, batchPaymentChain, batchPaymentDetails, batchPaymentNetworkChange, checkBatchPaymentDraft, createAuthoredBatchPayment, type BatchPaymentInput } from './batch-payment-authoring';
import { applyBatchEdit, readBatchEdit } from './batch-payment-chat';
import { cardRunLegs } from './batch-run-record';
import { bitcoinPaymentsOf, bitcoinSendRequest } from './bitcoin-transfer-authoring';
import { baseAssetRegistry, referenceRegistry } from '@defi-workflow-engine/action-registry';
import { createReviewContext } from '@defi-workflow-engine/reference-linter';
import { parseLocalCommand } from './commands';
import { editorReducer, initialEditor } from './editor';
import { guidedTurn, readGuidedCall, type GuidedEnvironment } from './guided-flows';
import type { SavedRecipient } from './saved-recipients';

const A = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', B = '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', C = '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy';
const context = createReviewContext({ registryId: referenceRegistry.registryId, capabilityId: referenceRegistry.capabilities[0]!.id, actionId: referenceRegistry.actions[0]!.id, assets: baseAssetRegistry });
const command = (text: string) => parseLocalCommand(text, initialEditor().workflow, context, null) as Extract<ReturnType<typeof parseLocalCommand>, { type: 'ADD_BATCH_PAYMENT' }>;
const input = (...payments: (readonly [string, string])[]): BatchPaymentInput => ({ network: 'Bitcoin', asset: 'BTC', payments: payments.map(([recipient, amount]) => ({ recipient, amount })) });
const saved = (id: string, label: string, address: string, ecosystem: SavedRecipient['ecosystem'] = 'BITCOIN'): SavedRecipient => ({ id, label, address, ecosystem, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' });

describe('the card', () => {
  it('is a network of the same Batch Payment, with its one asset chosen and another asset’s amounts cleared', () => {
    expect(BATCH_PAYMENT_NETWORKS).toContain('Bitcoin'); expect(batchPaymentAssetChoices('Bitcoin', 'USDC')).toEqual(['BTC']); expect(batchPaymentChain('Bitcoin')).toMatch(/^bip122:/);
    const usdc: BatchPaymentInput = { network: 'Base', asset: 'USDC', payments: [{ recipient: A, amount: '25' }, { recipient: B, amount: '50' }] };
    expect(batchPaymentNetworkChange(usdc, 'Bitcoin')).toEqual(input([A, ''], [B, ''])); expect(batchPaymentNetworkChange(input([A, '0.1'], [B, '0.2']), 'Bitcoin').payments[0]!.amount).toBe('0.1');
  });
  it('keeps exact satoshis and names the row that is wrong', () => {
    const node = createAuthoredBatchPayment('n', input([A.toUpperCase(), '0.00012345'], [B, '1.5']));
    expect(batchPaymentDetails(node)).toMatchObject({ network: 'Bitcoin', asset: 'BTC', decimals: 8, total: '1.50012345', payments: [{ recipient: A, amount: '0.00012345' }, { recipient: B, amount: '1.5' }] });
    const row = (...payments: Parameters<typeof input>) => { const { code, rows, total } = checkBatchPaymentDraft(input(...payments)); return [code, rows!.map(({ recipient, amount }) => `${recipient ? 'R' : '-'}${amount ? 'A' : '-'}`).join(' '), total]; };
    expect(row([A, '0.1'], [B, '0.2'])).toEqual([null, '-- --', '0.3']); expect(row([A, '0.1'], [A.toUpperCase(), '0.2'])).toEqual(['BATCH_PAYMENT_DUPLICATE_RECIPIENT', 'R- R-', '0.3']);
    expect(row([A, '0.1'], [B, '0.000001'])).toEqual(['BATCH_PAYMENT_BITCOIN_AMOUNT_DUST', '-- -A', '0.100001']); expect(row([A, '0.123456789'], [B, '0.2'])).toEqual(['BATCH_PAYMENT_AMOUNT_TOO_PRECISE', '-A --', null]);
    expect(row(['0x' + '1'.repeat(40), '0.1'], [B, '0.2'])).toEqual(['BATCH_PAYMENT_BITCOIN_RECIPIENT_INVALID', 'R- --', '0.3']);
  });
  it('is one step of the native BTC card, never a workflow run or legs of one', () => {
    const state = editorReducer(initialEditor(), command(`pay 0.0004 BTC to ${A} and 0.0006 BTC to ${B}`), context), node = state.workflow.nodes.find(n => n.actionType === 'asset.transfer.batch') as Parameters<typeof bitcoinPaymentsOf>[0];
    expect(state.error).toBeNull();
    expect(bitcoinSendRequest(bitcoinPaymentsOf(node)!)).toEqual({ recipient: A, amount: { kind: 'SATS', sats: '100000' }, payments: [{ recipient: A, amountSats: '40000' }, { recipient: B, amountSats: '60000' }] });
    expect(cardRunLegs(node as never)).toBe(1); expect(editorWorkflowStrategy(state.workflow)).toMatchObject({ ok: false, code: 'EDITOR_WORKFLOW_SINGLE_STEP' });
  });
});

describe('the strategy every other surface uses', () => {
  const strategy = { version: 1, action: 'batch_payment', network: 'bitcoin', asset: 'BTC', recipients: [{ recipient: A, amount: '0.0004' }, { recipient: B, amount: '0.0006' }] } as const;
  it('is one step on the native BTC flow, one approval, and reports its recipients and total', () => {
    const composed = composeWorkflow(strategy); if (!composed.ok) throw new Error(composed.code);
    const plan = executionPlan(composed.steps[0]!);
    expect(composed.steps).toHaveLength(1); expect(composed.batches).toBeUndefined(); expect(plan).toMatchObject({ kind: 'SINGLE_FLOW', flow: 'bitcoin-transfer', fundsClass: 'REAL_FUNDS' }); expect(isBitcoinApproval(plan)).toBe(true);
    expect(batchPaymentViews(composed)).toEqual([{ step: 0, legs: [0, 0], network: 'bitcoin', asset: 'BTC', recipients: 2, total: '0.001', execution: 'ATOMIC_ONLY' }]);
    expect(reviewComposition(composed.steps[0]!).findings.filter(f => f.code === 'EXPLICIT_RECIPIENT')).toHaveLength(2);
  });
  it('stands alone, and refuses another asset, a wrong address and the same person twice', () => {
    const code = (value: unknown) => { const got = composeWorkflow(value); return got.ok ? 'OK' : got.code; };
    expect(code({ version: 2, steps: [{ ...strategy, version: undefined }, { action: 'transfer', network: 'base', asset: 'USDC', amount: '1' }].map(step => JSON.parse(JSON.stringify(step)) as unknown) })).toBe('BITCOIN_TRANSFER_ISOLATED_ONLY');
    expect(code({ ...strategy, asset: 'WBTC' })).toBe('STRATEGY_SCHEMA_INVALID'); expect(code({ ...strategy, recipients: [strategy.recipients[0], strategy.recipients[0]] })).toBe('BATCH_PAYMENT_DUPLICATE_RECIPIENT');
    expect(code({ ...strategy, recipients: [{ recipient: A.slice(0, -1) + 'q', amount: '0.1' }, strategy.recipients[1]] })).toBe('BATCH_PAYMENT_BITCOIN_RECIPIENT_INVALID');
  });
});

it('the exact command reads BTC and satoshis, and never drops or guesses a payment', () => {
  const read = command(`pay 0.0004 BTC to ${A}, 60000 sats to ${B} and 1 btc to ${C} on Bitcoin`);
  expect(read).toMatchObject({ type: 'ADD_BATCH_PAYMENT', input: input([A, '0.0004'], [B, '0.0006'], [C, '1']) }); expect(strategyOfCommand(read)).toMatchObject({ action: 'batch_payment', network: 'bitcoin', recipients: [{}, {}, {}] });
  for (const [text, code] of [[`pay 0.1 BTC to ${A} and 0.2 BTC to ${A}`, 'BATCH_PAYMENT_DUPLICATE_RECIPIENT'], [`pay 0.1 BTC to ${A} and 1.5 sats to ${B}`, 'BATCH_PAYMENT_AMOUNT_INVALID'],
    [`pay 0.1 BTC to Ana and 0.2 BTC to ${B} on Bitcoin`, 'BATCH_PAYMENT_BITCOIN_RECIPIENT_INVALID'], [`pay 5 USDC to ${A} and 5 USDC to ${B} on Bitcoin`, 'BATCH_PAYMENT_ASSET_UNSUPPORTED']] as const) expect(() => command(text), text).toThrow(code);
});

describe('the agent', () => {
  const env = (text: string, extra: Partial<GuidedEnvironment> = {}): GuidedEnvironment => ({ text, addressText: text, language: 'EN', nowMs: 1, ...extra });
  const line = (amount: string, amountUnit: 'BTC' | 'SATS', who: object) => ({ amount, amountUnit, ...who }), ask = (value: object) => { const read = readGuidedCall({ action: 'BITCOIN_SEND', ...value }); if (!read.ok) throw new Error(`${read.code} ${read.field}`); return read.call; };
  const turn = (said: string, value: object, extra?: Partial<GuidedEnvironment>) => guidedTurn(ask(value), env(said, extra)).turn as { kind: string; code?: string; card?: Record<string, unknown> };
  const both = (a: string, b: string) => [{ recipient: A, amountSats: a }, { recipient: B, amountSats: b }];
  it('prepares one card with every payment as the person gave it, by address or by contact', () => {
    const payments = [line('0.0004', 'BTC', { recipient: A }), line('60000', 'SATS', { recipient: B })];
    for (const said of [`racha: 0.0004 BTC pra ${A}, 60000 sats pra ${B}`, `${A} leva 0.0004 BTC e ${B} leva 60000 sats`]) expect(turn(said, { payments }).card).toEqual({ intent: 'SEND', recipient: A, amount: { kind: 'SATS', sats: '100000' }, payments: both('40000', '60000') });
    expect(turn(`0.0004 BTC each to ${A} and ${B}`, { payments: [line('0.0004', 'BTC', { recipient: A }), line('0.0004', 'BTC', { recipient: B })] }).card).toMatchObject({ payments: both('40000', '40000') });
    const recipients = [saved('a', 'Ana', A), saved('b', 'Bia', B)];
    expect(turn('pay Ana 0.0004 BTC and Bia 60000 sats', { payments: [line('0.0004', 'BTC', { recipientName: 'Ana' }), line('60000', 'SATS', { recipientName: 'Bia' })] }, { recipients }).card).toMatchObject({ payments: both('40000', '60000') });
  });
  it('prepares nothing when an amount goes to another person’s address, or is not theirs', () => {
    const said = `0.0004 BTC to ${A} and 0.0006 BTC to ${B}`;
    for (const payments of [[line('0.0006', 'BTC', { recipient: A }), line('0.0004', 'BTC', { recipient: B })], [line('0.0004', 'BTC', { recipient: A }), line('0.0007', 'BTC', { recipient: B })], [line('0.0004', 'BTC', { recipient: A }), line('0.0006', 'BTC', { recipient: C })]])
      expect(turn(said, { payments })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_BATCH_UNCLEAR' });
    // A repeated amount never hides a wrong one, and one amount for some of them does not say who gets the other.
    const three = (a: string, b: string, c: string) => [line(a, 'BTC', { recipient: A }), line(b, 'BTC', { recipient: B }), line(c, 'BTC', { recipient: C })], repeated = `0.001 BTC to ${A}, 0.001 BTC to ${B} and 0.002 BTC to ${C}`;
    expect(turn(repeated, { payments: three('0.001', '0.001', '0.002') }).card).toMatchObject({ amount: { kind: 'SATS', sats: '400000' } });
    expect(turn(repeated, { payments: three('0.001', '0.002', '0.002') })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_BATCH_UNCLEAR' });
    expect(turn(`0.001 BTC each to ${A} and ${B}, 0.002 BTC to ${C}`, { payments: three('0.001', '0.002', '0.002') })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_BATCH_UNCLEAR' });
    // Nobody who was named is left out: an address, a contact, or one of three with the same amount.
    expect(turn(`0.001 BTC each to ${A}, ${B} and ${C}`, { payments: three('0.001', '0.001', '0.001').slice(0, 2) })).toMatchObject({ kind: 'REFUSED', code: 'BITCOIN_BATCH_UNCLEAR' });
    const people = { recipients: [saved('a', 'Ana', A), saved('b', 'Bia', B), saved('p', 'Ana Paula', C)] }, byName = (a: string, b: string) => [line(a, 'BTC', { recipientName: 'Ana Paula' }), line(b, 'BTC', { recipientName: 'Bia' })];
    expect(turn('0.001 BTC to Ana Paula and 0.002 BTC to Bia', { payments: byName('0.001', '0.002') }, people).card).toMatchObject({ payments: [{ recipient: C, amountSats: '100000' }, { recipient: B, amountSats: '200000' }] });
    expect(turn('0.001 BTC to Ana Paula and 0.002 BTC to Bia', { payments: byName('0.002', '0.001') }, people)).toMatchObject({ kind: 'REFUSED' });
    // Satoshis spelled out, and a message too long for the other reader, are checked all the same.
    expect(turn(`20000 satoshis to ${A} and 30000 satoshis to ${B}`, { payments: [line('30000', 'SATS', { recipient: A }), line('20000', 'SATS', { recipient: B })] })).toMatchObject({ kind: 'REFUSED' });
    expect(turn(`${'please, when you can, '.repeat(25)}0.001 BTC to ${A} and 0.002 BTC to ${B}`, { payments: [line('0.002', 'BTC', { recipient: A }), line('0.001', 'BTC', { recipient: B })] })).toMatchObject({ kind: 'REFUSED' });
    expect(turn(`0.0004 BTC each to ${A} and ${A}`, { payments: [line('0.0004', 'BTC', { recipient: A }), line('0.0004', 'BTC', { recipient: A })] })).toMatchObject({ kind: 'REFUSED', code: 'BATCH_PAYMENT_DUPLICATE_RECIPIENT' });
  });
  it('takes a fee rate, a head count, a numbered list and the total beside the payments, and never one of them for an amount', () => {
    const payments = [line('0.001', 'BTC', { recipient: A }), line('0.002', 'BTC', { recipient: B })], both2 = both('100000', '200000');
    expect(turn(`pay 0.001 BTC to ${A} and 0.002 BTC to ${B} at 12 sat/vB`, { payments, feeRate: '12' }).card).toMatchObject({ payments: both2, fee: { kind: 'CUSTOM', satPerVbyte: 12 } });
    for (const said of [`pay these 2 people: 0.001 BTC to ${A}, 0.002 BTC to ${B}`, `1. 0.001 BTC to ${A}\n2. 0.002 BTC to ${B}`, `0.003 BTC in all: 0.001 BTC to ${A} and 0.002 BTC to ${B}`]) expect(turn(said, { payments }).card, said).toMatchObject({ payments: both2 });
  });
  it('takes a fee only where it is written as a rate, and says when it was not', () => {
    const one = (said: string, feeRate: string) => guidedTurn(ask({ amount: '0.001', amountUnit: 'BTC', recipient: A, feeRate }), env(said)).turn as { card?: { fee?: unknown }; notes?: { EN: string[] } };
    for (const said of [`send 0.001 BTC to ${A} at 12 sat/vB`, `send 0.001 BTC to ${A} with a fee of 12`, `envie 0,001 BTC para ${A}, 12 sats por vbyte`]) expect(one(said, '12').card, said).toMatchObject({ fee: { kind: 'CUSTOM', satPerVbyte: 12 } });
    for (const [said, rate] of [[`send 0.001 BTC to ${A} with a fee of 500 sats`, '500'], [`send 0.001 BTC to ${A}, a max fee of $5`, '5'], [`send 0.001 BTC to ${A} at twenty sat/vB`, '20']] as const) {
      const got = one(said, rate); expect(got.card, said).toBeDefined(); expect(got.card!.fee).toBeUndefined(); expect(got.notes!.EN).toHaveLength(1);
    }
  });
  it('a list is closed fields, and never beside a single amount or recipient', () => {
    const two = [line('1', 'BTC', { recipient: A }), line('1', 'BTC', { recipient: B })], code = (value: object) => { const read = readGuidedCall({ action: 'BITCOIN_SEND', ...value }); return read.ok ? 'OK' : `${read.code} ${read.field}`; };
    expect(code({ payments: two })).toBe('OK'); expect(code({ payments: two, recipient: C })).toBe('GUIDED_FIELDS_CONFLICT payments');
    for (const payments of [two.slice(1), Array.from({ length: 9 }, () => two[0]), [two[0], { ...two[1], note: 'x' }], [two[0], { amount: '1', amountUnit: 'BTC' }], [two[0], { ...two[1], amountUnit: 'USD' }], 'both']) expect(code({ payments })).toBe('GUIDED_FIELD_INVALID payments');
    expect(readGuidedCall({ action: 'BITCOIN_CONVERT', payments: two })).toMatchObject({ code: 'GUIDED_FIELD_NOT_FOR_ACTION' });
  });
  it('opens the card with the fee they asked for, and with no rate they did not write', () => {
    const one = { amount: '0.001', amountUnit: 'BTC', recipient: A }, fee = (said: string, value: object) => turn(`send 0.001 BTC to ${A} ${said}`, { ...one, ...value }).card!.fee;
    expect(fee('as fast as possible', { feeLevel: 'PRIORITY' })).toEqual({ kind: 'LEVEL', level: 'PRIORITY' }); expect(fee('at 12 sat/vB', { feeRate: '12' })).toEqual({ kind: 'CUSTOM', satPerVbyte: 12 }); expect(fee('', { feeRate: '12' })).toBeUndefined();
    expect(readGuidedCall({ action: 'BITCOIN_SEND', feeRate: '0.2' })).toMatchObject({ code: 'GUIDED_FIELD_INVALID' }); expect(readGuidedCall({ action: 'BITCOIN_SEND', feeRate: '2', feeLevel: 'ECONOMY' })).toMatchObject({ code: 'GUIDED_FIELDS_CONFLICT' });
    const raise = readGuidedCall({ action: 'BITCOIN_STATUS', about: 'RAISE_FEE' }); expect(raise.ok && guidedTurn(raise.call, env('it is stuck'))).toMatchObject({ flow: 'BITCOIN_SEND', turn: { card: { intent: 'STATUS', raiseFee: true } } });
  });
  it('a channel proposes the same batch as one exact command, and leaves the fee to the Review', () => {
    const got = guidedChannelTurn(ask({ payments: [line('0.0004', 'BTC', { recipient: A }), line('60000', 'SATS', { recipient: B })], feeLevel: 'ECONOMY' }), env(`0.0004 BTC to ${A} and 60000 sats to ${B}, cheap`));
    expect(got).toMatchObject({ kind: 'SEND', readings: ['You choose the network fee in FloFi, in the Review.'] }); if (got.kind !== 'SEND') throw new Error(got.kind);
    expect(command(got.sentence)).toMatchObject({ type: 'ADD_BATCH_PAYMENT', input: input([A, '0.0004'], [B, '0.0006']) });
  });
});

it('an edit of a Bitcoin batch adds only Bitcoin recipients', () => {
  const batch = input([A, '0.0004'], [B, '0.0006']), recipients = [saved('c', 'Caio', C), saved('d', 'Dani', '0x' + '1'.repeat(40), 'EVM')], edit = (text: string) => { const read = readBatchEdit(text, recipients); return read && applyBatchEdit(read, batch, recipients, {}); };
  expect(edit('add 0.001 BTC to Caio')).toMatchObject({ kind: 'INPUT', input: { payments: [{}, {}, { recipient: C, amount: '0.001' }] } });
  expect(edit('add 0.001 BTC to Dani')).toMatchObject({ kind: 'REFUSE', reason: { code: 'WRONG_ECOSYSTEM' } });
});
