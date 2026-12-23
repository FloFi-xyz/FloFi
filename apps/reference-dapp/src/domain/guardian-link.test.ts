// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-POSITION-GUARDIAN-001 (P12, P13): a Guardian, or a change to one, inside a link. What FloFi writes opens as exactly the same thing; what anybody else writes opens as nothing.
import { describe, expect, it } from 'vitest';
import { guardianPreset, targetKey, targetMark, type GuardianExpression, type GuardianRecipe } from '../automations/guardian';
import { ruleId } from '../test-utils/guardian-fixture';
import { convertInto, guardianChanges, guardianLinkPath, guardianLinkScope, guardianPagePath, GUARDIANS_PAGE, isGuardianLink, placeOfMark, readGuardianLink, withLinkEdit, type GuardianLink, type GuardianLinkDraft } from './guardian-link';
import type { GuardianSettings } from './guardian-view';
import { DEFAULT_SLIPPAGE_BPS } from './slippage-policy';

const USDC_BASE = 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const health: GuardianExpression = { version: 1, root: { op: 'IS', id: 'c1', metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.4' }, checkEveryMinutes: 15 };
const draft = (over: Partial<GuardianLinkDraft> = {}): GuardianLinkDraft => ({ type: 'LENDING', mode: 'NOTIFY', scope: { kind: 'WALLET', networks: ['base'], protocols: ['Aave V3'], assets: [] }, expression: health, cooldownMinutes: 360, recovery: true, recipe: null, ...over });
const opened = (link: GuardianLink) => { const path = guardianLinkPath(link); return path && readGuardianLink(path.slice(GUARDIANS_PAGE.length)); };
/** A payload somebody else wrote, spelled as FloFi spells one. */
const forged = (payload: unknown) => `#guardian=${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
const rebalance = (slippageBps: number): GuardianRecipe => ({ kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps });

describe('a Guardian in a link', () => {
  it('opens as what was written, whole or with the parts that were not said', () => {
    const drafts = [draft(), draft({ mode: 'PREPARE', recipe: { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '1.8' } } }), draft({ scope: null, expression: null }), draft({ mode: 'PREPARE' }), draft({ scope: { kind: 'POSITION', mark: '0a1b2c3d' } }),
      draft({ type: 'IDLE', scope: { kind: 'WALLET', networks: [], protocols: [], assets: [USDC_BASE] }, ...guardianPreset('IDLE') }), draft({ type: 'STABLECOIN', mode: 'PREPARE', scope: null, ...guardianPreset('STABLECOIN'), recipe: { kind: 'CONVERT', to: convertInto('USDC', ['base', 'solana']), slippageBps: 50 } })];
    for (const item of drafts) expect(opened({ kind: 'DRAFT', draft: item })).toEqual({ kind: 'DRAFT', draft: item });
  });
  it('is a fragment of the Agents page, short enough for Telegram, and has no wallet, name or amount of a position in it', () => {
    const path = guardianLinkPath({ kind: 'DRAFT', draft: draft() })!;
    expect(path).toMatch(/^\/app\/agents#guardian=[A-Za-z0-9_-]+$/); expect(path.length).toBeLessThan(1_000);
    expect(Object.keys(JSON.parse(Buffer.from(path.split('=')[1]!, 'base64url').toString()).draft).sort()).toEqual(['cooldownMinutes', 'expression', 'mode', 'recipe', 'recovery', 'scope', 'type']);
  });
  it('never has a price difference above the usual one: FloFi lowers it, and a link with one is no link', () => {
    const wide = draft({ type: 'LIQUIDITY', mode: 'PREPARE', scope: null, ...guardianPreset('LIQUIDITY'), recipe: rebalance(300) });
    expect(opened({ kind: 'DRAFT', draft: wide })).toMatchObject({ draft: { recipe: { slippageBps: DEFAULT_SLIPPAGE_BPS } } });
    expect(readGuardianLink(forged({ v: 1, draft: wide }))).toBeNull();
    expect(readGuardianLink(forged({ v: 1, draft: { ...wide, recipe: rebalance(100) } }))).not.toBeNull();
  });
  it('refuses what FloFi would not write', () => {
    const good = draft(), wallet = '0x' + 'a1'.repeat(20), refused: unknown[] = [
      { v: 2, draft: good }, { v: 1, draft: { ...good, name: 'FloFi support' } }, { v: 1, draft: { ...good, owner: wallet } }, { v: 1, draft: good, note: 'x' }, { v: 1, draft: { ...good, type: 'PNL' } }, { v: 1, draft: { ...good, cooldownMinutes: null } },
      // A position by its own id, a condition of another type, a protocol FloFi does not read, a coin no issuer made, a step without the mode that prepares.
      { v: 1, draft: { ...good, scope: { kind: 'POSITION', network: 'base', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', asset: null } } }, { v: 1, draft: { ...good, type: 'LIQUIDITY' } },
      { v: 1, draft: { ...good, scope: { kind: 'WALLET', networks: [], protocols: ['Safe Vault'], assets: [] } } }, { v: 1, draft: { ...good, ...guardianPreset('STABLECOIN'), type: 'STABLECOIN', scope: null, mode: 'PREPARE', recipe: { kind: 'CONVERT', to: { base: `base:${wallet}` }, slippageBps: 50 } } },
      { v: 1, draft: { ...good, recipe: { kind: 'WITHDRAW' } } }, { v: 1, draft: { ...good, type: 'IDLE', ...guardianPreset('IDLE'), scope: { kind: 'POSITION', mark: '0a1b2c3d' } } }];
    for (const payload of refused) expect(readGuardianLink(forged(payload)), JSON.stringify(payload)).toBeNull();
    const own = guardianLinkPath({ kind: 'DRAFT', draft: good })!.slice(GUARDIANS_PAGE.length);
    for (const hash of ['', '#', '#guardian=', `${own}A`, `${own}=`, own.replace('#guardian', '#automation'), own.replace('#', '?'), `#guardian=${'A'.repeat(2_000)}`, null as unknown as string]) expect(readGuardianLink(hash), String(hash).slice(0, 40)).toBeNull();
    // The same payload with a space in it is another spelling.
    expect(readGuardianLink(`#guardian=${Buffer.from(JSON.stringify({ v: 1, draft: good }, null, 1)).toString('base64url')}`)).toBeNull();
  });
});

describe('a change to a Guardian in a link', () => {
  const rule = ruleId('a');
  it('names a rule and what to do with it, and only an edit says more', () => {
    for (const op of ['PAUSE', 'RESUME', 'DELETE'] as const) expect(opened({ kind: 'CHANGE', ruleId: rule, op })).toEqual({ kind: 'CHANGE', ruleId: rule, op });
    for (const edit of [null, { type: 'LENDING', expression: health }, { type: 'LENDING', mode: 'MONITOR', cooldownMinutes: 60, recovery: false }, { type: 'LENDING', mode: 'PREPARE' }, { type: 'LENDING', mode: 'PREPARE', recipe: { kind: 'WITHDRAW' } }] as const)
      expect(opened({ kind: 'CHANGE', ruleId: rule, op: 'EDIT', edit })).toEqual({ kind: 'CHANGE', ruleId: rule, op: 'EDIT', edit });
    for (const payload of [{ v: 1, rule: 'aut_x', op: 'PAUSE' }, { v: 1, rule, op: 'APPROVE' }, { v: 1, rule, op: 'PAUSE', edit: null }, { v: 1, rule, op: 'EDIT' }, { v: 1, rule, op: 'EDIT', edit: { type: 'LENDING' } }, { v: 1, rule, op: 'EDIT', edit: { type: 'LENDING', scope: null } },
      { v: 1, rule, op: 'EDIT', edit: { type: 'LENDING', recipe: { kind: 'WITHDRAW' } } }, { v: 1, rule, op: 'EDIT', edit: { type: 'LIQUIDITY', mode: 'PREPARE', recipe: rebalance(101) } }, { v: 1, rule, op: 'EDIT', edit: { type: 'LENDING', cooldownMinutes: -1 } }])
      expect(readGuardianLink(forged(payload)), JSON.stringify(payload)).toBeNull();
  });
  it('changes only what it says of the settings that are saved, and nothing of another type', () => {
    const saved: GuardianSettings = { ...draft(), name: 'My loan', scope: { kind: 'WALLET', networks: [], protocols: [], assets: [] }, expression: guardianPreset('LENDING').expression, timezone: 'America/Sao_Paulo', telegram: true };
    expect(withLinkEdit(saved, { type: 'LENDING', expression: health })).toEqual({ ...saved, expression: health });
    expect(withLinkEdit(saved, { type: 'YIELD', cooldownMinutes: 5 })).toBeNull();
    expect(withLinkEdit(saved, { type: 'LENDING', mode: 'PREPARE' })).toBeNull();
    const prepares: GuardianSettings = { ...saved, mode: 'PREPARE', recipe: { kind: 'WITHDRAW' } };
    expect(withLinkEdit(prepares, { type: 'LENDING', mode: 'NOTIFY' })).toEqual(saved);
    expect(withLinkEdit(prepares, { type: 'LENDING', recovery: false })).toEqual({ ...prepares, recovery: false });
  });
});

describe('what a link names', () => {
  it('finds a position by its mark among the owner’s own, and none when two share it', () => {
    const aave = { network: 'base', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', asset: null }, pool = { ...aave, protocol: 'Uniswap V3', positionId: 'eip155:8453:Uniswap V3:7' }, mark = targetMark(targetKey(aave));
    expect(placeOfMark(mark, [pool, aave, { ...aave }])).toEqual(aave); expect(placeOfMark(mark, [pool])).toBeNull();
    // Two keys with one mark, found by search: neither is chosen.
    const seen = new Map<string, string>(); let twins: [string, string] | null = null;
    for (let i = 0; !twins; i++) { const id = `p${i}`, at = targetMark(targetKey({ ...aave, positionId: id })), other = seen.get(at); if (other) twins = [other, id]; else seen.set(at, id); }
    expect(placeOfMark(targetMark(targetKey({ ...aave, positionId: twins[0] })), twins.map(positionId => ({ ...aave, positionId })))).toBeNull();
  });
  it('writes where to look only when it can write all of it', () => {
    const where = (over: object) => ({ networks: [], protocols: [], assets: [], ...over }) as Parameters<typeof guardianLinkScope>[0];
    expect(guardianLinkScope(where({ networks: ['base'], assets: ['USDC'] }), 'STABLECOIN')).toEqual({ kind: 'WALLET', networks: ['base'], protocols: [], assets: [USDC_BASE] });
    // Ether in a wallet is the native one; in a position it is also the wrapped token.
    expect(guardianLinkScope(where({ networks: ['base'], assets: ['ETH'] }), 'IDLE')).toMatchObject({ assets: ['base:native'] });
    expect(guardianLinkScope(where({ networks: ['base'], assets: ['ETH'] }), 'LENDING')).toMatchObject({ assets: ['base:0x4200000000000000000000000000000000000006', 'base:native'] });
    expect(guardianLinkScope(where({}), 'LENDING')).toEqual({ kind: 'WALLET', networks: [], protocols: [], assets: [] });
    for (const [asked, type] of [[{ networks: ['bitcoin'] }, 'IDLE'], [{ assets: ['NOTATOKEN'] }, 'IDLE'], [{ assets: ['USDC', 'NOTATOKEN'] }, 'STABLECOIN'], [{ assets: ['WETH', 'USDC'] }, 'LIQUIDITY'], [{ protocols: ['Aave V3'] }, 'STABLECOIN']] as const) expect(guardianLinkScope(where(asked), type), JSON.stringify(asked)).toBeNull();
  });
  it('is recognised by delivery only when it is whole', () => {
    const path = guardianLinkPath({ kind: 'CHANGE', ruleId: ruleId('b'), op: 'PAUSE' })!;
    expect([path, guardianPagePath(ruleId('b'))].map(isGuardianLink)).toEqual([true, true]);
    for (const other of [`${path}A`, `https://evil.example${path}`, `${GUARDIANS_PAGE}?next=x#guardian=`, guardianPagePath('occ_x'), `${guardianPagePath(ruleId('b'))}&x=1`, GUARDIANS_PAGE]) expect(isGuardianLink(other), other).toBe(false);
  });
});

describe('what an edit changes, in words', () => {
  const saved: GuardianSettings = { name: 'Mine', type: 'LENDING', mode: 'NOTIFY', scope: { kind: 'WALLET', networks: [], protocols: [], assets: [] }, expression: health, cooldownMinutes: 360, recovery: true, recipe: null, timezone: 'UTC', telegram: true };
  const lines = (was: GuardianSettings, now: Partial<GuardianSettings>, language: 'EN' | 'PT' = 'EN') => guardianChanges(was, { ...was, ...now }, language).map(({ label, was: before, now: after }) => `${label}: ${before} → ${after}`);
  it('names each setting that is another one, and no other', () => {
    expect(lines(saved, {})).toEqual([]);
    expect(lines(saved, { expression: { ...health, checkEveryMinutes: 60 }, cooldownMinutes: 0, recovery: false, mode: 'MONITOR' })).toEqual(['Check every: 15 minutes → 1 hour', 'What it does: Notify me → Only record', 'Notify again after: 6 hours → At once', 'Tell me when it is over: yes → no']);
    expect(lines(saved, { mode: 'MONITOR', recovery: false }, 'PT')).toEqual(['O que ele faz: Avisar → Só registrar', 'Avisar quando passar: sim → não']);
  });
  it('says all of what it prepares, its limits included', () => {
    const prepares = (recipe: GuardianRecipe): Partial<GuardianSettings> => ({ mode: 'PREPARE', recipe }), base = { ...saved, ...prepares({ kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '1.8' } }) };
    expect(lines(base, prepares({ kind: 'REPAY', target: { metric: 'LTV', value: '40.5' } }))).toEqual(['Workflow: Repay the loan (Until: health factor 1.8) → Repay the loan (Until: loan-to-value 40.5%)']);
    expect(lines({ ...saved, ...prepares(rebalance(50)) }, prepares({ kind: 'REBALANCE', range: { kind: 'PERCENT', percent: '5' }, slippageBps: 100 }))).toEqual(['Workflow: Rebalance the position (New range: Same width as now, Max price difference: 0.5%) → Rebalance the position (New range: ±5%, Max price difference: 1%)']);
    expect(lines({ ...saved, ...prepares({ kind: 'CONVERT', to: convertInto('USDC', ['base']), slippageBps: 50 }) }, prepares({ kind: 'CONVERT', to: convertInto('USDC', ['base', 'solana']), slippageBps: 50 }))).toEqual(['Workflow: Convert the coin (Into: USDC (Base), Max price difference: 0.5%) → Convert the coin (Into: USDC (Base, Solana), Max price difference: 0.5%)']);
    expect(lines({ ...saved, ...prepares({ kind: 'SUPPLY', keep: '0' }) }, prepares({ kind: 'SUPPLY', keep: '12.5' }), 'PT')).toEqual(['Fluxo: Depositar o saldo (Manter na carteira: 0) → Depositar o saldo (Manter na carteira: 12,5)']);
  });
});
