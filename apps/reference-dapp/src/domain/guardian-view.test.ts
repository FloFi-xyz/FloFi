// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-POSITION-GUARDIAN-001: one entry per Guardian over its wallets, exact position matching, and the words every surface shares, in both languages. */
import { describe, expect, it } from 'vitest';
import { GUARDIAN_METRICS, GUARDIAN_TYPES, readGuardian, targetMark } from '../automations/guardian';
import type { GuardiansView, HistoryEntryView } from '../automations/views';
import { portuguese } from '../i18n/pt';
import { portugueseGuardianView } from '../i18n/pt-guardian-view';
import { alertOf, EVM_A, EVM_B, guardianId, guardianRule, guardiansView, guardianView, minutesAgo, NOW, poolTarget, reading, report, ruleId, SOL_A, target, without } from '../test-utils/guardian-fixture';
import { agoText, alertsLabel, attentionLabel, attentionText, changeProblems, checkLine, codeText, groupGuardians, guardianAutomation, guardianRefs, guardianSettings, guardiansOfPosition, historyLines, keepUnread, missingText, outcomeText, partialText, readingLine,
  refusalText, scopeIn, scopeLine, statusLabel, targetLine, typeLabel, unreadText, untilText, valueLine, walletRead, type GuardedPosition } from './guardian-view';

const at = Date.parse(NOW), both = <T,>(say: (language: 'EN' | 'PT') => T): readonly [T, T] => [say('EN'), say('PT')];
const lending = (over = {}, targets = [target()]) => guardianView('LENDING', { report: report(targets), ...over });

describe('one entry per Guardian', () => {
  it('joins the rules of several wallets: the targets of all, the oldest check, the nearest next one, and every wallet’s version', () => {
    const low = target({ readings: [reading('HEALTH_FACTOR', '1.21', 'TRUE')], alerted: true });
    const view = guardiansView([guardianRule(EVM_A, 'c', lending(), { version: 3, lastEvaluationAt: minutesAgo(4), nextEvaluationAt: minutesAgo(-11) }),
      guardianRule(EVM_B, 'd', lending({ attention: 'ALERT', report: report([low], { untracked: 2, scan: 'PARTIAL', code: 'POSITIONS_UNAVAILABLE' }) }), { version: 7, lastEvaluationAt: minutesAgo(9), nextEvaluationAt: minutesAgo(-6) })]);
    const [entry, ...others] = groupGuardians(view);
    expect(others).toEqual([]);
    expect(entry).toMatchObject({ id: guardianId('a'), name: 'My loan', state: 'ACTIVE', attention: 'ALERT', lastCheckAt: minutesAgo(9), nextCheckAt: minutesAgo(-6), untracked: 2, partial: true, gaps: ['POSITIONS_UNAVAILABLE'], uneven: false });
    // What holds comes first, and each target says whose it is.
    expect(entry!.targets.map(item => [item.owner.address, item.ruleId, item.truth])).toEqual([[EVM_B.address, ruleId('d'), 'TRUE'], [EVM_A.address, ruleId('c'), 'FALSE']]);
    expect(entry!.targets[0]!.mark).toBe(targetMark(low.key));
    expect(guardianRefs(entry!, 'PAUSE')).toEqual([{ ...EVM_A, ruleId: ruleId('c'), version: 3 }, { ...EVM_B, ruleId: ruleId('d'), version: 7 }]);
  });
  it('says when it runs in some wallets only, and a change is about the rules it can change', () => {
    const entry = groupGuardians(guardiansView([guardianRule(EVM_A, 'c', lending()), guardianRule(EVM_B, 'd', lending({ attention: 'ALERT' }), { state: 'PAUSED', nextEvaluationAt: null, lastEvaluationAt: minutesAgo(900) })]))[0]!;
    // A paused rule's last check is old on purpose: it neither ages the entry nor asks for attention.
    expect(entry).toMatchObject({ state: 'MIXED', lastCheckAt: minutesAgo(5), attention: null });
    expect(['PAUSE', 'RESUME', 'DELETE', 'EDIT'].map(change => guardianRefs(entry, change as 'PAUSE').map(ref => ref.ruleId))).toEqual([[ruleId('c')], [ruleId('d')], [ruleId('c'), ruleId('d')], [ruleId('c'), ruleId('d')]]);
    expect(both(language => statusLabel(entry, language))).toEqual(['Partly paused', 'Pausado em parte']);
  });
  it('a Guardian that lost its wallet still asks, though it is paused, and is offered to go on only once the wallet is back', () => {
    const stopped = (attention: 'REVOKED' | null) => groupGuardians(guardiansView([guardianRule(EVM_A, 'c', lending({ attention }), { state: 'PAUSED', lastOutcome: 'GUARDIAN_WALLET_REVOKED' })]))[0]!, ref = { ...EVM_A, ruleId: ruleId('c'), version: 1 };
    expect([stopped('REVOKED').attention, stopped(null).attention]).toEqual(['REVOKED', null]);
    expect([guardianRefs(stopped('REVOKED'), 'RESUME'), guardianRefs(stopped('REVOKED'), 'DELETE'), guardianRefs(stopped(null), 'RESUME')]).toEqual([[], [ref], [ref]]);
  });
  it('sorts by what needs the owner, then by what runs, then the newest', () => {
    const rule = (letter: string, attention: Parameters<typeof lending>[0] extends never ? never : string | null, over = {}) => guardianRule(EVM_A, letter, guardianView('LENDING', { id: guardianId(letter), attention: attention as never }), over);
    const view = guardiansView([rule('b', null, { state: 'PAUSED' }), rule('c', null, { createdAt: minutesAgo(50) }), rule('d', 'CLOSED'), rule('e', 'UNREAD'), rule('f', null, { createdAt: minutesAgo(10) }), rule('g', 'ALERT'), rule('h', 'PREPARE'), rule('i', 'REVOKED', { state: 'PAUSED' })]);
    expect(groupGuardians(view).map(entry => entry.id.at(-1))).toEqual(['h', 'g', 'i', 'e', 'd', 'f', 'c', 'b']);
  });
  it('lists one a newer FloFi saved by itself, without inventing what it is; a deleted one and an ordinary automation are not Guardians', () => {
    const entries = groupGuardians(guardiansView([guardianRule(EVM_A, 'c', null, { name: 'Later' }), guardianRule(EVM_A, 'd', lending(), { state: 'ARCHIVED' }), without(guardianRule(EVM_A, 'e', null), 'guardian')]));
    expect(entries.map(entry => [entry.id, entry.name, entry.guardian, entry.attention])).toEqual([[ruleId('c'), 'Later', null, null]]);
    expect(typeLabel(entries[0]!, 'PT')).toBe('Guardian');
    // It is not checked here, so it is not said to be monitoring.
    expect(both(language => statusLabel(entries[0]!, language))).toEqual(['Needs a newer version of FloFi', 'Precisa de uma versão mais nova do FloFi']); expect(statusLabel({ state: 'PAUSED', guardian: null }, 'EN')).toBe('Paused');
    expect(guardianRefs(entries[0]!, 'EDIT')).toEqual([]);
    expect(guardianRefs(entries[0]!, 'DELETE')).toHaveLength(1);
  });
  it('says when an edit reached some wallets only, and where alerts go', () => {
    const uneven = (...given: ReturnType<typeof guardianRule>[]) => groupGuardians(guardiansView(given))[0]!.uneven, on = (...networks: string[]) => ({ scope: { kind: 'WALLET' as const, networks, protocols: [], assets: [] } });
    const rules = [guardianRule(EVM_A, 'c', lending()), guardianRule(SOL_A, 'd', lending({ cooldownMinutes: 5 }))];
    expect([uneven(...rules), uneven(guardianRule(EVM_A, 'c', lending()), guardianRule(EVM_B, 'd', lending(), { name: 'Old name' })), uneven(guardianRule(EVM_A, 'c', lending(on('base'))), guardianRule(EVM_B, 'd', lending(on('ethereum'))))]).toEqual([true, true, true]);
    // An EVM and a Solana wallet each keep their own part of one scope: that is no difference.
    expect(uneven(guardianRule(EVM_A, 'c', lending(on('base'))), guardianRule(SOL_A, 'd', lending(on('solana'))))).toBe(false);
    const linked = (a: boolean, b: boolean) => ({ wallets: [{ ...EVM_A, telegram: a }, { ...SOL_A, telegram: b }] });
    const alerts = (view: Partial<GuardiansView>, list = rules) => groupGuardians(guardiansView(list, view))[0]!;
    expect([linked(true, true), linked(true, false), linked(false, false), {}].map(view => alerts(view).alerts)).toEqual(['TELEGRAM', 'PARTLY', 'FLOFI', 'FLOFI']);
    expect(alerts(linked(true, true), rules.map(rule => ({ ...rule, telegramEnabled: false }))).alerts).toBe('FLOFI');
    expect(alerts(linked(true, true), rules.map(rule => ({ ...rule, guardian: { ...rule.guardian!, mode: 'MONITOR' as const } }))).alerts).toBe('NONE');
    expect(['NONE', 'FLOFI', 'TELEGRAM', 'PARTLY'].map(value => alertsLabel({ alerts: value as 'NONE' }, 'PT'))).toEqual(['Sem alertas', 'FloFi', 'FloFi e Telegram', 'FloFi, e Telegram em algumas carteiras']);
  });
  it('keeps an entry’s own open alerts, newest first', () => {
    const mine = guardianRule(EVM_A, 'c', lending()), other = guardianRule(EVM_A, 'd', guardianView('LIQUIDITY', { id: guardianId('b') }));
    const view = guardiansView([mine, other], { pending: [alertOf(mine, 'e', { dueAt: minutesAgo(90) }), alertOf(other, 'f'), alertOf(mine, 'g', { dueAt: minutesAgo(3) })] });
    expect(groupGuardians(view).find(entry => entry.id === guardianId('a'))!.pending.map(alert => alert.occurrenceId.at(-1))).toEqual(['g', 'e']);
  });
  it('an edit starts from exactly what was saved, and is sent as the automation the server reads', () => {
    const rule = guardianRule(EVM_A, 'c', lending({ mode: 'PREPARE', recipe: { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '2' } } }), { telegramEnabled: false }), settings = guardianSettings({ rules: [rule] })!;
    expect(settings).toMatchObject({ name: 'My loan', type: 'LENDING', timezone: 'America/Sao_Paulo', telegram: false, expression: rule.guardian!.expression });
    const { guardian, ...input } = guardianAutomation(settings, guardianId('z'));
    expect(input).toMatchObject({ version: 1, kind: 'PRICE_TRIGGER', action: null, expiresAt: null, limits: { cooldownMinutes: 0 } });
    expect(readGuardian({ ...guardian, version: 1, account: null })).toMatchObject({ ok: true, guardian: { id: guardianId('z'), recipe: { kind: 'REPAY' } } });
    expect(guardianSettings({ rules: [guardianRule(EVM_A, 'd', null)] })).toBeNull();
  });
});

describe('one scope over an EVM and a Solana wallet', () => {
  const wide = { kind: 'WALLET' as const, networks: [] as string[], protocols: [] as string[], assets: [] as string[] }, usdc = `base:0x${'8'.repeat(40)}`, sol = 'solana:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  it('gives each wallet its own part, and never turns "none of yours" into "all"', () => {
    expect([scopeIn(wide, EVM_A), scopeIn(wide, SOL_A)]).toEqual([wide, wide]);
    const both = { ...wide, networks: ['base', 'solana'], protocols: ['Aave V3', 'Kamino Lend'], assets: [usdc, sol] };
    expect([scopeIn(both, EVM_A), scopeIn(both, SOL_A)]).toEqual([{ ...wide, networks: ['base'], protocols: ['Aave V3'], assets: [usdc] }, { ...wide, networks: ['solana'], protocols: ['Kamino Lend'], assets: [sol] }]);
    for (const only of [{ ...wide, networks: ['base'] }, { ...wide, protocols: ['Aave V3'] }, { ...wide, assets: [usdc] }, { ...both, assets: [usdc] }]) expect(scopeIn(only, SOL_A)).toBeNull();
    const position = { kind: 'POSITION' as const, network: 'solana', protocol: 'Kamino Lend', positionId: 'x', asset: null }; expect([scopeIn(position, SOL_A), scopeIn(position, EVM_A)]).toEqual([position, null]);
  });
  it('an edit starts from the whole of it, and leaves every wallet’s part as it was', () => {
    const parts = (evm: Partial<typeof wide>, solana: Partial<typeof wide>) => [guardianRule(EVM_A, 'c', lending({ scope: { ...wide, ...evm } })), guardianRule(SOL_A, 'd', lending({ scope: { ...wide, ...solana } }))];
    for (const rules of [parts({}, {}), parts({ networks: ['base', 'ethereum'], protocols: ['Aave V3'] }, { networks: ['solana'], protocols: ['Kamino Lend'] })]) { const { scope } = guardianSettings({ rules })!; expect(rules.map(rule => scopeIn(scope, rule.owner))).toEqual(rules.map(rule => rule.guardian!.scope)); }
    // Narrowed in one wallet only: the other one, which still follows everything it has, is not narrowed or refused by the next edit.
    const { scope } = guardianSettings({ rules: parts({ networks: ['base'], protocols: ['Aave V3'] }, {}) })!;
    expect([scopeIn(scope, EVM_A), scopeIn(scope, SOL_A)]).toEqual([{ ...wide, networks: ['base'], protocols: ['Aave V3'] }, { ...wide, networks: ['solana'], protocols: ['Jupiter Lend', 'Kamino Lend'] }]);
    expect(both(language => scopeLine(groupGuardians(guardiansView(parts({ networks: ['base'] }, { networks: ['solana'] })))[0]!, language))).toEqual(['Base, Solana', 'Base, Solana']);
    expect([scopeLine({ guardian: lending(), rules: parts({}, {}) }, 'PT'), scopeLine({ guardian: null, rules: [] }, 'EN')]).toEqual(['Todas as posições', '—']);
  });
});

describe('a quiet refresh', () => {
  const a = guardianRule(EVM_A, 'c', lending()), b = guardianRule(EVM_B, 'd', lending()), last = guardiansView([a, b], { pending: [alertOf(b, 'e')], wallets: [{ ...EVM_A, telegram: false }, { ...EVM_B, telegram: true }], telegramLinked: true });
  it('a wallet that did not answer keeps what it last said, and stays named', () => {
    const next = guardiansView([a], { wallets: [{ ...EVM_A, telegram: false }, EVM_B], unread: [{ ...EVM_B, code: 'AUTOMATION_UNAVAILABLE' }] }), kept = keepUnread(last, next);
    expect(kept.rules.map(rule => rule.ruleId)).toEqual([a.ruleId, b.ruleId]);
    expect([kept.pending.length, kept.unread, kept.telegramLinked, kept.wallets[1]]).toEqual([1, next.unread, true, { ...EVM_B, telegram: true }]);
    expect(walletRead(kept, EVM_B)).toBe(false); expect(walletRead(kept, EVM_A)).toBe(true); expect(walletRead(kept, SOL_A)).toBe(false);
  });
  it('a wallet that is no longer the person’s, or whose session was refused, keeps nothing; without a last answer there is nothing to keep', () => {
    const left = guardiansView([a], { wallets: [EVM_A] }), refused = guardiansView([a], { wallets: [EVM_A, EVM_B], unread: [{ ...EVM_B, code: 'WALLET_SESSION_REQUIRED' }] }), silent = guardiansView([a], { wallets: [EVM_A, EVM_B], unread: [{ ...EVM_B, code: 'AUTOMATION_UNAVAILABLE' }] });
    expect(keepUnread(last, left)).toBe(left); expect(keepUnread(last, refused)).toBe(refused); expect(keepUnread(null, silent)).toBe(silent);
  });
  it('says what is missing from a list and from a check', () => {
    const view = (over: Partial<GuardiansView>) => both(language => missingText(guardiansView([], over), language));
    expect(view({})).toEqual([null, null]);
    expect(view({ unread: [{ ...EVM_B, code: 'X_FAILED' }], omittedWallets: 1 })).toEqual(['Wallet 0xb2b2…b2b2 could not be read. 1 more wallet is not shown.', 'A carteira 0xb2b2…b2b2 não pôde ser lida. Mais 1 carteira não aparece aqui.']);
    expect(view({ unread: [{ ...EVM_A, code: 'X_FAILED' }, { ...EVM_B, code: 'X_FAILED' }], omittedWallets: 3, walletsUnknown: true })[0]).toBe('The list of your wallets could not be read. 2 wallets could not be read. 3 more wallets are not shown.');
    expect(both(language => partialText({ partial: true, gaps: ['POSITIONS_UNAVAILABLE'], untracked: 4 }, language))).toEqual(['Part of what it watches could not be read in the last check. Your positions could not be read. Not followed here: 4. A Guardian follows a limited number in each wallet, and a pool position only when its value is known.',
      'Parte do que ele acompanha não pôde ser lida na última verificação. Suas posições não puderam ser lidas. Fora do acompanhamento: 4. Um Guardian acompanha um número limitado em cada carteira, e uma posição em pool só quando o valor dela é conhecido.']);
    expect(partialText({ partial: false, gaps: [], untracked: 0 }, 'EN')).toBeNull();
  });
});

describe('the Guardians of one position', () => {
  const aave: GuardedPosition = { owner: EVM_A, network: 'base', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', kind: 'LENDING' };
  const pool: GuardedPosition = { owner: EVM_A, network: 'base', protocol: 'Uniswap V3', positionId: 'eip155:8453:Uniswap V3:4021', kind: 'LIQUIDITY' };
  const found = (rules: Parameters<typeof guardiansView>[0], position: GuardedPosition) => guardiansOfPosition(guardiansView(rules), position).map(item => [item.rule.ruleId.at(-1), item.target?.positionId ?? null]);
  const named = (over = {}) => guardianView('LIQUIDITY', { scope: { kind: 'POSITION', network: 'base', protocol: 'Uniswap V3', positionId: 'eip155:8453:Uniswap V3:4021', asset: null }, ...over });
  it('matches the wallet, the network, the protocol and the id together: wallet A never shows wallet B’s, and one id on two chains is two positions', () => {
    // Every Aave account on Base has the same position id: only the wallet tells them apart.
    const rules = [guardianRule(EVM_A, 'c', lending()), guardianRule(EVM_B, 'd', lending({ attention: 'ALERT' }))];
    expect(found(rules, aave)).toEqual([['c', aave.positionId]]);
    expect(found(rules, { ...aave, owner: EVM_B })).toEqual([['d', aave.positionId]]);
    expect(found(rules, { ...aave, owner: SOL_A })).toEqual([]);
    const pools = [guardianRule(EVM_A, 'e', named({ report: report([poolTarget()]) }))];
    expect(found(pools, pool)).toEqual([['e', pool.positionId]]);
    expect(found(pools, { ...pool, network: 'arbitrum-one', positionId: 'eip155:42161:Uniswap V3:4021' })).toEqual([]);
    expect(found(pools, { ...pool, network: 'arbitrum-one' })).toEqual([]);
    // The Portfolio knows a chain; the scope names a registry key. An EVM address is the same in any case.
    expect(found(pools, { ...pool, network: 'eip155:8453', owner: { namespace: 'eip155', address: EVM_A.address.toUpperCase().replace('0X', '0x') } })).toEqual([['e', pool.positionId]]);
  });
  it('a wallet-wide Guardian counts by what it read: a whole read that does not list the position does not watch it', () => {
    const wide = (over: Parameters<typeof report>[1] | null, targets = [] as Parameters<typeof report>[0]) => guardianRule(EVM_A, 'c', guardianView('LENDING', { report: over === null ? null : report(targets, over) }));
    expect(found([wide({})], aave)).toEqual([]);
    expect(found([wide({ scan: 'PARTIAL', untracked: 1 })], aave)).toEqual([]);
    // Not read yet, or not wholly: it covers the position, and nothing is said of it.
    expect(found([wide(null)], aave)).toEqual([['c', null]]);
    expect(found([wide({ scan: 'UNAVAILABLE' })], aave)).toEqual([['c', null]]);
    expect(found([wide(null)], pool)).toEqual([]);
    expect(found([wide(null)], without(aave, 'kind'))).toEqual([]);
    const only = (scope: object) => guardianRule(EVM_A, 'c', guardianView('LENDING', { scope: { kind: 'WALLET', networks: [], protocols: [], assets: [], ...scope } }));
    expect(found([only({ networks: ['ethereum'] })], aave)).toEqual([]); expect(found([only({ protocols: ['Kamino Lend'] })], aave)).toEqual([]); expect(found([only({ networks: ['base'], protocols: ['Aave V3'] })], aave)).toEqual([['c', null]]);
    // A filter of assets is not known to let it in until a check says so.
    const usdc = `base:0x${'8'.repeat(40)}`; expect([found([only({ assets: [usdc] })], aave), found([only({ assets: [usdc] })], { ...aave, asset: usdc })]).toEqual([[], [['c', null]]]);
  });
  it('one deposit is told from another, and Guardians of an asset of the wallet are not about a position', () => {
    const usdc = `base:0x${'8'.repeat(40)}`, dai = `base:0x${'5'.repeat(40)}`, deposit = (asset: string) => target({ label: 'USDC', asset, symbol: 'USDC', readings: [reading('MARKET_APY', '4.12')] });
    const rules = [guardianRule(EVM_A, 'c', guardianView('YIELD', { report: report([deposit(usdc)]) })), guardianRule(EVM_A, 'd', guardianView('STABLECOIN', { report: report([target({ label: 'USDC', protocol: null, positionId: null, asset: usdc })]) }))];
    expect(found(rules, { ...aave, asset: usdc })).toEqual([['c', aave.positionId]]); expect(found(rules, { ...aave, asset: dai })).toEqual([]); expect(found(rules, aave)).toEqual([['c', aave.positionId]]);
  });
  it('puts what holds first, a paused one last, and leaves out what is deleted or over', () => {
    const rules = [guardianRule(EVM_A, 'c', lending({ attention: 'ALERT' }, [target({ readings: [reading('HEALTH_FACTOR', '1.1', 'TRUE')] })]), { state: 'PAUSED' }), guardianRule(EVM_A, 'd', lending()), guardianRule(EVM_A, 'e', lending({ attention: 'ALERT' }, [target({ readings: [reading('LTV', '81', 'TRUE')] })])),
      guardianRule(EVM_A, 'f', lending(), { state: 'ARCHIVED' }), guardianRule(EVM_A, 'g', lending(), { state: 'EXPIRED' })];
    expect(guardiansOfPosition(guardiansView(rules), aave).map(item => [item.rule.ruleId.at(-1), item.attention])).toEqual([['e', 'ALERT'], ['d', null], ['c', null]]);
  });
});

describe('words', () => {
  it('names a target without repeating itself', () => {
    expect([target(), poolTarget(), target({ label: 'USDC', network: 'solana', protocol: null, positionId: null }), target({ label: 'USDC', asset: 'base:0x1' }), target({ label: 'Jupiter Lend · SOL/USDC', protocol: 'Jupiter Lend', network: 'solana' })].map(targetLine))
      .toEqual(['Aave V3 · Base', 'WETH/USDC · Uniswap V3 · Base', 'USDC · Solana', 'USDC · Aave V3 · Base', 'Jupiter Lend · SOL/USDC · Solana']);
  });
  it('says a figure in its unit, a change with what it was, and never a number for what is not known', () => {
    const line = (item: Parameters<typeof readingLine>[0], symbol: string | null = null) => both(language => readingLine(item, symbol, language));
    expect(line(reading('HEALTH_FACTOR', '1.4287'))).toEqual(['Health factor 1.42', 'Fator de saúde 1,42']);
    expect(line(reading('IN_RANGE', '0', 'TRUE'))).toEqual(['Out of range', 'Fora da faixa']);
    expect(line(reading('BORROW_APY', '7.1', 'TRUE', { from: '5' }))).toEqual(['Borrow rate 7.1% (was 5%)', 'Taxa do empréstimo 7,1% (era 5%)']);
    // Its first check is what later ones are compared with: there is nothing to say of it yet.
    expect([reading('BORROW_APY', '5', 'FALSE', { from: '5' }), reading('BORROW_APY', '5', 'FALSE', { from: null })].map(item => line(item)[0])).toEqual(['Borrow rate 5%', 'Borrow rate 5%']);
    expect(line(reading('AVAILABLE_BALANCE', '812.4'), 'USDC')).toEqual(['Available balance 812.4 USDC', 'Saldo disponível 812,4 USDC']);
    expect(line(reading('BETTER_APY', '2', 'TRUE'))).toEqual(['Extra APY elsewhere 2 percentage points', 'APY a mais em outro mercado 2 pontos percentuais']);
    expect(line(reading('LTV', null, 'UNKNOWN', { code: 'PORTFOLIO_BUSY' }))).toEqual(['Loan-to-value —', 'LTV —']);
    expect(line(reading('HEALTH_FACTOR', null, 'FALSE', { code: 'POSITION_NO_DEBT' }))).toEqual(['Health factor: no debt', 'Fator de saúde: sem dívida']);
    expect(line(reading('BETTER_APY', null, 'FALSE', { code: 'NO_QUALIFYING_MARKET' }))).toEqual(['Extra APY elsewhere: no other market qualifies now', 'APY a mais em outro mercado: nenhum outro mercado atende aos critérios agora']);
    expect(line(reading('RANGE_DISTANCE', null, 'FALSE', { code: 'POSITION_FULL_RANGE' }))).toEqual(['Distance to the range edge: full range', 'Distância até a borda da faixa: faixa inteira']);
    for (const metric of GUARDIAN_METRICS) for (const text of line(reading(metric, '1'), 'USDC')) expect(text, metric).toMatch(/^\p{Lu}[^\n]*$/u);
  });
  it('puts the comparison that holds first, says what became of a position that is gone, and why a figure is a dash', () => {
    const idle = target({ label: 'USDC', protocol: null, positionId: null, symbol: 'USDC', readings: [reading('AVAILABLE_USD', '812.4', 'FALSE'), reading('BEST_APY', '5.2', 'TRUE', { id: 'c2' })] });
    expect(both(language => valueLine(idle, language))).toEqual(['Highest APY available 5.2% · Available balance $812.40', 'Maior APY disponível 5,2% · Saldo disponível $812,40']);
    expect(both(language => valueLine(target({ state: 'LIQUIDATED' }), language))).toEqual(['Liquidated', 'Liquidada']); expect(both(language => valueLine(target({ state: 'CLOSED' }), language))).toEqual(['Closed', 'Fechada']);
    expect(valueLine(target({ readings: [] }), 'EN')).toBe('—');
    const dark = target({ state: 'UNREAD', readings: [reading('PEG_DEVIATION', null, 'UNKNOWN', { code: 'PEG_SOURCES_DISAGREE' }), reading('EXPOSURE_USD', null, 'UNKNOWN', { code: 'PORTFOLIO_PARTIAL' })] });
    expect(both(language => unreadText(dark, language))).toEqual(['Two price sources disagree. Part of your wallet could not be read, so the total is not known', 'Duas fontes de preço discordam. Parte da sua carteira não pôde ser lida, então o total não é conhecido']);
    // One the scan did not list has no figure of its own: the scan says why.
    const unlisted = target({ state: 'UNREAD', readings: [], truth: 'UNKNOWN' });
    expect([unreadText(target(), 'EN'), unreadText(unlisted, 'EN'), unreadText({ ...unlisted, gap: 'POSITIONS_UNAVAILABLE' }, 'PT'), valueLine(unlisted, 'EN')]).toEqual([null, 'This value could not be read', 'Suas posições não puderam ser lidas', '—']);
  });
  it('tells times as a person does', () => {
    const ago = (minutes: number) => both(language => agoText(minutesAgo(minutes), at, language));
    expect([ago(0), ago(-2), ago(1), ago(59), ago(60), ago(23 * 60 + 59), ago(24 * 60), ago(72 * 60)].map(pair => pair.join('|'))).toEqual(['just now|agora', 'just now|agora', '1 min ago|há 1 min', '59 min ago|há 59 min', '1 h ago|há 1 h', '23 h ago|há 23 h', '1 day ago|há 1 dia', '3 days ago|há 3 dias']);
    expect([untilText(minutesAgo(3), at, 'EN'), untilText(minutesAgo(-1), at, 'PT'), untilText(minutesAgo(-10), at, 'PT'), untilText(minutesAgo(-120), at, 'EN')]).toEqual(['in a moment', 'em instantes', 'em 10 min', 'in 2 h']);
    expect(both(language => checkLine({ lastCheckAt: minutesAgo(5), nextCheckAt: minutesAgo(-10) }, at, language))).toEqual(['Checked 5 min ago · next in 10 min', 'Verificado há 5 min · próxima em 10 min']);
    expect(both(language => checkLine({ lastCheckAt: null, nextCheckAt: null }, at, language))).toEqual(['Not checked yet', 'Ainda não verificado']); expect(agoText('', at, 'EN')).toBe('—');
  });
  it('a Guardian is masculine in Portuguese, and says why it asks', () => {
    expect((['ACTIVE', 'PAUSED', 'EXPIRED', 'ARCHIVED'] as const).map(state => both(language => statusLabel({ state, guardian: lending() }, language)).join('|'))).toEqual(['Monitoring|Monitorando', 'Paused|Pausado', 'Ended|Encerrado', 'Deleted|Excluído']);
    expect((['PREPARE', 'ALERT', 'CLOSED', 'UNREAD', 'REVOKED'] as const).map(attention => both(language => attentionLabel(attention, 'LENDING', language)).join('|')))
      .toEqual(['Action available|Ação disponível', 'Needs attention|Requer atenção', 'Position closed|Posição fechada', 'No reading|Sem leitura', 'Wallet removed|Carteira removida']);
    expect(both(language => attentionLabel('CLOSED', 'STABLECOIN', language))).toEqual(['No longer held', 'Fora da carteira']);
    expect(both(language => attentionText({ attention: 'ALERT', guardian: lending() }, language))).toEqual(['Health factor is below 1.5.', 'Fator de saúde está abaixo de 1,5.']);
    for (const attention of ['CLOSED', 'UNREAD', 'REVOKED'] as const) expect(attentionText({ attention, guardian: null }, 'PT')).not.toBe(attentionText({ attention, guardian: null }, 'EN'));
    expect(attentionText({ attention: null, guardian: null }, 'EN')).toBeNull();
    expect(GUARDIAN_TYPES.map(type => typeLabel({ guardian: guardianView(type) }, 'PT'))).toContain('Guardian de empréstimo');
  });
  it('a refused change speaks of a Guardian, not of an automation or its schedule, and names the wallet it is about', () => {
    expect(both(language => refusalText('AUTOMATION_VERSION_CONFLICT', language))).toEqual(['This Guardian changed in the meantime. Try again.', 'Este Guardian mudou nesse meio-tempo. Tente de novo.']);
    expect(refusalText('AUTOMATION_REPLACE_UNSUPPORTED', 'EN')).not.toMatch(/schedule/); expect(refusalText('SOMETHING_NEW', 'PT')).toContain('SOMETHING_NEW');
    expect(both(language => refusalText('GUARDIAN_TOO_MANY_WALLETS', language))).toEqual(['A Guardian covers at most 6 wallets.', 'Um Guardian cobre no máximo 6 carteiras.']);
    // A Guardian takes fewer comparisons than an ordinary condition, and why nothing was prepared has its own words.
    expect(refusalText('CONDITION_TOO_COMPLEX', 'EN')).toBe('This condition is too long. Use at most 4 comparisons.'); expect(refusalText('GUARDIAN_PREPARE_NO_DEBT', 'PT')).toBe('Esta posição não tem dívida.');
    expect(changeProblems([{ ...EVM_A, ok: true, ruleId: ruleId('c'), code: null }, { ...EVM_B, ok: false, ruleId: null, code: 'POSITION_NOT_FOUND' }], 'PT')).toEqual([{ wallet: '0xb2b2…b2b2', text: 'Esta posição não foi encontrada nesta carteira.' }]);
  });
  it('every sentence of its own exists in both languages, plain and without a dash used as punctuation', () => {
    for (const [key, value] of Object.entries(portugueseGuardianView)) { expect(portuguese[key], key).toBe(value); for (const text of [key, value]) expect(text).not.toMatch(/[—–]|automation's|undefined/); if (/[a-z]{4,} /.test(key)) expect(value, key).not.toBe(key); }
    expect(codeText('YIELD_STALE', 'PT')).toBe('Os dados do mercado estão antigos demais');
    // Whatever stopped the read of the wallet's open work, the same figure is unknown for the same reason.
    expect(new Set(['COMMITMENTS_NOT_READ', 'COMMITMENTS_TOO_MANY', 'COMMITMENTS_UNAVAILABLE', 'COMMITMENTS_UNREADABLE', 'ASSET_CATALOG_UNAVAILABLE'].map(code => codeText(code, 'EN')))).toEqual(new Set(['FloFi could not read what your open workflows need']));
    expect(codeText('GUARDIAN_ACCOUNT_UNVERIFIED', 'PT')).toBe('O FloFi não conseguiu confirmar que esta carteira ainda está na sua conta');
  });
});

describe('history', () => {
  const entry = (minutes: number, outcome: string, more: Partial<HistoryEntryView> = {}): HistoryEntryView => ({ at: minutesAgo(minutes), outcome, occurrenceId: null, observation: null, detail: null, ...more });
  it('reads the histories of several wallets as one, newest first, each alert with what was read then', () => {
    const a = { rule: { ruleId: ruleId('c') }, entries: [entry(10, 'REARMED'), entry(300, 'TRIGGERED', { occurrenceId: 'occ_1', targets: [target(), target({ readings: [reading('HEALTH_FACTOR', '1.2', 'TRUE')], alerted: true, network: 'ethereum', positionId: 'eip155:1:Aave V3' })] }), entry(600, 'AUTOMATION_CREATED')] };
    const b = { rule: { ruleId: ruleId('d') }, entries: [entry(60, 'CONDITION_UNKNOWN', { targets: [], detail: { code: 'POSITIONS_UNAVAILABLE' } }), entry(599, 'AUTOMATION_PAUSED', { detail: { version: 2 } })] };
    expect(historyLines([a, b], 'PT').map(line => [line.ruleId.at(-1), line.kind, line.text])).toEqual([['c', 'CLEAR', 'Voltou ao normal'], ['d', 'PROBLEM', 'Não pôde ser lido'], ['c', 'ALERT', 'Alerta'], ['d', 'NOTE', 'Pausado'], ['c', 'NOTE', 'Criado']]);
    // What could not be read says why, for the one target it is about or for the whole check.
    expect(historyLines([b, { rule: a.rule, entries: [entry(5, 'CONDITION_UNKNOWN', { targets: [target({ readings: [reading('HEALTH_FACTOR', null, 'UNKNOWN', { code: 'PORTFOLIO_STALE' })] })] })] }], 'EN').map(line => line.details)).toEqual([['Aave V3 · Base: The last reading is too old'], ['Your positions could not be read'], []]);
    expect(historyLines(a, 'EN')[1]).toMatchObject({ at: minutesAgo(300), occurrenceId: 'occ_1', details: ['Aave V3 · Ethereum: Health factor 1.2', 'Aave V3 · Base: Health factor 1.82'] });
  });
  it('has words for every outcome, in both languages, and never shows a code', () => {
    for (const outcome of ['TRIGGERED', 'CONDITION_MET', 'CONDITION_CLEARED', 'COOLDOWN', 'GUARDIAN_POSITION_CLOSED', 'GUARDIAN_WALLET_REVOKED', 'GUARDIAN_PREPARED', 'CONDITION_UNSUPPORTED', 'PORTFOLIO_BUSY', 'PORTFOLIO_UNAVAILABLE'])
      for (const text of both(language => outcomeText(outcome, language))) expect(text, outcome).not.toMatch(/_|—/);
    expect(outcomeText('PORTFOLIO_BUSY', 'PT')).not.toBe(outcomeText('PORTFOLIO_BUSY', 'EN'));
  });
});
