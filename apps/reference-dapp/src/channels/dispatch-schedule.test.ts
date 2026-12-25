// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-005 (P10): production sweeps the channels every minute, so a Telegram turn that did not fit its function resumes without another message.
 * One scheduler, not two: the Vercel cron of this app. That a swept turn runs once and is answered once is `core/dispatch.pg.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const file = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
it('the deployment calls the authenticated dispatch once a minute, by the method and bearer it accepts', () => {
  const { crons } = JSON.parse(file('../../vercel.json')) as { crons: { path: string; schedule: string }[] };
  expect(crons).toEqual([{ path: '/api/channels/dispatch', schedule: '* * * * *' }]);
  // Vercel Cron sends GET with `Authorization: Bearer $CRON_SECRET`; the route exports it and has a minute, the interval, to finish.
  const route = file(`../app${crons[0]!.path}/route.ts`);
  expect(route).toMatch(/export const GET = serve/); expect(route).toMatch(/export const maxDuration = 60;/);
});
it('no other process sweeps the channels', () => { expect(file('../../backend/main.ts')).not.toMatch(/channels\/dispatch|dispatchChannels|handleChannelDispatch/); });
