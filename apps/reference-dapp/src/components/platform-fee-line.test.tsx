// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The FloFi fee row of a completed execution (BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001): the fee was collected inside the execution itself, so the
 * row only reports what the verified collection transaction moved, once the ledger is COLLECTED. There is never a Pay action.
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleProvider } from '../i18n/locale';
import { PlatformFeeLine } from './platform-fee-line';

const f = vi.hoisted(() => ({ status: null as unknown, seen: [] as unknown[] }));
vi.mock('../state/platform-fee-settlement', () => ({ usePlatformFeeSettlement: (execution: unknown) => { f.seen.push(execution); return { status: f.status }; } }));

const USDC = { chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6 };
const line = { ...USDC, principal: '100000000', fee: '800000' };
const status = (over: { state?: string | null; attention?: boolean; moved?: string } = {}) => ({ policyId: 'p', rateBps: 80, collection: { active: true, code: null },
  authorized: { status: 'FEEABLE', lines: [line], basisSha256: 'x' },
  ledger: over.state === null ? null : { state: over.state ?? 'COLLECTED', lines: [line], transfers: [], code: null, attention: over.attention ?? false,
    transactions: over.state && over.state !== 'COLLECTED' ? [] : [{ ...USDC, amount: over.moved ?? '800000', hash: 's'.repeat(88), runId: 'run-1' }] } });
const html = (language: 'EN' | 'PT' = 'EN', runKey = 'run-1') => renderToStaticMarkup(<LocaleProvider initialLanguage={language}><PlatformFeeLine runKey={runKey}/></LocaleProvider>);

describe('PlatformFeeLine', () => {
  it('reports the collected fee once the ledger proves it, in English and Portuguese, with no button', () => {
    f.status = status();
    expect(html('EN')).toContain('FloFi fee (0.80%)'); expect(html('EN')).toContain('0.8 USDC · Collected');
    expect(html('PT')).toContain('Taxa FloFi (0,80%)'); expect(html('PT')).toContain('0,8 USDC · Cobrada');
    expect(html()).not.toContain('<button'); expect(html('PT')).not.toContain('Pagar');
  });
  it('the amount is what the collection transaction moved, never the accrued line', () => {
    f.status = status({ moved: '400000' }); expect(html()).toContain('0.4 USDC · Collected');
  });
  it('renders nothing before collection is proven, without a collection, or when it needs attention', () => {
    for (const state of [null, 'DUE', 'COLLECTION_PENDING', 'COLLECTION_FAILED', 'UNSUPPORTED', 'NOT_APPLICABLE', 'WAIVED']) { f.status = status({ state }); expect(html()).toBe(''); }
    f.status = status({ attention: true }); expect(html()).toBe('');
    f.status = null; expect(html()).toBe('');
  });
  it('names the execution by run id or workflow run id, and nothing for an unknown id shape', () => {
    f.seen = []; f.status = status();
    html('EN', 'run-1'); html('EN', 'wfr_' + 'a'.repeat(26)); html('EN', 'bad id');
    expect(f.seen).toEqual([{ runId: 'run-1' }, { workflowRunId: 'wfr_' + 'a'.repeat(26) }, null]);
  });
});
