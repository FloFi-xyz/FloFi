// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-UNIVERSAL-ONRAMP-001: the Add funds dialog: when PIX may be pressed, what a purchase says at each of its states, and that a purchase left under way is there again. The server, the provider and React's scheduler are doubles.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { PRIVY_MOONPAY, rampProvider } from '../ramp/providers';
import type { RampOverview, RampView } from '../ramp/views';
import { HookHarness } from '../test-utils/hook-harness';

const f = vi.hoisted(() => ({ language: 'PT' as 'EN' | 'PT', addFunds: 'OFFERED' as 'OFFERED' | 'STOPPED' | undefined, signedIn: true, overview: null as unknown, quote: 'AVAILABLE', quotes: [] as unknown[], started: [] as unknown[], opened: 0, refreshed: 0, popup: true }));
vi.mock('react', async original => { const { hookMocks } = await import('../test-utils/hook-harness');
  return { ...await original<typeof import('react')>(), ...hookMocks, useId: () => 'id', useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read() }; });
vi.mock('react-dom', async original => ({ ...await original<typeof import('react-dom')>(), createPortal: (node: ReactNode) => node }));
vi.mock('../i18n/locale', async original => { const actual = await original<typeof import('../i18n/locale')>();
  return { ...actual, useLocale: () => ({ language: f.language, t: (text: string, ...values: (string | number)[]) => actual.translate(f.language, text, ...values) }) }; });
vi.mock('../accounts/privy-context', () => ({ useFloFiPrivy: () => PRIVY }));
vi.mock('../state/product-bootstrap', () => ({ useProductBootstrap: () => ({ conversationScope: 'scope', addFunds: f.addFunds, accountPresence: { accounts: true, signedIn: f.signedIn } }) }));
vi.mock('./portfolio-store', () => ({ revalidatePortfolio: () => { f.refreshed += 1; } }));
vi.mock('../ramp/privy-moonpay', async original => ({ ...await original<typeof import('../ramp/privy-moonpay')>(), createPrivyRamp: () => ({ status: async () => null }) }));
vi.mock('../app/ramp-action', () => ({ rampOverview: async () => ({ ok: true, value: f.overview }), startRamp: vi.fn(), bindRamp: vi.fn(), cancelRamp: vi.fn(), reportRamp: vi.fn() }));
const PRIVY = vi.hoisted(() => ({ ready: true, authenticated: true, getAccessToken: async () => 'token' }));
vi.mock('../state/add-funds', async original => ({ ...await original<typeof import('../state/add-funds')>(), paymentWindow: () => { f.opened += 1; return f.popup ? { go: () => undefined, close: () => undefined } : null; },
  quoteOf: async (_: unknown, asked: unknown) => { f.quotes.push(asked); return { status: f.quote }; }, startPurchase: async (...given: unknown[]) => { f.started.push(given); return { view: purchase({ state: 'AWAITING_PAYMENT', reference: 'ses-1' }), url: 'https://buy.moonpay.com/?s=1' }; } }));
const { AddFunds, FundsStatus, stateText } = await import('./add-funds'), { closeAddFunds, learnRamps, openAddFunds } = await import('../state/add-funds');

const known = rampProvider(PRIVY_MOONPAY)!, EVM = `0x${'1'.repeat(40)}`, OTHER = `0x${'2'.repeat(40)}`;
function purchase(over: Partial<RampView> = {}): RampView { return { id: `ramp_${'a'.repeat(26)}`, provider: known.id, test: false, fiat: 'BRL', amount: '500.00', method: 'PIX', route: known.routes[0]!, wallet: EVM, state: 'PAID', reference: 'ses-1', received: null, tx: null, code: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...over } as RampView; }
const overview = (over: Partial<RampOverview> = {}): RampOverview => ({ providers: [{ id: known.id, name: known.name, fiat: known.fiat, methods: known.methods, routes: known.routes, test: false }], appId: 'app', wallets: [{ ecosystem: 'evm', address: EVM }, { ecosystem: 'evm', address: OTHER }], operations: [], ...over } as unknown as RampOverview);
type Props = Record<string, unknown>;
const elements = (node: ReactNode): ReactElement<Props>[] => Array.isArray(node) ? node.flatMap(elements) : isValidElement<Props>(node) ? [node, ...elements(node.props.children as ReactNode)] : [];
const textOf = (node: ReactNode): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join('') : isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : '';
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** The dialog as it is on screen; the part that draws one purchase is its own component and is drawn too. */
async function shown(connected: string | null = EVM) {
  const outer = new HookHarness(), own = new HookHarness(), parts = new HookHarness();
  const draw = () => { const portal = outer.render(() => AddFunds({ host: {} as HTMLElement, evm: connected, solana: null })) as ReactElement<Props> | null; if (!portal) return null;
    const tree = own.render(() => (portal.type as (props: unknown) => ReactNode)(portal.props)), inner = elements(tree).find(item => typeof item.type === 'function' && (item.type as { name: string }).name === 'Purchase');
    return [tree, inner ? parts.render(() => (inner.type as (props: unknown) => ReactNode)(inner.props)) : null] as ReactNode; };
  const settle = async (ms = 0) => { for (let times = 0; times < 4; times++) { draw(); await wait(times ? 0 : ms); } return draw(); };
  const all = async (ms = 0) => elements(await settle(ms));
  return { all, text: async (ms = 0) => textOf(await settle(ms)), button: async (name: string, ms = 0) => (await all(ms)).find(item => (item.type === 'button' || item.type === 'a') && textOf(item).includes(name)), gone: () => draw() === null };
}
beforeEach(() => { vi.useFakeTimers(); Object.assign(f, { language: 'PT', addFunds: 'OFFERED', signedIn: true, overview: overview(), quote: 'AVAILABLE', quotes: [], started: [], opened: 0, refreshed: 0, popup: true });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { origin: 'https://flofi.invalid' } })); vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false })); vi.stubGlobal('navigator', { onLine: true }); });
afterEach(() => { closeAddFunds(); learnRamps('scope', { overview: null, failure: null, pages: {}, arrived: null }); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('Add funds', () => {
  it('is nowhere where no provider is on, or nobody is signed in', async () => {
    openAddFunds(); f.addFunds = undefined; expect((await shown()).gone()).toBe(true); f.addFunds = 'OFFERED'; f.signedIn = false; expect((await shown()).gone()).toBe(true);
  });
  it('can be paid only after the provider said that it takes PIX for exactly this purchase', async () => {
    openAddFunds({ amount: '1000', routeId: 'base-usdc' }); const view = await shown();
    expect((await view.all()).find(item => item.type === 'input')!.props.value).toBe('1000'); expect((await view.button('Consultando PIX'))!.props.disabled).toBe(true); expect(f.quotes).toEqual([]);
    const pay = (await view.button('com PIX', 700))!; expect(textOf(pay).replace('\u00a0', ' ')).toBe('Pagar R$ 1.000,00 com PIX'); expect(pay.props.disabled).toBe(false); expect(f.quotes).toMatchObject([{ amount: '1000', routeId: 'base-usdc', wallet: EVM }]);
  });
  it('offers nothing else in the place of PIX', async () => {
    f.quote = 'NOT_OFFERED'; openAddFunds({ amount: '50', routeId: null }); const view = await shown(); await view.text(); const text = await view.text(700);
    expect(text).toContain('O PIX não está disponível para esta compra agora.'); expect(text).not.toMatch(/cart[ãa]o|boleto|Apple|Google/i); expect((await view.button('com PIX'))!.props.disabled).toBe(true);
  });
  it('opens the payment in the press itself, and says so when the browser refuses it', async () => {
    openAddFunds({ amount: '50', routeId: null }); const view = await shown(); await view.text(700); const submit = async () => { ((await view.all()).find(item => item.type === 'form')!.props.onSubmit as (event: unknown) => void)({ preventDefault: () => undefined }); };
    f.popup = false; await submit(); expect(await view.text()).toContain('Permita pop-ups'); expect(f.started).toEqual([]);
    f.popup = true; await submit(); expect(await view.text()).toContain('Pague na página da MoonPay.'); expect(f.started).toHaveLength(1); expect((await view.button('Abrir a MoonPay'))!.props).toMatchObject({ href: 'https://buy.moonpay.com/?s=1', rel: 'noopener noreferrer' });
  });
  it('takes the connected wallet first, and lets another of the account be chosen', async () => {
    openAddFunds(); const selects = (await (await shown(OTHER)).all()).filter(item => item.type === 'select'); expect(selects).toHaveLength(2); expect(selects[1]!.props.value).toBe(OTHER);
    f.overview = overview({ wallets: [] }); openAddFunds({ amount: '50', routeId: null }); const none = await shown(); expect(await none.text(700)).toContain('Nenhuma carteira Base está vinculada'); expect(f.quotes).toEqual([]);
  });
  it('comes back to a purchase that was left under way, and refreshes the balances once it arrives', async () => {
    f.overview = overview({ operations: [purchase()] }); openAddFunds(); const view = await shown(); expect(await view.text()).toContain('Pagamento confirmado. Aguardando a chegada dos fundos.'); expect(await view.text()).not.toMatch(/recebidos/);
    f.overview = overview({ operations: [purchase({ state: 'DELIVERED', received: '88000000', tx: '0x1' })] }); const text = await view.text(5_100); expect(text).toContain('88 USDC recebidos na Base.'); expect(f.refreshed).toBe(1); await view.text(60_000); expect(f.refreshed).toBe(1);
  });
  it('where it was stopped, shows what there is and starts nothing', async () => {
    f.addFunds = 'STOPPED'; f.overview = overview({ providers: [], operations: [purchase()] }); openAddFunds(); const view = await shown(); expect(await view.text()).toContain('Aguardando a chegada dos fundos.');
    f.overview = overview({ providers: [] }); learnRamps('scope', { overview: null, failure: null, pages: {}, arrived: null }); openAddFunds(); const none = await shown(); expect(await none.text()).toContain('Adicionar fundos não está disponível agora.'); expect(f.quotes).toEqual([]);
  });
  it('keeps the payment page through a reload, and a page that is not MoonPay’s is no link', async () => {
    const open = purchase({ state: 'AWAITING_PAYMENT' }), kept = new Map<string, string>([[`flofi.ramp.page.${open.id}`, 'https://buy.moonpay.com/?s=9']]); vi.stubGlobal('window', Object.assign(window, { sessionStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: () => undefined, removeItem: () => undefined } }));
    f.overview = overview({ operations: [open] }); openAddFunds(); expect((await (await shown()).button('Abrir a MoonPay'))!.props.href).toBe('https://buy.moonpay.com/?s=9');
    kept.set(`flofi.ramp.page.${open.id}`, 'javascript:alert(1)'); openAddFunds(); const view = await shown(); expect(await view.button('Abrir a MoonPay')).toBeUndefined(); expect(await view.text()).toContain('Já pagou? Não cancele.');
  });
  it('lets a purchase that ended be asked about again, and lists the past ones', async () => {
    for (const over of [{ state: 'FAILED' }, { state: 'EXPIRED' }, { state: 'EXPIRED', code: 'RAMP_NOT_CONFIRMED' }, { state: 'PAID', code: 'RAMP_DELIVERY_NOT_SEEN' }] as const) { const item = purchase(over); learnRamps('scope', { overview: overview({ operations: [item] }) }); f.overview = overview({ operations: [item] }); openAddFunds(undefined, item.id); expect(await (await shown()).button('Conferir pagamento'), JSON.stringify(over)).toBeDefined(); }
    f.overview = overview({ operations: [purchase({ state: 'DELIVERED', received: '88000000', tx: '0x1' })] }); openAddFunds(); expect(await (await shown()).text()).toContain('Compras anteriores');
  });
  it('has a line of its own on the Portfolio, which says pending until the network shows the funds', async () => {
    const host = new HookHarness(), line = async () => { let node: ReactNode = null; for (let times = 0; times < 3; times++) { node = host.render(() => FundsStatus()); await wait(0); } return textOf(node).replace('\u00a0', ' '); };
    expect(await line()).toBe(''); learnRamps('scope', { overview: overview({ operations: [purchase()] }) }); expect(textOf(host.render(() => FundsStatus())).replace('\u00a0', ' ')).toBe('R$ 500,00 · USDC · BaseA caminho');
    const arrived = purchase({ state: 'DELIVERED', received: '88120000' }); learnRamps('scope', { overview: overview({ operations: [arrived] }), arrived }); expect(textOf(host.render(() => FundsStatus()))).toBe('88,12 USDC · BaseFundos recebidos');
    f.signedIn = false; expect(host.render(() => FundsStatus())).toBeNull();
  });
  it('never calls a payment money that arrived, and gives the reference only when it is needed', () => {
    for (const state of ['CREATED', 'AWAITING_PAYMENT', 'PROCESSING', 'PAID', 'EXPIRED', 'CANCELLED', 'FAILED', 'REFUNDED'] as const) expect(stateText(purchase({ state })).text, state).not.toContain('arrived on');
    expect(stateText(purchase({ test: true })).text).toContain('No USDC is sent'); expect(stateText(purchase({ code: 'RAMP_DELIVERY_NOT_SEEN' })).tone).toBe('attention'); expect(stateText(purchase({ code: 'RAMP_DELIVERY_AMBIGUOUS' })).tone).toBe('attention');
  });
});
