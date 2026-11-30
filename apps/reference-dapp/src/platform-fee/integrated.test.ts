// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (WS01): the integrated platform fee plan and the durable-record checks (pure; nothing signed or sent). */
import { describe, expect, it } from 'vitest';
import { createSolanaTransferNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { SOLANA_DEVNET_TRANSFER, SOLANA_MAINNET_TOKENS, SOLANA_MAINNET_TRANSFER } from '@defi-workflow-engine/action-registry';
import { collectedFeeOf, integratedFeePlan, legStillAuthorized, reviewedFeeLeg } from './integrated';
import { PLATFORM_FEE_POLICY_ID, platformFeeAmounts } from './policy';

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const TREASURY_SOLANA = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const ENV = { FLOFI_PLATFORM_FEE_ACCOUNTING_FROM: '2026-11-30T00:00:00Z', FLOFI_PLATFORM_FEE_COLLECTION: 'on', FLOFI_PLATFORM_FEE_POLICY_APPROVAL: 'flofi-finance/2026-11',
  FLOFI_PLATFORM_FEE_TREASURY_EVM: '0x52908400098527886E0F7030069857D2E4169EE7', FLOFI_PLATFORM_FEE_TREASURY_SOLANA: TREASURY_SOLANA };
const RECIPIENT = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const transfer = (amount: string, token: 'USDC' | null = 'USDC', chain = SOLANA_MAINNET_TRANSFER.chain): SemanticWorkflow => ({ schemaVersion: '1.0.0', workflowId: 'w', revision: 1,
  resourceEdges: [], nodes: [createSolanaTransferNode('node-002', { chain, amount, recipient: RECIPIENT,
    token: token ? { mint: SOLANA_MAINNET_TOKENS.USDC.mint, decimals: 6, program: 'spl-token' } : null })] });

describe('integrated platform fee plan (v3)', () => {
  it('a Solana mainnet transfer collects 0.80% of its exact amount on top, to the configured Solana treasury', () => {
    const plan = integratedFeePlan(ENV, transfer('100000000') as never, { supported: true, now: NOW });
    expect(plan).toMatchObject({ kind: 'COLLECT', policyId: PLATFORM_FEE_POLICY_ID, namespace: 'solana', treasury: TREASURY_SOLANA, treatment: 'ON_TOP',
      line: { chainId: SOLANA_MAINNET_TRANSFER.chain, principal: '100000000', fee: '800000' }, gross: '100800000', net: '100000000', debit: '100800000' });
  });
  it('integer rounding: floor in native units; a principal below one fee unit is not collected (NONE)', () => {
    expect(integratedFeePlan(ENV, transfer('125') as never, { supported: true, now: NOW })).toMatchObject({ kind: 'COLLECT', line: { fee: '1' } });
    expect(integratedFeePlan(ENV, transfer('124') as never, { supported: true, now: NOW })).toMatchObject({ kind: 'NONE', code: 'PLATFORM_FEE_BELOW_ONE_UNIT' });
    expect(platformFeeAmounts(100_000_000n, 'DEDUCTED')).toEqual({ gross: 100_000_000n, principal: 100_000_000n, fee: 800_000n, net: 99_200_000n, debit: 100_000_000n });
    expect(platformFeeAmounts(100_000_000n, 'ON_TOP')).toEqual({ gross: 100_800_000n, principal: 100_000_000n, fee: 800_000n, net: 100_000_000n, debit: 100_800_000n });
  });
  it('kill switch and every activation condition: INACTIVE, never collected', () => {
    for (const env of [{ ...ENV, FLOFI_PLATFORM_FEE_COLLECTION: 'off' }, { ...ENV, FLOFI_PLATFORM_FEE_TREASURY_SOLANA: undefined },
      { ...ENV, FLOFI_PLATFORM_FEE_POLICY_APPROVAL: '' }, { ...ENV, FLOFI_PLATFORM_FEE_ACCOUNTING_FROM: undefined }, { ...ENV, FLOFI_PLATFORM_FEE_TREASURY_SOLANA: '1'.repeat(32) }])
      expect(integratedFeePlan(env, transfer('100000000') as never, { supported: true, now: NOW }).kind).toBe('INACTIVE');
    // Before the accounting instant nothing is collected either.
    expect(integratedFeePlan(ENV, transfer('100000000') as never, { supported: true, now: Date.parse('2026-11-29T23:59:59Z') })).toMatchObject({ kind: 'INACTIVE',
      code: 'PLATFORM_FEE_ACCOUNTING_NOT_STARTED' });
  });
  it('a test network or a flow that does not compose the leg is NOT_COLLECTED, with its reason', () => {
    expect(integratedFeePlan(ENV, transfer('100000000', 'USDC', SOLANA_DEVNET_TRANSFER.chain) as never, { supported: true, now: NOW }))
      .toMatchObject({ kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_NETWORK_NOT_COLLECTABLE' });
    expect(integratedFeePlan(ENV, transfer('100000000') as never, { supported: false, now: NOW })).toMatchObject({ kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_FLOW_NOT_INTEGRATED' });
    expect(integratedFeePlan(ENV, null, { supported: true, now: NOW })).toMatchObject({ kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_WORKFLOW_UNREADABLE' });
  });
  it('the pre-signature re-check: the same policy, treasury and amount, or a fresh Simulate', () => {
    const plan = integratedFeePlan(ENV, transfer('100000000') as never, { supported: true, now: NOW });
    const leg = { policyId: PLATFORM_FEE_POLICY_ID, treasury: TREASURY_SOLANA, amount: '800000' };
    expect(legStillAuthorized(leg, plan)).toBe(true);
    expect(legStillAuthorized({ ...leg, treasury: RECIPIENT }, plan)).toBe(false);
    expect(legStillAuthorized({ ...leg, amount: '800001' }, plan)).toBe(false);
    expect(legStillAuthorized({ ...leg, policyId: 'flofi-platform-fee/v2-80bps' }, plan)).toBe(false);
    expect(legStillAuthorized(leg, integratedFeePlan({ ...ENV, FLOFI_PLATFORM_FEE_COLLECTION: 'off' }, transfer('100000000') as never, { supported: true, now: NOW }))).toBe(false);
  });
});

describe('the reviewed leg and its verified collection in a durable record', () => {
  const leg = { policyId: PLATFORM_FEE_POLICY_ID, treasury: TREASURY_SOLANA, amount: '800000' };
  const fee = { ...leg, treasuryAccount: null, asset: { mint: null, decimals: 9, program: 'native' }, signature: '5'.repeat(88), slot: 9, verified: true };
  const record = { verdict: 'RECONCILED', review: { platformFee: leg }, observations: [{ verdict: 'RECONCILED', platformFee: fee }] };
  it('reads only a complete leg and only a collection that the last reconciled observation proves for exactly that leg', () => {
    expect(reviewedFeeLeg(record)).toEqual(leg);
    expect(reviewedFeeLeg({ review: { platformFee: { ...leg, amount: '0' } } })).toBeNull();
    expect(collectedFeeOf(record)).toEqual({ treasury: TREASURY_SOLANA, amount: '800000', transaction: '5'.repeat(88) });
    // Not reconciled, a different amount or treasury, an unverified or an earlier observation: never collected.
    expect(collectedFeeOf({ ...record, verdict: 'PENDING' })).toBeNull();
    expect(collectedFeeOf({ ...record, observations: [{ verdict: 'RECONCILED', platformFee: { ...fee, amount: '799999' } }] })).toBeNull();
    expect(collectedFeeOf({ ...record, observations: [{ verdict: 'RECONCILED', platformFee: { ...fee, treasury: RECIPIENT } }] })).toBeNull();
    expect(collectedFeeOf({ ...record, observations: [{ verdict: 'RECONCILED', platformFee: { ...fee, verified: false } }] })).toBeNull();
    expect(collectedFeeOf({ ...record, observations: [{ verdict: 'RECONCILED', platformFee: fee }, { verdict: 'DIVERGENT' }] })).toBeNull();
    expect(collectedFeeOf({ ...record, review: {} })).toBeNull();
  });
});
