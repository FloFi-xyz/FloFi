// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-POSITION-GUARDIAN-001 (P09, P17): the Guardian cards of the chat, pressed as their owner would. Doubles only: the page's list of Guardians and the server actions. The values, the
// wallets and the versions that are sent are the ones on the card.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import type { GuardianChangeView, GuardiansView } from '../automations/views';
import type { GuardianCard, GuardianCardRecord, GuardianDraftCard, GuardianThen } from '../domain/guardian-card';
import { guardianSettings, type GuardianSettings } from '../domain/guardian-view';
import { guardianPreset } from '../automations/guardian';
import { EVM_A, EVM_B, guardianId, guardianRule, guardiansView, guardianView, ruleId, SOL_A } from '../test-utils/guardian-fixture';
import { HookHarness } from '../test-utils/hook-harness';
import { portuguese } from '../i18n/pt';

const f = vi.hoisted(() => ({ held: null as unknown as Record<string, unknown>, create: vi.fn(), edit: vi.fn(), change: vi.fn(), language: 'EN' }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks, useId: () => 'card' }));
vi.mock('../app/guardian-action', () => ({ createGuardian: f.create, editGuardian: f.edit, changeGuardian: f.change }));
vi.mock('../state/guardians', () => ({ useGuardians: () => f.held }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ language: f.language, t: (value: string, ...args: unknown[]) => (f.language === 'PT' ? portuguese[value] ?? value : value).replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)])) }) }));
vi.mock('./wallet-proof', () => ({ WalletProof: ({ namespace }: { namespace: string }) => `VERIFY ${namespace}` }));
const { GuardianCards } = await import('./copilot-guardian-card');

type Element = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
/** The tree as the browser would have it: each component called in its place. */
const drawn = (node: ReactNode): ReactNode => Array.isArray(node) ? node.map(drawn) : !isValidElement(node) ? node : typeof node.type === 'function' ? drawn((node.type as (props: unknown) => ReactNode)(node.props)) : { ...node, props: { ...(node as Element).props, children: drawn((node as Element).props.children) } } as ReactNode;
const all = (node: ReactNode): Element[] => Array.isArray(node) ? node.flatMap(all) : isValidElement(node) ? [node as Element, ...all((node as Element).props.children)] : [];
const text = (node: ReactNode): string => Array.isArray(node) ? node.map(text).join(' ') : isValidElement(node) ? text((node as Element).props.children) : node == null || typeof node === 'boolean' ? '' : String(node);
let host: HookHarness, records: readonly GuardianCardRecord[], said: { ids: readonly string[]; text: string }[], chosen: GuardianThen[];
const show = (owner: typeof EVM_A | null = EVM_A) => host.render(() => drawn(<GuardianCards records={records} owner={owner as never} proof={{} as never} disabled={false} onChoose={then => chosen.push(then)}
  onChange={(id, card, saved) => { records = records.flatMap(record => record.proposalId !== id ? [record] : card ? [{ ...record, card }] : []); if (saved) said.push(saved); }}/>));
const button = (label: string, owner?: typeof EVM_A | null) => all(show(owner)).find(node => node.type === 'button' && text(node).includes(label))!;
const press = async (label: string) => { await (button(label).props.onClick as () => unknown)(); for (let i = 0; i < 6; i++) await Promise.resolve(); };
const inputs = () => all(show()).filter(node => node.type === 'input' && node.props.type !== 'checkbox'), checks = () => all(show()).filter(node => node.type === 'input' && node.props.type === 'checkbox');
const type = (at: number, value: string) => { (inputs()[at]!.props.onChange as (event: unknown) => void)({ target: { value } }); };
const holding = (view: GuardiansView, over: Record<string, unknown> = {}) => { f.held = { view, read: true, code: null, off: false, busy: false, refresh: vi.fn(), change: (work: () => Promise<unknown>) => work(), ...over }; };
const answer = (...items: readonly (readonly [wallet: typeof EVM_A, rule: string | null, code?: string])[]) => ({ ok: true, value: items.map(([wallet, rule, code]) => ({ ...wallet, ok: rule !== null, ruleId: rule, code: code ?? null })) as GuardianChangeView });
const settings = (over: Partial<GuardianSettings> = {}): GuardianSettings => ({ name: 'Loan Guardian · Aave V3', type: 'LENDING', mode: 'NOTIFY', scope: { kind: 'WALLET', networks: [], protocols: ['Aave V3'], assets: [] }, ...guardianPreset('LENDING', { aave: true }), recipe: null, timezone: 'America/Sao_Paulo', telegram: true, ...over });
const put = (card: GuardianCard) => { records = [{ proposalId: 'a'.repeat(26), key: 'k', card }]; };
const draft = (over: Partial<GuardianDraftCard> = {}): GuardianDraftCard => ({ kind: 'DRAFT', settings: settings(), wallets: [EVM_A, EVM_B], starts: 'ALL', whole: settings().scope, wholeName: 'Aave V3', places: [], ...over });

beforeEach(() => { host = new HookHarness(); vi.resetAllMocks(); f.language = 'EN'; said = []; chosen = []; holding(guardiansView([], { wallets: [EVM_A, EVM_B, SOL_A] })); });
afterEach(() => host.unmount());

describe('a new Guardian', () => {
  it('shows each value as a starting point its owner can change, offers the wallets it can be in, and creates it with what is on the card', async () => {
    put(draft({ wallets: [EVM_A] }));
    expect(inputs().map(node => node.props.value)).toEqual(['1.5', '15', '6']);
    expect(text(show()).match(/Starting point/g)).toHaveLength(3);
    // Solana has no Aave, so its wallet is not offered.
    expect(all(show()).filter(node => node.type === 'code').map(text)).toEqual([expect.stringMatching(/^0xa1/), expect.stringMatching(/^0xb2/)]);
    type(0, '1,8'); expect(text(show())).toContain('Health factor is below 1.8'); expect(inputs()[0]!.props.value).toBe('1,8');
    f.create.mockResolvedValue(answer([EVM_A, ruleId('a')]));
    await press('Create');
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ mode: 'NOTIFY', expression: expect.objectContaining({ root: expect.objectContaining({ metric: 'HEALTH_FACTOR', value: '1.8' }) }) }), [EVM_A], 'a'.repeat(26));
    expect(said).toEqual([{ ids: [ruleId('a')], text: 'Guardian created: Loan Guardian · Aave V3. Health factor is below 1.8.' }]); expect(records).toEqual([]);
  });
  it('waits while a value is none, and says so on the field', () => {
    put(draft());
    for (const wrong of ['', 'abc', '-1', '1.2.3']) { type(0, wrong); expect(button('Create').props.disabled, wrong).toBe(true); expect(inputs()[0]!.props['aria-invalid']).toBe(true); expect(inputs()[0]!.props.value).toBe(wrong); }
    type(0, '1.4'); expect(button('Create').props.disabled).toBe(false);
  });
  it('in two wallets, when one refuses: says which and why, keeps the values, and asks again under the same id for what is missing', async () => {
    put(draft()); f.create.mockResolvedValueOnce(answer([EVM_A, ruleId('a')], [EVM_B, null, 'AUTOMATION_RULE_LIMIT']));
    await press('Create');
    expect(said).toEqual([{ ids: [ruleId('a')], text: 'Loan Guardian · Aave V3: Created in 1 of 2 wallets.' }]);
    const after = text(show()); expect(after).toContain('This wallet reached its limit of automations and Guardians.'); expect(after).toMatch(/0xb2/);
    expect(inputs().every(node => node.props.disabled)).toBe(true);
    f.create.mockResolvedValueOnce(answer([EVM_A, ruleId('a')], [EVM_B, ruleId('b')]));
    await press('Try again');
    expect(f.create.mock.calls[1]).toEqual(f.create.mock.calls[0]); expect(records).toEqual([]); expect(said.at(-1)!.text).toMatch(/^Guardian created: Loan Guardian · Aave V3\. /);
  });
  it('of two created from one message, each says which it is, in both languages', async () => {
    const under = (value: string) => ({ version: 1, checkEveryMinutes: 15, root: { op: 'IS', id: 'c1', metric: 'HEALTH_FACTOR', comparison: 'LT', value, subject: { position: 'EACH' } } }) as never;
    for (const [language, first, second] of [['EN', 'Guardian created: Loan Guardian · Aave V3. Health factor is below 1.4.', 'Guardian created: Loan Guardian · Aave V3. Health factor is below 1.8.'], ['PT', 'Guardian criado: Loan Guardian · Aave V3. Fator de saúde está abaixo de 1,4.', 'Guardian criado: Loan Guardian · Aave V3. Fator de saúde está abaixo de 1,8.']] as const) {
      f.language = language; said = []; f.create.mockResolvedValue(answer([EVM_A, ruleId('a')])); records = ['a', 'b'].map((letter, at) => ({ proposalId: letter.repeat(26), key: 'k', card: draft({ wallets: [EVM_A], settings: settings({ expression: under(at ? '1.8' : '1.4') }) }) }));
      for (const label of language === 'EN' ? ['Create', 'Create'] : ['Criar', 'Criar']) await press(label); expect(said.map(item => item.text)).toEqual([first, second]); expect(records).toEqual([]);
    }
  });
  it('each change names the account of the page, when the chat gives it, and nothing else of what is sent differs', async () => {
    const shown = (card: GuardianCard) => host.render(() => drawn(<GuardianCards records={[{ proposalId: 'a'.repeat(26), key: 'k', card }]} owner={EVM_A as never} disabled={false} scope="page" onChoose={() => undefined} onChange={() => undefined}/>)), held = guardianRule(EVM_A, 'a', guardianView('LENDING'));
    f.create.mockResolvedValue(answer([EVM_A, ruleId('a')])); f.change.mockResolvedValue(answer([EVM_A, ruleId('a')])); f.edit.mockResolvedValue(answer([EVM_A, ruleId('a')])); holding(guardiansView([held], { wallets: [EVM_A] })); const click = async (card: GuardianCard, label: string) => { host.unmount(); host = new HookHarness(); await (all(shown(card)).find(node => node.type === 'button' && text(node).includes(label))!.props.onClick as () => unknown)(); };
    await click(draft({ wallets: [EVM_A] }), 'Create'); expect(f.create.mock.calls[0]!.slice(1)).toEqual([[EVM_A], 'a'.repeat(26), 'page']);
    await click({ kind: 'CHANGE', change: 'PAUSE', items: [{ id: guardianId('a'), name: 'Loan', detail: '' }], chosen: [guardianId('a')] } as never, 'Pause'); expect(f.change.mock.calls[0]!.slice(1)).toEqual(['PAUSE', 'page']);
    await click({ kind: 'EDIT', id: guardianId('a'), settings: settings() } as never, 'Save'); expect(f.edit.mock.calls[0]!.at(-1)).toBe('page');
  });
  it('one that reads no wallet yet asks for the proof and creates nothing', () => {
    holding(guardiansView([], { wallets: [] })); put(draft({ wallets: [] }));
    expect(text(show())).toContain('VERIFY eip155'); expect(button('Create').props.disabled).toBe(true);
  });
  it('of several pools starts in none: choosing one names it and its wallet', () => {
    const place = (id: number, wallet: typeof EVM_A) => ({ label: `WETH/USDC · Uniswap V3 · Base`, wallet, scope: { kind: 'POSITION' as const, network: 'base', protocol: 'Uniswap V3', positionId: `eip155:8453:Uniswap V3:${id}`, asset: null } });
    put(draft({ choose: true, wallets: [], places: [place(1, EVM_A), place(2, EVM_B)], settings: settings({ type: 'LIQUIDITY', scope: { kind: 'WALLET', networks: [], protocols: [], assets: [] }, ...guardianPreset('LIQUIDITY') }), whole: { kind: 'WALLET', networks: [], protocols: [], assets: [] } }));
    expect(button('Create').props.disabled).toBe(true);
    (all(show()).find(node => node.type === 'select')!.props.onChange as (event: unknown) => void)({ target: { value: '1' } });
    expect(records[0]!.card).toMatchObject({ wallets: [EVM_B], settings: { scope: { positionId: 'eip155:8453:Uniswap V3:2' } } }); expect(records[0]!.card).not.toHaveProperty('choose');
    expect(button('Create').props.disabled).toBe(false);
  });
  it('turned into one that prepares shows what it prepares as values too, and in Portuguese', () => {
    put(draft()); f.language = 'PT';
    (all(show()).filter(node => node.type === 'select').at(-1)!.props.onChange as (event: unknown) => void)({ target: { value: 'PREPARE:REPAY' } });
    expect(records[0]!.card).toMatchObject({ settings: { mode: 'PREPARE', recipe: { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '2' } } } });
    expect(text(show())).toContain('Até o fator de saúde'); expect(text(show())).toContain('Ponto de partida'); expect(button('Criar')).toBeTruthy();
  });
});

describe('a saved Guardian', () => {
  const rules = [guardianRule(EVM_A, 'a', guardianView('LENDING'), { version: 7 }), guardianRule(EVM_B, 'b', guardianView('LENDING'), { version: 2 })];
  it('goes from 1.5 to 1.8 in both wallets, each from the version on screen, with everything else as it was', async () => {
    holding(guardiansView(rules)); const now = guardianSettings({ rules })!;
    put({ kind: 'EDIT', id: guardianId('a'), settings: { ...now, expression: { ...now.expression, root: { ...now.expression.root, value: '1.8' } as never } } });
    expect(text(show())).toContain('Health factor is below 1.5'); expect(text(show())).toContain('Health factor is below 1.8');
    f.edit.mockResolvedValue(answer([EVM_A, ruleId('a')], [EVM_B, ruleId('b')]));
    await press('Save');
    expect(f.edit).toHaveBeenCalledWith([{ ...EVM_A, ruleId: ruleId('a'), version: 7 }, { ...EVM_B, ruleId: ruleId('b'), version: 2 }], { ...now, expression: { ...now.expression, root: { ...now.expression.root, value: '1.8' } } });
    expect(said).toEqual([{ ids: [guardianId('a')], text: 'Saved.' }]);
  });
  it('says every other thing saving would change: a new number that also makes it notify, prepare or write to Telegram, or a card drawn before its owner changed it elsewhere', async () => {
    const quiet = [guardianRule(EVM_A, 'a', guardianView('LENDING', { mode: 'MONITOR' }), { version: 7, telegramEnabled: false })], now = guardianSettings({ rules: quiet })!, lower = { ...now.expression, root: { ...now.expression.root, value: '1.8' } as never };
    holding(guardiansView(quiet)); put({ kind: 'EDIT', id: guardianId('a'), settings: { ...now, expression: lower } }); expect(text(show())).not.toMatch(/→/);
    put({ kind: 'EDIT', id: guardianId('a'), settings: { ...now, expression: lower, mode: 'PREPARE', recipe: { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '2' } }, telegram: true } as GuardianSettings });
    expect(text(show())).toMatch(/What it does\s+Only record → Prepare a workflow/); expect(text(show())).toMatch(/Workflow\s+— → Repay the loan/); expect(text(show())).toMatch(/Also on Telegram\s+no → yes/);
    f.language = 'PT'; expect(text(show())).toMatch(/O que ele faz\s+Só registrar → Preparar um fluxo/);
  });
  it('marks the new values nobody gave, and only those, until its owner types one', () => {
    holding(guardiansView(rules)); put({ kind: 'EDIT', id: guardianId('a'), settings: guardianSettings({ rules })!, starts: ['is:c1'] });
    expect(text(show()).match(/Starting point/g)).toHaveLength(1); type(0, '1.9'); expect(text(show())).not.toContain('Starting point');
  });
  it('that changed in the meantime is not overwritten, and the card says why', async () => {
    holding(guardiansView(rules)); put({ kind: 'EDIT', id: guardianId('a'), settings: guardianSettings({ rules })! });
    f.edit.mockResolvedValue(answer([EVM_A, ruleId('a')], [EVM_B, null, 'AUTOMATION_VERSION_CONFLICT']));
    await press('Save');
    expect(text(show())).toContain('This Guardian changed in the meantime. Try again.'); expect(said).toEqual([{ ids: [guardianId('a')], text: 'Saved in 1 of 2 wallets.' }]); expect(records).toHaveLength(1);
  });
  it('every pool Guardian is paused at once, across wallets, and only the marked ones', async () => {
    const pools = [guardianRule(EVM_A, 'c', guardianView('LIQUIDITY', { id: guardianId('c') }), { version: 4 }), guardianRule(EVM_B, 'd', guardianView('LIQUIDITY', { id: guardianId('c') }), { version: 5 }), guardianRule(SOL_A, 'e', guardianView('LIQUIDITY', { id: guardianId('e') }), { version: 6 }), guardianRule(EVM_A, 'f', guardianView('LIQUIDITY', { id: guardianId('f') }))];
    const items = ['c', 'e', 'f'].map(letter => ({ id: guardianId(letter), name: `Pools ${letter}`, detail: null }));
    holding(guardiansView(pools)); put({ kind: 'CHANGE', change: 'PAUSE', items, chosen: items.map(item => item.id) });
    (checks()[2]!.props.onChange as (event: unknown) => void)({ target: { checked: false } });
    f.change.mockResolvedValue(answer([EVM_A, ruleId('c')], [EVM_B, ruleId('d')], [SOL_A, null, 'AUTOMATION_UNAVAILABLE']));
    await press('Pause');
    expect(f.change).toHaveBeenCalledWith([{ ...EVM_A, ruleId: ruleId('c'), version: 4 }, { ...EVM_B, ruleId: ruleId('d'), version: 5 }, { ...SOL_A, ruleId: ruleId('e'), version: 6 }], 'PAUSE');
    expect(said.at(-1)!.text).toBe('Paused in 2 of 3.'); expect(text(show())).toContain('Guardians are unavailable right now. Try again in a moment.');
  });
  it('none marked, or a list not read yet, has no button to press', () => {
    const items = [{ id: guardianId('a'), name: 'My loan', detail: null }]; holding(guardiansView(rules));
    put({ kind: 'CHANGE', change: 'DELETE', items, chosen: [] }); expect(button('Delete').props.disabled).toBe(true);
    holding(null as never, { view: null, read: false }); put({ kind: 'CHANGE', change: 'DELETE', items, chosen: [guardianId('a')] }); expect(button('Delete').props.disabled).toBe(true);
    expect(text(show())).toContain('My loan'); expect(f.change).not.toHaveBeenCalled();
  });
});

it('the other markets a condition compares with are on the card, which its sentence does not say', () => {
  const expression = (networks: readonly string[], minTvlUsd: string | null) => ({ version: 1 as const, checkEveryMinutes: 60, root: { op: 'IS' as const, id: 'c1', metric: 'BETTER_APY' as const, comparison: 'GTE' as const, value: '2', market: { networks, minTvlUsd } } }), all = settings().scope;
  const yields = (networks: readonly string[], minTvlUsd: string | null, starts: GuardianDraftCard['starts'] = []) => put(draft({ starts, settings: settings({ type: 'YIELD', scope: all, expression: expression(networks, minTvlUsd) }) }));
  yields(['base', 'solana'], '10000000', ['tvl']); expect(text(show())).toContain('Base, Solana'); expect(text(show())).toContain('$10,000,000'); expect(text(show()).match(/Starting point/g)).toHaveLength(1);
  // The usual one needs no line of its own.
  yields([], null); expect(text(show())).not.toMatch(/Markets|Minimum TVL/);
});
it('a choice is a button that hands over exactly what it says', async () => {
  const then: GuardianThen = { op: 'PREPARE', owner: EVM_A, request: { from: 'RULE', ruleId: ruleId('a'), target: '0a0b0c0d', choice: { asset: 'base:native', market: null } } };
  put({ kind: 'PICK', items: [{ label: '1,500 USDC', detail: 'Health factor after 2', then }] });
  expect(text(show())).toContain('Health factor after 2'); await press('1,500 USDC');
  expect(chosen).toEqual([then]);
});

describe('a Guardian of an allocation, from the chat', () => {
  const target = [{ coin: 'BTC' as const, bps: 5_000 }, { coin: 'ETH' as const, bps: 5_000 }], schedule = { frequency: 'MONTHLY' as const, weekday: null, time: '09:00', monthDays: [1] };
  const scope = (...wallets: readonly (typeof EVM_A | typeof SOL_A)[]) => ({ kind: 'PORTFOLIO' as const, wallets, target, only: false }), own = (over: Partial<GuardianSettings> = {}): GuardianSettings => ({ name: 'Allocation Guardian · 50% BTC, 50% ETH', type: 'ALLOCATION', mode: 'NOTIFY', scope: scope(EVM_A, SOL_A), ...guardianPreset('ALLOCATION'), recipe: null, schedule, timezone: 'UTC', telegram: true, ...over });
  const { timezone, telegram: _telegram, name, type: _type, ...block } = own(); void [_telegram, _type];
  const saved = (over: Parameters<typeof guardianRule>[3] = {}) => guardianRule(EVM_A, 'p', guardianView('ALLOCATION', { ...block, id: guardianId('p') }), { name, timezone, ...over });
  const card = (over: Partial<GuardianSettings> = {}) => draft({ settings: own(over), whole: scope(EVM_A, SOL_A), wallets: [EVM_A], starts: [] }), as = () => all(show()).find(node => node.type === 'select')!;
  it('changes the one that is running, and keeps the wallet it lives in while that one is chosen', async () => {
    holding(guardiansView([saved()], { wallets: [EVM_A, SOL_A] })); put(card()); expect(button('Save')).toBeDefined(); expect(as().props.value).not.toBe('');
    const own = checks().find(node => node.props.disabled); expect(own?.props.checked).toBe(true); (as().props.onChange as (event: unknown) => void)({ target: { value: '' } }); expect(button('Create')).toBeDefined(); expect(checks().some(node => node.props.disabled)).toBe(false);
  });
  it('never puts it into a paused one by itself, and says which is paused', () => {
    holding(guardiansView([saved({ state: 'PAUSED' })], { wallets: [EVM_A, SOL_A] })); put(card()); expect(as().props.value).toBe(''); expect(button('Create')).toBeDefined(); expect(text(as())).toContain('· Paused');
  });
  it('says when saving would write to Telegram again', () => {
    holding(guardiansView([saved({ telegramEnabled: false })], { wallets: [EVM_A, SOL_A] })); put(card()); expect(text(show())).toMatch(/Also on Telegram\s+no → yes/);
  });
});
