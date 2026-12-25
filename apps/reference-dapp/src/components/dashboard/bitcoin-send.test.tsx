// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-005 (P04–P06): the Send card with a batch, the owner's network fee, and a pending transfer given a higher fee. What is asked of the
 * server, what the Review shows and what ends it. Every server action and wallet is a double: nothing is signed or sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cloneElement, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { HookHarness } from '../../test-utils/hook-harness';

vi.mock('react', async original => {
  const { hookMocks } = await import('../../test-utils/hook-harness'); let ids = 0;
  return { ...await original<typeof import('react')>(), ...hookMocks, useId: () => hookMocks.useState(() => `id-${++ids}`)[0] };
});
vi.mock('../../i18n/locale', async original => { const actual = await original<typeof import('../../i18n/locale')>();
  return { ...actual, useLocale: () => ({ language: 'EN', t: (text: string, ...values: (string | number)[]) => actual.translate('EN', text, ...values) }) }; });
const f = vi.hoisted(() => Object.fromEntries(['Begin', 'Invalidate', 'List', 'Observe', 'Rebroadcast', 'Review', 'Simulate', 'Spendable', 'Status', 'Submit', 'WalletFailure', 'FeeOptions', 'Bump'].map(name => [`bitcoinTransfer${name}`, vi.fn()]))) as Record<string, ReturnType<typeof vi.fn>>;
vi.mock('../../app/bitcoin-transfer-action', () => ({ ...f, bitcoinUsdPrice: async () => ({ ok: true, value: { usd: 100_000 } }) }));
vi.mock('../../app/recipient-action', () => ({ listSavedRecipients: async () => ({ ok: true, value: [] }) }));
vi.mock('../../appv2/portfolio-store', () => ({ watchPortfolio: () => () => undefined, revalidatePortfolio: vi.fn() }));
const wallet = vi.hoisted(() => ({ signWith: vi.fn(), ready: vi.fn(async () => undefined) }));
vi.mock('./bitcoin-connectors', () => ({ signWith: wallet.signWith, walletCode: (cause: Error) => cause.message, bitcoinConnector: (id: string) => ({ id, name: id === 'LEATHER' ? 'Leather' : 'UniSat', ready: wallet.ready }) }));
const { BitcoinSend } = await import('./bitcoin-send');

const OWNER = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', R = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', X = '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', RATES = { ECONOMY: 2, STANDARD: 5, PRIORITY: 12 };
const PAYMENTS = [{ recipient: R, amountSats: '40000' }, { recipient: X, amountSats: '60000' }];
const run = (id: string, review: object = {}, rest: object = {}) => ({ id, attempt: null, progress: null, verdict: 'PENDING', error: null, review: { owner: OWNER, recipient: R, amountSats: '100000', feeSats: '1000', feeRateSatPerVbyte: 5, debitSats: '101000',
  changeSats: '9000', remainingSpendableSats: '99000', expiresAt: '2999-01-01T00:00:00Z', commitment: 'c', fee: { choice: { kind: 'LEVEL', level: 'STANDARD' }, rates: RATES, targetBlocks: 3 }, plan: {}, ...review }, ...rest });
const PENDING = run('btctx-pending', {}, { attempt: { state: 'PENDING', txid: 'a'.repeat(64) }, progress: { status: 'MEMPOOL', confirmations: 0 } });

type Element = ReactElement<{ children?: ReactNode; disabled?: boolean; type?: string; checked?: boolean; value?: string; name?: string; onClick?(): void; onChange?(event: unknown): void; onSubmit?(event: unknown): void }>;
let hosts = new Map<string, HookHarness>();
function expand(node: ReactNode, at: string, seen: Set<string>): ReactNode {
  if (Array.isArray(node)) return node.map((child: ReactNode, index) => expand(child, `${at}.${index}`, seen));
  if (!isValidElement(node)) return node;
  const { type, key, props } = node as Element;
  if (typeof type !== 'function') return cloneElement(node as Element, {}, ...[expand(props.children, at, seen)].flat() as ReactNode[]);
  const id = `${at}/${type.name}:${key}`, host = hosts.get(id) ?? new HookHarness(); hosts.set(id, host); seen.add(id);
  return expand(host.render(() => (type as (given: unknown) => ReactNode)(props)), id, seen);
}
let props: Record<string, unknown>, view: (() => ReactElement) | null = null;
const card = () => view ? view() : createElement(BitcoinSend, { owner: OWNER, wallet: 'LEATHER', currentPrivyToken: async () => 'token', ...props } as Parameters<typeof BitcoinSend>[0]);
function draw(): Element { for (;;) { const seen = new Set<string>(), tree = expand(card(), 'card', seen) as Element;
  for (const [id, host] of hosts) if (!seen.has(id)) { host.unmount(); hosts.delete(id); }
  if (![...hosts.values()].some(host => host.dirty)) return tree; } }
const elements = (node: ReactNode): Element[] => Array.isArray(node) ? node.flatMap(elements) : isValidElement(node) ? [node as Element, ...elements((node as Element).props.children)] : [];
const textOf = (node: ReactNode): string => Array.isArray(node) ? node.map(textOf).join('') : isValidElement(node) ? textOf((node as Element).props.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : '';
const shown = () => textOf(draw()), settle = async () => { for (let round = 0; round < 4; round++) { draw(); for (let i = 0; i < 25; i++) await Promise.resolve(); } };
const button = (label: string) => elements(draw()).find(el => el.type === 'button' && textOf(el) === label);
const click = async (label: string) => { const target = button(label); expect(target, `${label} in: ${shown()}`).toBeDefined(); target!.props.onClick!(); await settle(); };
const submit = async () => { elements(draw()).filter(el => el.type === 'form').at(-1)!.props.onSubmit!({ preventDefault: () => undefined }); await settle(); };
const choose = async (label: string) => { const row = elements(draw()).find(el => el.type === 'label' && textOf(el).startsWith(label)); elements(row!).find(el => el.type === 'input')!.props.onChange!({}); await settle(); };
const type = async (value: string) => { elements(draw()).find(el => el.type === 'input' && el.props.type !== 'radio' && (el.props as { 'aria-label'?: string })['aria-label'] === 'Custom fee rate (sat/vB)')!.props.onChange!({ currentTarget: { value } }); await settle(); };
const mount = async (given: Record<string, unknown> = {}) => { props = given; await settle(); };

beforeEach(() => {
  for (const mock of Object.values(f)) mock.mockReset();
  f.bitcoinTransferSpendable!.mockImplementation(async (_token, _owner, _recipient, fee) => ({ ok: true, value: { spendableSats: '200000', reservedSats: '0', maxSendableSats: fee ? '197000' : '199000', feeRateSatPerVbyte: 5, feeRates: RATES, finalConfirmations: 6 } }));
  f.bitcoinTransferList!.mockResolvedValue({ ok: true, value: [] }); f.bitcoinTransferInvalidate!.mockResolvedValue({ ok: true, value: null }); f.bitcoinTransferObserve!.mockResolvedValue({ ok: false, code: 'X' }); f.bitcoinTransferStatus!.mockResolvedValue({ ok: false, code: 'X' });
  f.bitcoinTransferSimulate!.mockImplementation(async (_token, request) => ({ ok: true, value: run('btctx-new', request.payments ? { payments: request.payments } : {}) }));
});
afterEach(() => { for (const host of hosts.values()) host.unmount(); hosts = new Map(); vi.unstubAllGlobals(); });

describe('the network fee', () => {
  const prefill = { recipient: R, amount: { kind: 'SATS', sats: '100000' } };
  it('sends nothing about the standard fee, and exactly the one chosen otherwise; the maximum is asked again for it', async () => {
    await mount({ prefill }); await submit();
    expect(f.bitcoinTransferSimulate).toHaveBeenLastCalledWith('token', { owner: OWNER, recipient: R, amount: { kind: 'SATS', sats: '100000' } }, undefined);
    expect(shown()).toContain('Estimated confirmationUsually about 30 minutes'); expect(shown()).toContain('Change that returns to you0.00009 BTC'); expect(shown()).toContain('0.00001 BTC ≈ $1.00 · 5 sat/vB · Standard');
    await choose('Priority');
    expect(f.bitcoinTransferSpendable).toHaveBeenLastCalledWith('token', OWNER, undefined, { kind: 'LEVEL', level: 'PRIORITY' }); expect(shown()).toContain('Maximum you can send now0.00197 BTC');
    await submit(); expect(f.bitcoinTransferSimulate!.mock.calls.at(-1)![1]).toMatchObject({ fee: { kind: 'LEVEL', level: 'PRIORITY' } });
  });
  it('a change of the fee ends the Review, here and on the server', async () => {
    await mount({ prefill }); await submit(); expect(button('Sign in Leather and send')).toBeDefined();
    await choose('Economy'); expect(button('Sign in Leather and send')).toBeUndefined(); expect(f.bitcoinTransferInvalidate).toHaveBeenCalledWith('btctx-new');
  });
  it('an edit cannot slip in while the estimate is on its way', async () => {
    let answer!: (value: unknown) => void; f.bitcoinTransferSimulate!.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    await mount({ prefill }); await submit();
    const inputs = elements(draw()).filter(el => el.type === 'input' && el.props.type !== 'radio') as ReactElement<{ readOnly?: boolean }>[]; expect(inputs.length).toBeGreaterThan(1); expect(inputs.slice(0, 2).map(el => el.props.readOnly)).toEqual([true, true]);
    answer({ ok: true, value: run('btctx-new') }); await settle(); expect(button('Sign in Leather and send')).toBeDefined();
  });
  it('takes a custom rate only when it is one, and says why it is not', async () => {
    await mount({ prefill }); await choose('Custom');
    for (const wrong of ['', '0.5', '10001', '1.2345', 'fast']) { await type(wrong); expect(button('Estimate transfer')!.props.disabled, wrong).toBe(true); }
    expect(shown()).toContain('Enter a rate from 1 to 10,000 sat/vB'); await type('3,5'); await submit();
    expect(f.bitcoinTransferSimulate!.mock.calls.at(-1)![1]).toMatchObject({ fee: { kind: 'CUSTOM', satPerVbyte: 3.5 } });
  });
});

describe('an approval is one payment', () => {
  const HANDOFF = 'apr_' + 'a'.repeat(26), locked = { locked: true, handoffId: HANDOFF, prefill: { recipient: R, amount: { kind: 'SATS', sats: '100000' } } };
  beforeEach(() => { vi.stubGlobal('window', { setTimeout: () => 0, clearTimeout: () => undefined }); });
  it('opened again, it shows the transaction it already has, with the ways to help it and no form to pay again', async () => {
    const own = run('btctx-own', { handoffId: HANDOFF }, { attempt: { state: 'PENDING', txid: 'b'.repeat(64) }, progress: { status: 'MEMPOOL', confirmations: 0 } }), declined = run('btctx-no', { handoffId: HANDOFF }, { attempt: { state: 'CANCELLED', txid: null } });
    f.bitcoinTransferList!.mockResolvedValue({ ok: true, value: [declined, PENDING, own] });
    await mount(locked);
    expect(shown()).toContain('bbbbbbbbbb'); expect(button('Raise the fee')).toBeDefined(); for (const label of ['Estimate transfer', 'New transfer', 'Hide']) expect(button(label), label).toBeUndefined();
  });
  it('offers nothing to pay until it knows, says when it could not find out, and looks again', async () => {
    let answer!: (value: unknown) => void; f.bitcoinTransferList!.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    await mount(locked); expect(button('Estimate transfer')).toBeUndefined(); expect(shown()).toContain('Checking whether this approval already has a transaction');
    answer({ ok: false, code: 'X' }); await settle(); expect(button('Estimate transfer')).toBeUndefined(); expect(shown()).toContain('could not check');
    f.bitcoinTransferList!.mockResolvedValue({ ok: true, value: [] }); await click('Try again'); expect(button('Estimate transfer')).toBeDefined();
    // Paid meanwhile in another tab: the refusal brings its transaction.
    f.bitcoinTransferSimulate!.mockResolvedValue({ ok: false, code: 'BITCOIN_TRANSFER_APPROVAL_ALREADY_USED' }); f.bitcoinTransferList!.mockResolvedValue({ ok: true, value: [run('btctx-own', { handoffId: HANDOFF }, { attempt: { state: 'PENDING', txid: 'b'.repeat(64) }, progress: { status: 'MEMPOOL', confirmations: 0 } })] });
    await submit(); expect(shown()).toContain('bbbbbbbbbb'); expect(button('Estimate transfer')).toBeUndefined();
  });
  it('left while the wallet was open, it can be given up here instead of waiting for the Review to expire', async () => {
    const waiting = run('btctx-own', { handoffId: HANDOFF }, { attempt: { state: 'PREPARED', txid: null } });
    f.bitcoinTransferList!.mockResolvedValue({ ok: true, value: [waiting] }); f.bitcoinTransferWalletFailure!.mockResolvedValue({ ok: true, value: { ...waiting, attempt: { state: 'CANCELLED', txid: null } } });
    await mount(locked); await click('Cancel this request'); expect(f.bitcoinTransferWalletFailure).toHaveBeenCalledWith('btctx-own', 'BITCOIN_WALLET_REJECTED'); expect(button('Estimate transfer')).toBeDefined();
  });
  it('is shown to a browser with no wallet connected, in place of an invitation to pay', async () => {
    const { BitcoinApprovalTransfer } = await import('./bitcoin-send');
    const seen = async (list: unknown[]) => { f.bitcoinTransferList!.mockResolvedValue({ ok: true, value: list }); hosts.forEach(host => host.unmount()); hosts = new Map(); view = () => createElement(BitcoinApprovalTransfer, { handoffId: HANDOFF, children: 'connect' }); await settle(); const text = shown(); view = null; return text; };
    expect(await seen([run('btctx-own', { handoffId: HANDOFF }, { attempt: { state: 'PENDING', txid: 'b'.repeat(64) }, progress: { status: 'MEMPOOL', confirmations: 0 } })])).toMatch(/bbbbbbbbbb.*/); expect(await seen([PENDING])).toBe('connect');
  });
  it('one nobody signed, or that provably paid nobody, opens on the form', async () => {
    f.bitcoinTransferList!.mockResolvedValue({ ok: true, value: [run('btctx-no', { handoffId: HANDOFF }, { attempt: { state: 'CANCELLED', txid: null } }), run('btctx-lost', { handoffId: HANDOFF }, { verdict: 'NOT_EXECUTED', error: 'BITCOIN_TRANSFER_CONFLICTED_NOT_EXECUTED', attempt: { state: 'EXPIRED', txid: 'c'.repeat(64) } }), PENDING] });
    await mount(locked); expect(button('Estimate transfer')).toBeDefined();
  });
});
it('a batch shows each payment before and in its Review, and asks the server for exactly those', async () => {
  const request = { recipient: R, amount: { kind: 'SATS', sats: '100000' }, payments: PAYMENTS };
  await mount({ locked: true, handoffId: 'apr_1', prefill: request }); expect(elements(draw()).some(el => el.type === 'input' && el.props.type !== 'radio')).toBe(false); await submit();
  expect(f.bitcoinTransferSimulate).toHaveBeenLastCalledWith('token', { owner: OWNER, ...request }, 'apr_1');
  for (const text of [R, X, '0.0004 BTC', '0.0006 BTC', 'Total to 2 recipients0.001 BTC']) expect(shown()).toContain(text);
});

describe('a transfer that waits in the mempool', () => {
  beforeEach(() => { vi.stubGlobal('window', { setTimeout: () => 0, clearTimeout: () => undefined }); });
  const recovery = { kind: 'RBF', of: PENDING.id, txid: 'a'.repeat(64), originalFeeSats: '1000', additionalFeeSats: '3000', effectiveFeeRate: 12 };
  const options = (rbf: object, cpfp: object) => f.bitcoinTransferFeeOptions!.mockResolvedValue({ ok: true, value: { id: PENDING.id, currentFeeRate: 5, rates: RATES, rbf, cpfp } });
  beforeEach(() => { f.bitcoinTransferList!.mockResolvedValue({ ok: true, value: [PENDING] }); });
  it('is given a higher fee only through a new Review of the additional cost, signed by the owner', async () => {
    options({ eligible: true, minimumFeeRate: 6 }, { eligible: true, minimumFeeRate: 6 });
    f.bitcoinTransferBump!.mockResolvedValue({ ok: true, value: run('btctx-bump', { recovery, feeSats: '4000', debitSats: '104000' }) });
    await mount({ trackLatest: true, showForm: false }); await click('Raise the fee');
    // A rate that would not help is not offered.
    expect(elements(draw()).filter(el => el.type === 'label' && /^(?:Economy|Standard|Priority)/.test(textOf(el))).map(row => elements(row).find(el => el.type === 'input')!.props.disabled)).toEqual([true, true, false]);
    await choose('Custom'); await type('5.5'); expect(button('Review the new fee')!.props.disabled).toBe(true); expect(shown()).toContain('Enter at least 6 sat/vB.');
    await choose('Priority'); await submit();
    expect(f.bitcoinTransferBump).toHaveBeenCalledWith('token', { id: PENDING.id, kind: 'RBF', fee: { kind: 'LEVEL', level: 'PRIORITY' } });
    for (const text of ['Fee it pays now0.00001 BTC', 'Additional fee0.00003 BTC', 'Total leaving your wallet0.00104 BTC']) expect(shown()).toContain(text);
    expect(shown()).not.toContain('Estimated spendable balance after'); expect(wallet.signWith).not.toHaveBeenCalled(); expect(button('Sign in Leather and send')).toBeDefined();
    await click('Cancel'); expect(f.bitcoinTransferInvalidate).toHaveBeenCalledWith('btctx-bump'); expect(button('Raise the fee')).toBeDefined();
  });
  it('declined, it goes back to the payment that is still on its way: a card for one payment never opens its form again', async () => {
    options({ eligible: true, minimumFeeRate: 6 }, { eligible: false, code: 'BITCOIN_FEE_BUMP_NO_CHANGE' });
    const bump = run('btctx-bump', { recovery }), HANDOFF = 'apr_' + 'a'.repeat(26), own = { ...PENDING, review: { ...PENDING.review, handoffId: HANDOFF } }; f.bitcoinTransferList!.mockResolvedValue({ ok: true, value: [own] });
    f.bitcoinTransferBump!.mockResolvedValue({ ok: true, value: bump }); f.bitcoinTransferReview!.mockResolvedValue({ ok: true, value: bump }); f.bitcoinTransferBegin!.mockResolvedValue({ ok: true, value: { record: { ...bump, attempt: { state: 'PREPARED', txid: null } }, psbtHex: '', toSignInputs: [] } });
    wallet.signWith.mockRejectedValue(new Error('BITCOIN_WALLET_REJECTED')); f.bitcoinTransferWalletFailure!.mockResolvedValue({ ok: true, value: { ...bump, attempt: { state: 'CANCELLED', txid: null }, error: 'BITCOIN_WALLET_REJECTED' } });
    await mount({ locked: true, handoffId: HANDOFF, prefill: { recipient: R, amount: { kind: 'SATS', sats: '100000' } } }); await click('Raise the fee'); await submit(); await click('Sign in Leather and send');
    expect(shown()).toContain('You declined the signature in Leather'); for (const label of ['New transfer', 'Estimate transfer']) expect(button(label), label).toBeUndefined();
    await click('Back to the transfer'); expect(shown()).toContain('waiting for the first block'); expect(button('Raise the fee')).toBeDefined(); expect(button('Estimate transfer')).toBeUndefined();
  });
  it('opens with a rate that helps when not even Priority does, and never blames the network for something else', async () => {
    options({ eligible: true, minimumFeeRate: 13 }, { eligible: false, code: 'BITCOIN_FEE_BUMP_NO_CHANGE' }); f.bitcoinTransferBump!.mockResolvedValue({ ok: false, code: 'BITCOIN_WALLET_PROOF_REQUIRED' });
    await mount({ trackLatest: true, showForm: false }); await click('Raise the fee'); expect(button('Review the new fee')!.props.disabled).toBe(false); await submit();
    expect(f.bitcoinTransferBump).toHaveBeenCalledWith('token', { id: PENDING.id, kind: 'RBF', fee: { kind: 'CUSTOM', satPerVbyte: 13 } }); expect(shown()).toContain('Reconnect your Bitcoin wallet'); expect(shown()).not.toContain('temporarily unavailable');
  });
  it('says why it cannot be helped, and never offers it for a bridge deposit', async () => {
    options({ eligible: false, code: 'BITCOIN_FEE_BUMP_NO_CHANGE' }, { eligible: false, code: 'BITCOIN_FEE_BUMP_NO_CHANGE' });
    await mount({ trackLatest: true, raiseLatest: true, showForm: false }); expect(shown()).toContain('This transfer left no change'); expect(button('Review the new fee')).toBeUndefined();
    for (const host of hosts.values()) host.unmount(); hosts = new Map();
    f.bitcoinTransferList!.mockResolvedValue({ ok: true, value: [{ ...PENDING, review: { ...PENDING.review, bridge: {} } }] });
    await mount({ trackLatest: true, raiseLatest: true, showForm: false }); expect(shown()).toContain('waiting for the first block'); expect(button('Raise the fee')).toBeUndefined();
  });
});
