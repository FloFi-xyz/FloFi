// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-POSITION-GUARDIAN-001 (P10, P11): the Guardians of the Agents page and what a position of the Portfolio says of them, in both languages: every state of the section, one row for one
// Guardian over several wallets, colour only for what its owner can do something about, and nothing of another wallet.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleProvider } from '../i18n/locale';
import type { GuardiansView } from '../automations/views';
import type { Guardians } from '../state/guardians';
import { groupGuardians, guardedPosition, walletKey } from '../domain/guardian-view';
import { alertOf, EVM_A, EVM_B, guardianId, guardianRule, guardiansView, guardianView, minutesAgo, NOW, poolTarget, reading, report, ruleId, SOL_A, target } from '../test-utils/guardian-fixture';
import { AppV2Locale } from './locale';
import { preparations } from './guardian-prepare';
import { watchOptionsOf } from './guardian-draft';
import { GuardiansFirst, GuardiansSection, marksOf, observationLine, placeLine, usePositionGuardians, type GuardiansContext } from './guardians';

const f = vi.hoisted(() => ({ asked: null as string | null, held: null as unknown }));
vi.mock('../app/guardian-action', () => ({ changeGuardian: vi.fn(), createGuardian: vi.fn(), editGuardian: vi.fn(), guardianHistory: vi.fn(() => new Promise(() => undefined)), prepareGuardian: vi.fn() }));
vi.mock('../app/guardian-reads', () => ({ previewGuardianNow: vi.fn(() => new Promise(() => undefined)), guardiansSnapshot: vi.fn() }));
vi.mock('../components/wallet-proof', () => ({ WalletProof: ({ namespace }: { namespace: string }) => <button>{`verify ${namespace}`}</button> }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(f.asked ? { guardian: f.asked } : {}) }));
vi.mock('../state/guardians', () => ({ useGuardians: () => f.held }));

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(NOW)); f.asked = null; }); afterEach(() => vi.useRealTimers());
const guardians = (view: GuardiansView | null, over: Partial<Guardians> = {}): Guardians => ({ view, read: view !== null, code: null, off: false, busy: false, refresh: () => undefined, change: vi.fn(), ...over });
const opener = { wallets: { evm: EVM_A.address, solana: null }, open: () => null }, context: GuardiansContext = { ...opener, owner: EVM_A as never, proof: {} as never, restoring: false };
const draw = (node: React.ReactNode, language: 'EN' | 'PT' = 'EN') => renderToStaticMarkup(<LocaleProvider initialLanguage={language}><AppV2Locale>{node}</AppV2Locale></LocaleProvider>);
const section = (held: Guardians, over: Partial<GuardiansContext> = {}, language: 'EN' | 'PT' = 'EN') => draw(<GuardiansSection context={{ ...context, ...over }} guardians={held}/>, language);
const rows = (html: string) => html.split('id="guardian-').length - 1, text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
const loan = guardianView('LENDING', { report: report([target()]) });

describe('the section', () => {
  it('waits without a word on screen, and then says one thing: not here, not connected, not verified, or none', () => {
    const waiting = section(guardians(null)); expect(waiting).toContain('Loading your Guardians…'); expect(waiting).toMatch(/class="[^"]*srOnly[^"]*">Loading your Guardians…/); expect(text(waiting)).not.toContain('No Guardian yet.'); expect(waiting).not.toContain('New Guardian');
    const off = section(guardians(null, { read: false, code: 'AUTOMATIONS_NOT_ENABLED', off: true })); expect(text(off)).toContain('Guardians are not available on this deployment.'); expect(off).not.toContain('<button');
    const nobody = section(guardians(guardiansView([], { wallets: [] })), { owner: null }); expect(text(nobody)).toContain('Connect a wallet to create a Guardian.'); expect(nobody).not.toContain('New Guardian');
    const unverified = section(guardians(guardiansView([], { wallets: [] }))); expect(unverified).toContain('verify eip155'); expect(text(unverified)).toContain('Verify this wallet to continue.');
    const none = section(guardians(guardiansView([], { wallets: [EVM_A] }))); expect(text(none)).toContain('No Guardian yet.'); expect(none).toContain('New Guardian');
    expect(text(section(guardians(guardiansView([], { wallets: [EVM_A] })), {}, 'PT'))).toContain('Nenhum Guardian ainda.');
  });
  it('a read that failed offers another, and what was read before it stays with the reason beside it', () => {
    expect(text(section(guardians(null, { code: 'AUTOMATION_UNAVAILABLE' })))).toContain('Guardians are unavailable right now. Try again in a moment. Retry');
    const kept = section(guardians(guardiansView([guardianRule(EVM_A, 'a', loan)]), { code: 'AUTOMATION_UNAVAILABLE' })); expect(rows(kept)).toBe(1); expect(text(kept)).toContain('Guardians are unavailable right now.');
  });
  it('one Guardian over two wallets is one row: its name, kind, place, state, latest figure, age and where it tells', () => {
    const view = guardiansView([guardianRule(EVM_A, 'a', loan), guardianRule(EVM_B, 'b', guardianView('LENDING', { report: report([target({ readings: [reading('HEALTH_FACTOR', '2.4')] })]) }))], { wallets: [{ ...EVM_A, telegram: true }, { ...EVM_B, telegram: true }] });
    const html = section(guardians(view)); expect(rows(html)).toBe(1);
    for (const part of ['My loan', 'Monitoring', 'Loan Guardian · All positions · In 2 wallets', 'Aave V3: Health factor 1.82 · +1', '5 min ago', 'FloFi and Telegram', 'Details', 'Edit', 'Pause', 'Delete']) expect(text(html)).toContain(part);
    for (const absent of ['Resume', 'Prepare workflow', 'Needs attention', 'data-tone="attention"', 'Partial']) expect(html).not.toContain(absent);
    expect(text(section(guardians(view), {}, 'PT'))).toMatch(/Monitorando.*Guardian de empréstimo · Todas as posições · Em 2 carteiras.*Fator de saúde 1,82.*há 5 min.*FloFi e Telegram.*Detalhes.*Editar.*Pausar.*Excluir/);
  });
  it('a paused one resumes and one that cannot be read here is only paused or deleted', () => {
    const paused = text(section(guardians(guardiansView([guardianRule(EVM_A, 'a', loan, { state: 'PAUSED' })])))); expect(paused).toContain('Paused'); expect(paused).toContain('Resume'); expect(paused).not.toMatch(/Pause\b/);
    const newer = text(section(guardians(guardiansView([guardianRule(EVM_A, 'a', null)])))); expect(newer).toContain('Needs a newer version of FloFi'); expect(newer).toContain('Pause'); expect(newer).toContain('Delete'); expect(newer).not.toContain('Edit');
  });
  it('colours only what its owner can do something about', () => {
    const shown = (attention: NonNullable<typeof loan.attention>) => section(guardians(guardiansView([guardianRule(EVM_A, 'a', { ...loan, attention })])));
    for (const [attention, word] of [['ALERT', 'Needs attention'], ['PREPARE', 'Action available'], ['CLOSED', 'Position closed'], ['REVOKED', 'Wallet removed']] as const) expect(shown(attention), attention).toMatch(new RegExp(`data-tone="attention" title="[^"]+">${word}`));
    expect(shown('UNREAD')).toMatch(/<span class="[^"]*pill[^"]*" title="[^"]+">No reading/);
  });
  it('what was not read is a mark with its reason, never a paragraph', () => {
    const html = section(guardians(guardiansView([guardianRule(EVM_A, 'a', { ...loan, report: report([target({ readings: [reading('HEALTH_FACTOR', null, 'UNKNOWN', { code: 'POSITIONS_UNAVAILABLE' })] })], { scan: 'PARTIAL', untracked: 3 }) })], { unread: [{ ...EVM_B, code: 'AUTOMATION_UNAVAILABLE' }] })));
    expect(html).toMatch(/title="Wallet 0x[^"]+could not be read\.">Partial/); expect(html).toMatch(/title="[^"]*Not followed here: 3\.[^"]*">Partial/); expect(html).toMatch(/title="Your positions could not be read">Health factor —/); expect(text(html)).not.toContain('Not followed here');
  });
  it('holds every change until this visit read the list, and while one is being saved', () => {
    const view = guardiansView([guardianRule(EVM_A, 'a', loan)]), button = (html: string, name: string) => html.match(new RegExp(`<button[^>]*>${name}</button>`))![0];
    for (const held of [guardians(view, { read: false }), guardians(view, { busy: true })]) for (const name of ['Edit', 'Pause', 'Delete']) expect(button(section(held), name)).toContain('disabled');
    expect(button(section(guardians(view)), 'Pause')).not.toContain('disabled');
  });
  it('keeps the sections after it out of sight until it knows what to draw, in their place', () => {
    const page = (held: Guardians) => { f.held = held; return draw(<GuardiansFirst context={context}><p>Connect an agent</p></GuardiansFirst>); };
    expect(page(guardians(null))).toMatch(/data-held="true"[^>]*><p>Connect an agent/); for (const held of [guardians(guardiansView([], { wallets: [] })), guardians(null, { code: 'AUTOMATIONS_NOT_ENABLED', off: true })]) expect(page(held)).not.toContain('data-held');
  });
  it('shows the protocols and networks it names, or the ones it found', () => {
    expect(marksOf({ guardian: loan, targets: groupGuardians(guardiansView([guardianRule(EVM_A, 'a', loan)]))[0]!.targets })).toEqual({ protocols: ['Aave V3'], networks: ['base'] });
    expect(marksOf({ guardian: { ...loan, scope: { kind: 'WALLET', networks: ['ethereum'], protocols: [], assets: [] } }, targets: [] })).toEqual({ protocols: [], networks: ['ethereum'] }); expect(observationLine({ targets: [] }, 'EN')).toBe('—');
  });
  it('does not say again what its name says', () => {
    const at = (name: string) => placeLine(groupGuardians(guardiansView([guardianRule(EVM_A, 'a', { ...loan, scope: { kind: 'POSITION', network: 'base', protocol: 'Aave V3', positionId: 'p', asset: null } }, { name })]))[0]!, '0xa1…a1a1', 'EN');
    expect(at('Loan Guardian · Aave V3 · Base')).toBe('0xa1…a1a1'); expect(at('My loan')).toBe('Loan Guardian · Aave V3 on Base · 0xa1…a1a1');
  });
});

describe('what can be prepared', () => {
  const recipe = { kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps: 100 } as const, out = poolTarget({ readings: [reading('IN_RANGE', '0', 'TRUE')] }), other = poolTarget({ positionId: 'eip155:8453:Uniswap V3:7', readings: [reading('IN_RANGE', '1')] });
  const pools = (targets: ReturnType<typeof target>[], over: object = {}, more: object = {}) => guardianRule(EVM_A, 'a', guardianView('LIQUIDITY', { mode: 'PREPARE', recipe, report: report(targets), attention: 'PREPARE', ...over }), more), entry = (rule: ReturnType<typeof pools>, over = {}) => groupGuardians(guardiansView([rule], over))[0]!;
  it('is each target that holds now, by its Guardian; or what an open alert told, by that alert', () => {
    expect(preparations(entry(pools([out, other]))).map(item => item.request)).toEqual([{ from: 'RULE', ruleId: ruleId('a'), target: expect.any(String) }]);
    const rule = pools([out]), [item] = preparations(entry(rule, { pending: [alertOf(rule, 'o')] })); expect(item).toMatchObject({ owner: EVM_A, second: false, label: 'WETH/USDC · Uniswap V3 · Base', request: { from: 'OCCURRENCE', occurrenceId: `occ_${'o'.repeat(26)}` } });
    for (const none of [pools([other]), pools([out], { mode: 'NOTIFY', recipe: null }), pools([out], {}, { state: 'PAUSED' })]) expect(preparations(entry(none))).toEqual([]);
  });
  it('is the second step once the position of a rebalance is gone, asked for that very position, also from its alert', () => {
    const gone = { ...out, state: 'CLOSED' as const, truth: 'UNKNOWN' as const }, rule = pools([gone]), wanted = { second: true, request: { from: 'POSITION', network: 'base', protocol: 'Uniswap V3', positionId: 'eip155:8453:Uniswap V3:4021', asset: null, recipe } };
    for (const pending of [[], [alertOf(rule, 'o')]]) { const items = preparations(entry(rule, { pending })); expect(items).toHaveLength(1); expect(items[0]).toMatchObject(wanted); }
    expect(preparations(entry(pools([gone], { recipe: { kind: 'EXIT' } })))).toEqual([]); expect(section(guardians(guardiansView([rule])))).toContain('Prepare step 2');
  });
  it('is the second step of fees that are sent on while they are no longer there, for 72 hours from the alert and no longer', () => {
    const told = '2026-12-23T12:00:00.000Z', hour = 3_600_000, sent = { kind: 'COLLECT_BRIDGE', to: 'arbitrum-one:native' } as const, rule = (truth: 'TRUE' | 'FALSE', over: object = {}) => pools([poolTarget({ readings: [reading('FEES_USD', '0', truth)] })], { recipe: sent, toldAt: told, ...over }), at = (hours: number) => Date.parse(told) + hours * hour;
    const seconds = (held: ReturnType<typeof pools>, hours = 1) => preparations(entry(held), at(hours)).map(item => [item.second, item.request.from]);
    expect(seconds(rule('TRUE'))).toEqual([[false, 'RULE']]); expect(seconds(rule('FALSE'))).toEqual([[true, 'RULE']]); expect(seconds(rule('FALSE'), 73)).toEqual([]); expect(seconds(rule('FALSE', { toldAt: undefined }))).toEqual([]); expect(seconds(rule('FALSE', { recipe: { kind: 'COLLECT' } }))).toEqual([]);
  });
});

describe('a position of the Portfolio', () => {
  const scan = { chain: 'eip155:8453', protocol: 'Aave V3' } as const, row = { id: 'usdc:supply', type: 'SUPPLIED' as const, assets: [{ symbol: 'USDC', address: '0x' + 'c'.repeat(40), decimals: 6, units: '1', valuation: null }] };
  const card = (held: Guardians, owner = EVM_A, figure: string | null = 'Health factor 1.9') => { function Card() { const guard = usePositionGuardians({ guardians: held, opener, position: guardedPosition(owner, scan, row), options: watchOptionsOf(owner, scan, [row]), figure, now: Date.parse(NOW) }); return <>{guard.line}{guard.action}{guard.panel}</>; } return draw(<Card/>); };
  it('says the state, the figure and what needs its owner, and leads to that Guardian', () => {
    const html = card(guardians(guardiansView([guardianRule(EVM_A, 'a', { ...loan, attention: 'ALERT' })]))); expect(text(html)).toContain('Health factor 1.82 Monitoring · 5 min ago Needs attention'); expect(html).toContain(`href="/app/agents?guardian=${ruleId('a')}"`); expect(html).not.toContain('Monitor position');
  });
  it('offers to monitor one without a Guardian, only when the Guardians of that very wallet were read', () => {
    const view = guardiansView([guardianRule(EVM_A, 'a', loan)], { wallets: [EVM_A, EVM_B, SOL_A] }), html = card(guardians(view), EVM_B); expect(text(html)).toContain('Health factor 1.9'); expect(html).toContain('Monitor position'); expect(html).not.toContain('Monitoring');
    for (const held of [guardians({ ...view, unread: [{ ...EVM_B, code: 'AUTOMATION_UNAVAILABLE' }] }), guardians({ ...view, wallets: [EVM_A] }), guardians(view, { read: false }), guardians(null), guardians(null, { off: true, code: 'AUTOMATIONS_NOT_ENABLED' })]) expect(card(held, EVM_B)).not.toContain('Monitor position');
  });
  it('keeps its line while nothing is known, so an answer moves nothing', () => { const html = card(guardians(null), EVM_A, null); expect(html).toMatch(/position[^>]*><span aria-hidden="true">\u00a0/); });
  it('is matched by wallet and position together', () => {
    const elsewhere = guardianView('LENDING', { id: guardianId('z'), scope: { kind: 'POSITION', network: 'ethereum', protocol: 'Aave V3', positionId: 'eip155:1:Aave V3', asset: null } }); expect(card(guardians(guardiansView([guardianRule(EVM_A, 'z', elsewhere)])))).toContain('Monitor position'); expect(walletKey(EVM_A)).not.toBe(walletKey(EVM_B)); expect(minutesAgo(5)).toBe(loan.report!.asOf);
  });
});
