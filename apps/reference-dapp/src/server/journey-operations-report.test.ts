// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';

describe('BUILD-FLOFI-PERFORMANCE-CORE-001 what an operation waited for', () => {
  it('reports API routes, worker items and page reads, with the database, RPC and provider work the lines state', async () => {
    const { summarize } = await import('../../../../scripts/journey-latency-report.mjs' as string) as { summarize: (lines: string[], options: { environment: string }) => { rows: { metric: string; value: string; count: number; p50?: number; p95?: number }[] } };
    const line = (event: string, fields: object) => JSON.stringify({ event, outcome: 'ok', deployment_environment: 'production', ...fields });
    const lines = Array.from({ length: 20 }, (_, i) => [line('http.request', { http_route: 'flow', duration_ms: 100 * (i + 1), db_queries: 4, db_ms: 20, rpc_requests: 3, rpc_wait_ms: 50 * (i + 1) }), line('conversation.read', { duration_ms: 10 }),
      line('work.process', { work_kind: 'automation.evaluate', duration_ms: 5 }), line('http.request', { http_route: 'flow', duration_ms: 1, deployment_environment: 'preview' })]).flat();
    const { rows } = summarize(lines, { environment: 'PRODUCTION' }), of = (metric: string, value: string) => rows.find(row => row.metric === metric && row.value === value);
    expect(of('server_operation_ms', 'http.request flow')).toMatchObject({ count: 20, p50: 1_000, p95: 1_900 }); expect(of('server_operation_rpc_wait_ms', 'http.request flow')).toMatchObject({ p50: 500, p95: 950 });
    expect(of('server_operation_db_queries', 'http.request flow')).toMatchObject({ p50: 4, scope: 'OPERATIONS_THAT_WAITED', operations: 20 }); expect(of('server_operation_ms', 'work.process automation.evaluate')).toMatchObject({ count: 20 });
    expect(of('server_operation_ms', 'conversation.read')).toMatchObject({ count: 20 }); expect(of('server_operation_db_queries', 'conversation.read')).toBeUndefined();
  });
});
