// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { BASE, swapBridgeReview } from './review-block-test-harness';
import { cardSpends, CONTRIBUTION, netSteps, RECEIPT, reviewNetworkFee, simulationNetworkFee, sumAmounts } from './simulation-facts';
import type { EditorExecutionReview } from '../editor/workflow-execution';

const review = swapBridgeReview(), group = review.groups[0]!;
const withGroups = (...groups: Partial<EditorExecutionReview['groups'][number]>[]) => swapBridgeReview({ groups: groups.map((patch, index) => ({ ...group, index, ...patch })) });
describe('BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: the one network fee', () => {
  it('is the estimate of the whole Review, never its ceiling, and several requests are one figure', () => {
    expect(reviewNetworkFee(review)).toEqual({ kind: 'ESTIMATED', text: { key: '{0}', parameters: ['0.000227 ETH'], full: null } });
    expect(reviewNetworkFee(withGroups({}, {}))?.text.parameters).toEqual(['0.000454 ETH']);
    expect(reviewNetworkFee(withGroups({}, { fee: null }))?.text).toMatchObject({ key: '{0} + later requests, quoted when due', parameters: ['0.000227 ETH'] });
  });
  it('is not one the owner does not pay, nor is a cap in USDC called an estimate', () => {
    const sponsored = { ...group.fee!, sponsorship: 'REQUIRED' as const };
    expect(reviewNetworkFee(withGroups({ fee: sponsored }))).toMatchObject({ kind: 'STATED', text: { parameters: [] } });
    expect(reviewNetworkFee(withGroups({}, { fee: sponsored }))).toMatchObject({ kind: 'ESTIMATED', text: { key: '{0}', parameters: ['0.000227 ETH'] } });
    const circle = { mechanism: 'CIRCLE_USDC_PAYMASTER', maxFee: { amount: '1500000' }, permitCap: '2000000', signatures: 2 } as never;
    expect(reviewNetworkFee(withGroups({ fee: null, gasPayment: circle }))).toMatchObject({ kind: 'CEILING', text: { parameters: ['1.5 USDC'] } });
    expect(reviewNetworkFee(withGroups({}, { fee: null, gasPayment: circle }))?.kind).toBe('CEILING');
  });
  it('of a single step is its estimate, else its ceiling said as one, else the fee taken out of the swap; unknown stays unknown', () => {
    const line = (label: string, value: string, treatment: 'ADDITIONAL' | 'CEILING' | 'INCLUDED' | 'OBLIGATION') => ({ label, value, treatment });
    const maximum = line('Maximum network fee', '0.0009 ETH', 'CEILING'), estimated = line('Estimated network fee', '0.0001 ETH', 'ADDITIONAL');
    expect(simulationNetworkFee([maximum, estimated, line('FloFi fee (0.80%)', '1 USDC', 'OBLIGATION')])).toMatchObject({ kind: 'ESTIMATED', text: { parameters: ['0.0001 ETH'] } });
    expect(simulationNetworkFee([maximum])).toMatchObject({ kind: 'CEILING', text: { parameters: ['0.0009 ETH'] } });
    expect(simulationNetworkFee([line('Estimated swap network fee', '0.000005 SOL', 'ADDITIONAL'), line('Estimated position network fee', '0.00001 SOL', 'ADDITIONAL'), line('Account deposits', '0.002 SOL', 'ADDITIONAL')])?.text.parameters).toEqual(['0.000015 SOL']);
    expect(simulationNetworkFee([line('Route fee total', '0.2 USDC', 'INCLUDED')])).toBeNull();
    expect(simulationNetworkFee([])).toBeNull();
  });
  it('adds only plain amounts of one asset, exactly', () => {
    expect(sumAmounts(['0.1 ETH', '0.2 ETH'])).toBe('0.3 ETH'); expect(sumAmounts(['1 SOL', '2 SOL'])).toBe('3 SOL');
    for (const values of [['1 ETH', '1 SOL'], ['≈ 1 ETH', '1 ETH'], []]) expect(sumAmounts(values)).toBeNull();
  });
});
it('what leaves the wallet and what stays in it: a step that spends an earlier delivery is neither', () => {
  expect(netSteps(review).map(step => [step.action, step.fromWallet, step.stays])).toEqual([['swap', true, false], ['bridge', false, true]]);
  const [swap, bridge] = review.steps, apart = swapBridgeReview({ steps: [swap!, { ...bridge!, action: 'transfer', spend: { ...swap!.spend!, asset: `${BASE}/erc20:0xother` }, expected: null, minimum: null }] });
  expect(netSteps(apart).map(step => [step.fromWallet, step.stays])).toEqual([[true, true], [true, false]]);
});
it('only what comes to the wallet is a receipt: a send, a supply or a deposit names what it does instead', () => {
  for (const label of ['Expected output', 'Quoted output', 'Exact output', 'Simulated output before network fee', 'Quoted destination output', 'Estimated BTC', 'Expected principal returned', 'Expected withdrawal', 'Collected, at least', 'Fees collected, at least']) expect(RECEIPT(label), label).toBe(true);
  for (const label of ['Expected action', 'Expected pool contribution', 'Projected pool contribution']) expect(RECEIPT(label), label).toBe(false);
  expect(CONTRIBUTION('Expected pool contribution')).toBe(true); expect(CONTRIBUTION('Expected action')).toBe(false);
});
it('the payments of one card are one amount, and two cards stay two', () => {
  const [swap] = review.steps, pay = (index: number, units: string) => ({ ...swap!, index, action: 'transfer', expected: null, minimum: null, spend: { ...swap!.spend!, units } });
  const steps = netSteps(swapBridgeReview({ steps: [pay(0, '100000'), pay(1, '250000'), pay(2, '7')] }));
  expect(cardSpends(steps, index => index < 2 ? 'batch' : 'send').map(step => step.spend?.units ?? null)).toEqual(['350000', null, '7']);
  expect(steps.map(step => step.spend?.units)).toEqual(['100000', '250000', '7']);
});
