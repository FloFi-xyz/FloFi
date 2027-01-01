// SPDX-License-Identifier: AGPL-3.0-only
/**
 * V2 UX cleanup 001 (review: wallet-execution): with no Technical details in the public UI, a step's own material facts are plain rows of the
 * single-card Review whenever the simulation states them: the token's mint in full (with its copy control) and a step already completed, on Simulate
 * and on Execute. A ready Jupiter swap Review (the real projections) whose simulated step also carries those two lines. Rendering only.
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createBaseSepoliaReviewContext } from '@defi-workflow-engine/reference-linter';
import { hashArtifactBytes } from '@defi-workflow-engine/workflow-contracts';
import { editorReducer, initialEditor } from '../domain/editor';
import { LocaleProvider } from '../i18n/locale';
import type { SimulationSource } from '../domain/simulation-presentation';
import type { ReviewAuthorization, ReviewWallet } from '../domain/review-presentation';

const MINT = 'Mint4kU1sTedTokenMint1111111111111111111111';
const shape = { twoSteps: false };
vi.mock('../domain/simulation-presentation', async importOriginal => {
  const original = await importOriginal<typeof import('../domain/simulation-presentation')>();
  return { ...original, projectSimulation: (...args: Parameters<typeof original.projectSimulation>) => {
    const view = original.projectSimulation(...args);
    // Two steps: the first already completed (its fact said on that step), the last carrying the mint.
    if (shape.twoSteps) return { ...view, steps: [{ ...view.steps[0]!, id: 'earlier', number: 1, details: [{ label: 'Step status', value: 'Already completed' }] },
      { ...view.steps[0]!, number: 2, details: [...view.steps[0]!.details, { label: 'Token mint', value: MINT }] }] };
    return { ...view, steps: view.steps.map(step => ({ ...step, details: [...step.details, { label: 'Token mint', value: MINT }, { label: 'Step status', value: 'Already completed' },
      { label: 'Price range', value: '2000–4000 USDC' }] })) };
  } };
});
const { ReviewSummaryPanel } = await import('./review-summary-panel');

const context = createBaseSepoliaReviewContext();
const workflow = editorReducer(initialEditor(), { type: 'ADD_SWAP', direction: 'USDC_TO_WETH', amount: '100', slippage: '50', source: 'CHAT', baseRevision: 0 }, context).workflow;
const authorization: ReviewAuthorization = { key: 'review-key', manifest: null, owner: null, chain: null, ready: true, accepted: false, approve: () => undefined, approvals: [],
  tokens: [], limits: [], technical: null };
const wallet: ReviewWallet = { account: 'Owner11111111111111111111111111111111111111', chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', environment: 'mainnet', changed: false };
const source = { kind: 'solana-swap', state: { busy: false, error: null, retired: false, record: {
  provenance: 'PUBLIC_MAINNET', error: null, verdict: 'PENDING', review: { format: 'gryloo.jupiter-review.v1', workflow, expiresAt: '2999-01-01T00:00:00.000Z', cluster: 'mainnet-beta',
    input: { symbol: 'USDC', decimals: 6 }, output: { symbol: 'SOL', decimals: 9 }, slippageBps: 50,
    quote: { otherAmountThreshold: '95000000', outAmount: '100000000', priceImpactPct: '0', routePlan: [] }, estimatedFeeLamports: '10000',
    simulationResult: { inputSpent: '10000000', outputReceived: '100000000', accountCreationLamports: '0', feeLamports: '10000' } } } } } as unknown as SimulationSource;

describe('the single-card Review states a step\'s own material facts', () => {
  it('the token mint in full and a completed step, as plain rows on Simulate and on Execute (no Technical details)', () => {
    for (const stage of ['simulate', 'execute'] as const) {
      const html = renderToStaticMarkup(createElement(ReviewSummaryPanel, { stage, workflow, context, source, authorization, wallet }));
      expect(html, stage).toContain('<div data-review-detail="Token mint"><dt>Token mint</dt><dd><span class="execution-receipt-copy">');
      expect(html, stage).toContain(`<span title="${MINT}">${MINT}</span>`);
      expect(html, stage).toContain('<div data-review-detail="Step status"><dt>Step status</dt><dd>Already completed</dd></div>');
      // A new position's range as the Review binds it (owner decision); this workflow is no position management, so it is shown.
      expect(html, stage).toContain('<div data-review-detail="Price range"><dt>Price range</dt><dd>2000–4000 USDC</dd></div>');
      expect(html, stage).not.toContain('Technical details');
    }
  });
  it('every step\'s facts, named by step when there are several (an earlier step already completed is said on that step)', () => {
    shape.twoSteps = true;
    try {
      const html = renderToStaticMarkup(createElement(ReviewSummaryPanel, { stage: 'execute', workflow, context, source, authorization, wallet }));
      expect(html).toContain('<div data-review-detail="Step status"><dt>Step 1 · Step status</dt><dd>Already completed</dd></div>');
      expect(html).toContain('<div data-review-detail="Token mint"><dt>Step 2 · Token mint</dt>');
    } finally { shape.twoSteps = false; }
  });
});

// MASTER-003 P05: the network fee of a swap on Base on both stages of the panel (Canvas, Editor and /approve share it), in both languages.
describe('the network fee of a swap on Base in the single-card Review', () => {
  const now = Date.now(), swapSource = (networkFee?: object): SimulationSource => ({ kind: 'public', state: { busy: false, error: null, retired: false, recoveryOnly: false, available: true, run: { workflow, attempts: [], outcome: null, reviewedManifestHash: null,
    quote: { executionId: 'bas-review', revision: workflow.revision, nodeId: workflow.nodes.at(-1)!.nodeId, manifestHash: '0x' + 'a'.repeat(64), workflowHash: hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflow))),
      chainId: 8453, inputSymbol: 'USDC', outputSymbol: 'WETH', amountIn: '100000000', expectedOut: '25000000000000000', minimumOut: '24875000000000000', slippageBps: 50, expiresAt: new Date(now + 120_000).toISOString(),
      ...networkFee ? { networkFee: { estimatedWei: '1780000000000', maximumWei: '5680000000000', ...networkFee } } : {} } } } }) as unknown as SimulationSource;
  const base: ReviewAuthorization = { ...authorization, chain: 'eip155:8453' }, evm: ReviewWallet = { ...wallet, account: '0x' + '1'.repeat(40), chain: 'eip155:8453' };
  const html = (stage: 'simulate' | 'execute', networkFee?: object) => renderToStaticMarkup(createElement(ReviewSummaryPanel, { stage, workflow, context, source: swapSource(networkFee), authorization: base, wallet: evm }))
    .replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
  it('states the estimate and the maximum, named apart', () => {
    for (const stage of ['simulate', 'execute'] as const) {
      const text = html(stage, { requests: [{ step: 'approval' }, { step: 'swap' }] });
      expect(text, stage).toMatch(/Estimated network fee\|0\.00000178\D/); expect(text, stage).toMatch(/Max network fee\|0\.00000568\D/); expect(text, stage).not.toMatch(/pool quote|not yet available|for token approval/);
    }
  });
  it('names a fee that covers the approval alone as such, and says that the swap\'s is not known', () => {
    const text = html('simulate', { requests: [{ step: 'approval' }] });
    expect(text).toMatch(/Estimated network fee for token approval\|0\.00000178\D/); expect(text).toMatch(/Max network fee for token approval\|0\.00000568\D/);
    expect(text).toContain('The network fee shown covers only the token approval.');
  });
  it('MASTER-003 P06: counts the wallet confirmations the Review bound, before the first signature; none when it bound none', () => {
    const confirmations = (text: string) => /Expected wallet confirmations\|(\d+)\|/.exec(text)?.[1] ?? null;
    expect(confirmations(html('execute', { requests: [{ step: 'approval' }, { step: 'swap' }] }))).toBe('2'); expect(confirmations(html('execute', { requests: [{ step: 'swap' }] }))).toBe('1');
    // The swap follows even when its own fee is not known yet.
    expect(confirmations(html('execute', { requests: [{ step: 'approval' }] }))).toBe('2'); expect(confirmations(html('execute'))).toBeNull();
  });
  it('MASTER-003 P06: one Review of an approval and its swap (Arbitrum One, Ethereum) says two confirmations and the most both can cost, in EN and PT', () => {
    const next = { feeBudgetWei: '4000000000000', transaction: { nonce: '0x1' } }, attempts = [{ step: 'approval', state: 'CONFIRMED', nativeAfter: '1', manifestHash: '0x' + 'a'.repeat(64) }];
    const text = (review: object, language: 'EN' | 'PT' = 'EN', landed = false) => { const source = swapSource();
      if (source.kind !== 'public') throw Error('fixture');
      Object.assign(source.state, { run: { ...source.state.run!, attempts: landed ? attempts : [], quote: { ...source.state.run!.quote, chainId: 42161, ownerReview: { account: evm.account, step: 'approval', feeBudgetWei: '3000000000000', ...review } } } });
      return renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: language, children: createElement(ReviewSummaryPanel, { stage: 'execute', workflow, context, source, authorization: { ...base, chain: 'eip155:42161' }, wallet: { ...evm, chain: 'eip155:42161' } }) }))
        .replace(/<[^>]+>/g, '|').replace(/\|+/g, '|'); };
    expect(text({ next })).toMatch(/Expected wallet confirmations\|2\|/); expect(text({ next })).toMatch(/Max network fee\|0\.000007\D/); expect(text({ next })).not.toMatch(/for token approval/);
    expect(text({ next }, 'PT')).toMatch(/Confirmações previstas na carteira\|2\|/);
    // The approval alone was measured: named as such, two confirmations all the same.
    expect(text({})).toMatch(/Expected wallet confirmations\|2\|/); expect(text({})).toMatch(/Max network fee for token approval\|0\.000003\D/);
    // The approval landed under this Review: one confirmation is left, at the swap's own maximum.
    expect(text({ next }, 'EN', true)).toMatch(/Expected wallet confirmations\|1\|/); expect(text({ next }, 'EN', true)).toMatch(/Max network fee\|0\.000004\D/);
  });
  it('BUILD-FLOFI-AVALANCHE-RPC-FEE-ALIGNMENT-001 (P03): a swap that carries the FloFi fee names it with its amount on both stages, in EN and PT; one that does not carry it says nothing of it', () => {
    const source = swapSource(); if (source.kind !== 'public') throw Error('fixture');
    // 100 USDC of budget: 0.8 to the treasury and 99.2 to the pool, in the one transaction reviewed.
    Object.assign(source.state.run!.quote, { amountIn: '99200000', platformFee: { chain: 'eip155:8453', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6, amount: '800000' } });
    for (const stage of ['simulate', 'execute'] as const) for (const [language, row] of [['EN', /FloFi fee \(0\.80%\)\|0\.8 USDC/], ['PT', /Taxa FloFi \(0,80%\)\|0,8 USDC/]] as const) {
      const text = renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: language, children: createElement(ReviewSummaryPanel, { stage, workflow, context, source, authorization: base, wallet: evm }) })).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
      expect(text, `${stage} ${language}`).toMatch(row); expect(text.match(/(?:FloFi fee|Taxa FloFi) \(0[.,]80%\)/g), `${stage} ${language}`).toHaveLength(1);
      expect(html(stage)).not.toContain('FloFi fee');
    }
  });
  it('shows no figure when none was read', () => { const text = html('simulate'); expect(text).not.toMatch(/network fee\|/i); expect(text).toContain('This is a pool quote.'); });
});
