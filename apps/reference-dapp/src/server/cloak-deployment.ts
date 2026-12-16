// SPDX-License-Identifier: AGPL-3.0-only
import { declaredStage, publicOrigin } from './deployment.ts';

type Env = Readonly<Record<string, string | undefined>>;
/**
 * BUILD-PRIVACY-004: the FloFi origin a chat channel or MCP host may link to for a Cloak card, or null where Cloak is not offered.
 * Only the staging Vercel Preview or a declared Railway Staging qualifies, with the same exact public origin approval links use.
 */
export function cloakHandoffOrigin(env: Env = process.env): string | null {
  const staging = env.VERCEL_ENV === 'preview' && env.VERCEL_GIT_COMMIT_REF === 'staging' || declaredStage(env) === 'staging';
  return staging ? publicOrigin(env) : null;
}
