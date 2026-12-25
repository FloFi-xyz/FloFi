// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Vendor-neutral structured telemetry. One JSON object per line on stdout with OpenTelemetry-compatible
 * correlation fields (`trace_id`, `span_id`, `parent_span_id`) and W3C `traceparent` propagation from the
 * BFF through the API, the durable work item and the worker. Any collector (OTel Collector, Railway, Vector,
 * Datadog agent, …) can ingest it; exporting OTLP directly is a future adapter behind `LogSink`.
 * Values are redacted by key and by shape before they are written: no secret, token, authorization header,
 * signature or credential-bearing URL is logged.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';

export type FieldValue = string | number | boolean | null | undefined;
export type LogFields = Readonly<Record<string, FieldValue>>;
export type LogSink = (line: string) => void;
export interface Logger {
  readonly info: (event: string, fields?: LogFields) => void;
  readonly warn: (event: string, fields?: LogFields) => void;
  readonly error: (event: string, fields?: LogFields) => void;
  readonly child: (fields: LogFields) => Logger;
}
export type TraceContext = { readonly traceId: string; readonly spanId: string; readonly parentSpanId: string | null };

const SENSITIVE_KEY = /secret|token|password|passwd|authorization|cookie|private|seed|mnemonic|signature|api[-_]?key|credential|access[-_]?key/i;
const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;
const trace = new AsyncLocalStorage<TraceContext>();

/** Removes credentials from strings: URL userinfo/query strings, bearer tokens and long hex blobs (signatures). */
export function redactValue(value: FieldValue, limit = 500): FieldValue {
  if (typeof value !== 'string') return value;
  const cleaned = value
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[REDACTED]@')
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s#]*/gi, '$1?[REDACTED]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/0x[0-9a-fA-F]{129,}/g, '0x[REDACTED]');
  return cleaned.length > limit ? cleaned.slice(0, limit) + '…' : cleaned;
}
export function redactFields(fields: LogFields): Record<string, FieldValue> {
  const result: Record<string, FieldValue> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    // A process that starts names every migration of its certificate, and the list grows with the releases: cut short, it would hide the newest ones.
    result[key] = SENSITIVE_KEY.test(key) ? '[REDACTED]' : redactValue(value, key === 'forward_migrations' ? 4000 : undefined);
  }
  return result;
}

/**
 * The environment of the deployment writing a line: the application's own rule (`deploymentEnvironment`, apps/reference-dapp
 * src/server/deployment.ts; a test there keeps the two equal). Vercel's environment name when present; any other hosted deployment
 * (Railway's project/environment ids, `FLOFI_DEPLOYMENT=hosted`) is production; everything else is local.
 */
export function logDeploymentEnvironment(env: Readonly<Record<string, string | undefined>>): 'production' | 'preview' | 'development' | 'local' {
  const vercel = env.VERCEL_ENV;
  if (vercel === 'production' || vercel === 'preview' || vercel === 'development') return vercel;
  return env.VERCEL === '1' || env.RAILWAY_PROJECT_ID || env.RAILWAY_ENVIRONMENT_ID || env.FLOFI_DEPLOYMENT === 'hosted' ? 'production' : 'local';
}

export function createLogger(input: { service: string; sink?: LogSink; fields?: LogFields; now?: () => Date }): Logger {
  const sink = input.sink ?? (line => { process.stdout.write(line + '\n'); });
  const now = input.now ?? (() => new Date());
  // P0 catalog reliability: every line names the deployment that wrote it (the platform's commit, shortened; absent locally) so latency and
  // refusal metrics can be compared across releases.
  const deployment = (process.env.RAILWAY_GIT_COMMIT_SHA || process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 12) || undefined;
  // BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002: and the environment of that deployment, read per line, so a latency report can
  // refuse server-measured lines of another environment exactly as it refuses journey lines (scripts/journey-latency-report.mjs).
  const base = { service: input.service, deployment, ...input.fields };
  const write = (severity: 'INFO' | 'WARN' | 'ERROR', event: string, fields: LogFields = {}) => {
    const context = trace.getStore();
    // Written last: a caller's own fields can never replace the label a latency report filters on.
    const record = redactFields({ ...base, ...fields, deployment_environment: logDeploymentEnvironment(process.env) });
    sink(JSON.stringify({ timestamp: now().toISOString(), severity, event, ...record,
      ...context ? { trace_id: context.traceId, span_id: context.spanId, parent_span_id: context.parentSpanId ?? undefined } : {} }));
  };
  return {
    info: (event, fields) => write('INFO', event, fields),
    warn: (event, fields) => write('WARN', event, fields),
    error: (event, fields) => write('ERROR', event, fields),
    child: fields => createLogger({ ...input, fields: { ...input.fields, ...fields } }),
  };
}

// ── What a span waited for (BUILD-FLOFI-PERFORMANCE-CORE-001) ────────────────────────────────────────────────────────────────────────────────
/**
 * Counts and durations of the slow things a span did: database statements, RPC requests (and how long reads waited for their pacing turn) and provider
 * requests. They are added to the span's own line, so a slow request says in the existing log whether it waited for PostgreSQL, a node, a provider or
 * its own pacing. Numbers only: never a statement, a parameter, an address, a method or an endpoint. `*_ms` adds up operations that may overlap, so it
 * can exceed `duration_ms`. A nested span's operations count in the spans around it too. A read several callers share counts in the span that started it.
 */
export const OPERATION_KINDS = Object.freeze(['db', 'rpc', 'rpc_wait', 'provider'] as const);
export type OperationKind = (typeof OPERATION_KINDS)[number];
type Tally = { count: number; ms: number; slowest: number; failed: number };
type Meter = { readonly around: Meter | null; readonly tallies: Partial<Record<OperationKind, Tally>> };
const meters = new AsyncLocalStorage<Meter>();
export function recordOperation(kind: OperationKind, durationMs: number, failed = false): void {
  if (!OPERATION_KINDS.includes(kind) || !Number.isFinite(durationMs) || durationMs < 0) return;
  for (let meter = meters.getStore() ?? null; meter; meter = meter.around) {
    const tally = meter.tallies[kind] ??= { count: 0, ms: 0, slowest: 0, failed: 0 };
    tally.count++; tally.ms += durationMs; tally.slowest = Math.max(tally.slowest, durationMs);
    if (failed) tally.failed++;
  }
}
/** The application's transports report through this process-wide hook, without importing this package (and its database driver) into their bundles. */
(globalThis as unknown as Record<symbol, typeof recordOperation>)[Symbol.for('flofi.operation-meter')] = recordOperation;
function operationFields({ tallies: { db, rpc, rpc_wait: wait, provider } }: Meter): LogFields {
  const ms = Math.round;
  return { ...db ? { db_queries: db.count, db_ms: ms(db.ms), db_slowest_ms: ms(db.slowest) } : {},
    ...rpc ? { rpc_requests: rpc.count, rpc_ms: ms(rpc.ms), rpc_failed: rpc.failed } : {}, ...wait ? { rpc_wait_ms: ms(wait.ms) } : {},
    ...provider ? { provider_requests: provider.count, provider_ms: ms(provider.ms), provider_failed: provider.failed } : {} };
}

const hex = (bytes: number) => randomBytes(bytes).toString('hex');
export function parseTraceparent(header: string | null | undefined): TraceContext | null {
  const match = typeof header === 'string' ? TRACEPARENT.exec(header.trim()) : null;
  if (!match || /^0+$/.test(match[1]!) || /^0+$/.test(match[2]!)) return null;
  return { traceId: match[1]!, spanId: match[2]!, parentSpanId: null };
}
export function formatTraceparent(context: TraceContext): string { return `00-${context.traceId}-${context.spanId}-01`; }
export function currentTrace(): TraceContext | null { return trace.getStore() ?? null; }
export function currentTraceparent(): string | null { const context = trace.getStore(); return context ? formatTraceparent(context) : null; }

/** The classified code of a `{ ok: false, code }` result (a refusal answered as a value, not thrown); null for anything else. */
function refusalCode(result: unknown): string | null {
  if (!result || typeof result !== 'object') return null;
  const value = result as { ok?: unknown; code?: unknown; body?: unknown };
  if (value.ok === false) return typeof value.code === 'string' && /^[A-Z][A-Z0-9_]{2,80}$/.test(value.code) ? value.code : 'UNCLASSIFIED_REFUSAL';
  // An HTTP handler's `{ status, body }` whose body is a refusal (the API answers refusals with HTTP 200).
  return value.body && typeof value.body === 'object' && (value.body as { ok?: unknown }).ok === false ? refusalCode(value.body) : null;
}
/** Runs `action` in a child span of the current (or given remote) trace and logs its outcome and duration. */
export async function withSpan<T>(logger: Logger, name: string, fields: LogFields, action: () => Promise<T>,
  remoteParent?: TraceContext | null): Promise<T> {
  const parent = remoteParent ?? trace.getStore() ?? null;
  const context: TraceContext = { traceId: parent?.traceId ?? hex(16), spanId: hex(8), parentSpanId: parent?.spanId ?? null };
  const meter: Meter = { around: meters.getStore() ?? null, tallies: {} };
  return trace.run(context, () => meters.run(meter, async () => {
    const started = performance.now();
    try {
      const result = await action();
      // P0 catalog reliability: a classified refusal (`{ ok: false, code }`, an HTTP 200 on the API) is not a success. It is logged as `refused`
      // with its code, so latency and success metrics never count a failed quote, simulation or execution step as an `ok` operation.
      const refused = refusalCode(result);
      logger.info(name, { ...fields, outcome: refused ? 'refused' : 'ok', ...refused ? { result_code: refused } : {},
        duration_ms: Math.round(performance.now() - started), ...operationFields(meter) });
      return result;
    } catch (error) {
      const code = error instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(error.message) ? error.message : 'UNCLASSIFIED_ERROR';
      logger.warn(name, { ...fields, outcome: 'error', error_code: code, duration_ms: Math.round(performance.now() - started), ...operationFields(meter) });
      throw error;
    }
  }));
}
