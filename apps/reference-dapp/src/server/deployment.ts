// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CLOUD-PARITY-001: what kind of host this server runs on and which deployment scope its durable state belongs to.
 *
 * A hosted deployment (Vercel sets `VERCEL=1`; Railway sets its project/environment ids; any other host can declare
 * `FLOFI_DEPLOYMENT=hosted`) may start a new instance for any request and loses its filesystem and memory at any time. It
 * therefore never keeps product state in a local journal, `/tmp` or process memory, never talks to a loopback MOCKED harness
 * and never invents a per-process session key. Local development and the deterministic test suites are not hosted.
 */
import { cloakWebEnabled, productionCloak } from '../privacy/build-gate.ts';
import { createHash } from 'node:crypto';
import { FLOFI_PRODUCTION_ORIGIN } from '../platform/navigation.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type DeploymentEnvironment = 'production' | 'preview' | 'development' | 'local';

export function isHostedDeployment(env: Env): boolean {
  return env.VERCEL === '1' || Boolean(env.RAILWAY_PROJECT_ID || env.RAILWAY_ENVIRONMENT_ID) || env.FLOFI_DEPLOYMENT === 'hosted';
}
/** A loopback harness is never the mode of a hosted deployment, whatever its variables say: there it is off. */
export const hostedHarnessOff = <M extends string>(mode: M, env: Env): M | 'off' => mode === 'harness' && isHostedDeployment(env) ? 'off' : mode;
/** Vercel's own environment name when present; other hosted deployments are production; everything else is local. */
export function deploymentEnvironment(env: Env): DeploymentEnvironment {
  const vercel = env.VERCEL_ENV;
  if (vercel === 'production' || vercel === 'preview' || vercel === 'development') return vercel;
  return isHostedDeployment(env) ? 'production' : 'local';
}

/**
 * V2-QA-017: a Railway deployment that is not production says so explicitly with `FLOFI_DEPLOYMENT_ENVIRONMENT=staging`. Without the
 * declaration a Railway environment stays production (unchanged). The declaration is honoured only on Railway (`RAILWAY_*` set) and never
 * beside Vercel metadata; any other value, host or combination is `INVALID`, which fails closed: no public origin and no tenant, and the
 * Railway API and worker refuse to start (`backend/main.ts`). It relaxes exactly one rule, the canonical production origin of `publicOrigin`
 * (see there), and nothing else: `deploymentEnvironment` still says `production`, so every other production-only rule (provider environments,
 * Developer live) keeps applying, and the wallet and card origins stay unavailable as before (`wallet-origin.ts`, `card-origin.ts`).
 */
export function declaredStage(env: Env): 'staging' | 'INVALID' | null {
  const raw = env.FLOFI_DEPLOYMENT_ENVIRONMENT;
  if (raw === undefined || raw === '') return null;
  const railway = Boolean(env.RAILWAY_PROJECT_ID || env.RAILWAY_ENVIRONMENT_ID);
  return raw === 'staging' && railway && !env.VERCEL && !env.VERCEL_ENV ? 'staging' : 'INVALID';
}

/**
 * The local rehearsal runtimes (a fork or a MOCKED loopback, with a local journal) and what switches each one on, as its own action checks it. None ever
 * runs on a hosted deployment. MASTER-003 P13: the page is told which ones this server runs, so it asks nothing of the others: a public page load used to
 * queue seven Server Actions that could only answer "off".
 */
const LOCAL_REHEARSALS = { modeA: ['GRYLOO_MODE_A', 'fork'], modeB: ['GRYLOO_MODE_B', 'fork'], composition: ['GRYLOO_COMPOSITION_MODE', 'fork'],
  liquidity: ['GRYLOO_LIQUIDITY', 'fork'], bridge: ['GRYLOO_BRIDGE', 'mocked'], cow: ['GRYLOO_COW', 'loopback'] } as const;
export type LocalRehearsal = keyof typeof LOCAL_REHEARSALS;
export const localRehearsals = (env: Env): readonly LocalRehearsal[] => isHostedDeployment(env) ? []
  : (Object.keys(LOCAL_REHEARSALS) as LocalRehearsal[]).filter(name => env[LOCAL_REHEARSALS[name][0]] === LOCAL_REHEARSALS[name][1]);

const TENANT = /^[a-z0-9][a-z0-9_-]{0,62}$/;
/**
 * The tenant that scopes every durable row this deployment writes. Production and local keep `TENANT_ID` (default `default`).
 * A Vercel Preview always gets its own tenant derived from its Git branch, `pv-<slug>-<sha256(branch)[0..8]>`: redeploys of
 * the same branch share state (restart survival), different branches never see each other's runs, leases or idempotency keys.
 */
export function deploymentTenant(env: Env): string {
  const stage = declaredStage(env);
  if (stage === 'INVALID') throw new Error('DEPLOYMENT_ENVIRONMENT_INVALID');
  if (deploymentEnvironment(env) === 'preview') {
    const branch = env.VERCEL_GIT_COMMIT_REF;
    if (!branch) throw new Error('PREVIEW_BRANCH_UNKNOWN');
    const slug = branch.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'branch';
    return `pv-${slug}-${createHash('sha256').update(branch).digest('hex').slice(0, 8)}`;
  }
  const tenant = env.TENANT_ID || 'default';
  if (!TENANT.test(tenant)) throw new Error('TENANT_ID_INVALID');
  // A declared Staging never shares the production tenant: its own TENANT_ID is required.
  if (stage === 'staging' && tenant === 'default') throw new Error('STAGING_TENANT_REQUIRED');
  return tenant;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
/**
 * The exact origin FloFi is served from (`FLOFI_PUBLIC_ORIGIN`): `https://host[:port]`, or `http://` loopback on a local (non-hosted)
 * server only. Never derived from request headers. (Moved here from the MCP OAuth configuration by BUILD-DEVELOPER-001.)
 */
export function publicOrigin(env: Env): string | null {
  const raw = env.FLOFI_PUBLIC_ORIGIN ?? '';
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.origin !== raw || url.username || url.password) return null;
  // A declared Railway Staging serves its own exact https origin, never the production domain or one of its subdomains, and only with its
  // own tenant (a misdeclared Staging has no origin at all).
  const stage = declaredStage(env);
  if (stage === 'INVALID') return null;
  if (stage === 'staging') {
    try { deploymentTenant(env); } catch { return null; }
    // A trailing-dot host (`flofi.xyz.`) is the same DNS name written differently: refused, so the comparison below cannot be sidestepped.
    const production = new URL(FLOFI_PRODUCTION_ORIGIN).hostname, host = url.hostname.toLowerCase();
    return url.protocol === 'https:' && !host.endsWith('.') && host !== production && !host.endsWith('.' + production) ? url.origin : null;
  }
  // Production has one brand origin. Deliberate previews keep their exact server-configured issuer and OAuth audience.
  if (deploymentEnvironment(env) === 'production' && raw !== FLOFI_PRODUCTION_ORIGIN) return null;
  if (url.protocol === 'https:') return url.origin;
  return url.protocol === 'http:' && LOOPBACK.has(url.hostname) && !isHostedDeployment(env) ? url.origin : null;
}

/**
 * BUILD-PRIVACY-004: the FloFi origin a chat channel or MCP host may link to for a Cloak card, or null where Cloak is not offered.
 * Railway workers use their own deployment metadata and the same opt-in and canonical production origin.
 */
export function cloakHandoffOrigin(env: Env = process.env): string | null {
  const railway = env.RAILWAY_PROJECT_ID && env.RAILWAY_ENVIRONMENT_ID && !env.VERCEL && !env.VERCEL_ENV &&
    env.RAILWAY_ENVIRONMENT_NAME === 'production' && (env.RAILWAY_GIT_BRANCH === undefined || env.RAILWAY_GIT_BRANCH === 'main') && productionCloak(env);
  return cloakWebEnabled(env) || declaredStage(env) === 'staging' || railway ? publicOrigin(env) : null;
}
