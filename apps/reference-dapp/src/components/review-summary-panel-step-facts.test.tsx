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
import { editorReducer, initialEditor } from '../domain/editor';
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
