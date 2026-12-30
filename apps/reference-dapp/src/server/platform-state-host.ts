// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Server-only durable platform state, independent of where financial flows execute. DATABASE_URL supplies PostgreSQL for
 * Developer projects/keys/approvals/webhooks and MCP OAuth/accounts/handoffs. API_BASE_URL still selects the remote flow runtime.
 * Only the pool/startup promise is cached; every durable fact lives in PostgreSQL. No filesystem or in-memory state fallback.
 */
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import { pgQuotaStore, useCoinGeckoQuotaStore } from './coingecko-quota.ts';
import { embeddedRuntime, flowRuntimeKind } from './flow-runtime.ts';
import { serverlessPostgresConfig } from './postgres-config.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type PlatformStateHost = { readonly db: Database; readonly tenantId: string };

async function openHost(config: ReturnType<typeof serverlessPostgresConfig>, applicationName: string): Promise<PlatformStateHost> {
  const started = performance.now();
  const runtime = await import('@defi-workflow-engine/cloud-runtime');
  const imported = performance.now();
  // BUILD-FLOFI-PERFORMANCE-001: one line per pool open attempt (not per request; a failed open is evicted and retried by a later request): how
  // long each startup stage took, so a cold start's database share is measurable in the deployment's own logs. Durations and the pool's purpose
  // only: never the URL, tenant or request content (the shared logger may add the opening request's trace id). Diagnostics only: a line that
  // cannot be written never fails, closes or delays the pool.
  const logger = runtime.createLogger({ service: 'flofi-web' }), ms = (from: number, to = performance.now()) => Math.round(to - from);
  const record = (write: () => void) => { try { write(); } catch { /* diagnostics never decide the outcome */ } };
  // `pool`: the connection string itself was refused (`DATABASE_TLS_REQUIRED`, `DATABASE_URL_INVALID`), so nothing was contacted.
  let db: Database | null = null, stage: 'pool' | 'schema' | 'tenant' = 'pool';
  try {
    db = runtime.createDatabase({ connectionString: config.databaseUrl, maxConnections: config.maxConnections, applicationName });
    stage = 'schema';
    // Bundled functions check shipped identities without reading migration files or applying migrations; a newer schema is served
    // only under this build's forward-compatibility certificate (BUILD-DB-COMPAT-001). Its first query also opens the first connection.
    await runtime.assertSchemaCompatible(db, runtime.SHIPPED_MIGRATIONS);
    const checked = performance.now();
    stage = 'tenant';
    await runtime.ensureTenant(db, config.tenantId);
    const ready = performance.now();
    record(() => logger.info('platform_state.ready', { pool: applicationName, import_ms: ms(started, imported),
      connect_and_schema_ms: ms(imported, checked), tenant_ms: ms(checked, ready), total_ms: ms(started, ready) }));
    return { db, tenantId: config.tenantId };
  } catch (error) {
    record(() => logger.warn('platform_state.failed', { pool: applicationName, stage, total_ms: ms(started) }));
    await db?.close().catch(() => undefined); throw error;
  }
}

const HOSTS = Symbol.for('flofi.platform-state');
/** One pool per process/configuration. Failed initialization is closed and evicted so a later request can recover. */
export async function platformStateHost(env: Env = process.env): Promise<PlatformStateHost> {
  // The CoinGecko month is counted in this database with the API and the worker.
  if (env.VERCEL === '1' && env.DATABASE_URL) useCoinGeckoQuotaStore(pgQuotaStore(() => platformStateHost(env)));
  if (flowRuntimeKind(env) === 'embedded') {
    const runtime = await embeddedRuntime(env);
    return { db: runtime.db, tenantId: runtime.tenantId };
  }
  return postgresPlatformStateHost(env, 'flofi-platform-state');
}

/** Dedicated server pools can use the same schema and tenant checks without sharing the embedded runtime's credentials. */
export async function postgresPlatformStateHost(env: Env, applicationName: string): Promise<PlatformStateHost> {
  const config = serverlessPostgresConfig(env);
  const holder = globalThis as unknown as Record<symbol, Map<string, Promise<PlatformStateHost>> | undefined>;
  const hosts = holder[HOSTS] ??= new Map(), key = JSON.stringify([applicationName, config.databaseUrl, config.tenantId, config.maxConnections]);
  let host = hosts.get(key);
  if (!host) {
    host = openHost(config, applicationName).catch(error => { hosts.delete(key); throw error; });
    hosts.set(key, host);
  }
  return host;
}
