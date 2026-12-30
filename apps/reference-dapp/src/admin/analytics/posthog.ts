// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { ACQUISITION_SOURCES } from '../../domain/cookie-choice';
import { ingestion, personOf, tenantTag } from '../../server/product-analytics';
import type { AnalyticsRange } from './workflows';

const stages = ['site_visited','account_connected','workflow_simulated','workflow_authorized','workflow_submitted','workflow_completed'];
const sources: readonly string[] = ACQUISITION_SOURCES;
type Row = { source: string; counts: number[] };
type Summary = { rows: Row[]; refreshed: number; link: string };
type Result = Summary & { stale: boolean };
const minute = 60_000;
const cache = new Map<string, Summary>();
const pending = new Map<string, Promise<Result|null>>();
const cooldown = new Map<string, number>();

// The selected interval is the entire conversion window. Find the earliest eligible
// occurrence after each preceding stage, even when a person has multiple journeys.
// KAN-155: `team` holds the team's people: they, and the anonymous visits a sign-in proved to be theirs, are left out of every period. Their events stay.
export function funnelQuery({ from, to }: AnalyticsRange, tag: string, team: readonly string[] = []) {
  if (![tag, ...team].every(value => /^[a-f0-9]{64}$/.test(value))) throw Error();
  const outside = team.length ? `AND person_id NOT IN (SELECT person_id FROM events WHERE distinct_id IN ('${team.join("','")}') AND properties.flofi_tenant = '${tag}')` : '';
  const arrays = stages.map((name,i) => "groupArrayIf(timestamp, event = '" + name + "') AS times" + i);
  let sql = `SELECT person_id, argMinIf(coalesce(person.properties.flofi_source, properties.source, 'Unknown'), timestamp, event = 'site_visited') AS origin,
    ${arrays.join(', ')}
    FROM events WHERE properties.flofi_tenant = '${tag}' AND timestamp >= parseDateTimeBestEffort('${from.toISOString()}')
    AND timestamp < parseDateTimeBestEffort('${to.toISOString()}')
    AND event IN ('${stages.join("','")}') ${outside} GROUP BY person_id HAVING countIf(event = 'site_visited') > 0`;
  sql = `SELECT *, arrayMin(times0) AS t0 FROM (${sql})`;
  for (let i=1; i<stages.length; i++) {
    sql = `SELECT *, arrayFirst(x -> t${i-1} > toDateTime(0) AND x >= t${i-1}, arraySort(times${i})) AS t${i} FROM (${sql})`;
  }
  return `SELECT if(origin IN ('${sources.join("','")}'), origin, 'Unknown') AS source,
    count(), ${stages.slice(1).map((_,i) => 'countIf(t'+(i+1)+' > toDateTime(0))').join(', ')}
    FROM (${sql}) GROUP BY source ORDER BY count() DESC LIMIT ${sources.length}`;
}

function rowsOf(data: unknown): Row[] {
  if (!Array.isArray(data) || data.length > sources.length) throw Error();
  const seen = new Set<string>();
  return data.map(row => {
    if (!Array.isArray(row) || !sources.includes(row[0]) || seen.has(row[0]) || row.length !== stages.length + 1) throw Error();
    seen.add(row[0]);
    const counts = row.slice(1);
    if (counts.some((n,i) => !Number.isSafeInteger(n) || n < 0 || (i && n > counts[i-1]))) throw Error();
    return { source: row[0], counts };
  });
}

// One aggregate request serves both views. Never cache individual histories or upstream errors.
export async function acquisitionReport(tenant: string, range: AnalyticsRange, accounts: readonly string[], env: Readonly<Record<string,string|undefined>> = process.env,
  send = fetch, now = Date.now()): Promise<Result|null> {
  const config = ingestion(env), project = env.FLOFI_POSTHOG_PROJECT_ID;
  if (!config || !project || !/^\d+$/.test(project) || range.to <= range.from || +range.to - +range.from > 366*86400000) return null;
  const host = config.host.replace('.i.', '.');
  const tag = tenantTag(config.secret,tenant);
  const scope = [host,project,tag].join('/');
  const team = [...new Set(accounts)].sort().map(account => personOf(config.secret,tenant,account));
  // Custom ranges ending now (legacy deep links) share a key per minute instead of missing the cache on every load.
  const key = [scope,'funnel',createHash('sha256').update(team.join()).digest('hex'),range.preset,...range.preset === 'custom' ? [Math.floor(+range.from/minute),Math.floor(+range.to/minute)] : []].join('/');
  const last = cache.get(key);
  if (last && now-last.refreshed < 5*minute) return { ...last, stale:false };
  const stale = last && now-last.refreshed < 60*minute ? { ...last, stale:true } : null;
  if ((cooldown.get(scope) ?? 0) > now) return stale;
  const inflight = pending.get(key);
  if (inflight) return inflight;
  if (pending.size >= 4) return stale;
  const request = async () => {
    try {
      const response = await send(host+'/api/projects/'+project+'/query/', {
        method:'POST', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(3000),
        headers:{ 'Content-Type':'application/json', Authorization:'Bearer '+env.FLOFI_POSTHOG_READ_KEY },
        body: JSON.stringify({ query:{ kind:'HogQLQuery', query:funnelQuery(range,tag,team) } })
      });
      if (response.status === 429) {
        const retry = Number(response.headers.get('retry-after'));
        cooldown.set(scope, now + (Number.isFinite(retry) && retry > 0 ? Math.min(3600,retry) : 60)*1000);
        return stale;
      }
      if (!response.ok) throw Error();
      const data = await response.json();
      if (data.error || data.hasMore || data.query_status?.error) throw Error();
      const value = { rows:rowsOf(data.results), refreshed:now, link:host+'/project/'+project+'/insights' };
      if (cache.size >= 64) cache.delete(cache.keys().next().value!);
      cache.set(key,value);
      return { ...value, stale:false };
    } catch { cooldown.set(scope,now+30_000); return stale; }
  };
  pending.set(key,request());
  try { return await pending.get(key)!; } finally { pending.delete(key); }
}
