// SPDX-License-Identifier: AGPL-3.0-only
type Env = Readonly<Record<string, string | undefined>>;

import { FLOFI_PRODUCTION_ORIGIN } from '../platform/navigation.ts';

/** Explicit production opt-in. The isolated Railway reader remains a staging-only service. */
export function productionCloak(env: Env): boolean {
  return env.FLOFI_CLOAK_PRODUCTION === 'enabled' && !env.FLOFI_DEPLOYMENT_ENVIRONMENT &&
    !env.FLOFI_CLOAK_READ_ORIGIN && !env.FLOFI_CLOAK_READ_SECRET && (!env.TENANT_ID || env.TENANT_ID === 'default');
}

export function cloakPreview(env: Env): boolean {
  return env.VERCEL_ENV === 'preview' && env.VERCEL_GIT_COMMIT_REF === 'staging';
}

/** The exact deployed source SHA, also used in the public source offer. */
export function cloakBuildRevision(env: Env): string {
  const sha = env.VERCEL_GIT_COMMIT_SHA ?? '';
  const production = env.VERCEL_ENV === 'production' && env.VERCEL_GIT_COMMIT_REF === 'main' && productionCloak(env);
  return (cloakPreview(env) || production) && /^[a-f0-9]{40}$/.test(sha) ? sha : '';
}

export function cloakWebEnabled(env: Env): boolean {
  return cloakPreview(env) || (env.VERCEL_ENV === 'production' && env.FLOFI_PUBLIC_ORIGIN === FLOFI_PRODUCTION_ORIGIN &&
    Boolean(cloakBuildRevision(env)));
}

/** Only a bare HTTPS origin. A provider URL carrying a path, query or credential must never reach the client. */
export function cloakReadOrigin(env: Env): string {
  const value = env.FLOFI_CLOAK_READ_ORIGIN;
  if (!value || !cloakBuildRevision(env)) return '';
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.origin !== value || !url.hostname.includes('.') || url.hostname.includes('*'))
    throw new Error('CLOAK_READ_ORIGIN_INVALID');
  return value;
}
