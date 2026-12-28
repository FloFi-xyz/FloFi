// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UFA-006 (P04): what was agreed is kept whole, read back exactly, and only for the wallets it names. What a page sends as agreed can only loosen a bound of the same asset of the same step. */
import { describe, expect, it } from 'vitest';
import { termsText, type AuthorizationTerms, type TermStep } from '../domain/authorization-terms.ts';
import { agreedChanges, agreedTerms, agreedWallets, AUTHORIZATION_BOUND, AUTHORIZATION_RENEWED, boundDetail, keptTerms, sameWallets, termsDigest, termsFit, termsOf } from './run-authorization.ts';

const OWNER = '0x1111111111111111111111111111111111111111', SOLANA = '7YttLkHDoNj9wyDur5pM1ejNaAvT9X4eqaYcHQqtj2G5', USDC = 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', big = '9'.repeat(27);
const asset = (at: number) => `solana:${String(at).repeat(44)}`, step = (at: number, more: Partial<TermStep> = {}): TermStep => ({ action: 'BRIDGE', network: 'robinhood', to: 'arbitrum-one', spends: [{ asset: asset(at), symbol: 'USDC', decimals: 18, units: big }], exact: true, brings: { asset: asset(at), symbol: 'USDC', decimals: 18, expected: big, least: big }, recipient: SOLANA, uses: [0, 1, 2, 3], ...more });
const terms = (steps: readonly TermStep[] = [step(1, { network: 'base', brings: { asset: USDC, symbol: 'USDC', decimals: 6, expected: '101', least: '100' } }), step(2, { network: 'base' })]): AuthorizationTerms => ({ format: 'flofi.authorization-terms.v1', wallets: { eip155: OWNER, solana: SOLANA }, steps, budget: steps.map(item => item.spends[0]!), cost: big,
  fees: steps.map((_step, at) => ({ way: 'TOKEN', asset: asset(at + 1), symbol: 'USDC', most: big, usd: big, asks: null })), routes: steps[0]!.spends[0]!, limit: { ...steps[0]!.spends[0]!, most: big }, walletAsks: 16 });

describe('what was agreed, as it is kept', () => {
  it('is read back exactly, from the approval and from the run', () => {
    const all = terms(), kept: unknown = JSON.parse(JSON.stringify(keptTerms(all))); expect(termsOf({ requesterContext: { funding: true, authorization: kept } } as never)).toEqual(all);
    const detail = JSON.parse(JSON.stringify(boundDetail(all, []))) as Record<string, unknown>; expect(detail.digest).toBe(termsDigest(all)); expect(termsText(agreedTerms([{ kind: AUTHORIZATION_BOUND, detail }])!)).toBe(termsText(all));
    for (const none of [undefined, null]) expect(termsOf({ requesterContext: { authorization: none } } as never)).toBeNull(); expect(agreedTerms([])).toBeNull();
    // Terms nobody can read are not a run without terms.
    for (const other of [{}, 'x', { format: 'flofi.authorization-terms.v2', steps: [], assets: [] }]) { expect(() => termsOf({ requesterContext: { authorization: other } } as never)).toThrow('AUTHORIZATION_PLAN_MISMATCH'); expect(() => agreedTerms([{ kind: AUTHORIZATION_BOUND, detail: { terms: other } }])).toThrow('AUTHORIZATION_PLAN_MISMATCH'); }
    expect(agreedTerms([{ kind: AUTHORIZATION_BOUND, detail: { ...boundDetail(null, []) } }])).toBeNull();
  });
  it('fits for the longest plan there is, each step with its own token of 18 decimals, and room for what the run writes beside it', () => {
    const long = JSON.parse(JSON.stringify(terms([1, 2, 3, 4, 5, 6, 7, 8].map(at => step(at, { recipient: at === 8 ? SOLANA : null })))).replaceAll(big, '9'.repeat(20))) as AuthorizationTerms; expect(termsFit({ ...long, cost: '9999999', fees: long.fees.map((_fee, at) => ({ way: 'NATIVE', asset: asset(at + 1), symbol: 'ETH', most: '9'.repeat(16), usd: '9999999', asks: null })) })).toBe(true); expect(termsFit(terms(Array.from({ length: 30 }, () => step(1))))).toBe(false); });
  it('is of its wallets alone', () => {
    const all = terms(); expect(sameWallets(all, { eip155: OWNER.toUpperCase().replace('0X', '0x'), solana: SOLANA } as never)).toBe(true);
    for (const other of [{ eip155: OWNER }, { eip155: USDC.slice(5), solana: SOLANA }, { eip155: OWNER, solana: SOLANA.toLowerCase() }]) expect(sameWallets(all, other as never), JSON.stringify(other)).toBe(false); expect(sameWallets({ ...all, wallets: { eip155: OWNER } }, { eip155: OWNER, solana: SOLANA } as never)).toBe(false);
  });
});
describe('the wallets that can start it', () => {
  const evm = (address: string) => ({ namespace: 'eip155', address }), solana = { namespace: 'solana', address: SOLANA }, other = '0x2222222222222222222222222222222222222222';
  it('are the ones it names, whatever else the page proved, and none when one of them is not there', () => {
    expect(agreedWallets(null, [evm(other)])).toEqual([evm(other)]); expect(agreedWallets(terms(), [evm(other), evm(OWNER), solana])).toEqual([evm(OWNER), solana]); expect(agreedWallets(terms(), [evm(other), solana])).toBeNull();
    // A namespace nobody proved yet is asked for as always, and one the terms say nothing of is left alone.
    expect(agreedWallets(terms(), [solana])).toEqual([solana]); expect(agreedWallets({ ...terms(), wallets: { eip155: OWNER } }, [evm(OWNER), solana])).toEqual([evm(OWNER), solana]);
  });
});
describe('a new bound', () => {
  const less = { step: 0, kind: 'MINIMUM', now: '90', asset: USDC }, fee = { step: 0, kind: 'FEE', now: '700000', asset: USDC }, group = { stepFrom: 0, stepTo: 1 };
  it('loosens the one of the same asset of the group, in the order they were agreed to', () => {
    const changes = agreedChanges([less, fee], terms(), group); expect(changes).toMatchObject([{ step: 0, through: 0, kind: 'MINIMUM', agreed: '100', now: '90', symbol: 'USDC', decimals: 6 }, { step: 0, through: 1, kind: 'FEE', agreed: null, now: '700000', symbol: 'USDC' }]);
    const facts = [{ kind: AUTHORIZATION_BOUND, detail: { ...boundDetail(terms(), []) } }, { kind: AUTHORIZATION_RENEWED, detail: { group: 0, changes } }, { kind: AUTHORIZATION_RENEWED, detail: { group: 0, changes: [{ ...changes![0]!, now: '80' }] } }], now = agreedTerms(facts as never)!;
    expect(now.steps[0]!.brings!.least).toBe('80'); expect(now.fees).toMatchObject([{ way: 'TOKEN', asset: USDC, most: '700000' }, { asset: USDC, most: '0' }]); expect(agreedChanges([{ ...fee, now: '700001' }], now, group)).toMatchObject([{ agreed: '700000', now: '700001' }]);
  });
  it('that was agreed to already, in another tab, is nothing new and no refusal', () => { expect(agreedChanges([{ ...less, now: '100' }], terms(), group)).toEqual([]); expect(agreedChanges([less, { ...less, now: '101' }], terms(), group)).toHaveLength(1); });
  it('is nothing else: no amount, another asset, step, group or kind, or a token FloFi does not know', () => {
    for (const bad of [null, [], 'x', [null], [{ ...less, now: '0' }], [{ ...less, now: '9e1' }], [{ ...less, asset: 'base:native' }], [{ ...less, step: 1.5 }], [{ ...less, step: 9 }], [{ ...less, kind: 'RECIPIENT' }], [{ ...fee, step: 1 }], [{ ...fee, asset: 'base:0x9999999999999999999999999999999999999999' }], [{ ...fee, asset: 'arbitrum-one:native' }], Array.from({ length: 5 }, () => less)]) expect(agreedChanges(bad, terms(), group), JSON.stringify(bad)).toBeNull();
    expect(agreedChanges([less], terms(), { stepFrom: 1, stepTo: 1 })).toBeNull();
  });
});
