// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { speedInsightsUrl } from './speed-insights';

describe('P11: Speed Insights reports carry no query or fragment', () => {
  it('keeps origin and path only, so one-time secrets in a fragment or query never leave', () => {
    expect(speedInsightsUrl('https://flofi.xyz/approve#s3cr3t-handoff')).toBe('https://flofi.xyz/approve');
    expect(speedInsightsUrl('https://flofi.xyz/app/automations?pending=signatures&run=abc#t=xyz')).toBe('https://flofi.xyz/app/automations');
    expect(speedInsightsUrl('https://flofi.xyz/')).toBe('https://flofi.xyz/');
    expect(speedInsightsUrl('not a url')).toBeNull();
  });
});
