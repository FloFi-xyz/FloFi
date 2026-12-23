// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-POSITION-GUARDIAN-001 (P12, P13): a link from Telegram or a connected app on the Agents page. The form holds exactly what the link says and what it left open is asked; nothing is sent before
// the owner's own button, and the link is taken out of the address once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { HookHarness } from '../test-utils/hook-harness';
import { GUARDIAN_METRICS, guardianPreset, targetKey, targetMark } from '../automations/guardian';
import { guardianLinkPath, GUARDIANS_PAGE, type GuardianLink, type GuardianLinkDraft } from '../domain/guardian-link';
import { groupGuardians, guardianSettings, walletKey } from '../domain/guardian-view';
import { EVM_A, guardianRule, guardiansView, guardianView, ruleId, SOL_A } from '../test-utils/guardian-fixture';
import type { GuardianFormProps } from './guardian-form';
import { newDraft, readDraft, savedDraft, type FormContext } from './guardian-draft';

const f = vi.hoisted(() => ({ create: vi.fn(), edit: vi.fn(), change: vi.fn(), held: null as unknown }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../i18n/locale', async () => { const { translate } = await import('../i18n/translate'); return { useLocale: () => ({ language: 'EN', t: (key: string, ...values: unknown[]) => translate('EN', key, ...values as never[]) }) }; });
vi.mock('../app/guardian-action', () => ({ createGuardian: f.create, editGuardian: f.edit, changeGuardian: f.change, guardianHistory: vi.fn(), prepareGuardian: vi.fn() }));
vi.mock('../app/guardian-reads', () => ({ previewGuardianNow: vi.fn(() => new Promise(() => undefined)), guardiansSnapshot: vi.fn() }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('../state/guardians', () => ({ useGuardians: () => f.held }));
const { GuardianForm } = await import('./guardian-form');
const { GuardiansSection } = await import('./guardians');
const { editedDraft, linkedDraft, useGuardianLink } = await import('./guardian-link');

const health = { version: 1, root: { op: 'IS', id: 'c1', metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.4' }, checkEveryMinutes: 15 } as const;
const draft = (over: Partial<GuardianLinkDraft> = {}): GuardianLinkDraft => ({ type: 'LENDING', mode: 'NOTIFY', scope: { kind: 'WALLET', networks: ['base'], protocols: ['Aave V3'], assets: [] }, expression: health, cooldownMinutes: 60, recovery: false, recipe: null, ...over });
const context: FormContext = { metrics: GUARDIAN_METRICS, wallets: [SOL_A, EVM_A], options: [] }, begin = (type: GuardianLinkDraft['type'], wallet = SOL_A) => newDraft(context, { type, wallet, timezone: 'America/Sao_Paulo' });
const filled = (link: GuardianLinkDraft, wallet = SOL_A) => linkedDraft(begin(link.type, wallet), link, context);
const sent = (link: GuardianLinkDraft) => { const { draft: form, open } = filled(link), read = readDraft(form, context, 'EN'); return { open, read: read.ok ? read.settings : [...read.problems], wallets: form.wallets }; };
let host: HookHarness;
const all = (node: unknown): { type: unknown; props: Record<string, unknown> & { children?: unknown } }[] => Array.isArray(node) ? node.flatMap(all) : node && typeof node === 'object' && 'props' in node ? [node as never, ...all((node as { props: { children?: unknown } }).props.children)] : [];
const words = (node: unknown): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(words).join('') : node && typeof node === 'object' && 'props' in node ? words((node as { props: { children?: unknown } }).props.children) : '';
const tree = (component: () => ReactNode) => host.render(() => { let value: unknown; const Tree = () => { value = component(); return null; }; renderToStaticMarkup(<Tree/>); return value; });
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
beforeEach(() => { host = new HookHarness(); vi.clearAllMocks(); vi.stubGlobal('requestAnimationFrame', () => 0); }); afterEach(() => { host.unmount(); vi.unstubAllGlobals(); });

describe('the form of a link', () => {
  it('holds what the link says, in a wallet that can have it, and keeps the time zone of the person', () => {
    const { read, open, wallets } = sent(draft()); expect(open).toBeNull(); expect(wallets).toEqual([walletKey(EVM_A)]);
    expect(read).toEqual({ name: 'Loan Guardian', type: 'LENDING', mode: 'NOTIFY', scope: { kind: 'WALLET', networks: ['base'], protocols: ['Aave V3'], assets: [] }, expression: health, cooldownMinutes: 60, recovery: false, recipe: null, timezone: 'America/Sao_Paulo', telegram: true });
    expect(sent(draft({ mode: 'PREPARE', recipe: { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '1.8' } } })).read).toMatchObject({ mode: 'PREPARE', recipe: { kind: 'REPAY', target: { value: '1.8' } } });
  });
  it('says what is left to choose, and never fills it in by itself', () => {
    expect(filled(draft({ scope: null })).open).toBe('Choose what it watches.');
    expect(filled(draft({ type: 'STABLECOIN', ...guardianPreset('STABLECOIN'), scope: { kind: 'WALLET', networks: ['base'], protocols: [], assets: [] } }), SOL_A).draft.wallets).toEqual([walletKey(EVM_A)]);
    expect(linkedDraft(newDraft({ ...context, wallets: [SOL_A] }, { type: 'LENDING', timezone: 'UTC' }), draft(), { ...context, wallets: [SOL_A] }).open).toBe('CONDITION_WALLET_NETWORK_MISMATCH');
    // Without a condition the type's own starting point is shown; what to prepare is asked by the form.
    expect(filled(draft({ expression: null })).draft.conditions).toEqual(begin('LENDING').conditions); expect(sent(draft({ mode: 'PREPARE' })).read).toContainEqual(['recipe', 'GUARDIAN_RECIPE_INVALID']);
  });
  it('finds one position by its mark among the owner’s own', () => {
    const scope = { kind: 'POSITION', network: 'base', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', asset: null } as const, mine = { key: 'mine', owner: EVM_A, scope, label: 'Aave V3 · Base', types: ['LENDING'] as const }, mark = targetMark(targetKey(scope));
    const at = (options: FormContext['options'], link = draft({ scope: { kind: 'POSITION', mark } })) => linkedDraft(begin('LENDING'), link, { ...context, options });
    expect(at([mine])).toMatchObject({ open: null, draft: { position: 'mine', wallets: [walletKey(EVM_A)] } }); expect(at([]).open).toBe('Choose what it watches.');
  });
  it('an edit changes only what it says of the saved Guardian, and nothing of one of another type', () => {
    const [entry] = groupGuardians(guardiansView([guardianRule(EVM_A, 'b', guardianView('LENDING'))])), saved = savedDraft(entry!)!.draft, settings = guardianSettings(entry!)!;
    expect(editedDraft(saved, settings, { type: 'LENDING', expression: health })).toEqual({ ...saved, conditions: [{ ...saved.conditions[0]!, value: '1.4' }] });
    expect(editedDraft(saved, settings, { type: 'LENDING', mode: 'MONITOR', cooldownMinutes: 5, recovery: false })).toEqual({ ...saved, mode: 'MONITOR', cooldown: 5, recovery: false }); expect(editedDraft(saved, settings, { type: 'YIELD', cooldownMinutes: 5 })).toBe(saved);
  });
  it('an edit lists what "Save changes" would change, as was and new, and follows the form', () => {
    const [entry] = groupGuardians(guardiansView([guardianRule(EVM_A, 'b', guardianView('LENDING'))])), view = guardiansView([], { wallets: [EVM_A], metrics: GUARDIAN_METRICS });
    const form = (link: GuardianFormProps['link']) => { host = new HookHarness(); const props = { guardians: { view, change: vi.fn(), busy: false }, entry, link, wallet: EVM_A, onClose: vi.fn(), onSaved: vi.fn() } as unknown as GuardianFormProps; return () => tree(() => GuardianForm(props)); };
    const listed = (drawn: unknown) => all(drawn).filter(element => element.type === 'ul' && element.props['aria-label'] === 'Changes').flatMap(list => all(list).filter(element => element.type === 'li').map(words));
    const quiet = form({ type: 'LENDING', expression: health, mode: 'MONITOR', cooldownMinutes: 60 }); quiet();
    expect(listed(quiet())).toEqual(['Condition: health factor is below 1.5 → health factor is below 1.4', 'What it does: Notify me → Only record', 'Notify again after: 6 hours → 1 hour']);
    // Above the button, so it is read before it.
    const order = all(quiet()).filter(element => element.props['aria-label'] === 'Changes' || element.props.type === 'submit').map(element => element.type); expect(order).toEqual(['ul', 'button']);
    (all(quiet()).filter(element => element.props.type === 'radio')[1]!.props.onChange as () => void)(); quiet(); expect(listed(quiet())).not.toContain('What it does: Notify me → Only record');
    // Opened by its owner, or by a link that only says which one, it is an ordinary form.
    const own = form(null); own(); expect(listed(own())).toEqual([]);
  });
  it('is sent only by the owner’s own button', async () => {
    f.create.mockResolvedValue({ ok: true, value: [{ ...EVM_A, ok: true, ruleId: ruleId('b'), code: null }] }); const view = guardiansView([], { wallets: [EVM_A], metrics: GUARDIAN_METRICS }), change = vi.fn(async (work: () => Promise<unknown>) => work());
    const props = { guardians: { view, change, busy: false }, wallet: EVM_A, link: draft({ scope: null }), onClose: vi.fn(), onSaved: vi.fn() } as unknown as GuardianFormProps, form = () => tree(() => GuardianForm(props));
    expect(words(form())).toContain('Choose what it watches.'); await flush(); expect(f.create).not.toHaveBeenCalled();
    (all(form()).find(element => element.type === 'form')!.props.onSubmit as (event: unknown) => void)({ preventDefault: () => undefined }); await flush();
    expect(f.create).toHaveBeenCalledTimes(1); expect(f.create.mock.calls[0]![0]).toMatchObject({ expression: health, cooldownMinutes: 60 });
  });
});

describe('the link itself', () => {
  const at = (hash: string, alone = true) => { const listeners: (() => void)[] = [], location = { hash, pathname: '/app/agents', search: '' }, replaceState = vi.fn(() => { location.hash = ''; }); vi.stubGlobal('window', { location, history: { state: null, replaceState }, addEventListener: (_: string, run: () => void) => { listeners.push(run); }, removeEventListener: () => undefined });
    const read = () => host.render(() => useGuardianLink()); if (alone) read(); return { read, replaceState, open: (next: string) => { location.hash = next; listeners.forEach(run => run()); } }; };
  const hash = (link: GuardianLink) => guardianLinkPath(link)!.slice(GUARDIANS_PAGE.length), pause: GuardianLink = { kind: 'CHANGE', ruleId: ruleId('b'), op: 'PAUSE' };
  it('is read once, taken out of the address, and read again only when another one is opened', () => {
    const page = at(hash(pause)); expect(page.read()).toEqual({ link: pause, broken: false, count: 1 }); expect(page.replaceState).toHaveBeenCalledWith(null, '', '/app/agents');
    page.open('#section'); expect(page.read().count).toBe(1); page.open(hash({ kind: 'DRAFT', draft: draft() })); expect(page.read()).toMatchObject({ link: { kind: 'DRAFT' }, count: 2 });
  });
  it('one that FloFi did not write opens nothing and is said', () => { expect(at(`${hash(pause)}A`).read()).toEqual({ link: null, broken: true, count: 1 }); });
  it('no link at all is nothing', () => { const page = at(''); expect(page.read()).toEqual({ link: null, broken: false, count: 0 }); expect(page.replaceState).not.toHaveBeenCalled(); });
  it('a question a link asks puts the focus on Cancel, so a key pressed then changes nothing; the owner’s own question keeps it on the answer', () => {
    f.held = { view: guardiansView([guardianRule(EVM_A, 'b', guardianView('LENDING'))]), read: true, code: null, off: false, busy: false, refresh: () => undefined, change: vi.fn() };
    for (const op of ['DELETE', 'PAUSE'] as const) {
      const section = () => tree(() => GuardiansSection({ context: { wallets: { evm: EVM_A.address, solana: null }, open: () => null, owner: EVM_A, proof: {}, restoring: false } as never, guardians: f.held as never })); host = new HookHarness(); at(hash({ ...pause, op }), false); section();
      const [row] = all(section()).filter(element => typeof element.type === 'function' && 'asks' in element.props), focused: string[] = []; host = new HookHarness();
      // Each button gets its element before the effects run, as the browser gives it.
      const drawn = () => tree(() => { const node = (row!.type as (props: unknown) => ReactNode)(row!.props); for (const element of all(node)) if (element.type === 'button' && element.props.ref) (element.props.ref as { current: unknown }).current = { focus: () => focused.push(words(element)) }; return node; });
      drawn(); expect(focused, op).toEqual(['Cancel']);
      (all(drawn()).find(element => element.type === 'button' && words(element) === 'Cancel')!.props.onClick as () => void)(); drawn(); (all(drawn()).find(element => element.type === 'button' && words(element) === 'Delete')!.props.onClick as () => void)(); drawn();
      expect(focused, op).toEqual(['Cancel', 'Delete']); expect((f.held as { change: ReturnType<typeof vi.fn> }).change).not.toHaveBeenCalled();
    }
  });
  it('a change waits on its own row for the owner’s button, and one of a Guardian that is not here is said', async () => {
    f.change.mockResolvedValue({ ok: true, value: [{ ...EVM_A, ok: true, ruleId: ruleId('b'), code: null }] }); f.held = { view: guardiansView([guardianRule(EVM_A, 'b', guardianView('LENDING')), guardianRule(EVM_A, 'c', guardianView('LIQUIDITY', { id: `grd_${'c'.repeat(26)}` }))]), read: true, code: null, off: false, busy: false, refresh: () => undefined, change: async (work: () => Promise<unknown>) => work() };
    const section = () => tree(() => GuardiansSection({ context: { wallets: { evm: EVM_A.address, solana: null }, open: () => null, owner: EVM_A, proof: {}, restoring: false } as never, guardians: f.held as never })), page = at(hash(pause), false), rows = () => all(section()).filter(element => typeof element.type === 'function' && 'asks' in element.props);
    section(); expect(rows().map(({ props }) => [props.asks, props.open])).toEqual([['PAUSE', true], [null, false]]); expect(f.change).not.toHaveBeenCalled();
    const [row] = rows(), outer = host, inner = new HookHarness(); host = inner; const drawn = () => tree(() => (row!.type as (props: unknown) => ReactNode)(row!.props)); drawn(); expect(words(drawn())).toContain('Pause this Guardian?');
    (all(all(drawn()).find(element => element.props.role === 'group')).find(element => element.type === 'button' && words(element) === 'Pause')!.props.onClick as () => void)(); await flush(); expect(f.change.mock.calls).toEqual([[[{ namespace: 'eip155', address: EVM_A.address, ruleId: ruleId('b'), version: 1 }], 'PAUSE']]); inner.unmount(); host = outer;
    page.open(hash({ ...pause, ruleId: ruleId('z') })); section(); expect(words(section())).toContain('This Guardian no longer exists.'); expect(rows().map(({ props }) => props.asks)).toEqual([null, null]);
  });
});
