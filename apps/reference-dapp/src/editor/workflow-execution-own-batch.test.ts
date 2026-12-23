// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01, P06): the Editor's Review of a workflow whose owner uses FloFi Wallet from an already upgraded address: one confirmation of one
 * transaction paid in ETH, the FloFi fee shown inside it by the rule of every batch. ONE card, whose own flow would collect that fee, is a batch only when the
 * batch carries it. Read-only; MOCKED loopback doubles only.
 */
import { describe, expect, it } from 'vitest';
import { erc4337 } from '@defi-workflow-engine/reference-compiler';
import type { Command } from '../domain/commands';
import { editorReducer, initialEditor } from '../domain/editor';
import { BASE_MAINNET_SWAP } from '../domain/public-testnet-swap.ts';
import { guarded } from '../delegation/chains.ts';
import { createEvmDouble } from '../delegation/harness/evm-double.ts';
import { createCircleDouble } from '../delegation/harness/circle-double.ts';
import { composeWorkflow, dappReviewContext } from '../engine/strategy-engine';
import { groupFeePlan } from '../platform-fee/integrated';
import type { UserFundedDeps } from '../user-funded/groups.ts';
import { delegatedCode } from '../user-funded/own-batch.ts';
import { reviewEditorExecution } from './workflow-execution.ts';
import { reviewBlockView } from '../domain/review-block.ts';
import { canvasWorkflowOfStrategy } from './workflow-strategy.ts';

const NOW = new Date('2026-12-22T12:00:00Z'), OWNER = '0x' + '1a'.repeat(20), CHAIN = 'eip155:8453';
const TRANSFERS = { version: 2, steps: ['2', '3'].map((x, i) => ({ action: 'transfer', network: 'base', asset: 'USDC', amount: String(i + 1), recipient: '0x' + x.repeat(40) })) };
const PAYMENT = { action: 'batch_payment', network: 'base', asset: 'USDC', recipients: ['2', '3'].map((x, i) => ({ recipient: '0x' + x.repeat(40), amount: String(i + 1) })) };
const FEE_ON = { FLOFI_PLATFORM_FEE_ACCOUNTING_FROM: '2026-11-30T00:00:00Z', FLOFI_PLATFORM_FEE_COLLECTION: 'on', FLOFI_PLATFORM_FEE_POLICY_APPROVAL: 'flofi-finance/2026-11',
  FLOFI_PLATFORM_FEE_TREASURY_EVM: '0x52908400098527886E0F7030069857D2E4169EE7', FLOFI_PLATFORM_FEE_TREASURY_SOLANA: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' };

/** ONE card on the Canvas, authored by the same command FloFi's chat produces for it. */
function cardOf(strategy: unknown) {
  const composed = composeWorkflow(strategy);
  if (!composed.ok) throw new Error(composed.code);
  const state = editorReducer(initialEditor(), { ...composed.steps[0]!.command, baseRevision: initialEditor().workflow.revision } as Command, dappReviewContext());
  if (state.error) throw new Error(state.error);
  return state.workflow;
}
async function review(options: { eth?: bigint; status?: 'supported' | 'unsupported'; fee?: boolean; code?: string; card?: unknown; payment?: boolean } = {}) {
  const evm = createEvmDouble(8453, () => Math.floor(NOW.getTime() / 1000), { profile: BASE_MAINNET_SWAP }), circle = createCircleDouble(evm, { chainId: 8453 });
  evm.control.setCode(OWNER, options.code ?? delegatedCode(erc4337.SIMPLE_7702_ACCOUNT_V0_8));
  for (const pinned of [erc4337.ENTRY_POINT_V0_8, erc4337.SIMPLE_7702_ACCOUNT_V0_8]) evm.control.setCode(pinned, '0x6080');
  evm.control.fundToken(OWNER, BASE_MAINNET_SWAP.usdc, 50_000_000n); evm.control.fundNative(OWNER, options.eth ?? 10n ** 18n);
  const deps: UserFundedDeps = { chains: [CHAIN], evm: () => guarded(CHAIN, 'read', 'MOCKED', circle.rpc), bundler: () => circle.bundler, solana: null, jupiter: null, now: () => NOW, firstBatchChains: [CHAIN],
    circle: { chains: [CHAIN], price: async () => ({ ethUsd: 3_000n * 10n ** 8n, usdcUsd: null, observedAt: NOW.toISOString() }) },
    ...options.fee ? { platformFee: async input => groupFeePlan(FEE_ON, { ...input, authorization: 'PREVIEW' }, NOW.getTime()) } : {} };
  const canvas = canvasWorkflowOfStrategy(options.payment ? PAYMENT : TRANSFERS);
  if (!canvas.ok) throw new Error(canvas.code);
  const r = await reviewEditorExecution({ workflow: options.card ? cardOf(options.card) : canvas.workflow, owner: OWNER, profile: { eip155: { wallet: 'FLOFI_WALLET', atomic: { [CHAIN]: options.status ?? 'supported' }, typedData: true } },
    facts: { enabled: true, code: null, chains: [CHAIN], bundlerChains: [CHAIN], solanaNonceAccounts: false, tokenGasChains: [CHAIN] }, deps, now: NOW, singleStep: true });
  if (!r.ok) throw new Error(r.code);
  return r.value;
}

describe('MASTER-002 P01: the Editor\'s Review for an upgraded FloFi Wallet address', () => {
  it('one confirmation for the whole workflow, its network fee in ETH; nothing about signatures or USDC', async () => {
    const r = await review();
    expect(r).toMatchObject({ refusal: null, mode: 'ONE_WALLET_CONFIRMATION', counts: { walletPrompts: 1, signatures: 1, transactions: 1, atLeast: false } });
    expect(r.groups).toMatchObject([{ strategy: 'EVM_WALLET_BATCH', interactions: 1, fee: { payer: OWNER }, ownFee: 'TODAY' }]); // Base: the L1 data fee is as read now.
    expect(r.groups[0]).not.toHaveProperty('gasPayment'); expect(r.groups[0]).not.toHaveProperty('platformFee');
  });
  it('the FloFi fee is inside the batch and shown', async () => {
    const r = await review({ fee: true });
    expect(r.groups).toMatchObject([{ strategy: 'EVM_WALLET_BATCH', platformFee: { legs: [{ token: BASE_MAINNET_SWAP.usdc.toLowerCase(), amount: '24000' }] } }]);
  });
  it('ETH short: the existing Circle-paid operation of the same address', async () => {
    for (const fee of [false, true]) expect((await review({ fee, eth: 1n })).groups).toMatchObject([{ strategy: 'EVM_WALLET_BATCH', interactions: 2, gasPayment: { mechanism: 'CIRCLE_USDC_PAYMASTER' } }]);
  });
  it('ONE card: a batch with its FloFi fee, or with none owed; when the batch cannot carry the fee, the card\'s own flow, which collects it', async () => {
    const card = { version: 1, action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10', slippageBps: 50 };
    expect((await review({ card })).groups).toMatchObject([{ strategy: 'EVM_WALLET_BATCH', interactions: 1 }]);
    expect((await review({ card, fee: true })).groups).toMatchObject([{ strategy: 'EVM_WALLET_BATCH', platformFee: { legs: [{ token: BASE_MAINNET_SWAP.usdc.toLowerCase(), amount: '80000' }] } }]);
    expect((await review({ card, fee: true, eth: 1n })).groups).toMatchObject([{ strategy: 'EVM_OWNER_STEP' }]);
  });
  it('a plain address keeps its steps', async () => {
    expect((await review({ status: 'unsupported', code: '0x' })).groups).toMatchObject([{ strategy: 'EVM_OWNER_STEP' }]);
  });
});

describe('MASTER-003 (P02, P07): the Editor\'s Review of a plain address\'s first Batch Payment', () => {
  it('one transaction paid in ETH, asked with exactly two signatures; once the address is upgraded, with one', async () => {
    const r = await review({ payment: true, status: 'unsupported', code: '0x' });
    expect(r).toMatchObject({ refusal: null, counts: { walletPrompts: 2, signatures: 2, transactions: 1, atLeast: false } });
    expect(r.groups).toMatchObject([{ strategy: 'EVM_WALLET_BATCH', interactions: 2, firstBatch: true, fee: { payer: OWNER }, ownFee: 'TODAY' }]); expect(r.groups[0]).not.toHaveProperty('gasPayment');
    expect(reviewBlockView(r)).toMatchObject({ signatures: { key: 'Two signatures: the smart-account upgrade, then the transaction' }, setup: { key: 'includes a one-time smart-account upgrade of this account' } });
    const after = await review({ payment: true, status: 'supported' }); expect(after.groups).toMatchObject([{ strategy: 'EVM_WALLET_BATCH', interactions: 1 }]); expect(after.groups[0]).not.toHaveProperty('firstBatch');
    expect(after.counts).toMatchObject({ walletPrompts: 1, signatures: 1, transactions: 1 }); expect(reviewBlockView(after)).toMatchObject({ signatures: null, setup: null });
  });
  it('without the ETH for it, Circle\'s operation: three signatures while it upgrades the address, two afterwards', async () => {
    const first = await review({ payment: true, status: 'unsupported', code: '0x', eth: 1n });
    expect(first.groups).toMatchObject([{ strategy: 'EVM_USER_OPERATION', interactions: 3, gasPayment: { signatures: 3 } }]); expect(first.counts).toMatchObject({ walletPrompts: 3, signatures: 3, transactions: 1 });
    expect(reviewBlockView(first)).toMatchObject({ signatures: { key: 'Three signatures: the smart-account upgrade, a USDC permit for the fee, then the operation' }, setup: { key: 'includes a one-time smart-account upgrade of this account' } });
    const later = await review({ payment: true, status: 'supported', eth: 1n }); expect(later.counts).toMatchObject({ walletPrompts: 2, signatures: 2, transactions: 1 });
    expect(reviewBlockView(later)).toMatchObject({ signatures: { key: 'Two signatures: a USDC permit for the fee, then the operation' }, setup: null });
  });
});
