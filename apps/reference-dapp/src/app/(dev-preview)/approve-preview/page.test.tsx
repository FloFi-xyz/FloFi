// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from 'vitest';

// Only the page's gate is under test: the preview's client part (isolated fixtures) is replaced, and notFound() is observed as it throws.
vi.mock('./preview', () => ({ ApprovalPreview: () => null }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NOT_FOUND'); } }));
const { default: ApprovalPreviewPage, dynamic, generateMetadata } = await import('./page');

// V2-MCP-APPROVAL-UX-003: the local approval card preview exists for `next dev` only. `next build` sets NODE_ENV to production, so every
// build answers 404, for the page and its metadata alike (a production 404 carries no preview title).
describe('local approval card preview (/approve-preview)', () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  it('is not found outside next dev: production, test or any other NODE_ENV, page and metadata alike', () => {
    for (const environment of ['production', 'test', '']) {
      vi.stubEnv('NODE_ENV', environment);
      expect(() => ApprovalPreviewPage(), environment || '(empty)').toThrow('NOT_FOUND');
      expect(() => generateMetadata(), environment || '(empty)').toThrow('NOT_FOUND');
    }
  });
  it('renders under next dev only, per request, and is never indexed', () => {
    vi.stubEnv('NODE_ENV', 'development');
    expect(ApprovalPreviewPage()).toBeTruthy();
    expect(dynamic).toBe('force-dynamic');
    expect(generateMetadata().robots).toEqual({ index: false, follow: false });
  });
});
