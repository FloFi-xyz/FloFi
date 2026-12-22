// SPDX-License-Identifier: AGPL-3.0-only
// The token search the Automations page and the Canvas card share: the person chooses one exact token, always with its network and address.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { HookHarness } from '../test-utils/hook-harness';
import { AutomationTokenPicker, TokenChip, TokenIdentity, TokenRouteNote, WatchTokens } from './automation-token-picker';

const f = vi.hoisted(() => ({ search: vi.fn(), facts: vi.fn() }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks, useId: () => 'status' }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ language: 'EN', t: (value: string, ...args: unknown[]) => value.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)])) }) }));
vi.mock('../state/automation-tokens', () => ({ useTokenSearch: f.search, useTokenFacts: f.facts }));

const BONK = { network: 'solana' as const, mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5, symbol: 'BONK' };
const COPY = { ...BONK, mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm' }, CBBTC = { network: 'base' as const, mint: '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', decimals: 8, symbol: 'cbBTC' };
const match = (token: typeof BONK | typeof CBBTC, name: string | null = 'Bonk') => ({ token, name, liquidityUsd: 1 });
type Props = { children?: ReactNode; value?: string; disabled?: boolean; title?: string; onClick?: () => void; onChange?: (event: unknown) => void; onKeyDown?: (event: unknown) => void; [key: string]: unknown };
const nodes = (value: ReactNode): ReactElement<Props>[] => Array.isArray(value) ? value.flatMap(nodes) : isValidElement(value) ? [value as ReactElement<Props>, ...nodes((value as ReactElement<Props>).props.children)] : [];
const textOf = (value: ReactNode): string => Array.isArray(value) ? value.map(textOf).join('') : isValidElement(value) ? textOf((value as ReactElement<Props>).props.children) : value === null || value === undefined || typeof value === 'boolean' ? '' : String(value);
const of = (tree: ReactNode, type: unknown) => nodes(tree).filter(node => node.type === type);
const button = (tree: ReactNode, text: string) => of(tree, 'button').find(node => textOf(node).includes(text) || String(node.props['aria-label'] ?? '').includes(text))!;
const typed = (tree: ReactNode, value: string) => of(tree, 'input')[0]!.props.onChange!({ currentTarget: { value } });
let host: HookHarness;
beforeEach(() => { host = new HookHarness(); vi.resetAllMocks(); f.search.mockReturnValue({ status: 'idle', matches: [], retry: vi.fn() }); f.facts.mockReturnValue(null); });
afterEach(() => host.unmount());

describe('choosing one exact token', () => {
  const onChange = vi.fn(), show = (props: Partial<Parameters<typeof AutomationTokenPicker>[0]> = {}) => host.render(() => AutomationTokenPicker({ value: null, onChange, ...props }));
  it('lists every match with its network and address, says names repeat, and returns only the token pressed', () => {
    f.search.mockReturnValue({ status: 'ready', matches: [match(BONK), match(COPY)], retry: vi.fn() });
    typed(show(), 'bonk'); const tree = show();
    expect(f.search).toHaveBeenLastCalledWith('solana', 'bonk');
    expect(textOf(tree)).toContain('Names and symbols can repeat. Check the address before you choose.');
    expect(of(tree, 'button').map(node => node.props['aria-label'])).toEqual([`BONK, Bonk, Solana, ${BONK.mint}`, `BONK, Bonk, Solana, ${COPY.mint}`]);
    expect(onChange).not.toHaveBeenCalled();
    vi.stubGlobal('requestAnimationFrame', vi.fn()); button(tree, COPY.mint).props.onClick!(); expect(onChange).toHaveBeenCalledExactlyOnceWith(COPY); vi.unstubAllGlobals();
  });
  it('a mint selects Solana by itself; an EVM address waits for its network', () => {
    typed(show({ initialNetwork: 'base' }), BONK.mint); show(); expect(f.search).toHaveBeenLastCalledWith('solana', BONK.mint);
    typed(show(), CBBTC.mint); expect(textOf(show())).toContain('Choose the network of this address.');
    of(show(), 'select')[0]!.props.onChange!({ currentTarget: { value: 'base' } }); const tree = show();
    expect(f.search).toHaveBeenLastCalledWith('base', CBBTC.mint); expect(textOf(tree)).not.toContain('Choose the network of this address.');
  });
  it('a Solana address on another network says so and names the one to choose; one single result is announced too', () => {
    typed(show(), BONK.mint); of(show(), 'select')[0]!.props.onChange!({ currentTarget: { value: 'base' } });
    expect(textOf(show())).toContain('This is a Solana address. Choose Solana to find its token.');
    of(show(), 'select')[0]!.props.onChange!({ currentTarget: { value: 'solana' } });
    f.search.mockReturnValue({ status: 'ready', matches: [match(BONK)], retry: vi.fn() });
    const tree = show(), status = nodes(tree).find(node => node.props.role === 'status')!;
    expect(textOf(status)).toBe('One token found. Check its address before you choose.');
    f.search.mockReturnValue({ status: 'idle', matches: [], retry: vi.fn() });
    expect(nodes(show()).some(node => node.props.role === 'status')).toBe(true); // the live region is there before its first message
  });
  it('choosing a token moves the keyboard to its Change control', () => {
    const focus = vi.fn(), frames: (() => void)[] = []; vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run));
    f.search.mockReturnValue({ status: 'ready', matches: [match(BONK)], retry: vi.fn() });
    button(show(), BONK.mint).props.onClick!();
    const change = button(show({ value: BONK }), 'Change') as unknown as { props: { ref?: { current: unknown } }; ref?: { current: unknown } };
    (change.props.ref ?? change.ref)!.current = { focus };
    for (const run of frames) run();
    expect(focus).toHaveBeenCalledOnce(); vi.unstubAllGlobals();
  });
  it('a summary names the exact token: two tokens with one symbol read differently', () => {
    const [one, other] = [BONK, COPY].map(token => textOf(host.render(() => TokenIdentity({ token }))));
    expect(one).toContain('BONK'); expect(one).toContain('Solana'); expect(one).toContain(BONK.mint); expect(other).toContain(COPY.mint); expect(one).not.toBe(other);
  });
  it('Enter in the search never submits the form around it', () => {
    const preventDefault = vi.fn(); of(show(), 'input')[0]!.props.onKeyDown!({ key: 'Enter', preventDefault }); expect(preventDefault).toHaveBeenCalledOnce();
  });
  it('tells nothing found from a search that failed, which can be retried', () => {
    const retry = vi.fn();
    f.search.mockReturnValue({ status: 'ready', matches: [], retry }); expect(textOf(show())).toContain('No token with market data was found on Solana.');
    f.search.mockReturnValue({ status: 'unavailable', code: 'MARKET_DATA_RATE_LIMITED', matches: [], retry });
    const tree = show(); expect(textOf(tree)).not.toContain('No token with market data'); button(tree, 'Try again').props.onClick!(); expect(retry).toHaveBeenCalledOnce();
  });
  it('shows the full address and the reference price of the chosen token, and changes it on request', () => {
    vi.stubGlobal('requestAnimationFrame', vi.fn()); f.facts.mockReturnValue({ priceUsd: 61234.5, stale: true, retrievedAt: '2026-12-01T00:00:00Z' });
    const tree = show({ value: CBBTC }); expect(textOf(tree)).toContain(CBBTC.mint); expect(textOf(tree)).toContain('Base'); expect(textOf(tree)).toContain('CoinGecko reference price'); expect(textOf(tree)).toContain('may be out of date');
    expect(f.search).toHaveBeenLastCalledWith('base', ''); button(tree, 'Change').props.onClick!(); expect(onChange).toHaveBeenCalledExactlyOnceWith(null); vi.unstubAllGlobals();
  });
  it('never offers a token the watch already has', () => {
    f.search.mockReturnValue({ status: 'ready', matches: [match(BONK), match(COPY)], retry: vi.fn() });
    const tree = show({ taken: [BONK] }); expect(button(tree, BONK.mint).props.disabled).toBe(true); expect(button(tree, COPY.mint).props.disabled).toBe(false);
  });
});

describe('the tokens of a watch', () => {
  const onChange = vi.fn();
  beforeEach(() => { vi.stubGlobal('requestAnimationFrame', vi.fn()); });
  afterEach(() => { vi.unstubAllGlobals(); });
  it('opening the search moves the keyboard into it', () => {
    const focus = vi.fn(), frames: (() => void)[] = []; vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run));
    const tree = host.render(() => WatchTokens({ tokens: [], listed: 1, onChange })), root = tree as unknown as { props: { ref?: { current: unknown } }; ref?: { current: unknown } };
    (root.props.ref ?? root.ref)!.current = { querySelector: () => ({ focus }) };
    button(tree, 'Add another token').props.onClick!(); for (const run of frames) run();
    expect(focus).toHaveBeenCalledOnce();
  });
  it('adds up to three subjects in all and removes the exact token', () => {
    const show = (tokens: readonly (typeof BONK | typeof CBBTC)[], listed: number) => host.render(() => WatchTokens({ tokens, listed, onChange }));
    button(show([BONK], 1), 'Add another token').props.onClick!(); const picker = of(show([BONK], 1), AutomationTokenPicker)[0]!;
    expect(picker.props.taken).toEqual([BONK]); (picker.props.onChange as (token: unknown) => void)(CBBTC); expect(onChange).toHaveBeenLastCalledWith([BONK, CBBTC]);
    const full = show([BONK, CBBTC], 1); expect(textOf(full)).toContain('A watch reports up to 3 assets.'); expect(of(full, AutomationTokenPicker)).toHaveLength(0);
    (of(full, TokenChip)[0]!.props.onRemove as () => void)(); expect(onChange).toHaveBeenLastCalledWith([CBBTC]);
  });
});

describe('the live route in plain words', () => {
  const retry = vi.fn(), onAlert = vi.fn(), show = (route: Parameters<typeof TokenRouteNote>[0]['route']) => host.render(() => TokenRouteNote({ route, onAlert }));
  it('is ready with an estimate, or says why not and offers the alert', () => {
    expect(show({ status: 'idle', retry })).toBeNull(); expect(textOf(show({ status: 'checking', retry }))).toBe('Checking a live route…');
    expect(textOf(show({ status: 'ready', expected: '650000', symbol: 'Bonk (DezX…B263)', retry }))).toBe('Route available now: about 650000 Bonk (DezX…B263). Each proposal is quoted again.');
    const none = show({ status: 'unavailable', code: 'JUPITER_NO_ROUTE', text: 'No route.', temporary: false, retry });
    expect(textOf(none)).toContain('No route. A price alert still works.'); expect(button(none, 'Try again')).toBeUndefined(); button(none, 'Create a price alert instead').props.onClick!(); expect(onAlert).toHaveBeenCalledOnce();
    const failed = show({ status: 'unavailable', code: 'ESTIMATE_REQUEST_FAILED', text: 'Failed.', temporary: true, retry });
    expect(textOf(failed)).toContain('Failed. The route was not checked.'); button(failed, 'Try again').props.onClick!(); expect(retry).toHaveBeenCalledOnce();
  });
});
