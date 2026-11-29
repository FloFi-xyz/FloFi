// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: what the owner reads before authorizing a Kamino Lend / Jupiter Lend step, and after it ran. Reviews
 * come from the real coordinators on MOCKED closed-replay chains (risk fields of a borrow are set on that Review for the presentation only). The
 * panel names the protocol, market, operation, exact amount and its bound, the position before → after in protocol-native terms, FloFi's
 * liquidation margin, the one-time accounts and rent, the SOL fee ceiling and validity, and labels MOCKED runs. Never an Aave health factor,
 * never "safe" or "guaranteed"; a repay says "Repaid in full" only when the reconciled position read proves it.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { JUPITER_LEND_MAINNET, KAMINO_LEND_MAINNET, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { createMockedJupiterLendChain, createMockedKaminoChain, createMockedSolanaWallet, type SolanaLendingReview } from '@defi-workflow-engine/reference-compiler';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createSolanaLendingWorkflowNode, type SolanaLendingInput } from '../domain/solana-lending-authoring';
import { createSolanaLendingService, type SolanaLendingRecord } from '../server/solana-lending-service';
import { solanaLendingReviewView } from '../domain/solana-lending-review';

const f = vi.hoisted(() => ({ store: null as unknown, workflow: null as unknown, runtime: null as unknown }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ language: 'EN', t: (text: string, ...params: unknown[]) => text.replace(/\{(\d+)\}/g, (_, i: string) => String(params[Number(i)])) }) }));
vi.mock('../state/workflow-store', () => ({ useWorkflow: () => ({ state: { workflow: f.workflow }, runtimeWorkflow: f.runtime ?? f.workflow }) }));
vi.mock('../state/solana-lending-store', async original => ({ ...await original<typeof import('../state/solana-lending-store')>(), useSolanaLending: () => f.store }));
const { SolanaLendingPanel } = await import('./solana-lending-panel');

const NOW = Date.parse('2026-11-29T04:00:00.000Z'), USDC = SOLANA_MAINNET_TOKENS.USDC.mint;
const workflowOf = (input: SolanaLendingInput): SemanticWorkflow =>
  ({ schemaVersion: '1.0.0', workflowId: 'workflow-lending-panel', revision: 1, resourceEdges: [], nodes: [createSolanaLendingWorkflowNode('node-001', input)] });
const idle = { owner: null, protocol: null, network: 'Solana', walletChain: 'solana:mainnet', busy: false, error: null as string | null, retired: false, recovered: false,
  executionEnabled: true, signing: false, submitAttempted: false, requiredCeiling: null as { code: string; units: string; decimals: number; symbol: string } | null,
  connect: vi.fn(), simulate: vi.fn(), review: vi.fn(), execute: vi.fn(), observe: vi.fn() };
const html = (record: SolanaLendingRecord, view: 'simulate' | 'execute' = 'execute', over: Partial<typeof idle> = {}, runtime: SemanticWorkflow | null = null) => {
  f.workflow = record.review.workflow; f.runtime = runtime; f.store = { ...idle, owner: record.review.owner, protocol: record.protocol, record, ...over };
  return renderToStaticMarkup(<SolanaLendingPanel view={view}/>);
};
let kaminoSupply: SolanaLendingRecord, earnSupply: SolanaLendingRecord, vaultSupply: SolanaLendingRecord;
beforeAll(async () => {
  const kChain = createMockedKaminoChain(), kWallet = createMockedSolanaWallet();
  kChain.fundWallet(kWallet.owner, 5_000_000_000n); kChain.fundToken(kWallet.owner, USDC, 100_000_000n);
  const kamino = createSolanaLendingService({ profile: KAMINO_LEND_MAINNET, rpc: kChain.rpc, journalDir: await mkdtemp(join(tmpdir(), 'flofi-lending-panel-k-')), provenance: 'MOCKED',
    executionEnabled: true, now: () => NOW });
  kaminoSupply = await kamino.simulate(workflowOf({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '10' }), kWallet.owner);
  const jChain = createMockedJupiterLendChain({ nowSeconds: Math.floor(NOW / 1000) }), jWallet = createMockedSolanaWallet();
  jChain.fundWallet(jWallet.owner, 10_000_000_000n); jChain.fundToken(jWallet.owner, USDC, 100_000_000n);
  const jupiter = createSolanaLendingService({ profile: JUPITER_LEND_MAINNET, rpc: jChain.rpc, journalDir: await mkdtemp(join(tmpdir(), 'flofi-lending-panel-j-')), provenance: 'MOCKED',
    executionEnabled: true, ports: jChain.ports, now: () => Number(jChain.state.now) * 1000 });
  earnSupply = await jupiter.simulate(workflowOf({ protocol: 'jupiter-lend', action: 'supply', marketId: 'jupiter-lend-earn-usdc', amount: '10' }), jWallet.owner);
  vaultSupply = await jupiter.simulate(workflowOf({ protocol: 'jupiter-lend', action: 'supply', marketId: 'jupiter-lend-vault-1', amount: '1' }), jWallet.owner);
});
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW + 1_000); });
afterEach(() => { vi.useRealTimers(); });
/** A Review's presentation variant (risk of a borrow / withdraw with debt): only presentation fields change, the record stays MOCKED. */
const withReview = (record: SolanaLendingRecord, review: Partial<SolanaLendingReview>): SolanaLendingRecord => ({ ...record, review: { ...record.review, ...review } as SolanaLendingReview });
const FORBIDDEN = /health factor|\bsafe\b|guarantee/i;

describe('Solana lending panel: the Review', () => {
  it('Kamino Lend supply: protocol, market, operation, exact amount and its bound, new position, accounts with rent, SOL fee ceiling, validity and the MOCKED label', () => {
    const shown = html(kaminoSupply, 'simulate');
    for (const text of ['Kamino Lend', 'Kamino Main Market · USDC', 'Supply', '10 USDC', 'Spends at most', 'Kamino Lend obligation', 'New position (created by this transaction)',
      'Kamino Lend user account', 'One-time account rent', 'Network fee and account rent, at most', 'SOL', 'Valid for 59s', 'MOCKED: a closed-replay test run', 'LTV', 'Deposits'])
      expect(shown, text).toContain(text);
    expect(shown).toContain('This operation adds no debt');
    expect(shown).not.toContain('FloFi keeps debt at or below half');
    expect(shown).not.toMatch(FORBIDDEN);
    // Simulate view: no Accept / Execute controls.
    expect(shown).not.toContain('Accept Supply review'); expect(shown).not.toContain('>Execute<');
  });

  it('Kamino Lend borrow: LTV before → after against max LTV and liquidation LTV, and FloFi’s half-of-liquidation policy with its numbers', () => {
    const after = kaminoSupply.review.after as Extract<SolanaLendingReview['after'], { model: 'KAMINO_OBLIGATION' }>;
    const borrow = withReview(kaminoSupply, { operation: 'borrow', maximumSpend: '0', minimumReceive: '4000000',
      after: { ...after, ltvBps: 2_150, maxLtvBps: 7_500, liquidationLtvBps: 8_500 },
      risk: { model: 'KAMINO_LTV', policy: 'FLOFI_LIQUIDATION_MULTIPLE_2', applies: true, measuredBps: 2_150, liquidationBps: 8_500, limitBps: 4_250, passed: true } });
    const shown = html(borrow, 'simulate');
    for (const text of ['Borrow', 'Receives at least', '4 USDC', 'Max LTV', '75.00%', 'Liquidation LTV', '85.00%', '21.50%',
      'FloFi keeps debt at or below half of the liquidation limit: LTV 21.50% · FloFi limit 42.50% · liquidation 85.00%']) expect(shown, text).toContain(text);
    expect(shown).not.toMatch(FORBIDDEN);
  });

  it('Jupiter Lend vault: collateral and debt, debt ratio vs collateral factor vs liquidation threshold, FloFi’s policy on a borrow', () => {
    const plain = html(vaultSupply, 'simulate');
    for (const text of ['Jupiter Lend', 'Jupiter Lend Borrow · SOL/USDC', 'Collateral', 'Debt', 'Debt ratio', 'Max LTV (collateral factor)', 'Liquidation threshold', 'Liquidation max limit'])
      expect(plain, text).toContain(text);
    const borrow = withReview(vaultSupply, { operation: 'borrow', risk: { model: 'JUPITER_VAULT_RATIO', policy: 'FLOFI_LIQUIDATION_MULTIPLE_2', applies: true,
      measuredBps: 3_000, liquidationBps: 8_800, limitBps: 4_400, passed: true } });
    expect(html(borrow, 'simulate')).toContain('FloFi keeps debt at or below half of the liquidation limit: Debt ratio 30.00% · FloFi limit 44.00% · liquidation 88.00%');
    expect(plain).not.toMatch(FORBIDDEN);
  });

  it('Jupiter Lend Earn: shares and underlying value, no liquidation figure (Earn backs no loan)', () => {
    const shown = html(earnSupply, 'simulate');
    for (const text of ['Jupiter Lend Earn · USDC', 'Earn shares', 'Underlying value', 'Jupiter Lend Earn holds no debt and backs no loan']) expect(shown, text).toContain(text);
    expect(shown).not.toContain('Liquidation'); expect(shown).not.toContain('FloFi keeps debt'); expect(shown).not.toMatch(FORBIDDEN);
  });

  it('a public mainnet Review is not labelled MOCKED; a FULL repay names its ceiling, never "amount + 1"', () => {
    // (The technical details keep the replay's own logs; the owner-facing MOCKED label is what is absent.)
    expect(html({ ...kaminoSupply, provenance: 'PUBLIC_MAINNET' }, 'simulate')).not.toContain('data-provenance="MOCKED"');
    expect(html(kaminoSupply, 'simulate')).toContain('data-provenance="MOCKED"');
    const repay = solanaLendingReviewView({ ...kaminoSupply.review, operation: 'repay', mode: 'FULL', amount: '20020000', maximumSpend: '20020000' }, 'PUBLIC_MAINNET', 'EN');
    expect(repay.summary).toEqual(expect.arrayContaining([{ label: 'Repay all, at most', value: '20.02 USDC' }, { label: 'Spends at most', value: '20.02 USDC' }]));
    expect(repay.mocked).toBe(false);
  });

  it('Withdraw all: what Simulate measured is the amount expected; the authored amount is what the wallet receives at least', () => {
    const withdraw = solanaLendingReviewView({ ...kaminoSupply.review, operation: 'withdraw', mode: 'FULL', amount: '10000000', simulatedAmount: '10004000', maximumSpend: '0',
      minimumReceive: '10000000' }, 'PUBLIC_MAINNET', 'EN');
    expect(withdraw.summary).toEqual(expect.arrayContaining([{ label: 'Withdraw all, expected', value: '10.004 USDC' }, { label: 'Receives at least', value: '10 USDC' }]));
    expect(withdraw.summary.some(row => row.label === 'Spends at most')).toBe(false);
  });
});

describe('Solana lending panel: Execute and the result', () => {
  it('Execute appears only after the owner accepted this exact Review, and only where owner execution is enabled', () => {
    const unaccepted = html(kaminoSupply);
    expect(unaccepted).toContain('Accept Supply review'); expect(unaccepted).not.toContain('>Execute<');
    const accepted = { ...kaminoSupply, authorization: kaminoSupply.review.commitment };
    expect(html(accepted)).toContain('>Execute<'); expect(html(accepted)).not.toContain('Accept Supply review');
    const off = html(accepted, 'execute', { executionEnabled: false });
    expect(off).not.toContain('>Execute<'); expect(off).toContain('This action is not available on this FloFi server right now.');
    // An expired Review is never accepted or executed: simulate again.
    vi.setSystemTime(NOW + 120_000);
    const expired = html(accepted);
    expect(expired).not.toContain('>Execute<'); expect(expired).toContain('Expired — simulate again');
  });

  const settled = (record: SolanaLendingRecord, observation: Record<string, unknown>, evidenceClass: SolanaLendingRecord['evidenceClass'] = 'MOCKED'): SolanaLendingRecord => ({
    ...record, authorization: record.review.commitment, verdict: 'RECONCILED', evidenceClass,
    attempt: { state: 'CONFIRMED', preparedAtBlockHeight: 1, messageHash: record.review.messageHash, signature: '5'.repeat(88), transaction: 'AA==', reconciled: true },
    observations: [{ verdict: 'RECONCILED', reason: 'OK', found: true, signature: '5'.repeat(88), slot: 4242, explorer: 'https://explorer.solana.com/tx/' + '5'.repeat(88),
      feeLamports: '5000', ...observation }] as unknown as SolanaLendingRecord['observations'] });
  it('a repay is "Repaid in full" only when the reconciled position read proves it; residual debt and an unconfirmed remainder are said as such', () => {
    const repay = withReview(kaminoSupply, { operation: 'repay', mode: 'FULL' });
    const full = html(settled(repay, { assetMoved: '20000000', repayOutcome: 'FULLY_REPAID', residualDebt: '0' }));
    expect(full).toContain('Repaid in full'); expect(full).toContain('Your wallet spent 20 USDC'); expect(full).toContain('Independently reconciled');
    expect(full).toContain('View transaction'); expect(full).toContain('4242');
    const residual = html(settled(repay, { assetMoved: '20000000', repayOutcome: 'RESIDUAL_DEBT', residualDebt: '500000' }));
    expect(residual).toContain('Not fully repaid: 0.5 USDC still owed'); expect(residual).not.toContain('Repaid in full');
    const unknown = html(settled(repay, { assetMoved: '20000000', repayOutcome: 'NOT_CONFIRMED' }));
    expect(unknown).toContain('Repayment confirmed; remaining debt not yet confirmed'); expect(unknown).not.toContain('Repaid in full');
  });

  it('while the wallet is asked to sign, Simulate, Accept and Execute are disabled', () => {
    const accepted = { ...kaminoSupply, authorization: kaminoSupply.review.commitment };
    const buttons = (markup: string) => [...markup.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(match => ({ text: match[1], disabled: /disabled=""/.test(match[0]) }));
    for (const [record, view, label] of [[kaminoSupply, 'simulate', 'Simulate lending'], [kaminoSupply, 'execute', 'Accept Supply review'], [accepted, 'execute', 'Execute']] as const) {
      expect(buttons(html(record, view)).find(button => button.text === label), label).toMatchObject({ disabled: false });
      expect(buttons(html(record, view, { signing: true })).find(button => button.text === label), label).toMatchObject({ disabled: true });
    }
  });

  it('a submit whose answer never arrived is never shown as merely prepared: its state is unknown and only Observe is offered', () => {
    const prepared: SolanaLendingRecord = { ...kaminoSupply, authorization: kaminoSupply.review.commitment,
      attempt: { state: 'PREPARED', preparedAtBlockHeight: 1, messageHash: kaminoSupply.review.messageHash, signature: null, transaction: null, reconciled: false } as SolanaLendingRecord['attempt'] };
    const plain = html(prepared);
    expect(plain).toContain('Supply: prepared'); expect(plain).not.toContain('Observe existing transaction');
    const attempted = html(prepared, 'execute', { submitAttempted: true });
    expect(attempted).toContain('Supply: submission result unknown'); expect(attempted).not.toContain('Supply: prepared');
    expect(attempted).toContain('Observe existing transaction'); expect(attempted).not.toContain('>Execute<');
  });

  it('closed codes after the core fix are shown in protocol-native words; a refused Repay all names the ceiling to authorize', () => {
    expect(html(kaminoSupply, 'execute', { error: 'KAMINO_LEND_RPC_UNAVAILABLE' })).toContain('FloFi could not reach the Solana network right now.');
    expect(html(kaminoSupply, 'execute', { error: 'KAMINO_LEND_ABSENCE_PROOF_UNAVAILABLE' })).toContain('Still confirming');
    const repay = withReview(kaminoSupply, { operation: 'repay', mode: 'FULL' });
    const named = html(repay, 'execute', { error: 'JUPITER_LEND_REPAY_CEILING_INSUFFICIENT',
      requiredCeiling: { code: 'JUPITER_LEND_REPAY_CEILING_INSUFFICIENT', units: '20123457', decimals: 6, symbol: 'USDC' } });
    expect(named).toContain('Raise the maximum to repay to at least 20.1235 USDC, then simulate again.');
    expect(html(repay, 'execute', { error: 'JUPITER_LEND_REPAY_CEILING_INSUFFICIENT' })).toContain('Raise the maximum to repay, then simulate again.');
  });

  // UX-M1 (final review): a semantic edit after Review withdraws only a Review nothing was sent for; a submitted, pending or settled run keeps its
  // Review, observation and outcome (an earlier step of a sequence keeps its own result).
  const attempted = (record: SolanaLendingRecord, state: string): SolanaLendingRecord => ({ ...record, authorization: record.review.commitment,
    attempt: { state, preparedAtBlockHeight: 1, messageHash: record.review.messageHash, signature: state === 'PREPARED' ? null : '5'.repeat(88),
      transaction: state === 'PREPARED' ? null : 'AA==', reconciled: false } as SolanaLendingRecord['attempt'] });
  const ALERT = 'The workflow changed. Prior authorization is invalid. Simulate the current lending step again.';
  it('retired without an attempt (or with a PREPARED one): the Review is withdrawn and the owner is told to simulate again', () => {
    const plain = html(kaminoSupply, 'execute', { retired: true });
    expect(plain).toContain(ALERT); expect(plain).not.toContain('aria-label="Lending review"'); expect(plain).not.toContain('Accept Supply review');
    const prepared = html(attempted(kaminoSupply, 'PREPARED'), 'execute', { retired: true });
    expect(prepared).toContain(ALERT); expect(prepared).toContain('Supply: prepared'); expect(prepared).not.toContain('>Execute<');
  });
  it('retired with a submitted attempt (PENDING, SUBMISSION_RESULT_UNKNOWN) keeps its Review and its observation, never the "simulate again" alert', () => {
    for (const state of ['PENDING', 'SUBMISSION_RESULT_UNKNOWN', 'SUBMITTING']) {
      const shown = html(attempted(kaminoSupply, state), 'execute', { retired: true });
      expect(shown, state).not.toContain(ALERT);
      expect(shown, state).toContain('aria-label="Lending review"'); expect(shown, state).toContain('Spends at most');
      expect(shown, state).toContain('Observe existing transaction'); expect(shown, state).not.toContain('>Execute<');
    }
    expect(html(attempted(kaminoSupply, 'SUBMISSION_RESULT_UNKNOWN'), 'execute', { retired: true })).toContain('Supply: submission result unknown');
  });
  it('retired after it reconciled (step 1 of Supply → Borrow): the Review and the reconciled result stay, no alert; the header names the runtime step', () => {
    const reconciled = settled(kaminoSupply, { assetMoved: '10000000' });
    const borrowStep = workflowOf({ protocol: 'kamino-lend', action: 'borrow', marketId: 'kamino-main-usdc', amount: '4' });
    const shown = html(reconciled, 'execute', { retired: true }, borrowStep);
    expect(shown).not.toContain(ALERT);
    expect(shown).toContain('aria-label="Lending review"'); expect(shown).toContain('Independently reconciled'); expect(shown).toContain('Your wallet spent 10 USDC');
    expect(shown).toContain('<p>Borrow 4 USDC · Kamino Lend · Kamino Main Market · USDC</p>');
  });
  it('the header honours FULL: "Repay all, at most" with the ceiling, "Withdraw all, expected" with the expected amount', () => {
    const repayAll = workflowOf({ protocol: 'kamino-lend', action: 'repay', marketId: 'kamino-main-usdc', amount: '20.02', mode: 'FULL' });
    expect(html(kaminoSupply, 'simulate', {}, repayAll)).toContain('<p>Repay all, at most 20.02 USDC · Kamino Lend · Kamino Main Market · USDC</p>');
    const withdrawAll = workflowOf({ protocol: 'kamino-lend', action: 'withdraw', marketId: 'kamino-main-usdc', amount: '10', mode: 'FULL' });
    expect(html(kaminoSupply, 'simulate', {}, withdrawAll)).toContain('<p>Withdraw all, expected 10 USDC · Kamino Lend · Kamino Main Market · USDC</p>');
  });
  it('a reconciled result whose position effect is not isolated says only the transaction and the balances it moved are proven', () => {
    const note = 'The position changed after the transaction landed (interest or another operation), so only the transaction and the balances it moved are proven.';
    expect(html(settled(kaminoSupply, { assetMoved: '10000000', positionEffect: 'NOT_ISOLATED' }))).toContain(note);
    expect(html(settled(kaminoSupply, { assetMoved: '10000000', positionEffect: 'VERIFIED' }))).not.toContain(note);
  });
  it('every definition list groups each term with its value (one div per pair)', () => {
    const shown = html(settled(kaminoSupply, { assetMoved: '10000000' }));
    for (const list of shown.match(/<dl[^>]*>.*?<\/dl>/g) ?? []) expect(list, list).not.toMatch(/<dl[^>]*><dt>|<\/dd><dt>/);
    expect(html(kaminoSupply, 'simulate')).toMatch(/<div><dt>Review validity<\/dt><dd>Valid for 59s<\/dd><\/div>/);
  });

  it('the evidence text is honest: MOCKED is never a public execution; a borrow names what the wallet received', () => {
    const borrow = withReview(kaminoSupply, { operation: 'borrow' });
    const mocked = html(settled(borrow, { assetMoved: '4000000' }));
    expect(mocked).toContain('MOCKED closed-replay evidence'); expect(mocked).toContain('Your wallet received 4 USDC');
    expect(html(settled({ ...borrow, provenance: 'PUBLIC_MAINNET' }, { assetMoved: '4000000' }, 'PUBLIC_EXECUTED'))).toContain('Owner-signed on Solana mainnet and independently reconciled');
    expect(mocked).not.toMatch(FORBIDDEN);
  });
});
