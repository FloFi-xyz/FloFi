// SPDX-License-Identifier: AGPL-3.0-only
/**
 * /board (the Flight FloFi page): every arrival renders the board itself. BUILD-POST-LAUNCH-CLEANUP-001 retired the closed-beta hand-off that
 * sent an admitted arrival to /app before anything rendered; nothing here asks an access gate or redirects.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type { FlightState } from '../../flight/http';

const h = vi.hoisted(() => ({
  redirect: vi.fn((path: string) => { throw Object.assign(new Error('NEXT_REDIRECT'), { path }); }), state: null as unknown,
}));
vi.mock('next/server', () => ({ connection: async () => undefined }));
vi.mock('next/navigation', () => ({ redirect: h.redirect, useRouter: () => ({ refresh: () => undefined }) }));
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('../../components/site/site-language', () => ({ siteLanguage: async () => 'EN' }));
vi.mock('../../flight/http', () => ({ flightState: async () => h.state }));
vi.mock('../../flight/host', () => ({ flightCalendar: () => null }));
import Page from './page';
import { BoardPage } from '../../components/flight/board-page';

type Props = { arrival?: string | null; state?: unknown };
const page = (search: Record<string, string> = { board: '1' }) => Page({ searchParams: Promise.resolve(search) }) as Promise<ReactElement<Props>>;
const flight = (access: string | null, me: Partial<FlightState['me']> = {}, phase: FlightState['phase'] = 'BOARDING') => ({ ok: true, now: 0, phase,
  closesAt: 0, boardingOpensAt: 0, foundingOpen: true, departures: [],
  me: { signedIn: true, hasEmail: true, accessPending: false, flight: access ? { access: { kind: access }, pass: null, invites: [], listed: 'FIRST' } : null, ...me } });
beforeEach(() => { vi.clearAllMocks(); h.state = flight('eligible'); });

describe('/board arrival', () => {
  it('renders the board for every arrival, never redirecting to /app', async () => {
    for (const state of [flight('eligible'), flight('boarded'), flight('not_listed'), flight(null, { signedIn: false }), null]) {
      h.state = state;
      for (const search of [{ board: '1' }, { invite: '1' }, {}]) {
        const element = await page(search);
        expect(element.type).toBe(BoardPage);
        expect(element.props.state).toBe(state);
      }
    }
    expect(h.redirect).not.toHaveBeenCalled();
  });
  it('passes the arrival to the board, which opens on its checking state when it checks', async () => {
    h.state = flight('not_listed');
    expect((await page()).props.arrival).toBe('BOARD');
    expect((await page({ invite: '1' })).props.arrival).toBe('INVITE');
    expect((await page({})).props.arrival).toBeNull();
  });
});
