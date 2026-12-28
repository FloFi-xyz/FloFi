// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UFA-006 (P04): what was agreed is kept whole, read back exactly, and only for the wallets it names. What a page sends as agreed can only loosen a bound of the same asset of the same step. */
import { describe, expect, it } from 'vitest';
import { termsText, type AuthorizationTerms, type TermStep } from '../domain/authorization-terms.ts';
import { agreedChanges, agreedTerms, AUTHORIZATION_BOUND, AUTHORIZATION_RENEWED, boundDetail, keptTerms, sameWallets, termsDigest, termsFit, termsOf } from './run-authorization.ts';

const OWNER = '0x1111111111111111111111111111111111111111', SOLANA = '7YttLkHDoNj9wyDur5pM1ejNaAvT9X4eqaYcHQqtj2G5', USDC = 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', big = '9'.repeat(27);
const asset = (at: number) => `solana:${String(at).repeat(44)}`, step = (at: number, more: Partial<TermStep> = {}): TermStep => ({ action: 'BRIDGE', network: 'robinhood', to: 'arbitrum-one', spends: [{ asset: asset(at), symbol: 'USDC', decimals: 18, units: big }], exact: true, brings: { asset: asset(at), symbol: 'USDC', decimals: 18, expected: big, least: big }, recipient: SOLANA, uses: [0, 1, 2, 3], ...more });
const terms = (steps: readonly TermStep[] = [step(1, { network: 'base', brings: { asset: USDC, symbol: 'USDC', decimals: 6, expected: '101', least: '100' } }), step(2, { network: 'base' })]): AuthorizationTerms => ({ format: 'flofi.authorization-terms.v1', wallets: { eip155: OWNER, solana: SOLANA }, steps, budget: steps.map(item => item.spends[0]!), cost: big,
  fees: steps.map((_step, at) => ({ way: 'TOKEN', asset: asset(at + 1), symbol: 'USDC', most: big, usd: big })), routes: steps[0]!.spends[0]!, limit: { ...steps[0]!.spends[0]!, most: big }, walletAsks: 16 });

describe('what was agreed, as it is kept', () => {
  it('is read back exactly, from the approval and from the run', () => {
    const all = terms(), kept: unknown = JSON.parse(JSON.stringify(keptTerms(all))); expect(termsOf({ requesterContext: { funding: true, authorization: kept } } as never)).toEqual(all);
    const detail = JSON.parse(JSON.stringify(boundDetail(all, []))) as Record<string, unknown>; expect(detail.digest).toBe(termsDigest(all)); expect(termsText(agreedTerms([{ kind: AUTHORIZATION_BOUND, detail }])!)).toBe(termsText(all));
    for (const none of [undefined, null, {}, { format: 'flofi.authorization-terms.v2', steps: [], assets: [] }]) expect(termsOf({ requesterContext: { authorization: none } } as never)).toBeNull(); expect(agreedTerms([])).toBeNull(); expect(agreedTerms([{ kind: AUTHORIZATION_BOUND, detail: { ...boundDetail(null, []) } }])).toBeNull();
  });
  it('fits for the longest plan there is, each step with its own token of 18 decimals, and room for what the run writes beside it', () => {
    const long = JSON.parse(JSON.stringify(terms([1, 2, 3, 4, 5, 6, 7, 8].map(at => step(at, { recipient: at === 8 ? SOLANA : null })))).replaceAll(big, '9'.repeat(21))) as AuthorizationTerms; expect(termsFit(long)).toBe(true); expect(termsFit(terms(Array.from({ length: 30 }, () => step(1))))).toBe(false); });
  it('is of its wallets alone', () => {
    const all = terms(); expect(sameWallets(all, { eip155: OWNER.toUpperCase().replace('0X', '0x'), solana: SOLANA } as never)).toBe(true);
    for (const other of [{ eip155: OWNER }, { eip155: USDC.slice(5), solana: SOLANA }, { eip155: OWNER, solana: SOLANA.toLowerCase() }]) expect(sameWallets(all, other as never), JSON.stringify(other)).toBe(false); expect(sameWallets({ ...all, wallets: { eip155: OWNER } }, { eip155: OWNER, solana: SOLANA } as never)).toBe(false);
  });
});
describe('a new bound', () => {
  const less = { step: 0, kind: 'MINIMUM', now: '90', asset: USDC }, fee = { step: 1, kind: 'FEE', now: '700000', asset: USDC };
  it('loosens the one of the same asset of the same step, in the order they were agreed to', () => {
    const changes = agreedChanges([less, fee], terms()); expect(changes).toMatchObject([{ step: 0, kind: 'MINIMUM', agreed: '100', now: '90', symbol: 'USDC', decimals: 6 }, { step: 1, kind: 'FEE', now: '700000', symbol: 'USDC' }]);
    const facts = [{ kind: AUTHORIZATION_BOUND, detail: { ...boundDetail(terms(), []) } }, { kind: AUTHORIZATION_RENEWED, detail: { group: 0, changes } }, { kind: AUTHORIZATION_RENEWED, detail: { group: 0, changes: [{ ...changes![0]!, now: '80' }] } }]; expect(agreedTerms(facts as never)!.steps[0]!.brings!.least).toBe('80'); expect(agreedTerms(facts as never)!.fees[1]).toMatchObject({ way: 'TOKEN', asset: USDC, most: '700000' });
  });
  it('is nothing else: a higher minimum, no amount, another asset, step or kind, or a token FloFi does not know', () => {
    for (const bad of [null, [], 'x', [{ ...less, now: '100' }], [{ ...less, now: '0' }], [{ ...less, now: '9e1' }], [{ ...less, asset: 'base:native' }], [{ ...less, step: 1.5 }], [{ ...less, step: 9 }], [{ ...less, kind: 'RECIPIENT' }], [{ ...fee, asset: 'base:0x9999999999999999999999999999999999999999' }], [{ ...fee, asset: 'arbitrum-one:native' }], [less, { ...less, now: '100' }], Array.from({ length: 5 }, () => less)]) expect(agreedChanges(bad, terms()), JSON.stringify(bad)).toBeNull();
    const paid = terms(), set = { ...paid, fees: paid.fees.map(item => ({ ...item, asset: USDC, most: '700000' })) }; expect(agreedChanges([fee], set)).toBeNull(); expect(agreedChanges([{ ...fee, now: '700001' }], set)).toMatchObject([{ agreed: '700000', now: '700001' }]);
  });
});
