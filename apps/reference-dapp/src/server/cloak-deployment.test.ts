// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { cloakHandoffOrigin } from './cloak-deployment';

describe('BUILD-PRIVACY-004 Cloak handoff origin', () => {
  it('exists only on the staging Preview or a declared Railway Staging', () => {
    expect(cloakHandoffOrigin({ VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'staging', FLOFI_PUBLIC_ORIGIN: 'https://staging.example' })).toBe('https://staging.example');
    expect(cloakHandoffOrigin({ FLOFI_DEPLOYMENT_ENVIRONMENT: 'staging', RAILWAY_PROJECT_ID: 'p', TENANT_ID: 'pv-staging-1', FLOFI_PUBLIC_ORIGIN: 'https://api-staging.example' }))
      .toBe('https://api-staging.example');
    for (const env of [{ VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'staging', FLOFI_PUBLIC_ORIGIN: 'https://flofi.xyz' },
      { VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'feature', FLOFI_PUBLIC_ORIGIN: 'https://x.example' }, { RAILWAY_PROJECT_ID: 'p', FLOFI_PUBLIC_ORIGIN: 'https://flofi.xyz' }, {}])
      expect(cloakHandoffOrigin(env)).toBeNull();
  });
});
