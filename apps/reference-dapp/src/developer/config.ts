// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-DEVELOPER-001: configuration of the FloFi Developer API (`/api/developer/v1`). Every error disables it (fail closed).
 *
 *   FLOFI_DEVELOPER=enabled                       explicit opt-in; otherwise 404 DEVELOPER_API_NOT_ENABLED
 *   FLOFI_PUBLIC_ORIGIN=https://host               the origin approval links point to (shared with MCP; never request headers)
 *   FLOFI_DEVELOPER_SECRET=<32–512 chars>          dedicated key material: API-key digests, the `flofi_dhs_` approval-link key and the
 *                                                  webhook signing secrets are HKDF-derived from it, one label each. Refused if it
 *                                                  equals any other deployment secret.
 *   FLOFI_DEVELOPER_DISPATCH_TOKEN_SHA256=<hex>    optional: SHA-256 of the scheduler bearer for the internal dispatch endpoint
 *   FLOFI_DEVELOPER_WEBHOOK_LOOPBACK=ALLOW_LOCAL_ONLY  tests only: `http://127.0.0.1` webhook endpoints on a non-hosted server
 *
 * Production access is an explicit release. The production deployment, the account console, durable workflow runs and
 * authenticated scheduled dispatch must all be configured (BUILD-POST-LAUNCH-CLEANUP-001: the retired closed-beta flag no longer takes part). The end user's wallet retains financial authority.
 */
import { createHash, hkdfSync, timingSafeEqual } from 'node:crypto';
import { DESTINATION_ONLY_NETWORK_IDS, PUBLIC_NETWORK_IDS } from '../engine/strategy-spec.ts';
import { deploymentEnvironment, deploymentTenant, isHostedDeployment, publicOrigin } from '../server/deployment.ts';
import type { HandoffPolicy } from '../platform/index.ts';

type Env = Readonly<Record<string, string | undefined>>;
export const DEVELOPER_ENVIRONMENTS = Object.freeze(['sandbox', 'production'] as const);
export type DeveloperEnvironment = (typeof DEVELOPER_ENVIRONMENTS)[number];
export const DEVELOPER_SCOPES = Object.freeze(['strategies', 'approvals', 'executions', 'webhooks'] as const);
export type DeveloperScope = (typeof DEVELOPER_SCOPES)[number];
export type DeveloperKeys = { readonly apiKey: Buffer; readonly handoff: Buffer; readonly webhook: Buffer };
export type DeveloperConfig = {
  readonly enabled: true; readonly tenantId: string; readonly origin: string; readonly keys: DeveloperKeys;
  readonly dispatchTokenDigest: Buffer | null; readonly webhookLoopback: boolean; readonly live: boolean;
};
export type DeveloperConfigResult = DeveloperConfig | { readonly enabled: false; readonly code: 'DEVELOPER_API_NOT_ENABLED' | 'DEVELOPER_CONFIGURATION_INVALID'; readonly reason?: string };
/** The handoff policy of sandbox credentials: test funds only; no mainnet network, whatever else the deployment allows. */
export const SANDBOX_POLICY: HandoffPolicy = Object.freeze({ ok: true, testFunds: true, mainnetNetworks: Object.freeze([]) });

// BTC-NATIVE-001: the public Developer API may also hand off a Buy Bitcoin strategy (native BTC to the explicit Bitcoin address it carries).
export const MAINNET_POLICY: HandoffPolicy = Object.freeze({ ok: true, testFunds: false, mainnetNetworks: PUBLIC_NETWORK_IDS, destinationOnly: DESTINATION_ONLY_NETWORK_IDS });

const invalid = (reason: string) => ({ enabled: false, code: 'DEVELOPER_CONFIGURATION_INVALID', reason } as const);
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest();
const sameSecret = (a: string, b: string | undefined) => b !== undefined && b !== '' && timingSafeEqual(sha256(a), sha256(b));
/** One HKDF key per purpose: a digest or signature made for one purpose can never be replayed as another. */
export const developerKey = (secret: string, label: 'api-key' | 'handoff' | 'webhook') =>
  Buffer.from(hkdfSync('sha256', secret, 'flofi', `flofi/developer/${label}/v1`, 32));

export function readDeveloperConfig(env: Env): DeveloperConfigResult {
  if (env.FLOFI_DEVELOPER !== 'enabled') return { enabled: false, code: 'DEVELOPER_API_NOT_ENABLED' };
  let tenantId: string;
  try { tenantId = deploymentTenant(env); } catch { return invalid('TENANT'); }
  const origin = publicOrigin(env);
  if (!origin) return invalid('FLOFI_PUBLIC_ORIGIN');
  const secret = env.FLOFI_DEVELOPER_SECRET ?? '';
  if (secret.length < 32 || secret.length > 512) return invalid('FLOFI_DEVELOPER_SECRET');
  // Dedicated key material: never the internal API bearer, the wallet-session key, MCP's OAuth secret or a channel secret.
  for (const other of [env.API_AUTH_TOKEN, env.FLOFI_SESSION_SECRET, env.FLOFI_MCP_OAUTH_SECRET, env.FLOFI_CHANNEL_SECRET])
    if (sameSecret(secret, other)) return invalid('FLOFI_DEVELOPER_SECRET_REUSED');
  const dispatch = env.FLOFI_DEVELOPER_DISPATCH_TOKEN_SHA256 ?? '';
  if (dispatch !== '' && !/^[0-9a-f]{64}$/.test(dispatch)) return invalid('FLOFI_DEVELOPER_DISPATCH_TOKEN_SHA256');
  const loopback = env.FLOFI_DEVELOPER_WEBHOOK_LOOPBACK ?? '';
  if (loopback !== '' && loopback !== 'ALLOW_LOCAL_ONLY') return invalid('FLOFI_DEVELOPER_WEBHOOK_LOOPBACK');
  // Loopback webhook endpoints are a local test seam only; a hosted deployment with it set is misconfigured.
  if (loopback === 'ALLOW_LOCAL_ONLY' && isHostedDeployment(env)) return invalid('FLOFI_DEVELOPER_WEBHOOK_LOOPBACK_HOSTED');
  const live = env.FLOFI_DEVELOPER_LIVE === 'enabled' && deploymentEnvironment(env) === 'production'
    && env.FLOFI_WORKFLOW_RUNS === 'enabled'
    && env.FLOFI_DEVELOPER_CONSOLE === 'enabled' && dispatch !== '';
  return Object.freeze({ enabled: true, tenantId, origin, live,
    keys: Object.freeze({ apiKey: developerKey(secret, 'api-key'), handoff: developerKey(secret, 'handoff'), webhook: developerKey(secret, 'webhook') }),
    dispatchTokenDigest: dispatch === '' ? null : Buffer.from(dispatch, 'hex'), webhookLoopback: loopback === 'ALLOW_LOCAL_ONLY' });
}
