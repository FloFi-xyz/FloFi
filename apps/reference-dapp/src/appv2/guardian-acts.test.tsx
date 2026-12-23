// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-POSITION-GUARDIAN-001: what a person does with a Guardian: saves the form, reads what it would find now, and prepares and opens its workflow. Hooks run in the repository's own
// harness; the server's answers are each test's.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { HookHarness } from '../test-utils/hook-harness';
import { GUARDIAN_METRICS } from '../automations/guardian';
import type { PreparedWorkflowView } from '../automations/views';
import { groupGuardians, walletKey } from '../domain/guardian-view';
import { EVM_A, EVM_B, guardianRule, guardiansView, guardianView, report, SOL_A, target, reading } from '../test-utils/guardian-fixture';
import type { Guardians } from '../state/guardians';
import type { GuardianOpener, Preparation } from './guardian-prepare';
import type { GuardianFormProps } from './guardian-form';

const f = vi.hoisted(() => ({ changed: vi.fn(), create: vi.fn(), edit: vi.fn(), prepare: vi.fn(), preview: vi.fn(), language: 'EN' as 'EN' | 'PT' }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
// The page's words, in the language of each test, without the provider's own hooks.
vi.mock('../i18n/locale', async () => { const { translate } = await import('../i18n/translate'); return { useLocale: () => ({ language: f.language, t: (key: string, ...values: unknown[]) => translate(f.language, key, ...values as never[]) }) }; });
vi.mock('next/navigation', () => ({ useSearchParams: () => null }));
vi.mock('../components/wallet-proof', () => ({ WalletProof: () => null }));
vi.mock('../state/portfolio-snapshot', () => ({ loadPortfolioSnapshot: () => new Promise(() => undefined) }));
vi.mock('../app/guardian-action', () => ({ changeGuardian: f.changed, guardianHistory: vi.fn(), createGuardian: f.create, editGuardian: f.edit, prepareGuardian: f.prepare }));
vi.mock('../app/guardian-reads', () => ({ previewGuardianNow: f.preview, guardiansSnapshot: vi.fn() }));
const { GuardianForm, NowLine, PREVIEW_DEBOUNCE_MS } = await import('./guardian-form');
const { PreparedPanel, PrepareActions, useGuardianPrepare } = await import('./guardian-prepare');
const { GuardiansSection } = await import('./guardians');

type Element = { readonly type: unknown; readonly props: Record<string, unknown> & { readonly children?: unknown } };
const all = (node: unknown): Element[] => Array.isArray(node) ? node.flatMap(all) : node && typeof node === 'object' && 'props' in node ? [node as Element, ...all((node as Element).props.children)] : [];
const words = (node: unknown): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(words).join('') : node && typeof node === 'object' && 'props' in node ? words((node as Element).props.children) : '';
let host: HookHarness;
/** The elements a component returns, and what it would draw with the same hooks. */
function mount(component: () => ReactNode) {
  const tree = () => host.render(() => { let value: unknown; const Tree = () => { value = component(); return null; }; renderToStaticMarkup(<Tree/>); return value; });
  return { tree, find: (test: (element: Element) => boolean) => all(tree()).find(test)!, button: (name: string) => all(tree()).find(element => element.type === 'button' && (words(element) === name || element.props['aria-label'] === name))! };
}
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
beforeEach(() => { host = new HookHarness(); f.language = 'EN'; vi.clearAllMocks(); vi.useFakeTimers(); vi.stubGlobal('requestAnimationFrame', () => 0); vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { hash: '', pathname: '/app/agents', search: '' } })); f.preview.mockReturnValue(new Promise(() => undefined)); });
afterEach(() => { host.unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('the form', () => {
  const change = vi.fn<Guardians['change']>(async work => work()), view = guardiansView([], { wallets: [EVM_A, EVM_B, SOL_A], metrics: GUARDIAN_METRICS });
  const form = (over: Partial<GuardianFormProps> = {}) => { const props = { guardians: { view, change, busy: false }, wallet: EVM_A, onClose: vi.fn(), onSaved: vi.fn(), ...over } as GuardianFormProps & { onSaved: ReturnType<typeof vi.fn> }, screen = mount(() => GuardianForm(props));
    const submit = async () => { (screen.find(element => element.type === 'form').props.onSubmit as (event: unknown) => void)({ preventDefault: () => undefined }); await flush(); };
    const said = () => all(screen.tree()).filter(element => element.props.role === 'alert').map(words).join(' '), pick = (name: string, value: string) => (screen.find(element => element.props.name === name && 'options' in element.props).props.onChange as (value: string) => void)(value);
    const type = (label: string, value: string) => (screen.find(element => element.type === 'input' && element.props['aria-label'] === label).props.onChange as (event: unknown) => void)({ currentTarget: { value } });
    return { ...screen, props, submit, said, pick, type }; };
  const ok = (...items: { address: string; ok?: boolean; code?: string }[]) => ({ ok: true, value: items.map(item => ({ namespace: 'eip155', ok: true, ruleId: 'r', code: null, ...item })) });
  it('creates what it shows, in the wallet on screen, and says it once', async () => {
    f.create.mockResolvedValue(ok(EVM_A)); const at = form(); at.type('Condition 1: Value', '1,8'); await at.submit();
    expect(f.create).toHaveBeenCalledTimes(1); const [settings, wallets, proposal] = f.create.mock.calls[0]!;
    expect(settings).toMatchObject({ type: 'LENDING', mode: 'NOTIFY', name: 'Loan Guardian', recipe: null, expression: { root: { metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.8' } } }); expect(wallets).toEqual([EVM_A]); expect(proposal).toMatch(/^[0-9a-f-]{36}$/); expect(at.props.onSaved).toHaveBeenCalledTimes(1);
  });
  it('sends nothing while a value is missing, and says at which field', async () => {
    const at = form(); at.type('Condition 1: Value', ''); expect(at.said()).toBe(''); await at.submit(); expect(f.create).not.toHaveBeenCalled(); expect(at.find(element => element.type === 'input' && element.props['aria-label'] === 'Condition 1: Value').props['aria-invalid']).toBe(true); expect(words(at.tree())).toContain('Enter a number.');
  });
  it('a wallet that refused is named, and trying again is the same act, not a second Guardian', async () => {
    f.create.mockResolvedValueOnce(ok(EVM_A, { address: EVM_B.address, ok: false, code: 'AUTOMATION_RULE_LIMIT' })).mockResolvedValue(ok(EVM_A, EVM_B)); const at = form();
    (at.find(element => 'chosen' in element.props && element.props.label === 'Wallets').props.onChange as (value: unknown) => void)([walletKey(EVM_A), walletKey(EVM_B)]); await at.submit();
    expect(at.props.onSaved).not.toHaveBeenCalled(); expect(at.said()).toMatch(/^0xb2b2…b2b2: This wallet reached its limit/); await at.submit(); expect(f.create.mock.calls[1]![2]).toBe(f.create.mock.calls[0]![2]); expect(at.props.onSaved).toHaveBeenCalledTimes(1);
    at.type('Condition 1: Value', '1.2'); await at.submit(); expect(f.create.mock.calls[2]![2]).not.toBe(f.create.mock.calls[0]![2]);
  });
  it('an edit goes from the version its owner saw; only after being told of another change does it take the newer one', async () => {
    const entry = (version: number) => groupGuardians(guardiansView([guardianRule(EVM_A, 'a', guardianView('LENDING'), { version })]))[0]!, guardians = { view, change, busy: false }; let now = entry(1);
    f.edit.mockResolvedValueOnce(ok({ address: EVM_A.address, ok: false, code: 'AUTOMATION_VERSION_CONFLICT' })).mockResolvedValue(ok(EVM_A)); const onSaved = vi.fn(), screen = mount(() => GuardianForm({ guardians, entry: now, onClose: vi.fn(), onSaved }));
    const submit = async () => { (screen.find(element => element.type === 'form').props.onSubmit as (event: unknown) => void)({ preventDefault: () => undefined }); await flush(); };
    screen.tree(); now = entry(2); await submit(); expect(f.edit.mock.calls[0]![0]).toMatchObject([{ version: 1 }]); expect(words(screen.tree())).toContain('This Guardian changed in the meantime. Try again.'); await submit(); expect(f.edit.mock.calls[1]![0]).toMatchObject([{ version: 2 }]); expect(onSaved).toHaveBeenCalled(); expect(f.create).not.toHaveBeenCalled();
  });
  it('reads the wallet once typing stops, one wallet after the other, and never again for a name or an interval', async () => {
    f.preview.mockResolvedValue({ ok: true, value: {} }); const at = form(); at.type('Condition 1: Value', '1.6'); at.type('Condition 1: Value', '1.7'); at.tree(); expect(f.preview).not.toHaveBeenCalled();
    vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS); await flush(); expect(f.preview).toHaveBeenCalledTimes(1); expect(f.preview.mock.calls[0]!.slice(0, 2)).toMatchObject([{ expression: { root: { value: '1.7' } } }, EVM_A]);
    at.type('Name', 'Mine'); at.pick('Check every', '60'); at.tree(); vi.advanceTimersByTime(5_000); await flush(); expect(f.preview).toHaveBeenCalledTimes(1);
  });
  it('what it finds now is figures, the rest a number, and a wallet that could not be read says why', () => {
    const found = (count: number, truth: 'TRUE' | 'FALSE' = 'FALSE') => ({ wallet: EVM_A, result: { ok: true as const, value: { guardian: guardianView('LENDING', { report: report(Array.from({ length: count }, (_, i) => target({ positionId: `p${i}`, readings: [reading('HEALTH_FACTOR', '1.4', truth)] })), { untracked: 2 }) }) } as never } });
    const draw = (reads: Parameters<typeof NowLine>[0]['reads']) => renderToStaticMarkup(<NowLine reads={reads}/>).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    expect(draw([found(1, 'TRUE')])).toBe('Aave V3 · Base Health factor 1.4 Met +2'); expect(draw([found(6)])).toMatch(/\+4$/); expect(draw([{ wallet: EVM_A, result: { ok: false, code: 'AUTOMATION_PRICE_CHECK_LIMITED' } }])).toBe('Too many readings of this wallet in the last hour. Try again later.');
    f.language = 'PT'; expect(draw([{ wallet: EVM_A, result: { ok: true, value: {} as never } }])).toBe('Nada encontrado agora');
  });
});

describe('a prepared workflow', () => {
  const item: Preparation = { key: 'k', owner: EVM_A, label: 'WETH/USDC · Uniswap V3 · Base', second: false, request: { from: 'RULE', ruleId: 'aut_' + 'a'.repeat(26), target: 'abcd1234' } };
  const made: PreparedWorkflowView = { recipe: 'REBALANCE', owner: EVM_A, network: 'base', command: { type: 'SOMETHING' } as never, stage: { step: 1, of: 2 }, steps: [{ EN: 'Remove all liquidity from WETH/USDC and collect the fees', PT: 'Retirar toda a liquidez de WETH/USDC e coletar as taxas' }],
    figures: [{ label: { EN: 'You get back', PT: 'Você recebe de volta' }, value: { EN: '1 WETH', PT: '1 WETH' }, kind: 'ESTIMATE' }, { label: { EN: 'Debt left', PT: 'Dívida restante' }, value: { EN: '≈ 0.15 WETH', PT: '≈ 0,15 WETH' }, kind: 'ESTIMATE' }], limits: ['GUARDIAN_LIMIT_STEP_2_LATER', 'GUARDIAN_LIMIT_COSTS_AT_SIMULATE'], observedAt: '2026-12-23T12:00:00.000Z' };
  const surface = (opener: GuardianOpener, items = [item]) => mount(() => { const prepare = useGuardianPrepare(opener); return <><b>{PrepareActions({ items, prepare, disabled: false })}</b><i>{PreparedPanel({ prepare, opener })}</i></>; });
  const opener = (over: Partial<GuardianOpener> = {}): GuardianOpener => ({ wallets: { evm: EVM_A.address.toUpperCase().replace('0X', '0x'), solana: null }, open: vi.fn(() => null), ...over });
  const press = async (element: Element) => { (element.props.onClick as () => void)(); await flush(); };
  it('is shown in steps and figures with its place in a rebalance, and opened as it was built', async () => {
    f.prepare.mockResolvedValue({ ok: true, value: made }); const at = opener(), screen = surface(at); await press(screen.button('Prepare workflow')); expect(f.prepare).toHaveBeenCalledWith({ namespace: 'eip155', address: EVM_A.address }, item.request);
    const shown = words(screen.tree()); for (const part of ['Step 1 of 2', 'Remove all liquidity from WETH/USDC and collect the fees', 'You get back≈ 1 WETH (Estimate)', 'Debt left≈ 0.15 WETH (Estimate)', 'Step 2 opens when the exit is confirmed.']) expect(shown).toContain(part); expect(shown).not.toContain('when you simulate');
    f.language = 'PT'; expect(words(screen.tree())).toContain('Etapa 1 de 2'); f.language = 'EN'; await press(screen.button('Open in Build')); expect(at.open).toHaveBeenCalledWith(made); expect(words(screen.tree())).toBe('Prepare workflow');
  });
  it('is not opened for another wallet: it says which one to connect', async () => {
    f.prepare.mockResolvedValue({ ok: true, value: made }); for (const wallets of [{ evm: EVM_B.address, solana: null }, { evm: null, solana: SOL_A.address }]) { host = new HookHarness(); const at = opener({ wallets }), screen = surface(at); await press(screen.button('Prepare workflow'));
      expect(words(screen.tree())).toContain('Connect wallet 0xa1a1…a1a1 to open it.'); expect(screen.button('Open in Build').props.disabled).toBe(true); await press(screen.button('Open in Build')); expect(at.open).not.toHaveBeenCalled(); }
  });
  it('stays, with the reason, while another workflow is being executed', async () => {
    f.prepare.mockResolvedValue({ ok: true, value: made }); const screen = surface(opener({ open: () => 'POSITION_WORKFLOW_EXECUTING' })); await press(screen.button('Prepare workflow')); await press(screen.button('Open in Build')); expect(words(screen.tree())).toContain('A workflow is being executed. Open this one when it ends.'); expect(screen.button('Open in Build')).toBeDefined();
  });
  it('asks which way when there is more than one, and sends the same request with it', async () => {
    f.prepare.mockResolvedValueOnce({ ok: false, code: 'GUARDIAN_PREPARE_CHOOSE_ASSET', detail: { choices: [{ asset: 'base:0x1', market: null, label: { EN: 'USDC', PT: 'USDC' }, detail: { EN: '120 USDC', PT: '120 USDC' } }] } }).mockResolvedValue({ ok: true, value: made });
    const screen = surface(opener()); await press(screen.button('Prepare workflow')); expect(words(screen.tree())).toContain('More than one token can do this. Choose one.'); await press(screen.button('USDC120 USDC')); expect(f.prepare.mock.calls[1]![1]).toEqual({ ...item.request, choice: { asset: 'base:0x1', market: null } }); expect(screen.button('Open in Build')).toBeDefined();
  });
  it('says why nothing was prepared, with what is missing, and asks which position first when there are several', async () => {
    f.prepare.mockResolvedValue({ ok: false, code: 'GUARDIAN_PREPARE_WALLET_SHORT', detail: { figures: [{ label: { EN: 'Missing', PT: 'Falta' }, value: { EN: '20 USDC', PT: '20 USDC' }, kind: 'EXACT' }] } }); const two = { ...item, key: 'k2', label: 'Another', second: true }, screen = surface(opener(), [item, two]);
    await press(screen.button('Prepare workflow')); expect(f.prepare).not.toHaveBeenCalled(); await press(screen.button('AnotherStep 2 of 2')); expect(f.prepare).toHaveBeenCalledTimes(1); const shown = words(screen.tree()); expect(shown).toContain('This wallet does not have enough of the token this needs.'); expect(shown).toContain('Missing20 USDC'); expect(screen.button('Open in Build')).toBeUndefined();
  });
  it('a late answer to one that was closed is not heard', async () => {
    let answer!: (value: unknown) => void; f.prepare.mockReturnValue(new Promise(resolve => { answer = resolve; })); const screen = surface(opener()); await press(screen.button('Prepare workflow')); await press(screen.button('Close')); answer({ ok: true, value: made }); await flush(); expect(words(screen.tree())).toBe('Prepare workflow');
  });
});

describe('the list', () => {
  const held = (over: Partial<Guardians> = {}): Guardians => ({ view: guardiansView([guardianRule(EVM_A, 'a', guardianView('LENDING'), { version: 3 }), guardianRule(EVM_B, 'b', guardianView('LENDING'), { version: 5 })], { metrics: GUARDIAN_METRICS }), read: true, code: null, off: false, busy: false, refresh: vi.fn(), change: async work => work(), ...over });
  const section = (guardians: () => Guardians) => mount(() => GuardiansSection({ context: { wallets: { evm: EVM_A.address, solana: null }, open: () => null, owner: EVM_A as never }, guardians: guardians() })), forms = (tree: unknown) => all(tree).filter(element => element.type === GuardianForm).length;
  it('a form that was open ends with the account it was for: nothing typed in it reaches the next one', () => {
    let now = held(); const screen = section(() => now); (screen.find(element => element.type === 'button' && words(element) === 'New Guardian').props.onClick as () => void)(); expect(forms(screen.tree())).toBe(1);
    now = held({ view: null, read: false }); expect(forms(screen.tree())).toBe(0); now = held(); expect(forms(screen.tree())).toBe(0);
  });
  it('asks once before it deletes, and then in every wallet of that Guardian, each from the version its owner saw', async () => {
    const screen = section(() => held()), row = screen.find(element => typeof element.type === 'function' && 'entry' in element.props), inside = new HookHarness(), draw = () => inside.render(() => { let value: unknown; const Tree = () => { value = (row.type as (props: unknown) => unknown)(row.props); return null; }; renderToStaticMarkup(<Tree/>); return value; });
    const press = async (name: string, last = false) => { const found = all(draw()).filter(element => element.type === 'button' && words(element) === name); (found.at(last ? -1 : 0)!.props.onClick as () => void)(); await flush(); };
    f.changed.mockResolvedValue({ ok: true, value: [{ namespace: 'eip155', address: EVM_B.address, ok: false, ruleId: 'r', code: 'AUTOMATION_VERSION_CONFLICT' }] }); await press('Delete'); expect(f.changed).not.toHaveBeenCalled(); expect(words(draw())).toContain('Delete this Guardian?'); await press('Cancel'); expect(words(draw())).not.toContain('Delete this Guardian?');
    await press('Delete'); await press('Delete'); expect(f.changed).toHaveBeenCalledWith([expect.objectContaining({ address: EVM_A.address, version: 3 }), expect.objectContaining({ address: EVM_B.address, version: 5 })], 'DELETE'); expect(words(draw())).toContain('0xb2b2…b2b2: This Guardian changed in the meantime. Try again.');
  });
});
