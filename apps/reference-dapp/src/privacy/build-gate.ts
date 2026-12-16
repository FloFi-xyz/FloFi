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
