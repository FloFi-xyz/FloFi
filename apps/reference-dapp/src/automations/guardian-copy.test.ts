// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-POSITION-GUARDIAN-001: what a Guardian says in a chat, with and without its owner's consent. Every figure, position and wallet is invented. */
import { describe, expect, it } from 'vitest';
import { MAX_SEALED_BODY_BYTES } from '../channels/core/delivery.ts';
import { renderSendMessage } from '../channels/telegram/render.ts';
import { GUARDIAN_NOTICE_MAX, guardianLinkLabel, guardianNotice, notificationReply } from './copy.ts';
import { formatWhen } from './explain.ts';
import { encodeGuardianReport } from './guardian-evaluator.ts';
import { GUARDIAN_TYPES, guardianPreset, readGuardian, type Guardian, type GuardianMetric, type GuardianTargetView, type GuardianType } from './guardian.ts';
import type { OccurrenceRecord, RuleRecord } from './store.ts';

const AT = '2026-12-23T17:30:00.000Z', OWNER = { namespace: 'eip155', address: '0x' + 'a1'.repeat(20) } as const, USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
type Seen = { readonly metric: GuardianMetric; readonly value: string | null; readonly from?: string; readonly id?: string };
const target = (over: Partial<GuardianTargetView>, ...seen: readonly Seen[]): GuardianTargetView => ({ key: 'k', label: 'Aave V3', network: 'base', protocol: 'Aave V3', positionId: 'p', asset: null, symbol: null, state: 'OPEN', truth: 'TRUE', alerted: true, ...over,
  readings: seen.map((s, i) => ({ id: s.id ?? `c${i + 1}`, metric: s.metric, truth: 'TRUE', value: s.value, code: null, observedAt: AT, source: 'FIXTURE', ...s.from !== undefined ? { from: s.from } : {} })) });
const guardian = (type: GuardianType, over: Partial<Guardian> = {}): Guardian => {
  const read = readGuardian({ version: 1, id: `grd_${'a'.repeat(26)}`, account: null, type, mode: 'NOTIFY', scope: { kind: 'WALLET', networks: [], protocols: [], assets: [] }, recipe: null, ...guardianPreset(type), ...over });
  if (!read.ok) throw new Error(read.code);
  return read.guardian;
};
/** An alert as the evaluator stores it: its evidence is read back from the row, never handed over. */
const occurrence = (targets: readonly GuardianTargetView[], over: Partial<OccurrenceRecord> = {}): OccurrenceRecord => ({ occurrenceId: `occ_${'b'.repeat(26)}`, kind: 'PRICE', strategy: null, dueAt: new Date(AT), decidedAt: null, updatedAt: new Date(AT),
  observation: encodeGuardianReport({ asOf: AT, scan: 'COMPLETE', code: null, targets, untracked: 0 }), ...over }) as unknown as OccurrenceRecord;
const rule = (value: Guardian | unknown, name = 'My loans'): RuleRecord => ({ ruleId: `aut_${'c'.repeat(26)}`, name, timezone: ZONE, owner: OWNER, definition: { condition: null, guardian: value } }) as unknown as RuleRecord;
const clear = (item: GuardianTargetView): GuardianTargetView => ({ ...item, truth: 'FALSE', alerted: false });
/** The rule after the check that ended the alert, with what that check found. */
const after = (value: RuleRecord, targets: readonly GuardianTargetView[]): RuleRecord => ({ ...value, lastObservation: encodeGuardianReport({ asOf: AT, scan: 'COMPLETE', code: null, untracked: 0, targets }) });
const position = { positionId: 'p2', label: 'WETH/USDC', protocol: 'Uniswap V3' }, asset = { positionId: null, protocol: null, label: 'USDC', symbol: 'USDC', asset: `base:${USDC}` };
/** Each type as its preset watches it, and one target that meets it. */
type Authored = (typeof GUARDIAN_TYPES)[number];
const CASES: Readonly<Record<Authored, { readonly target: GuardianTargetView; readonly en: readonly [string, string]; readonly pt: readonly [string, string] }>> = {
  LENDING: { target: target({}, { metric: 'LIQUIDATION_DISTANCE', value: '12.3456' }),
    en: ['Aave V3 on Base: distance to liquidation 12.34%', 'distance to liquidation is below 20%'], pt: ['Aave V3 na Base: distância até a liquidação 12,34%', 'distância até a liquidação está abaixo de 20%'] },
  LIQUIDITY: { target: target(position, { metric: 'IN_RANGE', value: '0' }),
    en: ['WETH/USDC · Uniswap V3 on Base: price is out of range', 'price is out of range'], pt: ['WETH/USDC · Uniswap V3 na Base: preço está fora da faixa', 'preço está fora da faixa'] },
  STABLECOIN: { target: target(asset, { metric: 'PEG_DEVIATION', value: '0.8231' }),
    en: ['USDC on Base: distance from its peg 0.82%', 'distance from its peg is above 0.5% at every check for 10 minutes'], pt: ['USDC na Base: distância da paridade 0,82%', 'distância da paridade está acima de 0,5% em todas as verificações por 10 minutos'] },
  YIELD: { target: target({ label: 'USDC', symbol: 'USDC', asset: `base:${USDC}` }, { metric: 'BETTER_APY', value: '2.4' }),
    en: ['USDC · Aave V3 on Base: extra APY elsewhere 2.4 percentage points', 'another market pays at least 2 percentage points more at every check for 1 day'],
    pt: ['USDC · Aave V3 na Base: APY a mais em outro mercado 2,4 pontos percentuais', 'outro mercado paga pelo menos 2 pontos percentuais a mais em todas as verificações por 1 dia'] },
  IDLE: { target: target(asset, { metric: 'AVAILABLE_USD', value: '1812.4' }, { metric: 'BEST_APY', value: '4.1' }),
    en: ['USDC on Base: available balance $1,812.40 · highest APY available 4.1%', '(available balance is above $500 and highest APY available is above 3%) at every check for 1 hour'],
    pt: ['USDC na Base: saldo disponível $1.812,40 · maior APY disponível 4,1%', '(saldo disponível está acima de $500 e maior APY disponível está acima de 3%) em todas as verificações por 1 hora'] },
  REWARDS: { target: target(position, { metric: 'FEES_USD', value: '24.1' }),
    en: ['WETH/USDC · Uniswap V3 on Base: fees to collect $24.10', 'fees to collect is above $20'], pt: ['WETH/USDC · Uniswap V3 na Base: taxas a coletar $24,10', 'taxas a coletar está acima de $20'] },
};
const KIND: Readonly<Record<Authored, readonly [string, string]>> = { LENDING: ['Loan Guardian', 'Guardian de empréstimo'], LIQUIDITY: ['Pool Guardian', 'Guardian de liquidez'], STABLECOIN: ['Stablecoin Guardian', 'Guardian de stablecoin'],
  YIELD: ['Yield Guardian', 'Guardian de rendimento'], IDLE: ['Idle balance Guardian', 'Guardian de saldo parado'], REWARDS: ['Rewards Guardian', 'Guardian de recompensas'] };
/** On the rule's own clock, not the server's: 14:30 in São Paulo. */
const ZONE = 'America/Sao_Paulo', WHEN = { EN: formatWhen(AT, ZONE, 'EN'), PT: formatWhen(AT, ZONE, 'PT') };

describe('a Guardian\'s alert', () => {
  for (const type of GUARDIAN_TYPES) it(`${type}: says the target, the value, the owner's limit, the time and what to do, and nothing of it without consent`, () => {
    const { target: seen, en, pt } = CASES[type], value = rule(guardian(type)), o = occurrence([seen]);
    expect(guardianNotice('EN', value, o).full!.text.split('\n')).toEqual([`${KIND[type][0]} “My loans”`, en[0], `Your condition is met: ${en[1]}`, 'Wallet: EVM 0xa1a1…a1a1', WHEN.EN, 'Open FloFi to see the details.']);
    expect(guardianNotice('PT', value, o).full!.text.split('\n')).toEqual([`${KIND[type][1]} “My loans”`, pt[0], `A sua condição foi atingida: ${pt[1]}`, 'Carteira: EVM 0xa1a1…a1a1', WHEN.PT, 'Abra o FloFi para ver os detalhes.']);
    expect(guardianNotice('EN', value, o)).toMatchObject({ prepares: false, format: { title: KIND[type][0] }, full: { format: { title: `${KIND[type][0]} “My loans”` } },
      text: [KIND[type][0], 'Your condition is met.', 'Wallet: EVM 0xa1a1…a1a1', WHEN.EN, 'Open FloFi to see the details.'].join('\n') });
    expect(guardianNotice('PT', value, o).text).toBe([KIND[type][1], 'A sua condição foi atingida.', 'Carteira: EVM 0xa1a1…a1a1', WHEN.PT, 'Abra o FloFi para ver os detalhes.'].join('\n'));
  });
  it('the message for any chat never holds the name, a target, a value or a limit, whatever they are', () => {
    const named = rule(guardian('LENDING', { mode: 'PREPARE', recipe: { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '1.8' } } }), 'Aave on Base under 1.5'), o = occurrence([CASES.LENDING.target], { decidedAt: new Date(AT) });
    for (const language of ['EN', 'PT'] as const) for (const text of [guardianNotice(language, named, o).text, guardianNotice(language, named, o, 'cleared').text, notificationReply(language, named, o).text]) {
      expect(text).not.toMatch(/Aave|Base|1[.,]5|1[.,]8|12[.,]34|20%|liquida|d[ií]vida|debt/i);
      expect(text.length).toBeLessThan(260);
    }
  });
  it('PREPARE says that a workflow can be prepared, and its button opens the alert', () => {
    const recipes: readonly (readonly [Authored, Guardian['recipe'], string, string])[] = [
      ['LENDING', { kind: 'REPAY', target: { metric: 'LTV', value: '50' } }, 'repay part of the debt', 'pagar parte da dívida'], ['LENDING', { kind: 'ADD_COLLATERAL', target: { metric: 'LTV', value: '50' } }, 'add collateral', 'adicionar garantia'],
      ['LENDING', { kind: 'WITHDRAW' }, 'withdraw the deposit', 'sacar o depósito'], ['LIQUIDITY', { kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps: 50 }, 'rebalance the position', 'rebalancear a posição'],
      ['LIQUIDITY', { kind: 'EXIT' }, 'close the position', 'encerrar a posição'], ['REWARDS', { kind: 'COLLECT' }, 'collect the fees', 'coletar as taxas'], ['STABLECOIN', { kind: 'CONVERT', to: { base: 'base:native' }, slippageBps: 50 }, 'convert the stablecoin', 'converter a stablecoin'],
      ['YIELD', { kind: 'MIGRATE' }, 'move the deposit to another market', 'mover o depósito para outro mercado'], ['IDLE', { kind: 'SUPPLY', keep: '0' }, 'supply the available balance', 'depositar o saldo disponível']];
    for (const [type, recipe, en, pt] of recipes) {
      const value = rule(guardian(type, { mode: 'PREPARE', recipe })), o = occurrence([CASES[type].target]);
      expect(guardianNotice('EN', value, o).full!.text.split('\n').at(-1), recipe!.kind).toBe(`You can prepare a workflow to ${en}.`);
      expect(guardianNotice('PT', value, o).full!.text.split('\n').at(-1), recipe!.kind).toBe(`Você pode preparar um fluxo para ${pt}.`);
      expect(guardianNotice('EN', value, o)).toMatchObject({ prepares: true, text: expect.stringMatching(/\nYou can prepare a workflow in FloFi\.$/) });
      expect(guardianNotice('PT', value, o).text).toMatch(/\nVocê pode preparar um fluxo no FloFi\.$/);
    }
    expect([guardianLinkLabel('EN', true), guardianLinkLabel('PT', true), guardianLinkLabel('EN', false), guardianLinkLabel('PT', false)]).toEqual(['Prepare in FloFi', 'Preparar no FloFi', 'Open in FloFi', 'Abrir no FloFi']);
  });
  it('the end of an alert has its own short text, at the time it ended', () => {
    const ended = '2026-12-23T19:05:00.000Z', two = [CASES.LENDING.target, { ...CASES.LENDING.target, network: 'ethereum' }], value = after(rule(guardian('LENDING')), two.map(clear)), o = occurrence(two, { decidedAt: new Date(ended) });
    expect([WHEN.EN, formatWhen(ended, ZONE, 'EN')]).toEqual([expect.stringMatching(/\b14:30 \(America\/Sao_Paulo\)$/), expect.stringMatching(/\b16:05 \(America\/Sao_Paulo\)$/)]);
    expect(guardianNotice('EN', value, o, 'cleared')).toEqual({ prepares: false, format: { title: 'Loan Guardian' }, text: ['Loan Guardian', 'The alert is over. Your condition is no longer met.', 'Wallet: EVM 0xa1a1…a1a1', formatWhen(ended, ZONE, 'EN')].join('\n'),
      full: { format: { title: 'Loan Guardian “My loans”' }, text: ['Loan Guardian “My loans”', 'The alert is over: Aave V3 on Base, Aave V3 on Ethereum', 'Your condition is no longer met: distance to liquidation is below 20%', 'Wallet: EVM 0xa1a1…a1a1', formatWhen(ended, ZONE, 'EN')].join('\n') } });
    expect(guardianNotice('PT', value, o, 'cleared').full!.text.split('\n').slice(1, 3)).toEqual(['O alerta terminou: Aave V3 na Base, Aave V3 na Ethereum', 'A sua condição não está mais atingida: distância até a liquidação está abaixo de 20%']);
    expect(guardianNotice('PT', value, o, 'cleared').text).toContain('\nO alerta terminou. A sua condição não está mais atingida.\n');
  });
  it('says a change with where it started, and an amount in the asset\'s own units', () => {
    const change = guardian('LENDING', { expression: { version: 1, checkEveryMinutes: 15, root: { op: 'IS', id: 'c1', metric: 'BORROW_APY', comparison: 'GT', value: '2', change: true } } }), o = occurrence([target({}, { metric: 'BORROW_APY', value: '8.2', from: '5.9' })]);
    expect(guardianNotice('EN', rule(change), o).full!.text.split('\n').slice(1, 3)).toEqual(['Aave V3 on Base: borrow rate 8.2% (was 5.9%)', 'Your condition is met: borrow rate rose by more than 2 percentage points']);
    expect(guardianNotice('PT', rule(change), o).full!.text).toContain('\nAave V3 na Base: taxa do empréstimo 8,2% (era 5,9%)\n');
    const units = guardian('IDLE', { expression: { version: 1, checkEveryMinutes: 60, root: { op: 'SUSTAINED', id: 's1', minutes: 60, node: { op: 'IS', id: 'c1', metric: 'AVAILABLE_BALANCE', comparison: 'GT', value: '500' } } } });
    const usdc = target(asset, { metric: 'AVAILABLE_BALANCE', value: '812.5' }), weth = target({ ...asset, label: 'WETH', symbol: 'WETH' }, { metric: 'AVAILABLE_BALANCE', value: '600' });
    expect(guardianNotice('EN', rule(units), occurrence([usdc])).full!.text.split('\n').slice(1, 3)).toEqual(['USDC on Base: available balance 812.5 USDC', 'Your condition is met: available balance is above 500 USDC at every check for 1 hour']);
    // Two assets have no unit in common: the number stands alone.
    expect(guardianNotice('EN', rule(units), occurrence([usdc, weth])).full!.text).toContain('\nYour condition is met: available balance is above 500 at every check for 1 hour\n');
  });
  it('leaves out a comparison that has no value, and says that a position was liquidated', () => {
    const either = guardian('LENDING', { expression: { version: 1, checkEveryMinutes: 15, root: { op: 'OR', id: 'o1', nodes: [{ op: 'IS', id: 'c1', metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.5' }, { op: 'IS', id: 'c2', metric: 'LTV', comparison: 'GT', value: '70' }] } } });
    expect(guardianNotice('EN', rule(either), occurrence([target({}, { metric: 'HEALTH_FACTOR', value: null }, { metric: 'LTV', value: '74.5' })])).full!.text).toContain('\nAave V3 on Base: loan-to-value 74.5%\n');
    const gone = occurrence([target({ state: 'LIQUIDATED' }, { metric: 'HEALTH_FACTOR', value: null })]);
    expect([guardianNotice('EN', rule(either), gone).full!.text.split('\n')[1], guardianNotice('PT', rule(either), gone).full!.text.split('\n')[1]]).toEqual(['Aave V3 on Base: liquidated', 'Aave V3 na Base: liquidada']);
    // Nothing can be prepared for it, and nothing is offered, unless another position of the same alert is still there.
    const repays = rule({ ...either, mode: 'PREPARE', recipe: { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '1.8' } } }), both = occurrence([target({ state: 'LIQUIDATED' }), target({ network: 'ethereum' }, { metric: 'HEALTH_FACTOR', value: '1.2' })]);
    expect(guardianNotice('EN', repays, gone)).toMatchObject({ prepares: false, text: expect.stringMatching(/Open FloFi to see the details\.$/), full: { text: expect.stringMatching(/Open FloFi to see the details\.$/) } });
    expect(guardianNotice('EN', repays, both)).toMatchObject({ prepares: true, full: { text: expect.stringMatching(/You can prepare a workflow to repay part of the debt\.$/) } });
  });
});

describe('an alert of an allocation', () => {
  const wallets = [{ namespace: 'eip155' as const, address: OWNER.address }, { namespace: 'solana' as const, address: 'So1Vay1111111111111111111111111111111111112' }];
  const watched = (over: Partial<Guardian> = {}, of = wallets) => rule(guardian('ALLOCATION', { mode: 'PREPARE', recipe: { kind: 'ALLOCATE', slippageBps: 50 }, schedule: { frequency: 'MONTHLY', weekday: null, time: '09:00', monthDays: [1] },
    scope: { kind: 'PORTFOLIO', wallets: of, target: [{ coin: 'BTC', bps: 3_333 }, { coin: 'ETH', bps: 6_667 }], only: false }, ...over }), 'Allocation Guardian');
  const seen = target({ key: 'portfolio', label: '33.33% BTC, 66.67% ETH', network: 'portfolio', protocol: null, positionId: null, symbol: 'BTC' }, { metric: 'ALLOCATION_DRIFT', value: '7.25' });
  it('says the target, the asset farthest from it and the difference where every wallet is granted, and none of it elsewhere', () => {
    const o = occurrence([seen]), en = guardianNotice('EN', watched(), o), pt = guardianNotice('PT', watched(), o);
    expect(en.full!.text.split('\n')).toEqual(['Allocation Guardian', '33.33% BTC, 66.67% ETH: largest difference from the target 7.25 percentage points (BTC)', 'Your condition is met: largest difference from the target is above 5 percentage points', 'Wallets: 2', WHEN.EN,
      'You can prepare a workflow to rebalance the portfolio.']);
    expect(pt.full!.text.split('\n').slice(1, 4)).toEqual(['33,33% BTC, 66,67% ETH: maior diferença do alvo 7,25 pontos percentuais (BTC)', 'A sua condição foi atingida: maior diferença do alvo está acima de 5 pontos percentuais', 'Carteiras: 2']);
    expect(pt.full!.text.split('\n').at(-1)).toBe('Você pode preparar um fluxo para rebalancear a carteira.');
    expect(en).toMatchObject({ prepares: true, text: ['Allocation Guardian', 'Your condition is met.', 'Wallets: 2', WHEN.EN, 'You can prepare a workflow in FloFi.'].join('\n') });
    expect(guardianNotice('EN', watched({}, wallets.slice(0, 1)), o).text).toContain('\nWallet: EVM 0xa1a1…a1a1\n');
  });
  it('never repeats a token\'s own name when it reads like a link', () => {
    const token = { network: 'base' as const, mint: '0x' + 'c3'.repeat(20), symbol: 'claim.xyz', decimals: 18 }, o = occurrence([{ ...seen, symbol: 'claim.xyz' }]);
    const { full } = guardianNotice('EN', watched({ scope: { kind: 'PORTFOLIO', wallets, target: [{ token, bps: 4_000 }, { coin: 'ETH', bps: 6_000 }], only: false } }), o);
    expect(full!.text).toContain('40% 0xc3…c3c3, 60% ETH: '); expect(full!.text).not.toContain('claim');
  });
});
describe('an alert two loans shared', () => {
  it('is over for the ones the check that ended it found clear, and for no other', () => {
    const value = rule(guardian('LENDING')), two = [target({}, { metric: 'LIQUIDATION_DISTANCE', value: '12' }), target({ network: 'ethereum' }, { metric: 'LIQUIDATION_DISTANCE', value: '9' })], o = occurrence(two, { decidedAt: new Date(AT) });
    const since = (...other: readonly Partial<GuardianTargetView>[]) => after(value, [clear(two[0]!), ...other.map(found => ({ ...two[1]!, ...found }))]);
    const said = (of: RuleRecord) => guardianNotice('EN', of, o, 'cleared').full?.text.split('\n')[1] ?? null, both = 'The alert is over: Aave V3 on Base, Aave V3 on Ethereum', one = 'The alert is over: Aave V3 on Base';
    expect(said(since({ truth: 'FALSE' }))).toBe(both);
    // Liquidated; liquidated and gone from the report since; in danger again, which another alert told; closed; and not read.
    expect([said(since({ state: 'LIQUIDATED' })), said(since()), said(since({ truth: 'TRUE' })), said(since({ state: 'CLOSED', truth: 'FALSE' })), said(since({ state: 'UNREAD', truth: 'UNKNOWN' }))]).toEqual(Array(5).fill(one));
    // Nobody can say which: then the message names none.
    expect([said(value), guardianNotice('EN', value, o, 'cleared').text.split('\n')[1]]).toEqual([null, 'The alert is over. Your condition is no longer met.']);
    // The alert itself, told again by a retry, still names both.
    expect(guardianNotice('EN', since({ state: 'LIQUIDATED' }), o).full!.text).toContain('Ethereum');
  });
});
describe('what a message of FloFi\'s never becomes', () => {
  it('a report: five targets at most, then how many more, inside its limit with everything as long as it can be', () => {
    const many = Array.from({ length: 10 }, (_, i) => target({ label: `P${i}`, network: 'arbitrum-one' }, { metric: 'LIQUIDATION_DISTANCE', value: `${i}` }));
    const lines = guardianNotice('EN', rule(guardian('LENDING')), occurrence(many)).full!.text.split('\n');
    expect(lines.slice(1, 7)).toEqual([...many.slice(0, 5).map((t, i) => `• ${t.label} · Aave V3 on Arbitrum One: distance to liquidation ${i}%`), '+5 in FloFi']);
    expect(guardianNotice('PT', after(rule(guardian('LENDING')), many.map(clear)), occurrence(many), 'cleared').full!.text.split('\n')[1]).toMatch(/^O alerta terminou: P0 · Aave V3 na Arbitrum One, .*P4 · Aave V3 na Arbitrum One \+5 no FloFi$/);

    const figure = `${'9'.repeat(24)}.${'8'.repeat(18)}`, w = 'W'.repeat(40), metrics = ['MARKET_APY', 'MARKET_APY_BASE', 'MARKET_APY_REWARD', 'MARKET_TVL_USD'] as const;
    const windows = Array.from({ length: 6 }, (_, i) => ({ op: 'DURING' as const, id: `w${i}`, weekdays: [1, 2, 3, 4, 5, 6], from: '22:00', to: '06:00' }));
    const largest = guardian('YIELD', { mode: 'PREPARE', recipe: { kind: 'MIGRATE' }, expression: { version: 1, checkEveryMinutes: 15, root: { op: 'AND', id: 'a1', nodes: [...metrics.map((metric, i) => ({ op: 'IS' as const, id: `c${i + 1}`, metric, comparison: 'LTE' as const, value: '-1.2345', change: true as const })).slice(0, 4), ...windows] } } });
    const wide = Array.from({ length: 10 }, () => target({ label: w, protocol: w, network: 'arbitrum-one', symbol: w }, ...metrics.map(metric => ({ metric, value: figure, from: `-${figure}` }))));
    for (const language of ['EN', 'PT'] as const) for (const event of [undefined, 'cleared'] as const) {
      const { full, text } = guardianNotice(language, { ...after(rule(largest, 'n'.repeat(80)), wide.map(clear)), timezone: 'America/Argentina/ComodRivadavia' }, occurrence(wide, { decidedAt: new Date(AT) }), event);
      expect(full!.text.length).toBeLessThanOrEqual(GUARDIAN_NOTICE_MAX);
      // Both together are far from the size at which a sealed message would leave the one with figures out.
      expect(Buffer.byteLength(JSON.stringify({ text, granted: full }))).toBeLessThan(MAX_SEALED_BODY_BYTES / 2);
      expect(full!.text).toMatch(language === 'PT' ? /\+[5-9] no FloFi/ : /\+[5-9] in FloFi/);
      // The condition was cut at a word and says so; the time and the next step are still there.
      expect(full!.text).toContain(language === 'PT' ? '… (veja a condição inteira no FloFi)\n' : '… (see the whole condition in FloFi)\n');
      expect(full!.text).toContain('(America/Argentina/ComodRivadavia)');
      if (!event) expect(full!.text).toMatch(language === 'PT' ? /para mover o depósito para outro mercado\.$/ : /to move the deposit to another market\.$/);
      for (const reply of [full!, { text, format: { title: 'x' } }]) expect(String(renderSendMessage({ kind: 'TELEGRAM_CHAT', value: '1' } as never, { ...reply, choices: [], link: null } as never).text)).not.toMatch(/…$/);
    }
  });
  it('a carrier of a token\'s own words: a symbol that is a link or is not plain gives way to its address', () => {
    const said = (over: Partial<GuardianTargetView>) => guardianNotice('EN', rule(guardian('STABLECOIN')), occurrence([target({ ...asset, ...over }, { metric: 'PEG_DEVIATION', value: '0.8' })])).full!.text.split('\n')[1];
    for (const label of ['claim-now.xyz', 'visit www.free.example', 'https://a.b', 't.me/free', 'crv.finance/USDC', 'USDC <b>', '@flofi_support']) expect(said({ label }), label).toBe('Token (0x83…2913) on Base: distance from its peg 0.8%');
    for (const label of ['USDC.e', 'USD₮0', '1INCH', 'WETH/USDC', 'BTC.b']) expect(said({ label }), label).toBe(`${label} on Base: distance from its peg 0.8%`);
    // A position without an address of its own is named by its protocol.
    expect(said({ label: 'crv.finance/USDC', asset: null, protocol: 'Orca Whirlpools', network: 'solana' })).toBe('Orca Whirlpools on Solana: distance from its peg 0.8%');
  });
  it('a carrier of them in its title: a Guardian named after such a token goes by its type', () => {
    const titled = (name: string, event?: 'cleared') => { const seen = [target(position, { metric: 'IN_RANGE', value: '0' })], { full } = guardianNotice('EN', after(rule(guardian('LIQUIDITY'), name), seen.map(clear)), occurrence(seen, { decidedAt: new Date(AT) }), event); return [full!.format.title, full!.text.split('\n')[0]]; };
    for (const name of ['Pool Guardian · WETH/claim-x.com · Uniswap V3 · Base', 'https://a.example', 't.me/free', 'Pool of @flofi_support']) for (const event of [undefined, 'cleared'] as const) expect(titled(name, event), name).toEqual(['Pool Guardian', 'Pool Guardian']);
    for (const name of ['Pool Guardian · WETH/USDC.e · Uniswap V3 · Base', 'Below 1.5, v2']) expect(titled(name), name).toEqual([`Pool Guardian “${name}”`, `Pool Guardian “${name}”`]);
  });
  it('silent: a Guardian or an evidence this version cannot read still tells its owner, and nothing it does not know', () => {
    const newer = rule({ ...guardian('LENDING'), version: 2 }), o = occurrence([CASES.LENDING.target]);
    expect(guardianNotice('EN', newer, o)).toEqual({ full: null, prepares: false, format: { title: 'Guardian' }, text: `Guardian\nYour condition is met.\nWallet: EVM 0xa1a1…a1a1\n${WHEN.EN}\nOpen FloFi to see the details.` });
    for (const observation of [null, {}, { targets: [] }, { kind: 'EXPRESSION', version: 1, leaves: [] }]) expect(guardianNotice('EN', rule(guardian('LENDING')), occurrence([], { observation })), JSON.stringify(observation)).toMatchObject({ full: null, text: expect.stringContaining('Your condition is met.') });
  });
});
