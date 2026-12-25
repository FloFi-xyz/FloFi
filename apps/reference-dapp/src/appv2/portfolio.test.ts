// SPDX-License-Identifier: AGPL-3.0-only
// APPV2: the Portfolio draws only positions the wallet holds. What could not be read is one line, never a card per protocol or network,
// and never a confirmed "nothing held".
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { cloakSourceRevision, positionScanState, unreadScans, withScanGaps } from './portfolio';
import { translate } from '../i18n/locale';
import { cloakReadsAllowed, PrivateHoldings, privatePricedSubtotal, privateTotalUsd, privateValueUsd } from './private-balance';
import { cloakBuildRevision } from '../privacy/build-gate';

vi.mock('../state/jupiter-store', () => ({ useJupiter: vi.fn() }));
vi.mock('../app/portfolio-action', () => ({ walletPortfolio: vi.fn() }));

const scans = (...status: Parameters<typeof positionScanState>[0][number]['status'][]) => status.map(value => ({ status: value }));
describe('APPV2 portfolio position scans', () => {
  it('is complete when every scanned protocol was read, whatever is not scanned for this wallet', () => {
    expect(positionScanState(scans('COMPLETE', 'COMPLETE'))).toBe('complete');
    expect(positionScanState(scans('COMPLETE', 'UNSUPPORTED'))).toBe('complete');
    expect(positionScanState([])).toBe('complete');
  });
  it('is incomplete when a part could not be read: nothing found is then not nothing held', () => {
    for (const gap of ['PARTIAL', 'UNAVAILABLE', 'NETWORK_UNAVAILABLE'] as const) expect(positionScanState(scans('COMPLETE', gap))).toBe('incomplete');
    expect(positionScanState(scans('PARTIAL'))).toBe('incomplete');
  });
  it('is unread when no protocol could be read at all', () => {
    expect(positionScanState(scans('UNAVAILABLE', 'NETWORK_UNAVAILABLE', 'UNSUPPORTED'))).toBe('unread');
  });
});

describe('BUILD-FLOFI-PRODUCT-FIX-010 (P05): one page, one answer to whether everything was read', () => {
  const scan = (protocol: string, chain: string, status: 'COMPLETE' | 'PARTIAL' | 'UNAVAILABLE' | 'UNSUPPORTED') => ({ protocol, chain, network: 'x', status }) as never;
  const tr = (text: string, ...values: (string | number)[]) => translate('PT', text, ...values), whole = { label: 'Net worth', usd: '10.00', state: 'complete' as const, notes: [] };
  const failed = unreadScans([scan('Aave V3', 'eip155:8453', 'UNAVAILABLE'), scan('Uniswap v3', 'eip155:8453', 'PARTIAL'), scan('Aave V3', 'eip155:42161', 'COMPLETE'), scan('Orca', 'eip155:1', 'UNSUPPORTED')]);
  it('names what the scan under the total could not read, and nothing else', () => { expect(failed).toEqual(['Aave V3 · Base', 'Uniswap v3 · Base']); expect(unreadScans(null)).toEqual([]); });
  it('a total is not called complete beside a scan that is not: it is partial, with the reason', () => {
    expect(withScanGaps(whole, failed, tr as never)).toEqual({ ...whole, state: 'partial', notes: ['Não foi possível ler agora: Aave V3 · Base, Uniswap v3 · Base.'] });
    expect(withScanGaps(whole, [], tr as never)).toBe(whole);
    // One that already says what is missing, or shows no figure yet, keeps its own words.
    for (const state of ['partial', 'waiting', 'reading', 'unavailable'] as const) { const leading = { ...whole, state, notes: ['why'] }; expect(withScanGaps(leading, failed, tr as never)).toBe(leading); }
  });
});

describe('Cloak portfolio disclosure', () => {
  it('defaults to the staging preview build with a pinned source revision', () => {
    const sha = 'a'.repeat(40);
    const staging = { VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'staging', VERCEL_GIT_COMMIT_SHA: sha };
    expect(cloakBuildRevision(staging)).toBe(sha);
    for (const env of [{ ...staging, VERCEL_ENV: 'production' }, { ...staging, VERCEL_GIT_COMMIT_REF: 'main' },
      { ...staging, VERCEL_GIT_COMMIT_SHA: 'HEAD' }, { ...staging, VERCEL_ENV: undefined }, {}]) expect(cloakBuildRevision(env)).toBe('');
    try {
      vi.stubEnv('FLOFI_CLOAK_REVISION', sha);
      expect(cloakSourceRevision()).toBe(sha);
      vi.stubEnv('FLOFI_CLOAK_REVISION', '');
      expect(cloakSourceRevision()).toBeNull();
    } finally { vi.unstubAllEnvs(); }
  });

  it('offers the read only in documents loaded with the widened connect-src', () => {
    for (const path of ['/app', '/app/dashboard']) expect(cloakReadsAllowed('https://staging.example' + path + '?x=1')).toBe(true);
    for (const url of ['https://staging.example/app/workflows', 'https://staging.example/app/credentials', 'not a url', undefined])
      expect(cloakReadsAllowed(url)).toBe(false);
  });

  it('separates unreserved, reserved and pending and preserves atomic precision in both languages', () => {
    const balance = { amounts: { SOL: 1n, USDC: 1_234_567n, USDT: 0n, BRS: 0n }, reserved: { SOL: 0n, USDC: 123_456n, USDT: 0n, BRS: 0n }, pendingCount: 2 };
    const en = renderToStaticMarkup(createElement(PrivateHoldings, { language: 'EN', balance }));
    expect(en).toContain('Available');
    expect(en).toContain('In progress');
    expect(en).toContain('0.000000001');
    expect(en).toContain('1.234567');
    expect(en).toContain('0.123456');
    // BUILD-PRIVACY-009: the count is the SDK's unverified incoming notes (excluded from the balance), not journal records.
    expect(en).toContain('Incoming payments awaiting confirmation (not included yet) · 2');
    const pt = renderToStaticMarkup(createElement(PrivateHoldings, { language: 'PT', balance }));
    expect(pt).toContain('Disponível');
    expect(pt).toContain('Em andamento');
    expect(pt).toContain('0,000000001');
    expect(pt).toContain('1,234567');
    expect(pt).toContain('Pagamentos recebidos aguardando confirmação (ainda não incluídos) · 2');
  });

  it('values private holdings with verified prices only and never shows an unknown value as zero', () => {
    const balance = { amounts: { SOL: 1_500_000_000n, USDC: 2_000_000n, USDT: 0n, BRS: 0n }, reserved: { SOL: 0n, USDC: 500_000n, USDT: 0n, BRS: 0n }, pendingCount: 0 };
    const prices = { SOL: { usd: '150.25', observedAt: 'now' }, USDC: { usd: '1', observedAt: 'now' } };
    expect(privateValueUsd(1_500_000_000n, 'SOL', prices)).toBe(22537n);
    expect(privateTotalUsd(balance, prices)).toBe(22537n + 250n);
    expect(privateTotalUsd(balance, { SOL: prices.SOL })).toBeNull();
    const en = renderToStaticMarkup(createElement(PrivateHoldings, { language: 'EN', balance, prices: { SOL: prices.SOL } }));
    expect(en).toContain('Valuation unavailable');
    expect(en).not.toContain('Private total');
  });

  it('P09: shows BRS without a verified price by its balance, keeps the priced subtotal and never a complete total', () => {
    const balance = { amounts: { SOL: 1_500_000_000n, USDC: 2_000_000n, USDT: 0n, BRS: 123_456_789n }, reserved: { SOL: 0n, USDC: 0n, USDT: 0n, BRS: 0n }, pendingCount: 0 };
    const prices = { SOL: { usd: '150.25', observedAt: 'now' }, USDC: { usd: '1', observedAt: 'now' }, USDT: { usd: '1', observedAt: 'now' } };
    expect(privateTotalUsd(balance, prices)).toBeNull();
    expect(privatePricedSubtotal(balance, prices)).toEqual({ subtotal: 22537n + 200n, unpriced: ['BRS'] });
    const en = renderToStaticMarkup(createElement(PrivateHoldings, { language: 'EN', balance, prices }));
    expect(en).toContain('Subtotal of priced assets · $227.37');
    expect(en).toContain('No verified price: BRS');
    expect(en).not.toContain('Private total');
    expect(en).toMatch(/BRS<\/span><\/th><td[^>]*>[^<]*0\.123456789|BRS/);
    expect(en).toContain('data-valuation="unavailable"');
    const pt = renderToStaticMarkup(createElement(PrivateHoldings, { language: 'PT', balance, prices }));
    expect(pt).toContain('Subtotal com preço verificado · $227.37');
    expect(pt).toContain('Valor indisponível');
    // Every held asset priced: the complete total, and no subtotal line.
    const priced = renderToStaticMarkup(createElement(PrivateHoldings, { language: 'EN', balance: { ...balance, amounts: { ...balance.amounts, BRS: 0n } }, prices }));
    expect(priced).toContain('Private total · $227.37');
    expect(priced).not.toContain('Subtotal of priced assets');
    // The private Chat passes no prices: no subtotal and no note about one (frontend-ux review).
    const chat = renderToStaticMarkup(createElement(PrivateHoldings, { language: 'EN', balance }));
    expect(chat).not.toContain('No verified price');
    expect(chat).not.toContain('Subtotal');
    const several = renderToStaticMarkup(createElement(PrivateHoldings, { language: 'EN', balance: { ...balance, amounts: { ...balance.amounts, USDT: 5n } }, prices: { SOL: prices.SOL } }));
    expect(several).toContain('No verified price: USDC, USDT, BRS. Their balances are shown but not included in the subtotal.');
  });
});

it('cancelling unlock aborts the pending attempt and ignores a late result without affecting the next attempt', async () => {
  vi.stubGlobal('window', new EventTarget());
  const attempts: AbortSignal[] = [], releases: (() => void)[] = [];
  const lock = vi.fn();
  vi.doMock('../privacy/account', () => ({ unlockCloakAccount: async (_session: unknown, _scope: string, signal: AbortSignal) => {
    attempts.push(signal);
    await new Promise<void>(resolve => releases.push(resolve));
    return { lock };
  } }));
  const { unlockCloak, lockCloak } = await import('../privacy/holder');
  const start = () => unlockCloak({} as Parameters<typeof unlockCloak>[0], 'fixture', new AbortController().signal);
  try {
    const first = start();
    await vi.waitFor(() => expect(attempts).toHaveLength(1));
    lockCloak();
    expect(attempts[0]!.aborted).toBe(true);
    const second = start();
    await vi.waitFor(() => expect(attempts).toHaveLength(2));
    releases[0]!();
    await first;
    expect(lock).toHaveBeenCalledTimes(1);
    expect(attempts[1]!.aborted).toBe(false);
    lockCloak();
    expect(attempts[1]!.aborted).toBe(true);
    releases[1]!();
    await second;
    expect(lock).toHaveBeenCalledTimes(2);
  } finally {
    lockCloak();
    vi.doUnmock('../privacy/account');
    vi.unstubAllGlobals();
  }
});
