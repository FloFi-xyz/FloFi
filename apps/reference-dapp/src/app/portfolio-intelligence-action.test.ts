// SPDX-License-Identifier: AGPL-3.0-only
// CG-006: the chat's read-only portfolio action validates what the browser sends, shares the Dashboard's admission window and answers the analysis or
// a closed code (never an upstream text).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const analyze = vi.fn(), acquire = vi.fn();
vi.mock('../server/flight-access', () => ({ withFlightAccess: (work: () => unknown) => work() }));
vi.mock('../server/portfolio-intelligence', () => ({ portfolioIntelligence: { analyze } }));
vi.mock('../server/portfolio-admission', () => ({ portfolioLimiter: () => ({ acquire }) }));
const { analyzePortfolioAction } = await import('./portfolio-intelligence-action');

const OWNER = 'CktRuQ2mttgRGkXJtyksdKHjUdc2C4TgDzyB98oEzy8';
beforeEach(() => { vi.clearAllMocks(); acquire.mockReturnValue(() => {}); });

describe('analyzePortfolioAction', () => {
  it('refuses a malformed request before any read', async () => {
    for (const request of [null, OWNER, { owner: OWNER }, { owner: OWNER, days: 0 }, { owner: OWNER, days: 31 }, { owner: OWNER, days: 1.5 }, { owner: 5, days: 1 },
      { owner: OWNER, days: 1, evm: '0x' }])
      expect(await analyzePortfolioAction(request), JSON.stringify(request)).toEqual({ ok: false, code: 'PORTFOLIO_REQUEST_INVALID' });
    expect(analyze).not.toHaveBeenCalled();
  });
  it('answers the analysis, keeps closed codes, and is bounded by the shared admission window', async () => {
    const analysis = { format: 'flofi.portfolio-intelligence.v1', owner: OWNER };
    analyze.mockResolvedValueOnce({ kind: 'PARTIAL', analysis });
    expect(await analyzePortfolioAction({ owner: OWNER, days: 7 })).toEqual({ ok: true, value: { kind: 'PARTIAL', analysis } });
    expect(analyze).toHaveBeenCalledWith({ owner: OWNER, days: 7 });
    analyze.mockResolvedValueOnce({ kind: 'UNAVAILABLE', code: 'PORTFOLIO_NETWORK_NOT_ENABLED' });
    expect(await analyzePortfolioAction({ owner: OWNER, days: 1 })).toEqual({ ok: false, code: 'PORTFOLIO_NETWORK_NOT_ENABLED' });
    analyze.mockRejectedValueOnce(new Error('upstream said: secret text'));
    expect(await analyzePortfolioAction({ owner: OWNER, days: 1 })).toEqual({ ok: false, code: 'PORTFOLIO_UNAVAILABLE' });
    acquire.mockReturnValueOnce(null);
    expect(await analyzePortfolioAction({ owner: OWNER, days: 1 })).toEqual({ ok: false, code: 'PORTFOLIO_BUSY' });
    expect(analyze).toHaveBeenCalledTimes(3);
  });
});

it('validates the chain set and wallet family before admitting a multichain read', async () => {
  const owner = '0x1111111111111111111111111111111111111111', days = 1;
  for (const scope of [null, {}, { chains: [] }, { chains: ['eip155:1', 'eip155:1'] }, { chains: ['eip155:84532'] },
    { chains: ['eip155:1'], solana: OWNER }, { chains: ['eip155:8453'], owner }])
    expect(await analyzePortfolioAction({ owner, days, scope })).toEqual({ ok: false, code: 'PORTFOLIO_REQUEST_INVALID' });
  expect(acquire).not.toHaveBeenCalled();
  const scope = { chains: ['eip155:1', 'eip155:42161'] };
  analyze.mockResolvedValueOnce({ kind: 'UNAVAILABLE', code: 'PORTFOLIO_WALLET_MISMATCH' });
  expect(await analyzePortfolioAction({ owner, days, scope })).toEqual({ ok: false, code: 'PORTFOLIO_WALLET_MISMATCH' });
  // A multichain analysis is metered on the public market budgets (the Solana-only call above is not).
  expect(analyze).toHaveBeenCalledWith({ owner, days, scope }, { admit: expect.any(Function) });
});
