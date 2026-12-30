// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it, vi } from 'vitest';
import { acquisitionReport, funnelQuery } from './posthog';
import { analyticsRange } from './workflows';

const now = Date.UTC(2026,1,1);
const range = analyticsRange({range:'7d'},new Date(now));
const env = { FLOFI_POSTHOG_HOST:'https://eu.i.posthog.com', FLOFI_POSTHOG_PROJECT_ID:'1', FLOFI_POSTHOG_TOKEN:'ingest',
  FLOFI_POSTHOG_SECRET:'x'.repeat(32), FLOFI_POSTHOG_READ_KEY:'read' };
it('requests only ordered first-touch aggregates for the UTC range and coalesces readers',async () => {
  const send = vi.fn<typeof fetch>(async () => Response.json({results:[['X',6,5,4,3,2,1]]}));
  const read = () => acquisitionReport('test',range,[],env,send,now);
  const [a,b] = await Promise.all([read(),read()]);
  expect(a).toEqual(b);
  expect(a?.rows[0]?.counts).toEqual([6,5,4,3,2,1]);
  await read();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]?.[0]).toBe('https://eu.posthog.com/api/projects/1/query/');
  const query = funnelQuery(range,'a'.repeat(64));
  expect(send.mock.calls[0]?.[1]?.body).toMatch(/properties.flofi_tenant = '[a-f0-9]{64}'/);
  for (const part of ['GROUP BY person_id','flofi_source','x >= t4',range.from.toISOString(),range.to.toISOString()]) expect(query).toContain(part);
  expect(send.mock.calls[0]?.[1]?.body).not.toContain('ingest');
});
it('backs off after 429 and expires stale aggregates without reporting zero', async () => {
  const send = vi.fn().mockResolvedValueOnce(Response.json({results:[]})).mockResolvedValueOnce(new Response(null,{status:429,headers:{'retry-after':'90'}}))
    .mockRejectedValue(new Error('timeout'));
  const read = (seconds:number) => acquisitionReport('limit',range,[],env,send,now+seconds*1000);
  expect((await read(0))?.stale).toBe(false);
  expect((await read(301))?.stale).toBe(true);
  expect((await read(350))?.refreshed).toBe(now);
  expect(send).toHaveBeenCalledTimes(2);
  expect(await read(3601)).toBeNull();
});
it('fails closed without configuration and on unexpected dimensions or inconsistent counts', async () => {
  const send = vi.fn().mockResolvedValueOnce(Response.json({results:[['private',1,1,1,1,1,1]]}))
    .mockResolvedValueOnce(Response.json({results:[['X',1,2,1,1,1,1]]}));
  expect(await acquisitionReport('a',range,[],{},send)).toBeNull();
  expect(send).not.toHaveBeenCalled();
  for (const tenant of ['b','c']) expect(await acquisitionReport(tenant,range,[],env,send)).toBeNull();
});

it('KAN-155: leaves the people of the team out by their pseudonym and reports every source', async () => {
  const send = vi.fn<typeof fetch>(async () => Response.json({ results: [['Instagram',3,2,1,1,1,1],['LCC',2,1,0,0,0,0],['WhatsApp',1,0,0,0,0,0]] }));
  const report = await acquisitionReport('team', range, ['acct_' + '1'.repeat(32)], env, send, now);
  expect(report?.rows.map(row => row.source)).toEqual(['Instagram', 'LCC', 'WhatsApp']);
  const body = String(send.mock.calls[0]?.[1]?.body);
  expect(body).toMatch(/person_id NOT IN \(SELECT person_id FROM events WHERE distinct_id IN \('[a-f0-9]{64}'\)/);
  expect(body).not.toContain('acct_');
  // Another team is another question, never the cached answer.
  await acquisitionReport('team', range, [], env, send, now);
  expect(send).toHaveBeenCalledTimes(2);
  expect(() => funnelQuery(range, 'a'.repeat(64), ["x') OR 1"])).toThrow();
});
