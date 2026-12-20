// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-ONBOARDING-RESPONSIVE-001 (P01): the first-access tour — who it opens for and when, what it records (per account, never per wallet),
// that it never opens twice, that it fails quiet, where its card goes on every reference viewport, and that its words exist in Portuguese.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { productTourEligible, PRODUCT_TOUR_INTRODUCED, PRODUCT_TOUR_WINDOW_MS, accountProductTour, productTourScopeOf } from '../server/product-tour';
import { conversationScopeOf } from '../server/conversation-scope';
import { canvasReplayOwed, forgetTour, markTourOffered, onProductTourRequest, pruneTourRecords, recordReplay, recordTour, registerTourScope, requestProductTour, resetTourDocument,
  shouldLaunchCanvasTour, shouldLaunchTour, takeCanvasReplay, tourKey, tourRecord, TOUR_RECORD_RETENTION_MS, type TourLaunch } from './tour-state';
import { blockedNow, placeCard, titleParts, TOURS } from './tour';
import { translateV2 } from './locale';

function storage(fail: 'read' | 'write' | null = null) {
  const items = new Map<string, string>();
  return { items, localStorage: {
    getItem: (key: string) => { if (fail === 'read') throw new Error('SecurityError'); return items.get(key) ?? null; },
    setItem: (key: string, value: string) => { if (fail === 'write') throw new Error('QuotaExceededError'); items.set(key, value); },
    removeItem: (key: string) => { items.delete(key); },
    key: (index: number) => [...items.keys()][index] ?? null,
    get length() { return items.size; },
  } };
}
const ready: TourLaunch = { scope: 'scopeA', chatStart: true, interactive: true, idle: true, blocked: false };

beforeEach(() => resetTourDocument());
afterEach(() => vi.unstubAllGlobals());

describe('eligibility (server)', () => {
  const now = new Date(PRODUCT_TOUR_INTRODUCED + 3 * 86_400_000);
  it('offers the tour to an account created since the release, within its window', () => {
    expect(productTourEligible(new Date(PRODUCT_TOUR_INTRODUCED + 86_400_000), now)).toBe(true);
    expect(productTourEligible(new Date(PRODUCT_TOUR_INTRODUCED + 86_400_000).toISOString(), now)).toBe(true);
  });
  it('never interrupts an established account, an old account or an unknown one', () => {
    expect(productTourEligible(new Date(PRODUCT_TOUR_INTRODUCED - 1), now)).toBe(false);
    expect(productTourEligible(new Date(PRODUCT_TOUR_INTRODUCED + 1000), new Date(PRODUCT_TOUR_INTRODUCED + 1000 + PRODUCT_TOUR_WINDOW_MS + 1))).toBe(false);
    expect(productTourEligible(null, now)).toBe(false);
    expect(productTourEligible('not a date', now)).toBe(false);
  });
  it('reads only the session account’s own row, and answers false on any failure', async () => {
    const query = vi.fn(async () => ({ rows: [{ created_at: new Date(PRODUCT_TOUR_INTRODUCED + 1000) }] }));
    expect(await accountProductTour({ query } as never, 'tenant-1', 'acct_1', now)).toBe(true);
    expect(query).toHaveBeenCalledWith('SELECT created_at FROM flofi_accounts WHERE tenant_id=$1 AND account_id=$2', ['tenant-1', 'acct_1']);
    expect(await accountProductTour({ query: async () => { throw new Error('down'); } } as never, 't', 'a', now)).toBe(false);
    expect(await accountProductTour({ query: async () => ({ rows: [] }) } as never, 't', 'a', now)).toBe(false);
  });
  it('keys the tour record with its own digest: per tenant and account, unlinkable to the chat scope', () => {
    const key = new Uint8Array(32).fill(7);
    const tour = productTourScopeOf(key, 'tenant-1', 'acct_1');
    expect(tour).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(productTourScopeOf(key, 'tenant-1', 'acct_1')).toBe(tour);
    expect(productTourScopeOf(key, 'tenant-2', 'acct_1')).not.toBe(tour);
    expect(productTourScopeOf(key, 'tenant-1', 'acct_2')).not.toBe(tour);
    expect(conversationScopeOf(key, 'tenant-1', 'acct_1')).not.toBe(tour);
  });
});

describe('launch and record (browser)', () => {
  it('opens only for an eligible signed-in account on an idle conversation start, with nothing over it', () => {
    vi.stubGlobal('window', storage());
    expect(shouldLaunchTour(ready)).toBe(true);
    for (const change of [{ scope: null }, { chatStart: false }, { interactive: false }, { idle: false }, { blocked: true }])
      expect(shouldLaunchTour({ ...ready, ...change }), JSON.stringify(change)).toBe(false);
  });
  it('never opens twice in one visit, even before it is answered', () => {
    vi.stubGlobal('window', storage());
    markTourOffered('scopeA');
    expect(shouldLaunchTour(ready)).toBe(false);
    expect(shouldLaunchTour({ ...ready, scope: 'scopeB' })).toBe(true);
  });
  it('keeps completed and skipped per account across reloads, whatever wallet is connected', () => {
    const browser = storage();
    vi.stubGlobal('window', browser);
    expect(recordTour('scopeA', 'SKIPPED', Date.UTC(2026, 11, 21))).toBe(true);
    expect(JSON.parse(browser.items.get(tourKey('scopeA'))!)).toEqual({ outcome: 'SKIPPED', at: '2026-12-21T00:00:00.000Z' });
    // A reload: this document's memory is gone, the account's record stays. Nothing in the key or the value names a wallet.
    resetTourDocument();
    expect(tourRecord('scopeA')).toBe('SKIPPED');
    expect(shouldLaunchTour(ready)).toBe(false);
    expect(tourKey('scopeA')).toBe('flofi:v2-tour:v1:scopeA');
    // Another account in the same browser is decided on its own.
    expect(shouldLaunchTour({ ...ready, scope: 'scopeB' })).toBe(true);
    recordTour('scopeB', 'COMPLETED');
    resetTourDocument();
    expect(tourRecord('scopeB')).toBe('COMPLETED');
  });
  it('fails quiet: unreadable storage offers nothing; an unwritable one still holds for this visit', () => {
    vi.stubGlobal('window', storage('read'));
    expect(tourRecord('scopeA')).toBe('UNREADABLE');
    expect(shouldLaunchTour(ready)).toBe(false);
    vi.stubGlobal('window', storage('write'));
    expect(recordTour('scopeA', 'COMPLETED')).toBe(false);
    expect(tourRecord('scopeA')).toBe('COMPLETED');
  });
  it('removes records whose window has passed, and the deleted account’s own record', () => {
    const browser = storage();
    vi.stubGlobal('window', browser);
    const now = Date.UTC(2027, 1, 1);
    browser.items.set(tourKey('old'), JSON.stringify({ outcome: 'SKIPPED', at: new Date(now - TOUR_RECORD_RETENTION_MS - 1).toISOString() }));
    browser.items.set(tourKey('broken'), 'not json');
    browser.items.set(tourKey('fresh'), JSON.stringify({ outcome: 'COMPLETED', at: new Date(now - 1000).toISOString() }));
    browser.items.set('flofi.theme', 'dark');
    pruneTourRecords(now);
    expect([...browser.items.keys()].sort()).toEqual([tourKey('fresh'), 'flofi.theme'].sort());
    registerTourScope('fresh');
    forgetTour();
    expect([...browser.items.keys()]).toEqual(['flofi.theme']);
    expect(tourRecord('fresh')).toBeNull();
  });
  it('ignores a malformed record', () => {
    const browser = storage();
    browser.items.set(tourKey('scopeA'), '{"outcome":"MAYBE"}');
    vi.stubGlobal('window', browser);
    expect(tourRecord('scopeA')).toBeNull();
    browser.items.set(tourKey('scopeA'), 'not json');
    expect(tourRecord('scopeA')).toBeNull();
  });
});

describe('Canvas tour and replay from Support (BUILD-FLOFI-UX-POLISH-001)', () => {
  const canvas = { scope: 'scopeA', canvasOpen: true, interactive: true, blocked: false };
  it('is its own two-step tour, outside the four home steps', () => {
    expect(TOURS.home).toEqual(['wallets', 'canvas', 'automations', 'chat']);
    expect(TOURS.canvas).toEqual(['addStep', 'private']);
  });
  it('keeps its own record per account; the home tour keeps its key, so earlier records stay valid', () => {
    const browser = storage();
    vi.stubGlobal('window', browser);
    browser.items.set(tourKey('scopeA'), JSON.stringify({ outcome: 'COMPLETED', at: new Date().toISOString() }));
    expect(tourKey('scopeA')).toBe('flofi:v2-tour:v1:scopeA');
    expect(tourKey('scopeA', 'canvas')).toBe('flofi:v2-tour:v1:canvas:scopeA');
    expect(tourRecord('scopeA')).toBe('COMPLETED');
    expect(tourRecord('scopeA', 'canvas')).toBeNull();
    // An eligible account that completed the home tour meets the Canvas tour once, the first time the Canvas is open.
    expect(shouldLaunchCanvasTour(canvas)).toBe(true);
    recordTour('scopeA', 'SKIPPED', Date.now(), 'canvas');
    resetTourDocument();
    expect(tourRecord('scopeA', 'canvas')).toBe('SKIPPED');
    expect(tourRecord('scopeA')).toBe('COMPLETED');
    expect(shouldLaunchCanvasTour(canvas)).toBe(false);
    expect(shouldLaunchTour({ scope: 'scopeA', chatStart: true, interactive: true, idle: true, blocked: false })).toBe(false);
  });
  it('never opens by itself after the home tour was dismissed, for an established account, twice in a visit, or off the Canvas', () => {
    const browser = storage();
    vi.stubGlobal('window', browser);
    browser.items.set(tourKey('dismissed'), JSON.stringify({ outcome: 'SKIPPED', at: new Date().toISOString() }));
    expect(shouldLaunchCanvasTour({ ...canvas, scope: 'dismissed' })).toBe(false);
    expect(shouldLaunchCanvasTour({ ...canvas, scope: null })).toBe(false);
    for (const change of [{ canvasOpen: false }, { interactive: false }, { blocked: true }]) expect(shouldLaunchCanvasTour({ ...canvas, ...change }), JSON.stringify(change)).toBe(false);
    markTourOffered('scopeA', 'canvas');
    expect(shouldLaunchCanvasTour(canvas)).toBe(false);
    vi.stubGlobal('window', storage('read'));
    expect(shouldLaunchCanvasTour({ ...canvas, scope: 'other' })).toBe(false);
  });
  it('a replay from Support reaches the shell, owes the Canvas tour once, and never replaces an existing outcome', () => {
    const browser = storage();
    vi.stubGlobal('window', browser);
    const heard = vi.fn();
    const stop = onProductTourRequest(heard);
    requestProductTour();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(canvasReplayOwed()).toBe(true);
    expect(takeCanvasReplay()).toBe(true);
    expect(takeCanvasReplay()).toBe(false);
    stop();
    requestProductTour();
    expect(heard).toHaveBeenCalledTimes(1);
    recordTour('scopeA', 'COMPLETED');
    recordReplay('scopeA', 'SKIPPED', 'home');
    expect(tourRecord('scopeA')).toBe('COMPLETED');
    recordReplay('scopeA', 'COMPLETED', 'canvas');
    expect(tourRecord('scopeA', 'canvas')).toBe('COMPLETED');
    // An established account (no tour key) replays without any record.
    expect(() => recordReplay(null, 'COMPLETED', 'home')).not.toThrow();
  });
  it('deleting the account removes both of its tour records', () => {
    const browser = storage();
    vi.stubGlobal('window', browser);
    recordTour('scopeA', 'COMPLETED');
    recordTour('scopeA', 'COMPLETED', Date.now(), 'canvas');
    registerTourScope('scopeA');
    forgetTour();
    expect([...browser.items.keys()]).toEqual([]);
  });
  it('a kept conversation in the address and the layout toggles never hold the Canvas tour back; an open menu does', () => {
    // A stand-in page: the Canvas is open beside the conversation (both layout toggles expanded), and the conversation is saved (`?c=`).
    const control = (attributes: Record<string, string>, inert = false) => ({ hasAttribute: (name: string) => name in attributes,
      getAttribute: (name: string) => attributes[name] ?? null, closest: (selector: string) => inert && selector === '[inert]' ? {} : null });
    const expanded = [control({ 'aria-expanded': 'true', 'data-layout-toggle': '' }), control({ 'aria-expanded': 'true' }, true),
      control({ 'aria-expanded': 'true', 'aria-controls': 'sidebar' })];
    const frame = { hasAttribute: () => false, querySelector: () => ({ id: 'sidebar' }), querySelectorAll: () => expanded } as unknown as HTMLElement;
    vi.stubGlobal('window', { location: { search: '?c=conversation-1' } });
    vi.stubGlobal('document', { querySelector: () => null, activeElement: null });
    expect(blockedNow(frame, false)).toBe(false);
    // The home tour still waits on an address that names a conversation.
    expect(blockedNow(frame, true)).toBe(true);
    // An open menu (the Add step menu, a token picker) holds both back.
    expanded.push(control({ 'aria-expanded': 'true', 'aria-haspopup': 'menu' }));
    expect(blockedNow(frame, false)).toBe(true);
  });
});

describe('card placement', () => {
  const view = (width: number, height: number, insets = { top: 0, right: 0, bottom: 0, left: 0 }) => ({ width, height, offsetTop: 0, offsetLeft: 0, ...insets });
  const card = { width: 360, height: 210 };
  for (const [width, height] of [[320, 568], [360, 740], [390, 844], [430, 932], [844, 390], [768, 1024], [1024, 768], [1280, 800], [1440, 900], [1920, 1080]] as const) {
    it(`stays inside the viewport at ${width}×${height}`, () => {
      for (const target of [{ top: 20, left: 8, width: 44, height: 44 }, { top: height - 80, left: 12, width: width - 24, height: 64 },
        { top: height / 2, left: width - 60, width: 50, height: 40 }, { top: 10, left: 10, width: width - 20, height: height - 20 }, null]) {
        const place = placeCard(target, card, view(width, height));
        expect(place.left, JSON.stringify(target)).toBeGreaterThanOrEqual(12);
        expect(place.left + place.width, JSON.stringify(target)).toBeLessThanOrEqual(width - 12 + 0.01);
        expect(place.top).toBeGreaterThanOrEqual(12);
        expect(place.top + card.height).toBeLessThanOrEqual(Math.max(height - 12, 12 + card.height) + 0.01);
        expect(place.caret).toBeGreaterThanOrEqual(0);
        expect(place.caret).toBeLessThanOrEqual(place.width);
      }
    });
  }
  it('goes below the element when it fits, above when it does not, and points at it', () => {
    const below = placeCard({ top: 100, left: 600, width: 120, height: 40 }, card, view(1440, 900));
    expect(below.side).toBe('below');
    expect(below.top).toBeGreaterThan(140);
    expect(below.left + below.caret).toBeCloseTo(660, 0);
    expect(placeCard({ top: 800, left: 600, width: 120, height: 44 }, card, view(1440, 900)).side).toBe('above');
  });
  it('keeps clear of safe-area insets and of what the phone keyboard hides', () => {
    const notch = placeCard({ top: 700, left: 0, width: 390, height: 60 }, card, view(390, 844, { top: 47, right: 0, bottom: 34, left: 0 }));
    expect(notch.top + card.height).toBeLessThanOrEqual(844 - 34);
    // The keyboard leaves the top 400px visible, scrolled by 100px.
    const keyboard = placeCard({ top: 420, left: 16, width: 358, height: 64 }, card, { width: 390, height: 400, offsetTop: 100, offsetLeft: 0, top: 0, right: 0, bottom: 0, left: 0 });
    expect(keyboard.top).toBeGreaterThanOrEqual(112);
    expect(keyboard.top + card.height).toBeLessThanOrEqual(500);
  });
});

describe('words', () => {
  it('every tour message has its Portuguese', () => {
    for (const text of ['Your *wallets*, in one place', 'Connect and manage your wallets here. Your keys stay with you.', 'See every *step*',
      'Build and adjust your steps on the canvas. FloFi simulates them before you sign.', 'Automate what you *repeat*', 'Wallets', 'Automations',
      'Recurring purchases, price triggers and daily monitoring. You approve each one.', 'What do you want to do *first*?',
      'Ask FloFi anything to start. Nothing happens until you sign.', 'What can I do with FloFi?', 'Build your *workflow*',
      'Add and combine available actions to build your workflow.', 'Private *workflows*', 'Access supported private operations powered by Cloak.', 'Product tour',
      'Learn how to use FloFi.', 'Start tour', 'Delete your account?', 'Private workflow', 'How deletion and wallet export work',
      'This permanently deletes your FloFi account data and revokes your developer credentials. Your wallets, funds and Privy account are not deleted.', 'Open the menu to find them.', 'Skip', 'Back', 'Next', 'Done', 'Try an example'])
      expect(translateV2('PT', text), text).not.toBe(text);
    // Each title keeps exactly one accented word in both languages.
    expect(translateV2('PT', 'Step {0} of {1}', '1', '4')).not.toBe('Step 1 of 4');
    // Each title keeps exactly one accented word in both languages.
    for (const title of ['Your *wallets*, in one place', 'See every *step*', 'Automate what you *repeat*', 'What do you want to do *first*?', 'Build your *workflow*', 'Private *workflows*'])
      for (const language of ['EN', 'PT'] as const) {
        const accent = titleParts(translateV2(language, title))[1];
        expect(accent, `${language} ${title}`).not.toBe('');
        expect(accent.trim().split(/\s+/), `${language} ${title}`).toHaveLength(1);
      }
    expect(titleParts('See every *step*')).toEqual(['See every ', 'step', '']);
    expect(titleParts('No mark')).toEqual(['No mark', '', '']);
  });
});
