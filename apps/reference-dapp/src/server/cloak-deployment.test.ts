// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { cloakBuildRevision } from '../privacy/build-gate';
import { cloakExecutionRefusal, executionRefusal } from './execution-guard';
import { cloakHandoffOrigin } from './deployment';

describe('BUILD-PRIVACY-004 Cloak handoff origin', () => {
  it('defaults to staging on Preview and Railway', () => {
    expect(cloakHandoffOrigin({ VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'staging', FLOFI_PUBLIC_ORIGIN: 'https://staging.example' })).toBe('https://staging.example');
    expect(cloakHandoffOrigin({ FLOFI_DEPLOYMENT_ENVIRONMENT: 'staging', RAILWAY_PROJECT_ID: 'p', TENANT_ID: 'pv-staging-1', FLOFI_PUBLIC_ORIGIN: 'https://api-staging.example' }))
      .toBe('https://api-staging.example');
    for (const env of [{ VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'staging', FLOFI_PUBLIC_ORIGIN: 'https://flofi.xyz' },
      { VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'feature', FLOFI_PUBLIC_ORIGIN: 'https://x.example' }, { RAILWAY_PROJECT_ID: 'p', FLOFI_PUBLIC_ORIGIN: 'https://flofi.xyz' }, {}])
      expect(cloakHandoffOrigin(env)).toBeNull();
  });
});

describe('production Cloak release', () => {
  const origin = 'https://flofi.xyz', sha = '1'.repeat(40);
  const production = { FLOFI_CLOAK_PRODUCTION: 'enabled', FLOFI_PUBLIC_ORIGIN: origin };
  const web = { ...production, VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'main', VERCEL_GIT_COMMIT_SHA: sha };
  it('requires an explicit opt-in and full source revision for the production bundle', () => {
    expect(cloakBuildRevision(web)).toBe(sha);
    expect(cloakHandoffOrigin(web)).toBe(origin);
    for (const patch of [{ FLOFI_CLOAK_PRODUCTION: undefined }, { FLOFI_CLOAK_PRODUCTION: 'true' }, { TENANT_ID: 'pv-staging' },
      { VERCEL_ENV: 'preview' }, { VERCEL_GIT_COMMIT_REF: 'feature' }, { VERCEL_GIT_COMMIT_SHA: 'HEAD' },
      { FLOFI_DEPLOYMENT_ENVIRONMENT: 'staging' }, { FLOFI_CLOAK_READ_ORIGIN: 'https://reader.example' }]) {
      expect(cloakBuildRevision({ ...web, ...patch })).toBe('');
      expect(cloakHandoffOrigin({ ...web, ...patch })).toBeNull();
    }
    expect(cloakHandoffOrigin({ ...web, FLOFI_PUBLIC_ORIGIN: 'https://alias.example' })).toBeNull();
  });
  it('permits canonical Railway production handoffs without Vercel metadata', () => {
    const railway = { ...production, RAILWAY_PROJECT_ID: 'p', RAILWAY_ENVIRONMENT_ID: 'e', RAILWAY_ENVIRONMENT_NAME: 'production', RAILWAY_GIT_BRANCH: 'main' };
    expect(cloakHandoffOrigin(railway)).toBe(origin);
    expect(cloakHandoffOrigin({ ...railway, RAILWAY_GIT_BRANCH: undefined })).toBe(origin);
    for (const patch of [{ RAILWAY_GIT_BRANCH: 'staging' }, { TENANT_ID: 'other' }, { RAILWAY_ENVIRONMENT_NAME: 'preview' },
      { FLOFI_CLOAK_PRODUCTION: undefined }, { FLOFI_PUBLIC_ORIGIN: 'https://alias.example' }])
      expect(cloakHandoffOrigin({ ...railway, ...patch })).toBeNull();
  });
  it('pauses private execution independently and respects the global stop', () => {
    for (const value of ['true', 'invalid', '']) {
      const env = { FLOFI_CLOAK_PAUSED: value };
      expect(cloakExecutionRefusal(env)).toBeTruthy();
      expect(executionRefusal(env)).toBeNull();
    }
    expect(cloakExecutionRefusal({ FLOFI_CLOAK_PAUSED: 'false', FLOFI_EXECUTION_PAUSED: 'true' })).toBe('EXECUTION_PAUSED');
  });
});
