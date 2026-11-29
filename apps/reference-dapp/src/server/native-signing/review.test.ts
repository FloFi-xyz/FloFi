// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: the in-conversation Review's words and the "no worse than confirmed" rule a fresh simulation must meet. */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { KAMINO_LEND_MAINNET, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { createMockedKaminoChain, createMockedSolanaWallet } from '@defi-workflow-engine/reference-compiler';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createSolanaLendingWorkflowNode, type SolanaLendingInput } from '../../domain/solana-lending-authoring.ts';
import { NATIVE_SIGNING_FLOWS, nativeSigningEligible } from '../../platform/native-signing.ts';
import { createSolanaLendingService } from '../solana-lending-service.ts';
import { nativeReviewLines, nativeReviewOf } from './review.ts';
import { NATIVE_FLOWS, noWorse, openUntil, panelNativeSession, publicNativeSession } from './service.ts';
import type { NativeReview, NativeSession } from './session-store.ts';

const OWNER = 'Hx1cS5y3m5sQ2q9C8kz7GtbRZCXzFVxN3NVCBDy2yBx7', RECIPIENT = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const transfer: NativeReview = { flow: 'solana-transfer', runId: 'soltx-' + 'a'.repeat(32), commitment: 'c'.repeat(64), expiresAt: '2026-11-26T12:00:60.000Z'.replace(':60', ':59'),
  owner: OWNER, network: 'Solana', action: 'transfer', pay: { symbol: 'SOL', amount: '10000000', decimals: 9 }, receive: null, recipient: RECIPIENT,
  maximumNetworkCostLamports: '2044280', feeToken: null };
const swap: NativeReview = { ...transfer, flow: 'jupiter-swap', runId: 'jup-' + 'b'.repeat(32), action: 'swap', recipient: null, pay: { symbol: 'USDC', amount: '1000000', decimals: 6 },
  receive: { symbol: 'SOL', amount: '6812345', decimals: 9, minimum: '6778283' }, maximumNetworkCostLamports: '10000' };

describe('BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: native Review', () => {
  it('words a transfer and a swap with FloFi\'s display rule, in both languages', () => {
    expect(nativeReviewLines(transfer, 'EN')).toEqual(['Review: transfer on Solana', 'You send: 0.01 SOL', `To: ${RECIPIENT}`, `From your wallet: ${OWNER}`,
      'Network fee and account deposits, at most: 0.00204428 SOL', 'Valid until 12:00:59 UTC',
      'Nothing is signed or sent yet. Your wallet shows this exact transaction next; only your approval there sends it.']);
    expect(nativeReviewLines(swap, 'PT')).toEqual(expect.arrayContaining(['Revisão: troca na Solana', 'Você paga: 1 USDC', 'Você recebe (estimado): ≈ 0,00681235 SOL',
      'Mínimo recebido: 0,00677828 SOL']));
  });
  it('continues on a fresh simulation only when its terms are no worse than what the owner confirmed', () => {
    expect(noWorse(transfer, { ...transfer, runId: 'soltx-' + 'c'.repeat(32), maximumNetworkCostLamports: '2044280' })).toBe(true);
    expect(noWorse(transfer, { ...transfer, maximumNetworkCostLamports: '2044281' })).toBe(false);
    expect(noWorse(transfer, { ...transfer, recipient: OWNER })).toBe(false);
    expect(noWorse(transfer, { ...transfer, pay: { ...transfer.pay!, amount: '10000001' } })).toBe(false);
    expect(noWorse(transfer, { ...transfer, maximumNetworkCostLamports: null, feeToken: { symbol: 'USDC', amount: '1', decimals: 6 } })).toBe(false);
    expect(noWorse(swap, { ...swap, receive: { ...swap.receive!, amount: '6790000', minimum: '6778283' } })).toBe(true);
    // An incoherent fresh quote (its estimate below its own guaranteed minimum) never passes.
    expect(noWorse(swap, { ...swap, receive: { ...swap.receive!, amount: '6000000', minimum: '6778283' } })).toBe(false);
    expect(noWorse(swap, { ...swap, receive: { ...swap.receive!, minimum: '6778282' } })).toBe(false);
    expect(noWorse(swap, { ...swap, receive: { ...swap.receive!, symbol: 'USDT' } })).toBe(false);
    expect(noWorse(swap, { ...swap, owner: RECIPIENT })).toBe(false);
  });
  it('a wallet request already sent stays open while its Review is valid, even past the session\'s validity; afterwards it reads as expired', () => {
    const session = { id: 'nsg_' + 'a'.repeat(26), wallet: 'phantom', state: 'AWAITING_SIGNATURE', expiresAt: '2026-11-26T12:00:00.000Z', outcome: null,
      review: { ...transfer, expiresAt: '2026-11-26T12:00:40.000Z' } } as unknown as NativeSession;
    expect(openUntil(session)).toBe(Date.parse('2026-11-26T12:00:40.000Z'));
    // Past the session's own validity, the request is still out: never "expired, nothing was sent".
    expect(publicNativeSession(session, new Date('2026-11-26T12:00:10.000Z'))).toMatchObject({ state: 'AWAITING_SIGNATURE', outcome: null });
    // Past the Review: a late signature is refused before the flow, so "nothing was sent" is now true.
    expect(publicNativeSession(session, new Date('2026-11-26T12:00:41.000Z'))).toMatchObject({ state: 'ENDED', outcome: { code: 'NATIVE_SESSION_EXPIRED', afterSignature: false } });
    // Any other waiting state ends with the session itself.
    expect(publicNativeSession({ ...session, state: 'REVIEW_READY' }, new Date('2026-11-26T12:00:10.000Z'))).toMatchObject({ state: 'ENDED' });
  });
});

describe('BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend step is natively signable like a Solana transfer', () => {
  const NOW = Date.parse('2026-11-29T04:00:00.000Z'), USDC = SOLANA_MAINNET_TOKENS.USDC.mint;
  const lendingWorkflow = (input: SolanaLendingInput): SemanticWorkflow =>
    ({ schemaVersion: '1.0.0', workflowId: 'workflow-native-lending', revision: 1, resourceEdges: [], nodes: [createSolanaLendingWorkflowNode('node-001', input)] });
  async function kamino() {
    const chain = createMockedKaminoChain(), wallet = createMockedSolanaWallet();
    chain.fundWallet(wallet.owner, 5_000_000_000n); chain.fundToken(wallet.owner, USDC, 100_000_000n);
    const service = createSolanaLendingService({ profile: KAMINO_LEND_MAINNET, rpc: chain.rpc, journalDir: await mkdtemp(join(tmpdir(), 'flofi-native-lending-')),
      provenance: 'MOCKED', executionEnabled: true, now: () => NOW });
    return { chain, wallet, service };
  }

  it('the native flows include both lending flows, with their own wallet codes, on mainnet-beta only', () => {
    expect(NATIVE_SIGNING_FLOWS).toEqual(['solana-transfer', 'solana-devnet-transfer', 'jupiter-swap', 'kamino-lending', 'jupiter-lend']);
    expect(NATIVE_FLOWS['kamino-lending']).toEqual({ cluster: 'mainnet-beta', prefix: 'KAMINO_LEND' });
    expect(NATIVE_FLOWS['jupiter-lend']).toEqual({ cluster: 'mainnet-beta', prefix: 'JUPITER_LEND' });
    const single = (flow: string) => ({ plan: { kind: 'SINGLE_FLOW', flow } }) as never;
    expect(nativeSigningEligible(single('kamino-lending'))).toBe(true);
    expect(nativeSigningEligible(single('jupiter-lend'))).toBe(true);
    // Aave lending and every other flow keep FloFi's signing page.
    expect(nativeSigningEligible(single('base-aave'))).toBe(false);
    expect(nativeSigningEligible({ plan: { kind: 'SEQUENTIAL', flow: 'kamino-lending' } } as never)).toBe(false);
  });

  it('takes the Review only from the flow\'s own simulation: supply spends at most the amount; the venue, position and fee ceiling are the Review\'s', async () => {
    const { wallet, service } = await kamino();
    const record = await service.simulate(lendingWorkflow({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '10' }), wallet.owner);
    const review = nativeReviewOf('kamino-lending', record);
    expect(review).toEqual({ flow: 'kamino-lending', runId: record.id, commitment: record.review.commitment, expiresAt: record.review.expiresAt, owner: wallet.owner,
      network: 'Solana', feeToken: null, action: 'supply', recipient: null, pay: { symbol: 'USDC', amount: '10000000', decimals: 6 }, receive: null,
      maximumNetworkCostLamports: record.review.maximumNetworkCostLamports,
      lending: { provider: 'Kamino Lend', market: 'Kamino Main Market · USDC', mode: 'EXACT', position: { created: true, address: record.review.position.address }, risk: null } });
    const en = nativeReviewLines(review, 'EN');
    expect(en.slice(0, 4)).toEqual(['Review: supply on Solana', 'Protocol: Kamino Lend · Kamino Main Market · USDC', 'You supply: 10 USDC',
      'Position: new (created by this transaction)']);
    expect(en).toEqual(expect.arrayContaining([`From your wallet: ${wallet.owner}`, expect.stringMatching(/^Network fee and account deposits, at most: [\d.]+ SOL$/),
      'Nothing is signed or sent yet. Your wallet shows this exact transaction next; only your approval there sends it.']));
    expect(nativeReviewLines(review, 'PT')).toEqual(expect.arrayContaining(['Revisão: supply na Solana', 'Você deposita (supply): 10 USDC', 'Posição: nova (criada por esta transação)']));
    expect([...en, ...nativeReviewLines(review, 'PT')].join(' ')).not.toMatch(/health factor|fator de saúde|\bAave\b|\bsafe\b|guarantee|seguro|garantid/i);
    // Another flow's name, a mismatched protocol or a malformed Review is refused (never presented).
    expect(() => nativeReviewOf('jupiter-lend', record)).toThrow('NATIVE_REVIEW_INVALID');
    expect(() => nativeReviewOf('kamino-lending', { ...record, review: { ...record.review, operation: 'transfer' } })).toThrow('NATIVE_REVIEW_INVALID');
    expect(() => nativeReviewOf('kamino-lending', { ...record, review: { ...record.review, maximumSpend: '-1' } })).toThrow('NATIVE_REVIEW_INVALID');
    expect(() => nativeReviewOf('solana-transfer', record)).toThrow('NATIVE_REVIEW_INVALID');
  });

  it('borrow and withdraw spend nothing but fees: the estimate and its floor, FloFi\'s margin in protocol-native terms; Repay all names its ceiling', () => {
    const base = { flow: 'kamino-lending', runId: 'kamino-' + 'a'.repeat(32), commitment: '0x' + 'c'.repeat(64), expiresAt: '2026-11-29T04:00:59.000Z', owner: OWNER,
      network: 'Solana', feeToken: null, recipient: null, maximumNetworkCostLamports: '15000' } as const;
    const borrow: NativeReview = { ...base, action: 'borrow', pay: null, receive: { symbol: 'USDC', amount: '4000000', decimals: 6, minimum: '4000000' },
      lending: { provider: 'Kamino Lend', market: 'Kamino Main Market · USDC', mode: 'EXACT', position: { created: false, address: RECIPIENT },
        risk: { measure: 'LTV', measuredBps: 2_150, limitBps: 4_250, liquidationBps: 8_500 } } };
    expect(nativeReviewLines(borrow, 'EN')).toEqual(expect.arrayContaining(['Review: borrow on Solana', 'You borrow: 4 USDC', 'You receive at least: 4 USDC', 'Position: 9xQe…VFin',
      'LTV after: 21.50% · FloFi limit (half of the liquidation limit) 42.50% · liquidation 85.00%', 'Rates are variable and read on chain; they can change after this Review.']));
    expect(nativeReviewLines(borrow, 'PT')).toEqual(expect.arrayContaining(['LTV depois: 21,50% · Limite da FloFi (metade do limite de liquidação) 42,50% · liquidação 85,00%']));
    const withdrawAll: NativeReview = { ...borrow, action: 'withdraw', receive: { symbol: 'USDC', amount: '10004000', decimals: 6, minimum: '10000000' },
      lending: { ...borrow.lending!, mode: 'FULL', risk: null } };
    expect(nativeReviewLines(withdrawAll, 'EN')).toEqual(expect.arrayContaining(['Withdraw all, expected: 10.004 USDC', 'You receive at least: 10 USDC']));
    const repayAll: NativeReview = { ...borrow, action: 'repay', pay: { symbol: 'USDC', amount: '20040000', decimals: 6 }, receive: null,
      lending: { ...borrow.lending!, provider: 'Jupiter Lend', market: 'Jupiter Lend Borrow · SOL/USDC', mode: 'FULL', risk: null } };
    expect(nativeReviewLines(repayAll, 'EN')).toEqual(expect.arrayContaining(['Protocol: Jupiter Lend · Jupiter Lend Borrow · SOL/USDC', 'Repay all, at most: 20.04 USDC']));
    expect(nativeReviewLines(repayAll, 'EN').join(' ')).not.toMatch(/repaid in full|\+ ?1/i);
    // No worse than confirmed: the same venue, mode and position; the debt measure no higher, the liquidation limit no lower.
    expect(noWorse(borrow, { ...borrow, runId: 'kamino-' + 'b'.repeat(32) })).toBe(true);
    expect(noWorse(borrow, { ...borrow, lending: { ...borrow.lending!, risk: { ...borrow.lending!.risk!, measuredBps: 2_140 } } })).toBe(true);
    expect(noWorse(borrow, { ...borrow, lending: { ...borrow.lending!, risk: { ...borrow.lending!.risk!, measuredBps: 2_151 } } })).toBe(false);
    expect(noWorse(borrow, { ...borrow, lending: { ...borrow.lending!, risk: { ...borrow.lending!.risk!, liquidationBps: 8_400, limitBps: 4_200 } } })).toBe(false);
    expect(noWorse(borrow, { ...borrow, lending: { ...borrow.lending!, risk: null } })).toBe(false);
    expect(noWorse(borrow, { ...borrow, lending: { ...borrow.lending!, market: 'Kamino Main Market · USDT' } })).toBe(false);
    expect(noWorse(borrow, { ...borrow, lending: { ...borrow.lending!, position: { created: true, address: RECIPIENT } } })).toBe(false);
    expect(noWorse(borrow, { ...borrow, receive: { ...borrow.receive!, minimum: '3999999', amount: '3999999' } })).toBe(false);
    expect(noWorse(repayAll, { ...repayAll, pay: { ...repayAll.pay!, amount: '20040001' } })).toBe(false);
    expect(noWorse(repayAll, { ...repayAll, lending: { ...repayAll.lending!, mode: 'EXACT' } })).toBe(false);
    expect(noWorse(withdrawAll, { ...withdrawAll, maximumNetworkCostLamports: '15001' })).toBe(false);
    // A lending Review never stands in for a transfer's, nor the reverse.
    expect(noWorse(transfer, { ...transfer, lending: borrow.lending! })).toBe(false);
    // The owner's panel carries the lending terms with the lines.
    const session = { id: 'nsg_' + 'a'.repeat(26), wallet: 'phantom', state: 'REVIEW_READY', expiresAt: '2026-11-29T04:10:00.000Z', outcome: null, review: borrow } as unknown as NativeSession;
    expect(panelNativeSession(session, new Date('2026-11-29T04:00:10.000Z')).review).toMatchObject({ flow: 'kamino-lending', action: 'borrow', pay: null, lending: borrow.lending,
      lines: { EN: expect.arrayContaining(['You borrow: 4 USDC']) } });
  });
});
