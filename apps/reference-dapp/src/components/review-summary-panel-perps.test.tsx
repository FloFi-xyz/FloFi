// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the V2 Review panel states a perps step's terms as rows (not only under Technical details). The Review
 * is built from a PUBLIC_READ_ONLY transcript replayed offline: it proves what the panel says about the protocol's answer, not an executed trade.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { simulateJupiterPerps } from '@defi-workflow-engine/reference-compiler';
import { perpsReplay, perpsScenario, perpsWorkflow } from '../../../../packages/reference-compiler/test/jupiter-perps-replay';
import { cryptoReviewContext } from '../domain/crypto-action-picker';
import type { SimulationSource } from '../domain/simulation-presentation';
import type { ReviewAuthorization, ReviewWallet } from '../domain/review-presentation';
import { ReviewSummaryPanel } from './review-summary-panel';

const context = cryptoReviewContext('Solana');
const panel = async (id: string, stage: 'simulate' | 'execute', view: 'panel' | 'facts' | 'details' = 'panel') => {
  const s = perpsScenario(id), r = perpsReplay(s.simulate);
  const q = await simulateJupiterPerps({ workflow: perpsWorkflow(s.fields), owner: s.owner, rpc: r.rpc, http: r.http, now: s.now });
  vi.useFakeTimers(); vi.setSystemTime(s.now + 1_000);
  const source = { kind: 'solana-perps', state: { busy: false, error: null, retired: false, availabilityKnown: true, available: true,
    record: { provenance: 'PUBLIC_MAINNET', error: null, verdict: 'PENDING', review: q } } } as unknown as SimulationSource;
  const authorization: ReviewAuthorization = { key: 'k', manifest: null, owner: s.owner, chain: q.chain, ready: true, accepted: false, approve: () => undefined, approvals: [], tokens: [], limits: [], technical: null };
  const wallet: ReviewWallet = { account: s.owner, chain: q.chain, environment: 'mainnet', changed: false };
  return renderToStaticMarkup(createElement(ReviewSummaryPanel, { workflow: q.workflow as never, context, source, authorization, wallet, stage, view }));
};
const rows = (html: string) => [...html.matchAll(/data-perps-row="([^"]+)"/g)].map(match => match[1]);

describe('Jupiter Perps in the Review panel', () => {
  afterEach(() => vi.useRealTimers());
  it('an open states market and side, size, leverage, entry and liquidation price, slippage and the protocol fees, in the simulation and in the Review', async () => {
    for (const stage of ['simulate', 'execute'] as const) {
      const html = await panel('open-long-sol', stage);
      expect(rows(html)).toEqual(expect.arrayContaining(['Perp market', 'Position size (estimated)', 'Leverage', 'Entry price (estimated)', 'Liquidation price (estimated)',
        'Max slippage', 'Protocol fees (open · price impact)']));
      expect(html).toContain('SOL-PERP · Long · Solana<');
      expect(html).toContain('if the mark price reaches the liquidation price');
      expect(html).not.toMatch(/FloFi fee|Authorize in wallet/);
      vi.useRealTimers();
    }
  });
  it('a close states the size closed, the PnL after fees and the protocol fees', async () => {
    const html = await panel('close-short-sol', 'execute');
    expect(rows(html)).toEqual(expect.arrayContaining(['Perp market', 'Size closed (full position)', 'PnL after fees (estimated)', 'Protocol fees (close · price impact · borrow)']));
    expect(rows(html)).not.toContain('Leverage');
  });
  it('BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: V2 says beside the amounts only what can cost the collateral; every term is in the details, once', async () => {
    const terms = (html: string) => [...html.matchAll(/data-review-detail="([^"]+)"/g)].map(match => match[1]);
    const facts = await panel('open-long-sol', 'simulate', 'facts'); vi.useRealTimers();
    expect(terms(facts)).toEqual(['Leverage', 'Liquidation price (estimated)']); expect(facts).toContain('if the mark price reaches the liquidation price'); expect(facts).not.toContain('You receive');
    const details = await panel('open-long-sol', 'execute', 'details'); vi.useRealTimers();
    for (const label of ['Perp market', 'Position size (estimated)', 'Leverage', 'Entry price (estimated)', 'Liquidation price (estimated)', 'Max slippage', 'Protocol fees (open · price impact)']) expect(terms(details).filter(shown => shown === label), label).toHaveLength(1);
    const close = await panel('close-short-sol', 'simulate', 'facts');
    expect(close).toContain('You receive'); expect(close).not.toMatch(/Full position|data-simulation-fact="spend"/);
  });
});
