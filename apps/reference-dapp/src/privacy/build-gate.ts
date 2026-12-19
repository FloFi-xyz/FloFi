// SPDX-License-Identifier: AGPL-3.0-only
type Env = Readonly<Record<string, string | undefined>>;

/**
 * BUILD-PRIVACY-002: the exact source revision a build may serve with the Cloak panel, or '' to compile it out.
 * next.config.ts evaluates this once from the build environment. Only a Vercel Preview build of the `staging`
 * branch with an exact commit qualifies, so production and every other build ship no Cloak code.
 */
export function cloakBuildRevision(env: Env): string {
  const sha = env.VERCEL_GIT_COMMIT_SHA ?? '';
  return env.VERCEL_ENV === 'preview' && env.VERCEL_GIT_COMMIT_REF === 'staging' && /^[a-f0-9]{40}$/.test(sha) ? sha : '';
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
