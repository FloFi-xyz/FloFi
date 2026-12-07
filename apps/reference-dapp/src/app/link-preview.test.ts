// SPDX-License-Identifier: AGPL-3.0-only
// Build 11 — flofi.xyz link previews: the site's own title and description, a large-image X card, and the root segment's 1200 × 630 image.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { metadata } from './layout';

const image = readFileSync(new URL('./opengraph-image.png', import.meta.url));

describe('link previews', () => {
  it('keep the existing title and description, and ask X for the large image card', () => {
    expect(metadata).toMatchObject({ title: 'FloFi · Build, Simulate, Execute',
      description: 'Compose multichain DeFi workflows, simulate and review the Strategy Manifest, then authorize with your own wallet and follow execution, reconciliation and evidence.',
      openGraph: { type: 'website', siteName: 'FloFi' }, twitter: { card: 'summary_large_image', site: '@FloFi_xyz' } });
    // Each page's own title and description fill its preview (Next's inheritance): the layout names none for Open Graph or X.
    expect(metadata.openGraph).not.toHaveProperty('title'); expect(metadata.twitter).not.toHaveProperty('title');
    expect(String(metadata.metadataBase)).toBe('https://flofi.xyz/');
  });
  it('use a 1200 × 630 PNG with its alt text (Next\'s opengraph-image file convention)', () => {
    expect(image.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect([image.readUInt32BE(16), image.readUInt32BE(20)]).toEqual([1200, 630]);
    expect(image.length).toBeLessThan(5 * 1024 * 1024);
    expect(readFileSync(new URL('./opengraph-image.alt.txt', import.meta.url), 'utf8')).toMatch(/^FloFi: DeFi the way you talk\./);
  });
});
