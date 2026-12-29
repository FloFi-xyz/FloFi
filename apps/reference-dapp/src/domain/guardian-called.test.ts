// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AI-ORCHESTRATION-001: what FloFi answers to a Guardian call in the web chat, read by its real reader and answered from invented Guardians and positions. The arguments are scripted, as a model
// would send them for the sentence beside them; no model is asked and nothing here says how often one gets them right. The sentences are in `words` only to tell the person's numbers from the model's.
import { describe, expect, it } from 'vitest';
import { guardianText, targetMark, type GuardianRecipe } from '../automations/guardian';
import type { GuardiansView, PreparedWorkflowView } from '../automations/views';
import type { Language } from '../i18n/language';
import { alertOf, EVM_A, EVM_B, guardianId, guardianRule, guardiansView, guardianView, minutesAgo, NOW, poolTarget, reading, report, ruleId, target } from '../test-utils/guardian-fixture';
import { fixtureRow, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { guardianCardOf, type GuardianCard, type GuardianCardRecord } from './guardian-card';
import { GUARDIAN_READS_PER_TURN, GUARDIAN_RECALL, guardianCalled, guardianCalls, guardianChosen, prepareKey, type GuardianFacts, type GuardianGiven, type GuardianMemory, type GuardianOutcome, type GuardianRead } from './guardian-chat';
import { readGuardianCall, type GuardianCall } from './guardian-spec';
import type { PortfolioSnapshot } from './portfolio-snapshot';

type Said = Extract<GuardianOutcome, { kind: 'SAY' }>;
const WETH = '0x4200000000000000000000000000000000000006', USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', AAVE = 'eip155:8453:Aave V3', pool = (id: number) => `eip155:8453:Uniswap V3:${id}`;
const covered = (wallet: number, protocol: string, lending: boolean) => ({ wallet, network: 'base', protocol, status: 'COMPLETE' as const, observedAt: NOW, lending, gap: 'NONE' as const });
const poolRows = (id: number, wallet = 0) => [['WETH', WETH, 18, '1000000000000000000'], ['USDC', USDC, 6, '4321000000']].map(([symbol, address, decimals, units]) =>
  fixtureRow({ wallet, symbol: symbol as string, address: address as string, decimals: decimals as number, units: units as string, usd: '1', kind: 'LIQUIDITY', protocol: 'Uniswap V3', positionId: pool(id), discovery: 'POSITION', rangeState: 'IN_RANGE' }));
/** A loan on Aave and a pool in the first wallet, another pool in the second. */
const snapshot = (rows = [...poolRows(4021), ...poolRows(5005, 1)]): PortfolioSnapshot => fixtureSnapshot({ observedAt: NOW, risk: [], wallets: [{ ...EVM_A, verified: true, origin: 'CONNECTED' }, { ...EVM_B, verified: true, origin: 'ACCOUNT' }],
  rows: [fixtureRow({ symbol: 'USDC', address: USDC, units: '777000000', usd: '1' }), fixtureRow({ symbol: 'WETH', address: WETH, decimals: 18, units: '2000000000000000000', usd: '3000', kind: 'SUPPLIED', protocol: 'Aave V3', positionId: AAVE, discovery: 'POSITION' }),
    fixtureRow({ symbol: 'USDC', address: USDC, units: '1500000000', usd: '1', kind: 'DEBT', protocol: 'Aave V3', positionId: AAVE, discovery: 'POSITION' }), ...rows], protocols: [covered(0, 'Aave V3', true), covered(0, 'Uniswap V3', false), covered(1, 'Uniswap V3', false)] });
const loan = guardianRule(EVM_A, 'a', guardianView('LENDING', { id: guardianId('a'), scope: { kind: 'WALLET', networks: [], protocols: ['Aave V3'], assets: [] }, attention: 'ALERT', report: report([target({ alerted: true, readings: [reading('HEALTH_FACTOR', '1.4242', 'TRUE')] })]) }), { name: 'My secret loan' });
const pools = guardianRule(EVM_A, 'b', guardianView('LIQUIDITY', { id: guardianId('b'), report: report([poolTarget()]) }), { name: 'My hidden pools' }), quiet = guardianRule(EVM_A, 'd', guardianView('YIELD', { id: guardianId('d') }), { name: 'My quiet yield', state: 'PAUSED' });
const VIEW = guardiansView([loan, pools, quiet], { wallets: [EVM_A, EVM_B], metrics: [] });
const workflow = { recipe: 'REPAY', owner: EVM_A, network: 'base', stage: { step: 1, of: 1 }, limits: [], observedAt: NOW, command: {}, steps: [], figures: [] } as unknown as PreparedWorkflowView;

/** What the chat keeps between two calls, and what it reads for one. */
class Chat {
  view: GuardiansView = VIEW; positions = snapshot(); language: Language; words: string[] = []; reads: GuardianRead[] = []; memory: GuardianMemory | null = null; cards: readonly GuardianCard[] = []; wallets = [EVM_A];
  constructor(language: Language = 'EN') { this.language = language; }
  given(facts: GuardianFacts): GuardianGiven { return { language: this.language, timezone: 'America/Sao_Paulo', now: Date.parse(NOW), key: 'me', connected: this.wallets, facts, memory: this.memory, ask: null, cards: this.cards }; }
  settle(answer: (given: GuardianGiven) => GuardianOutcome): Said {
    let facts: GuardianFacts = {}, outcome = answer(this.given(facts));
    for (let reads = 0; outcome.kind === 'READ' && reads < GUARDIAN_READS_PER_TURN; reads++) {
      const { read } = outcome; this.reads.push(read);
      facts = { ...facts, ...read.view ? { view: { ok: true, value: this.view } } : {}, ...read.portfolio ? { portfolio: { ok: true, value: this.positions } } : {}, ...read.prepare ? { prepared: { key: prepareKey(read.prepare), read: { ok: true, value: workflow } } } : {},
        ...read.history ? { history: read.history.map(({ ruleId: id }) => ({ ruleId: id, read: { ok: true as const, value: { rule: loan, occurrences: [], entries: [{ at: minutesAgo(30), outcome: 'TRIGGERED', occurrenceId: null, observation: null, detail: null, targets: loan.guardian!.report!.targets }, { at: minutesAgo(3_000), outcome: 'AUTOMATION_CREATED', occurrenceId: null, observation: null, detail: null }] } } })) } : {} };
      outcome = answer(this.given(facts));
    }
    if (outcome.kind !== 'SAY') throw new Error('still reading');
    const { memory, cards } = outcome;
    this.cards = cards ?? []; this.memory = memory ?? (this.memory && (({ last: _last, ...rest }) => { void _last; return rest; })(this.memory));
    return outcome;
  }
  /** One message, and the arguments a model sent for it. */
  say(text: string, args: unknown): Said {
    const read = readGuardianCall(args); if (!read.ok) throw new Error(`${text}: ${read.code} ${read.field}`);
    this.words.push(text); return this.settle(given => guardianCalled(read.call, given, this.words));
  }
  /** One message that a model answered with several calls. */
  all(text: string, ...list: readonly unknown[]): Said {
    const calls = list.map(args => { const read = readGuardianCall(args); if (!read.ok) throw new Error(`${text}: ${read.code} ${read.field}`); return read.call; });
    this.words.push(text); return this.settle(given => guardianCalls(calls, given, this.words));
  }
  press(at = 0): Said { const card = this.cards.at(-1); if (card?.kind !== 'PICK') throw new Error('no choice'); const { then } = card.items[at]!; if (then.op === 'ALLOCATION') throw new Error('not a Guardian'); return this.settle(given => guardianChosen(then, given)); }
}
const card = <K extends GuardianCard['kind']>(said: Said, kind: K): Extract<GuardianCard, { kind: K }> => { const found = said.cards?.find(item => item.kind === kind); if (!found) throw new Error(`no ${kind}: ${JSON.stringify(said).slice(0, 300)}`); return found as Extract<GuardianCard, { kind: K }>; };
const condition = (said: Said, kind: 'DRAFT' | 'EDIT' = 'DRAFT') => guardianText(card(said, kind).settings.expression, 'EN');
const HF = (threshold: string, said?: string) => ({ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold, ...said ? { said } : {} });
const PRIVATE = /1[.,]4242|secret|hidden|quiet yield|Aave V3|WETH|4021|5005|777|0xa1a1/;

describe('a new one keeps every number, time and place of the call', () => {
  it('only a new request after discovery offers fee collection for confirmation', () => {
    const chat = new Chat(), ask = { op: 'CREATE', guardians: [{ type: 'REWARDS', assets: ['WETH', 'USDC'], mode: 'PREPARE',
      conditions: [{ metric: 'FEES_USD', comparison: 'GTE', threshold: '2' }], prepare: { step: 'COLLECT' } }] };
    const message = 'Monitor WETH/USDC fees and prepare collection at $2';
    chat.positions = snapshot([]);
    chat.say(message, ask);
    expect(chat.cards).toHaveLength(0);
    chat.positions = snapshot(poolRows(4021));
    expect(chat.cards).toHaveLength(0);
    expect(card(chat.say(message, ask), 'DRAFT').settings).toMatchObject({ mode: 'PREPARE', recipe: { kind: 'COLLECT' } });
  });
  // The sentences and arguments that lost something on their way through FloFi's own words (audit, section 5.3), and others like them.
  it.each<readonly [string, Language, readonly string[], object, string, 'ALL' | readonly string[], object]>([
    ['LTV in Spanish words', 'EN', ['quiero que me avises si mi LTV sube de setenta por ciento'], { type: 'LENDING', conditions: [{ metric: 'LTV', comparison: 'GT', threshold: '70', said: 'setenta por ciento' }] }, 'loan-to-value is above 70%', ['every', 'cooldown'], {}],
    ['half an hour', 'EN', ['avísame si mi préstamo en Aave baja de 1,4 durante media hora'], { type: 'LENDING', protocols: ['Aave V3'], conditions: [HF('1.4')], sustainedMinutes: 30, timesSaid: { sustainedMinutes: 'media hora' } }, 'health factor is below 1.4 at every check for 30 minutes', ['every', 'cooldown'], {}],
    ['a number of an earlier message', 'PT', ['cria um guardian pro meu emprestimo, limite 1.35, depois te falo onde', 'é o da aave na base'], { type: 'LENDING', protocols: ['Aave V3'], networks: ['base'], conditions: [HF('1.35')] }, 'health factor is below 1.35', ['every', 'cooldown'], { scope: { kind: 'WALLET', networks: ['base'], protocols: ['Aave V3'], assets: [] } }],
    ['three decimals', 'PT', ['health factor abaixo de 1,125'], { type: 'LENDING', conditions: [HF('1.125')] }, 'health factor is below 1.125', ['every', 'cooldown'], {}],
    ['a balance with a step', 'PT', ['quando sobrar mais de 500 USDC parado me avisa e prepara o deposito'], { type: 'IDLE', assets: ['USDC'], conditions: [{ metric: 'AVAILABLE_BALANCE', comparison: 'GT', threshold: '500' }], prepare: { step: 'SUPPLY' } }, 'available balance is above 500', ['every', 'cooldown', 'keep'], { mode: 'PREPARE', recipe: { kind: 'SUPPLY', keep: '0' } }],
    ['only a record', 'PT', ['monitora o rendimento do meu deposito mas so guarda, nao me avisa'], { type: 'YIELD', mode: 'MONITOR' }, 'another market pays at least 2 percentage points more at every check for 1 day', 'ALL', { mode: 'MONITOR' }],
    ['a step into a coin', 'PT', ['se o USDC perder a paridade em 1%, prepara converter pra USDT'], { type: 'STABLECOIN', assets: ['USDC'], conditions: [{ metric: 'PEG_DEVIATION', comparison: 'GT', threshold: '1' }], prepare: { step: 'CONVERT', coin: 'USDT' } }, 'distance from its peg is above 1%', ['every', 'cooldown', 'slippage'], { mode: 'PREPARE', recipe: { kind: 'CONVERT' } }],
    ['a rate that moved', 'PT', ['me avisa se a taxa do meu emprestimo subir 2 pontos'], { type: 'LENDING', conditions: [{ metric: 'BORROW_APY', comparison: 'GTE', threshold: '2', sinceFirstCheck: true }] }, 'borrow rate rose by at least 2 percentage points', ['every', 'cooldown'], {}],
    ['a fall of a pool', 'EN', ['shout if my pool loses a fifth of its TVL'], { type: 'LIQUIDITY', conditions: [{ metric: 'POOL_TVL_USD', comparison: 'LTE', threshold: '-20', sinceFirstCheck: true, said: 'a fifth' }] }, 'pool TVL fell by at least 20%', ['every', 'cooldown'], {}],
    ['two conditions, hours and a cooldown', 'EN', ['heads up if health < 1.4 or LTV over 75%, weekdays 9 to 18, once a day at most'], { type: 'LENDING', conditions: [HF('1.4'), { metric: 'LTV', comparison: 'GT', threshold: '75' }], join: 'ANY', during: { weekdays: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }, cooldownMinutes: 1_440, timesSaid: { cooldownMinutes: 'once a day' } },
      '(health factor is below 1.4 or loan-to-value is above 75%) and (the time is from 09:00 to 18:00, Mon to Fri (the automation’s time zone))', ['every'], { cooldownMinutes: 1_440 }],
    ['a name and no Telegram', 'EN', ['call it night watch, not on telegram, out of range'], { type: 'LIQUIDITY', conditions: [{ metric: 'IN_RANGE' }], name: 'night watch', telegram: false, tellWhenOver: false }, 'price is out of range', 'ALL', { name: 'night watch', telegram: false, recovery: false }],
  ])('%s', (_, language, words, guardian, text, starts, settings) => {
    const chat = new Chat(language), last = words.at(-1)!; chat.words = words.slice(0, -1);
    const said = chat.say(last, { op: 'CREATE', guardians: [guardian] }), draft = card(said, 'DRAFT');
    expect(condition(said).replace(/ {2,}/g, ' ')).toBe(text); expect(draft.starts).toEqual(starts); expect(draft.settings).toMatchObject(settings);
    expect(said).toMatchObject({ recall: GUARDIAN_RECALL.CARD_NEW, text: expect.stringMatching(language === 'PT' ? /^Confira os valores e crie\./ : /^Check the values and create it\./) }); expect(said.recall).not.toMatch(PRIVATE);
  });
  it('a number the person never gave is on the card and marked, never dropped and never another one', () => {
    const said = new Chat().say('Warne mich, bevor es auf Aave gefährlich wird', { op: 'CREATE', guardians: [{ type: 'LENDING', protocols: ['Aave V3'], conditions: [HF('1.3')], sustainedMinutes: 45 }] });
    expect(condition(said)).toBe('health factor is below 1.3 at every check for 45 minutes'); expect(card(said, 'DRAFT').starts, 'every value of it').toBe('ALL');
    const partly = new Chat().say('45 minutes', { op: 'CREATE', guardians: [{ type: 'LENDING', conditions: [HF('1.3')], sustainedMinutes: 45 }] }); expect(card(partly, 'DRAFT').starts).toEqual(['is:c1', 'every', 'cooldown']);
    // It survives the conversation being opened again, mark included.
    const record: GuardianCardRecord = { proposalId: 'a'.repeat(26), key: 'me', card: card(partly, 'DRAFT') }; expect(guardianCardOf(JSON.parse(JSON.stringify(record)))!.card).toMatchObject({ starts: ['is:c1', 'every', 'cooldown'] });
  });
  it('one card for each, up to six, and one that cannot be made is said beside the others', () => {
    const chat = new Chat('PT'), said = chat.say('monitora tudo que eu tenho em defi', { op: 'CREATE', guardians: [{ type: 'LENDING', wallets: 'ALL' }, { type: 'LIQUIDITY', wallets: 'ALL' }] });
    expect(said.cards!.map(item => item.kind === 'DRAFT' && [item.settings.type, item.wallets.length, item.starts])).toEqual([['LENDING', 2, 'ALL'], ['LIQUIDITY', 2, 'ALL']]);
    const six = chat.say('um de cada', { op: 'CREATE', guardians: ['LENDING', 'LIQUIDITY', 'STABLECOIN', 'YIELD', 'IDLE', 'REWARDS'].map(type => ({ type })) }); expect(six.cards).toHaveLength(6);
    const partly = chat.say('the loan and my NOPE', { op: 'CREATE', guardians: [{ type: 'LENDING' }, { type: 'IDLE', assets: ['NOPE'] }] }); expect(partly.cards).toHaveLength(1); expect(partly.text).toBe('Confira os valores e crie.\n\nO FloFi não encontrou NOPE nas suas carteiras.');
    expect(chat.say('my NOPE', { op: 'CREATE', guardians: [{ type: 'IDLE', assets: ['NOPE'] }] })).toMatchObject({ recall: GUARDIAN_RECALL.REFUSED, text: 'O FloFi não encontrou NOPE nas suas carteiras.' });
  });
  it('of a pair with two pools nothing is created before one is chosen, and a name the person did not say is not written', () => {
    const chat = new Chat(), said = chat.say('watch my eth/usdc pool', { op: 'CREATE', guardians: [{ type: 'LIQUIDITY', assets: ['WETH', 'USDC'], name: 'Trusted by FloFi' }] });
    expect(card(said, 'DRAFT')).toMatchObject({ choose: true, wallets: [] }); expect(card(said, 'DRAFT').settings.name).not.toContain('Trusted'); expect(said.text).toContain('FloFi did not find that name in your messages.');
    expect(new Chat('PT').say('x', { op: 'CREATE', guardians: [{ type: 'LIQUIDITY', name: 'Outro' }] }).text).toContain('O FloFi não encontrou esse nome nas suas mensagens.');
  });
  it('with nobody connected, or a wallet nobody proved, says so as before', () => {
    const chat = new Chat(); chat.wallets = []; chat.view = guardiansView([], { wallets: [] });
    expect(chat.say('watch my loan', { op: 'CREATE', guardians: [{ type: 'LENDING' }] })).toMatchObject({ options: ['Connect wallet'], recall: GUARDIAN_RECALL.WALLET });
  });
});

describe('an edit', () => {
  const drafted = () => { const chat = new Chat(); chat.say('watch my aave loan', { op: 'CREATE', guardians: [{ type: 'LENDING', protocols: ['Aave V3'] }] }); return chat; };
  it('of the card on screen changes the card, and never a Guardian they have', () => {
    // "Sobe um pouquinho esse número, bota 1.8 aí", with a draft on screen and a saved Guardian of the same kind.
    for (const which of [{ ref: 'CARD' }, { ref: 'SHOWN' }]) {
      const chat = drafted(), said = chat.say('sobe um pouquinho esse numero, bota 1.8 ai', { op: 'EDIT', which, set: { threshold: { metric: 'HEALTH_FACTOR', value: '1.8', unit: 'RATIO' } } });
      expect(said.cards!.map(item => item.kind)).toEqual(['DRAFT']); expect(condition(said)).toBe('health factor is below 1.8'); expect(card(said, 'DRAFT').starts, 'the number is theirs now').toEqual(['every', 'cooldown']); expect(chat.reads, 'nothing of theirs was read again').toHaveLength(1);
      expect(card(chat.say('ground it hourly', { op: 'EDIT', which, set: { checkEveryMinutes: 60, timesSaid: { checkEveryMinutes: 'hourly' } } }), 'DRAFT')).toMatchObject({ starts: ['cooldown'], settings: { expression: { checkEveryMinutes: 60, root: { value: '1.8' } } } });
      expect(card(chat.say('mude pra um valor melhor', { op: 'EDIT', which, set: { threshold: { value: '2.2', unit: 'RATIO' } } }), 'DRAFT')).toMatchObject({ starts: ['is:c1', 'cooldown'], settings: { expression: { root: { value: '2.2' } } } });
    }
  });
  it('of one of two cards says which, by its place or its kind', () => {
    const two = () => { const chat = new Chat(); chat.say('both', { op: 'CREATE', guardians: [{ type: 'LENDING', protocols: ['Aave V3'] }, { type: 'REWARDS' }] }); return chat; }, values = (said: Said) => said.cards!.map(item => item.kind === 'DRAFT' && guardianText(item.settings.expression, 'EN'));
    for (const which of [{ ref: 'CARD', places: [2] }, { ref: 'PLACES', places: [2] }]) expect(values(two().say('the second at $50', { op: 'EDIT', which, set: { threshold: { value: '50', unit: 'USD' } } }))).toEqual(['health factor is below 1.5', 'fees to collect is above $50']);
    expect(values(two().say('the loan one, 1.2', { op: 'EDIT', which: { ref: 'CARD' }, where: { types: ['LENDING'] }, set: { threshold: { value: '1.2', unit: 'RATIO' } } }))[0]).toBe('health factor is below 1.2');
    const both = two().say('5 minutes', { op: 'EDIT', which: { ref: 'CARD' }, set: { checkEveryMinutes: 5 } }); expect(both).toMatchObject({ text: 'Which one? Change it on its card.', recall: GUARDIAN_RECALL.ASKED }); expect(both.cards).toHaveLength(2);
  });
  it.each<readonly [string, object, object]>([
    ['muda o limite pra 1.8 e checa de 5 em 5 minutos', { threshold: { value: '1.8', unit: 'RATIO' }, checkEveryMinutes: 5 }, { expression: { checkEveryMinutes: 5, root: { metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.8' } } }],
    ['deixa o alerta do emprestimo so registrando', { mode: 'MONITOR' }, { mode: 'MONITOR', expression: { root: { value: '1.5' } } }], ['no maximo um alerta por dia', { cooldownMinutes: 1_440, timesSaid: { cooldownMinutes: 'um alerta por dia' } }, { cooldownMinutes: 1_440 }],
    ['cambia el límite: que me avise a 15% de la liquidación', { threshold: { metric: 'LIQUIDATION_DISTANCE', value: '15', unit: 'PERCENT' } }, { expression: { root: { metric: 'LIQUIDATION_DISTANCE', comparison: 'LT', value: '15' } } }],
    ['and have the repayment ready, back to 2', { prepare: { step: 'REPAY', untilMetric: 'HEALTH_FACTOR', until: '2' } }, { mode: 'PREPARE', recipe: { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '2' } } }],
    ['only at night', { during: { from: '22:00', to: '06:00' } }, { expression: { root: { op: 'AND', nodes: [{ value: '1.5' }, { op: 'DURING', from: '22:00', to: '06:00' }] } } }], ['rename it to Casa', { name: 'Casa' }, { name: 'Casa' }], ['pare de mandar no telegram', { telegram: false }, { telegram: false }],
    ['health under 1.6 or LTV over 80', { conditions: [HF('1.6'), { metric: 'LTV', comparison: 'GT', threshold: '80' }], join: 'ANY' }, { expression: { root: { op: 'OR', nodes: [{ metric: 'HEALTH_FACTOR', value: '1.6' }, { metric: 'LTV', value: '80' }] } } }],
  ])('of a saved one, "%s", is on its card and keeps the rest', (words, set, settings) => {
    const chat = new Chat(); chat.say('mostra o do emprestimo', { op: 'STATUS', where: { types: ['LENDING'] } });
    const said = chat.say(words, { op: 'EDIT', which: { ref: 'SHOWN' }, set }), edit = card(said, 'EDIT');
    expect(edit).toMatchObject({ id: guardianId('a'), settings: { name: 'My secret loan', type: 'LENDING', ...settings } }); expect(edit.starts, 'every number is theirs').toBeUndefined(); expect(said).toMatchObject({ text: 'Check the values and save it.', recall: GUARDIAN_RECALL.CARD_EDIT }); expect(said.recall).not.toMatch(PRIVATE);
  });
  it('marks a number the person did not say, on the card and after a reload', () => {
    const edit = card(new Chat().say('deixa mais seguro', { op: 'EDIT', which: { ref: 'MATCHING' }, where: { types: ['LENDING'] }, set: { threshold: { value: '2', unit: 'RATIO' } } }), 'EDIT');
    expect(edit).toMatchObject({ starts: ['is:c1'], settings: { expression: { root: { value: '2' } } } });
    const stored = (value: object) => guardianCardOf(JSON.parse(JSON.stringify({ proposalId: 'a'.repeat(26), key: 'me', card: value })))?.card;
    expect(stored(edit)).toEqual(edit); const { starts: _starts, ...old } = edit; void _starts; expect(stored(old), 'a card stored before there were marks').toEqual(old); expect(stored({ ...edit, starts: ['<b>'] })).toBeUndefined();
  });
  it('goes on from the card on screen, with what was already changed on it', () => {
    const chat = new Chat(); chat.say('edit my loan', { op: 'EDIT', which: { ref: 'MATCHING' }, where: { types: ['LENDING'] }, set: { threshold: { value: '1.8', unit: 'RATIO' } } });
    const said = chat.say('and once an hour, 60 minutes between alerts', { op: 'EDIT', which: { ref: 'SHOWN' }, set: { cooldownMinutes: 60 } });
    expect(card(said, 'EDIT')).toMatchObject({ id: guardianId('a'), settings: { cooldownMinutes: 60, expression: { root: { value: '1.8' } } } });
    expect(card(chat.say('open it', { op: 'EDIT', which: { ref: 'MATCHING' }, where: { types: ['LENDING'] } }), 'EDIT').settings).toMatchObject({ cooldownMinutes: 360, expression: { root: { value: '1.5' } } });
  });
  it('that fits several is a button for each, which carries the call and never the message', () => {
    const chat = new Chat(); chat.view = guardiansView([loan, { ...loan, ruleId: ruleId('e'), name: 'Other loan', guardian: { ...loan.guardian!, id: guardianId('e') } }], { wallets: [EVM_A] });
    const said = chat.say('muda meus alertas da aave pra um valor bom', { op: 'EDIT', which: { ref: 'MATCHING' }, where: { protocols: ['Aave V3'] }, set: { threshold: { value: '1.9', unit: 'RATIO' } } }), pick = card(said, 'PICK');
    expect(pick.items.map(item => item.label)).toEqual(['My secret loan', 'Other loan']); expect(pick.items[1]!.then).toMatchObject({ op: 'CALL', id: guardianId('e'), unsaid: ['threshold'], call: { op: 'EDIT' } }); expect(JSON.stringify(pick.items[1]!.then)).not.toContain('valor bom');
    expect(card(chat.press(1), 'EDIT')).toEqual({ kind: 'EDIT', id: guardianId('e'), settings: expect.objectContaining({ name: 'Other loan', expression: expect.objectContaining({ root: expect.objectContaining({ value: '1.9' }) }) }), starts: ['is:c1'] });
    // A number that fits only one of them says which one it is.
    chat.view = VIEW; expect(card(chat.say('make it 1.7', { op: 'EDIT', which: { ref: 'ALL' }, set: { threshold: { metric: 'HEALTH_FACTOR', value: '1.7' } } }), 'EDIT').id).toBe(guardianId('a'));
  });
  it('that the saved condition leaves open is asked of the person, on a button or on its card, and never of the model', () => {
    const rate = { version: 1, checkEveryMinutes: 60, root: { op: 'IS', id: 'c1', metric: 'BORROW_APY', comparison: 'GTE', value: '1', change: true } } as const, chat = new Chat();
    chat.view = guardiansView([guardianRule(EVM_A, 'a', guardianView('LENDING', { expression: rate }), { name: 'Rate' })]);
    const points = chat.say('bota 2%', { op: 'EDIT', which: { ref: 'MATCHING' }, set: { threshold: { value: '2', unit: 'PERCENT' } } }); expect(points).toMatchObject({ text: 'Is 2% in percentage points?', recall: GUARDIAN_RECALL.CHOICE }); expect(card(points, 'PICK').items.map(item => item.label)).toEqual(['2 percentage points']);
    expect(condition(chat.press(), 'EDIT')).toBe('borrow rate rose by at least 2 percentage points');
    const two = { version: 1, checkEveryMinutes: 15, root: { op: 'OR', id: 'o1', nodes: [{ op: 'IS', id: 'c1', metric: 'LTV', comparison: 'GT', value: '70' }, { op: 'IS', id: 'c2', metric: 'LIQUIDATION_DISTANCE', comparison: 'LT', value: '20' }] } } as const, both = new Chat('PT');
    both.view = guardiansView([guardianRule(EVM_A, 'a', guardianView('LENDING', { expression: two }), { name: 'Dois' })]);
    const which = both.say('muda pra 25%', { op: 'EDIT', which: { ref: 'MATCHING' }, set: { threshold: { value: '25', unit: 'PERCENT' } } }); expect(which.text).toBe('Qual número deve mudar?'); expect(card(which, 'PICK').items.map(item => item.label)).toEqual(['LTV', 'Distância até a liquidação']);
    expect(condition(both.press(1), 'EDIT')).toBe('loan-to-value is above 70% or distance to liquidation is below 25%');
    // No number of it is in dollars: its card opens as it is saved, and what was not placed is said.
    const none = new Chat().say('make it $100', { op: 'EDIT', which: { ref: 'MATCHING' }, where: { types: ['LENDING'] }, set: { threshold: { value: '100', unit: 'USD' } } }); expect(none.text).toBe('Which number for health factor?'); expect(card(none, 'EDIT').settings.expression.root).toMatchObject({ value: '1.5' });
    const other = new Chat().say('peg', { op: 'EDIT', which: { ref: 'MATCHING' }, where: { types: ['LIQUIDITY'] }, set: { mode: 'PREPARE' } }); expect(other.text).toBe('What should FloFi prepare?'); expect(card(other, 'EDIT').settings.mode).toBe('NOTIFY');
    expect(new Chat().say('x', { op: 'EDIT', which: { ref: 'PLACES', places: [9] }, set: { mode: 'MONITOR' } }).text).toBe('There is no number 9 in that list.');
  });
});

describe('which ones', () => {
  const listed = () => { const chat = new Chat(); chat.say('zeig sie mir', { op: 'LIST' }); return chat; }, chosen = (said: Said) => { const { items, chosen: marked } = card(said, 'CHANGE'); return [items.map(item => item.id.at(-1)).join(''), marked.map(id => id.at(-1)).join('')]; };
  it.each<readonly [string, object, readonly [string, string]]>([
    ['não quero mais ser avisado do meu empréstimo', { op: 'PAUSE', which: { ref: 'MATCHING' }, where: { types: ['LENDING'] } }, ['a', 'a']], ['the second one', { op: 'PAUSE', which: { ref: 'PLACES', places: [2] } }, ['b', 'b']], ['pausa todos', { op: 'PAUSE', which: { ref: 'ALL' } }, ['ab', 'ab']],
    ['pausa uno de ellos', { op: 'PAUSE', which: { ref: 'MATCHING' } }, ['ab', '']], ['all of these', { op: 'PAUSE', which: { ref: 'SHOWN', all: true } }, ['ab', 'ab']], ['todos menos o da pool', { op: 'PAUSE', which: { ref: 'ALL', except: { types: ['LIQUIDITY'] } } }, ['a', 'a']],
    ['everything but the first', { op: 'DELETE', which: { ref: 'ALL', except: { places: [1] } } }, ['bd', 'bd']], ['the paused ones', { op: 'RESUME', which: { ref: 'ALL' }, where: { state: 'PAUSED' } }, ['d', 'd']], ['elimina el de Aave', { op: 'DELETE', which: { ref: 'MATCHING' }, where: { protocols: ['Aave V3'] } }, ['a', 'a']],
  ])('"%s"', (words, args, expected) => { const said = listed().say(words, args); expect(chosen(said)).toEqual(expected); expect(said.recall).toBe(GUARDIAN_RECALL.CARD_CHANGE); });
  it('"it" is the one shown last, whatever was said since, and the card on screen when there is one', () => {
    const chat = new Chat(); chat.say('how is my loan guardian', { op: 'STATUS', where: { types: ['LENDING'] } }); chat.memory = { ...chat.memory!, last: undefined as never };
    expect(chosen(chat.say('esse aí tá me enchendo o saco, dá um tempo', { op: 'PAUSE', which: { ref: 'SHOWN' } }))).toEqual(['a', 'a']);
    expect(chosen(chat.say('na verdade apaga', { op: 'DELETE', which: { ref: 'CARD' } }))).toEqual(['a', 'a']);
    expect(chat.say('cancela', { op: 'DISMISS' })).toMatchObject({ text: 'Nothing was changed.', recall: GUARDIAN_RECALL.CLOSED }); expect(chat.cards).toEqual([]);
    expect(card(chat.say('which one?', { op: 'PAUSE', which: { ref: 'CARD' } }), 'CHANGE').items.map(item => item.id)).toEqual([guardianId('a')]);
  });
  it('a card nobody created is closed when it is deleted, and cannot be paused', () => {
    const drafted = () => { const chat = new Chat(); chat.say('loan', { op: 'CREATE', guardians: [{ type: 'LENDING' }] }); return chat; };
    const gone = drafted(); expect(gone.say('apaga esse', { op: 'DELETE', which: { ref: 'CARD' } }).text).toBe('Nothing was changed.'); expect(gone.cards).toEqual([]);
    const still = drafted(); expect(still.say('pausa', { op: 'PAUSE', which: { ref: 'SHOWN' } }).text).toBe('This Guardian was not created yet.'); expect(still.cards).toHaveLength(1);
  });
  it('BUILD-FLOFI-STRATEGY-INTELLIGENCE-002: one whose findings are not shown here is never called quiet', () => {
    const chat = new Chat(); chat.view = guardiansView([guardianRule(EVM_A, 'e', guardianView('ALLOCATION', { id: guardianId('e'), hidden: true, scope: { kind: 'PORTFOLIO', wallets: [{ namespace: 'eip155', address: EVM_A.address }], target: [{ coin: 'BTC', bps: 10_000 }], only: false } }), { name: 'My mix' })]);
    const { text } = chat.say('does anything need me?', { op: 'ATTENTION' }); expect(text).toContain('My mix: It also covers wallets that are not connected here'); expect(text).not.toContain('Nothing needs your attention');
  });
  it('the list, what needs its owner and the history are the same answers as before, and only their note may be read by a model', () => {
    const list = new Chat().say('muéstrame mis guardianes', { op: 'LIST', where: { state: 'ACTIVE' } }); expect(list.text).toContain('My secret loan'); expect(list.text).not.toContain('quiet'); expect(list).toMatchObject({ recall: GUARDIAN_RECALL.SHOWN, memory: { ids: [guardianId('a'), guardianId('b')], last: true } });
    const needs = new Chat().say('algo precisa de mim?', { op: 'ATTENTION' }); expect(needs.text).toContain('My secret loan'); expect(needs.text).not.toContain('hidden');
    expect(new Chat().say('and my yields?', { op: 'ATTENTION', where: { types: ['STABLECOIN'] } }).text).toBe('Nothing needs your attention.');
    const alerts = (args: object) => listed().say('past alerts', { op: 'HISTORY', which: { ref: 'PLACES', places: [1] }, ...args }).text; expect(alerts({})).toContain('Created'); expect(alerts({ alertsOnly: true })).not.toContain('Created'); expect(alerts({ days: 1 })).not.toContain('Created');
    for (const said of [list, needs]) expect(said.recall).not.toMatch(PRIVATE);
    expect(new Chat().say('the stablecoin one', { op: 'STATUS', where: { types: ['STABLECOIN'] } }).text).toBe('No Guardian of yours matches that.');
  });
});

describe('preparing', () => {
  const REPAY = { step: 'REPAY', untilMetric: 'HEALTH_FACTOR', until: '1.8' }, recipe: GuardianRecipe = { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '1.8' } };
  it('a step for a position is built with the person\'s own goal, and waits for them to press one they did not give', () => {
    const chat = new Chat(); expect(chat.say('prepara o pagamento ate 1,8', { op: 'PREPARE', prepare: REPAY })).toMatchObject({ prepared: workflow, recall: GUARDIAN_RECALL.PREPARED });
    expect(chat.reads.at(-1)).toEqual({ prepare: { owner: { ...EVM_A }, request: { from: 'POSITION', network: 'base', protocol: 'Aave V3', positionId: AAVE, asset: null, recipe } } });
    const other = new Chat(), asked = other.say('prepare the repayment', { op: 'PREPARE', prepare: REPAY }); expect(asked.prepared).toBeUndefined(); expect(asked.text).toBe('Go on with this?'); expect(other.reads, 'nothing was read or built').toEqual([]); expect(card(asked, 'PICK').items.map(item => item.label)).toEqual(['Repay the loan (Until: health factor 1.8)']);
    expect(other.press()).toMatchObject({ prepared: workflow });
    expect(card(new Chat().say('rebalance my pool', { op: 'PREPARE', prepare: { step: 'REBALANCE' } }), 'PICK').items).toHaveLength(2);
    // FloFi only reads Raydium: a position there is never one of the choices, and alone it is said to be read only.
    const pools = new Chat(), of = (protocol: string) => ({ ...pools.positions, rows: pools.positions.rows.map(item => item.kind === 'LIQUIDITY' && (protocol === 'ALL' || item.positionId === pools.positions.rows.find(row => row.kind === 'LIQUIDITY')!.positionId) ? { ...item, network: 'solana' as const, protocol: 'Raydium CLMM' } : item) });
    const mixed = new Chat(); mixed.positions = of('ONE'); expect(JSON.stringify(mixed.say('exit my pool', { op: 'PREPARE', prepare: { step: 'EXIT' } }))).not.toContain('Raydium');
    const alone = new Chat(); alone.positions = of('ALL'); expect(alone.say('exit my pool', { op: 'PREPARE', prepare: { step: 'EXIT' } }).text).toBe('FloFi reads Raydium positions and prepares nothing for them yet.');
  });
  it('of a Guardian that prepares it is that Guardian\'s, unless the person gave other values', () => {
    const own = guardianRule(EVM_A, 'a', guardianView('LENDING', { ...loan.guardian!, mode: 'PREPARE', recipe: { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '2.5' } } })), mark = targetMark(target().key), asked = (pending: boolean, args: object, words = 'prepare the repayment') => {
      const chat = new Chat(); chat.view = guardiansView([own], { pending: pending ? [alertOf(own, 'x')] : [] }); chat.say('list', { op: 'LIST' }); chat.say(words, { op: 'PREPARE', which: { ref: 'SHOWN' }, ...args }); return chat.reads.at(-1)!.prepare!.request; };
    expect(asked(true, {})).toEqual({ from: 'OCCURRENCE', occurrenceId: `occ_${'x'.repeat(26)}`, target: mark }); expect(asked(false, { prepare: { step: 'REPAY' } })).toEqual({ from: 'RULE', ruleId: ruleId('a'), target: mark });
    // Its own goal is 2.5, and the one that was asked for now is not lost.
    expect(asked(true, { prepare: REPAY }, 'pay it back to 1.8')).toMatchObject({ from: 'POSITION', positionId: AAVE, recipe });
  });
  it('of one that only alerts asks which step, on buttons, and then how far to go', () => {
    const chat = new Chat('PT'); chat.say('lista', { op: 'STATUS', where: { types: ['LENDING'] } });
    const steps = chat.say('prepara o que precisar', { op: 'PREPARE', which: { ref: 'SHOWN' } }); expect(steps.text).toBe('O que o FloFi deve preparar?'); expect(card(steps, 'PICK').items).toHaveLength(3);
    expect(chat.press()).toMatchObject({ text: 'Até qual fator de saúde ou LTV?', recall: GUARDIAN_RECALL.ASKED });
    expect(chat.say('1,8 de fator de saude', { op: 'PREPARE', which: { ref: 'SHOWN' }, prepare: REPAY })).toMatchObject({ prepared: workflow });
    const pay = new Chat(); pay.say('loan', { op: 'STATUS', where: { types: ['LENDING'] } }); expect(pay.say('prepare the repayment', { op: 'PREPARE', which: { ref: 'SHOWN' }, prepare: { step: 'REPAY' } }).text).toBe('Until which health factor or LTV?');
  });
  it('the second half of a rebalance goes on from the exit, and without one says there is none', () => {
    const chat = new Chat(), place = { kind: 'POSITION', network: 'base', protocol: 'Uniswap V3', positionId: pool(4021), asset: null } as const, width = { kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps: 100 } as const;
    expect(chat.say('open the new one', { op: 'PREPARE', continueRebalance: true })).toMatchObject({ text: 'There is no rebalance to finish.', recall: GUARDIAN_RECALL.REFUSED });
    chat.memory = { ids: [], key: 'me', reopen: { owner: EVM_A, place, recipe: width } }; expect(chat.say('termina o rebalanceamento', { op: 'PREPARE', continueRebalance: true })).toMatchObject({ prepared: workflow }); expect(chat.reads.at(-1)!.prepare!.request).toMatchObject({ from: 'POSITION', positionId: pool(4021), recipe: width });
  });
  it('what only a Guardian prepares is said to be so, and one with other values is not built as if they were asked for', () => {
    expect(new Chat().say('supply my idle usdc keeping 100', { op: 'PREPARE', prepare: { step: 'SUPPLY', keep: '100' } }).text).toBe('FloFi prepares this from a Guardian. Create one that prepares it first.');
    const idle = guardianRule(EVM_A, 'a', guardianView('IDLE', { mode: 'PREPARE', recipe: { kind: 'SUPPLY', keep: '0' }, report: report([target({ label: 'USDC', symbol: 'USDC', protocol: null, positionId: null, asset: `base:${USDC}`, readings: [reading('AVAILABLE_USD', '900', 'TRUE')] })]) })), chat = new Chat(); chat.view = guardiansView([idle]);
    expect(chat.say('supply it keeping 100', { op: 'PREPARE', prepare: { step: 'SUPPLY', keep: '100' } }).text).toBe('Your Guardian prepares it with other values. Change the Guardian first.');
    expect(chat.say('supply it', { op: 'PREPARE', prepare: { step: 'SUPPLY' } })).toMatchObject({ prepared: workflow });
  });
});

it('several calls of one message are answered together, in order, with all of their cards and one reading', () => {
  const chat = new Chat(), calls = (...list: readonly unknown[]) => { const read = list.map(args => { const one = readGuardianCall(args); if (!one.ok) throw new Error(one.code); return one.call; }); chat.words.push('x'); return chat.settle(given => guardianCalls(read, given, chat.words)); };
  const both = calls({ op: 'CREATE', guardians: [{ type: 'LENDING' }] }, { op: 'PAUSE', which: { ref: 'MATCHING' }, where: { types: ['LIQUIDITY'] } });
  expect(both.cards!.map(item => item.kind)).toEqual(['DRAFT', 'CHANGE']); expect(both.text).toBe('Check the values and create it.\n\nConfirm on the card.'); expect(both.recall).toBe(`${GUARDIAN_RECALL.CARD_NEW} ${GUARDIAN_RECALL.CARD_CHANGE}`); expect(chat.reads).toEqual([{ view: true, portfolio: true }]);
  // What a workflow is prepared from is a request of its own, and that it was left out is said.
  const later = calls({ op: 'LIST' }, { op: 'PREPARE', prepare: { step: 'WITHDRAW' } }); expect(later.text).toContain('My secret loan'); expect(later.text).toContain('The rest was not done. Ask for it after this.'); expect(later.prepared).toBeUndefined();
  expect(calls({ op: 'PREPARE', prepare: { step: 'WITHDRAW' } })).toMatchObject({ prepared: workflow });
});
it('an answer that arrives for another account is not used', () => {
  const calls: readonly GuardianCall[] = [{ op: 'LIST' }, { op: 'CREATE', guardians: [{ type: 'LENDING' }] }], chat = new Chat();
  for (const call of calls) expect(guardianCalled(call, chat.given({ view: { ok: false, code: 'ACCOUNT_CHANGED' } }), [])).toMatchObject({ kind: 'SAY', text: 'The account changed. Open the page again.', recall: GUARDIAN_RECALL.UNREAD });
});

// Found by calls made to break it: each of these put a number, a place or a card where the person did not ask for it, or lost one without a word.
describe('nothing takes the place of what was asked, and nothing of it is lost', () => {
  type Root = NonNullable<ReturnType<typeof guardianView>['expression']>['root'];
  const is = (id: string, metric: string, comparison: string, value: string, more: object = {}) => ({ op: 'IS', id, metric, comparison, value, ...more }) as unknown as Root, any = (...nodes: readonly Root[]): Root => ({ op: 'OR', id: 'o1', nodes }) as Root;
  const having = (type: Parameters<typeof guardianView>[0], root: Root, more: object = {}, language: Language = 'EN') => { const chat = new Chat(language); chat.view = guardiansView([guardianRule(EVM_A, 'a', guardianView(type, { id: guardianId('a'), expression: { version: 1, checkEveryMinutes: 15, root }, ...more }), { name: 'Mine' })], { wallets: [EVM_A], metrics: [] }); return chat; };
  const edit = (set: object, which: object = { ref: 'MATCHING' }) => ({ op: 'EDIT', which, set }), drafts = (...guardians: readonly object[]) => { const chat = new Chat(); chat.say('new', { op: 'CREATE', guardians }); return chat; }, AAVE_LOAN = { type: 'LENDING', protocols: ['Aave V3'] };
  const COLLATERAL = is('c1', 'COLLATERAL_USD', 'LT', '5000'), texts = (said: Said) => (said.cards ?? []).map(item => item.kind === 'DRAFT' || item.kind === 'EDIT' ? guardianText(item.settings.expression, 'EN') : item.kind);

  it('a number for one figure is never put on another that is counted in the same unit', () => {
    // "Me avisa quando a dívida passar de 10 mil", of a Guardian on the collateral: it became "collateral is below $10,000".
    const debt = { threshold: { metric: 'DEBT_USD', value: '10000', unit: 'USD' } }, chat = having('LENDING', COLLATERAL, {}, 'PT'), asked = chat.say('troca pra dívida, 10 mil', edit(debt));
    expect(asked).toMatchObject({ text: 'Acima ou abaixo de $10.000?', recall: GUARDIAN_RECALL.CHOICE }); expect(card(asked, 'PICK').items.map(item => item.label)).toEqual(['Acima de', 'Abaixo de']); expect(condition(chat.press(), 'EDIT')).toBe('debt is above $10,000');
    for (const [root, set, figure] of [[any(COLLATERAL, is('c2', 'HEALTH_FACTOR', 'LT', '1.5')), { threshold: { ...debt.threshold, comparison: 'GT' } }, 'debt'], [any(COLLATERAL, is('c2', 'DEBT_USD', 'GT', '100')), { threshold: { metric: 'HEALTH_FACTOR', value: '1.8' } }, 'health factor'],
      [any(is('c1', 'LIQUIDATION_DISTANCE', 'LT', '20'), is('c2', 'HEALTH_FACTOR', 'LT', '1.5')), { threshold: { metric: 'LTV', value: '80' } }, 'loan-to-value']] as const) {
      const said = having('LENDING', root).say('10000, 1.8 o 80', edit(set)); expect(said.text).toBe(`This Guardian has no number for ${figure}. Say the whole new condition.`); expect(card(said, 'EDIT').settings.expression.root, figure).toEqual(root);
    }
    // One that compares markets is whole when it takes the place of one that does not.
    expect(condition(having('YIELD', is('c1', 'MARKET_APY', 'LT', '3')).say('otro que pague 2 puntos más', edit({ threshold: { metric: 'BETTER_APY', comparison: 'GTE', value: '2', unit: 'POINTS' } })), 'EDIT')).toBe('another market pays at least 2 percentage points more');
  });
  it('the other side of a move is a move to that side, and never one that is always true', () => {
    const tvl = (comparison: string, value: string) => is('c1', 'POOL_TVL_USD', comparison, value, { change: true }), moved = (root: Root, comparison: string) => condition(having('LIQUIDITY', root).say('30%', edit({ threshold: { comparison, value: '30', unit: 'PERCENT' } })), 'EDIT');
    expect(moved(tvl('LTE', '-20'), 'GTE')).toBe('pool TVL rose by at least 30%'); expect(moved(tvl('GTE', '20'), 'LTE')).toBe('pool TVL fell by at least 30%'); expect(moved(tvl('LTE', '-20'), 'LT')).toBe('pool TVL fell by more than 30%');
  });
  it('a whole new condition is only what it says, and keeps the time it has to last until another is given', () => {
    // "Esquece o LTV, só health factor abaixo de 1.4": the LTV stayed.
    expect(condition(having('LENDING', any(is('c1', 'HEALTH_FACTOR', 'LT', '1.5'), is('c2', 'LTV', 'GT', '70'))).say('esquece o LTV, 1.4', edit({ conditions: [HF('1.4')] })), 'EDIT')).toBe('health factor is below 1.4');
    const held = { op: 'SUSTAINED', id: 's1', minutes: 30, node: is('c1', 'PEG_DEVIATION', 'GT', '0.5') } as Root, peg = { conditions: [{ metric: 'PEG_DEVIATION', comparison: 'GT', threshold: '1' }] }, after = (set: object) => condition(having('STABLECOIN', held).say('1% y ya', edit(set)), 'EDIT');
    expect(after(peg)).toBe('distance from its peg is above 1% at every check for 30 minutes'); expect(after({ ...peg, sustainedMinutes: 60 })).toContain('for 1 hour'); expect(after({ sustainedMinutes: 0 })).toBe('distance from its peg is above 0.5%'); expect(after({ ...peg, sustainedMinutes: 0 })).toBe('distance from its peg is above 1%');
    expect(condition(new Chat().say('the moment it depegs', { op: 'CREATE', guardians: [{ type: 'STABLECOIN', sustainedMinutes: 0 }] }))).toBe('distance from its peg is above 0.5%');
  });
  it('a step keeps the values that were not named, on a saved one and on a card, and none of them is marked', () => {
    const own = { kind: 'REBALANCE', range: { kind: 'PERCENT', percent: '5' }, slippageBps: 30 }, out = is('c1', 'IN_RANGE', 'LT', '1'), of = (set: object) => card(having('LIQUIDITY', out, { mode: 'PREPARE', recipe: own }).say('0.5% e 8%', edit({ prepare: { step: 'REBALANCE', ...set } })), 'EDIT');
    expect(of({ slippagePercent: '0.5' })).toMatchObject({ settings: { recipe: { ...own, slippageBps: 50 } } }); expect(of({ slippagePercent: '0.5' }).starts).toBeUndefined(); expect(of({ rangePercent: '8' }).settings.recipe).toEqual({ ...own, range: { kind: 'PERCENT', percent: '8' } }); expect(of({}).settings.recipe).toEqual(own);
    const chat = drafts({ type: 'LIQUIDITY', prepare: { step: 'REBALANCE', rangePercent: '5' } }); expect(card(chat.say('0.5% slippage', edit({ prepare: { step: 'REBALANCE', slippagePercent: '0.5' } }, { ref: 'CARD' })), 'DRAFT').settings.recipe).toEqual({ ...own, slippageBps: 50 });
  });
  it('what one Guardian leaves open is asked, and the rest of the same request is on its card', () => {
    const saved = new Chat().say('15%, once a day at most, only record it', { op: 'EDIT', which: { ref: 'MATCHING' }, where: { types: ['LENDING'] }, set: { threshold: { value: '15', unit: 'PERCENT' }, cooldownMinutes: 1_440, mode: 'MONITOR', timesSaid: { cooldownMinutes: 'once a day' } } });
    expect(saved.text).toBe('Which number for health factor?'); expect(card(saved, 'EDIT').settings).toMatchObject({ cooldownMinutes: 1_440, mode: 'MONITOR', expression: { root: { value: '1.5' } } }); expect(card(saved, 'EDIT').starts).toBeUndefined();
    const chat = drafts(AAVE_LOAN), onCard = chat.say('15% e uma hora entre alertas', edit({ threshold: { value: '15', unit: 'PERCENT' }, cooldownMinutes: 60 }, { ref: 'CARD' })); expect(card(onCard, 'DRAFT')).toMatchObject({ settings: { cooldownMinutes: 60, expression: { root: { value: '1.5' } } }, starts: ['is:c1', 'every'] });
    const held = { op: 'SUSTAINED', id: 's1', minutes: 30, node: is('c1', 'PEG_DEVIATION', 'GT', '0.5') } as Root; expect(having('STABLECOIN', held, {}, 'PT').say('checa de hora em hora', edit({ checkEveryMinutes: 60 })).text).toBe('Não dá para verificar a cada 1 hora: a condição espera menos que isso. Diga os dois tempos.');
    // A card on screen has its question on a button too, and the button is about that card.
    const rate = drafts({ type: 'LENDING', conditions: [{ metric: 'BORROW_APY', comparison: 'GTE', threshold: '1', sinceFirstCheck: true }] }), points = rate.say('bota 2%', edit({ threshold: { value: '2', unit: 'PERCENT' } }, { ref: 'CARD' }));
    expect(points.cards!.map(item => item.kind)).toEqual(['DRAFT', 'PICK']); const done = rate.press(); expect(texts(done)).toEqual(['borrow rate rose by at least 2 percentage points']);
  });
  it('two changes of one card are one card with both, and two cards never say different things of one Guardian', () => {
    const two = () => drafts(AAVE_LOAN, { type: 'REWARDS' }), first = edit({ threshold: { value: '1.3', unit: 'RATIO' } }, { ref: 'CARD', places: [1] }), second = edit({ threshold: { value: '50', unit: 'USD' } }, { ref: 'CARD', places: [2] });
    expect(texts(two().all('the first 1.3 and the second $50', first, second))).toEqual(['health factor is below 1.3', 'fees to collect is above $50']);
    expect(card(drafts(AAVE_LOAN).all('1.3, uma vez por dia', edit({ threshold: { value: '1.3', unit: 'RATIO' } }, { ref: 'CARD' }), edit({ cooldownMinutes: 1_440 }, { ref: 'CARD' })), 'DRAFT').settings).toMatchObject({ cooldownMinutes: 1_440, expression: { root: { value: '1.3' } } });
    const both = having('LENDING', any(is('c1', 'LTV', 'GT', '70'), is('c2', 'HEALTH_FACTOR', 'LT', '1.5'))).all('ltv 80 y salud 1.3', edit({ threshold: { metric: 'LTV', value: '80' } }), edit({ threshold: { metric: 'HEALTH_FACTOR', value: '1.3' } })); expect(texts(both)).toEqual(['loan-to-value is above 80% or health factor is below 1.3']);
    // The places are the ones on screen when the person wrote.
    expect(texts(two().all('drop the first, the second at $50', { op: 'DELETE', which: { ref: 'CARD', places: [1] } }, second))).toEqual(['fees to collect is above $50']); expect(texts(two().say('drop the second', { op: 'DELETE', which: { ref: 'CARD', places: [2] } }))).toEqual(['health factor is below 1.5']);
    expect(texts(drafts(AAVE_LOAN).all('pause it, and 1.3', { op: 'PAUSE', which: { ref: 'CARD' } }, edit({ threshold: { value: '1.3', unit: 'RATIO' } }, { ref: 'CARD' })))).toEqual(['health factor is below 1.3']);
    // Asked for twice, it is created once.
    for (const said of [new Chat().say('x', { op: 'CREATE', guardians: [AAVE_LOAN, AAVE_LOAN] }), new Chat().all('x', { op: 'CREATE', guardians: [AAVE_LOAN] }, { op: 'CREATE', guardians: [AAVE_LOAN] })]) expect(said.cards).toHaveLength(1);
  });
  it('of two workflows none is built before the person says which one is first', () => {
    const chat = new Chat(), said = chat.all('withdraw my deposit and collect the fees', { op: 'PREPARE', prepare: { step: 'WITHDRAW' } }, { op: 'PREPARE', prepare: { step: 'COLLECT' }, where: { networks: ['base'] } });
    expect(said).toMatchObject({ text: 'FloFi prepares one workflow at a time. Which one first?', recall: GUARDIAN_RECALL.CHOICE }); expect(said.prepared).toBeUndefined(); expect(chat.reads).toEqual([]); expect(card(said, 'PICK').items.map(item => item.label)).toEqual(['Withdraw the deposit', 'Collect the fees']); expect(chat.press()).toMatchObject({ prepared: workflow });
  });
  it('the card they point at is one on screen or it is asked, and a saved Guardian never takes its place', () => {
    const number = { threshold: { value: '1.8', unit: 'RATIO' } };
    for (const args of [edit(number, { ref: 'CARD', places: [3] }), { ...edit(number, { ref: 'CARD' }), where: { types: ['LIQUIDITY'] } }, { ...edit(number, { ref: 'CARD' }), where: { protocols: ['Kamino Lend'] } }, { op: 'DELETE', which: { ref: 'CARD' }, where: { types: ['YIELD'] } }]) {
      const chat = drafts(AAVE_LOAN, { type: 'REWARDS' }), before = chat.cards, said = chat.say('that one', args); expect(said, JSON.stringify(args)).toMatchObject({ text: 'Which one? Change it on its card.', recall: GUARDIAN_RECALL.ASKED }); expect(said.cards).toEqual(before);
    }
    // "Bota 1.8 no do empréstimo", with a draft for the fees on screen: it was $1.80 of fees.
    expect(card(drafts({ type: 'REWARDS' }).say('no do emprestimo, 1.8', { ...edit(number, { ref: 'SHOWN' }), where: { types: ['LENDING'] } }), 'EDIT')).toMatchObject({ id: guardianId('a'), settings: { expression: { root: { value: '1.8' } } } });
    const none = new Chat('PT').say('apaga esse cartão', { op: 'DELETE', which: { ref: 'CARD' } }); expect(none).toMatchObject({ text: 'Nenhum cartão de Guardian está aberto. Qual deles?', recall: GUARDIAN_RECALL.ASKED }); expect(none.cards).toBeUndefined();
  });
  it('the ones set apart are never marked, whatever says that they are', () => {
    const every = guardianRule(EVM_A, 'e', guardianView('LENDING', { id: guardianId('e'), report: report([target({ readings: [reading('HEALTH_FACTOR', '1.9', 'FALSE')] })]) }), { name: 'Every loan' }), marked = (view: GuardiansView, args: object) => { const chat = new Chat(); chat.view = view; return card(chat.say('all but those', args), 'CHANGE').chosen; };
    expect(marked(guardiansView([loan, every, pools]), { op: 'PAUSE', which: { ref: 'ALL', except: { protocols: ['Aave V3'] } } }), 'one of every loan that watches one on Aave').toEqual([guardianId('b')]);
    const idle = (letter: string, symbol: string, asset: string) => guardianRule(EVM_A, letter, guardianView('IDLE', { id: guardianId(letter), report: report([target({ label: symbol, symbol, protocol: null, positionId: null, asset, readings: [reading('AVAILABLE_USD', '900', 'TRUE')] })]) }), { name: `Idle ${letter}` });
    expect(marked(guardiansView([idle('a', 'USDC', `base:${USDC}`), idle('b', 'WETH', `base:${WETH}`), idle('c', 'SOL', 'solana:native')]), { op: 'DELETE', which: { ref: 'ALL', except: { assets: ['USDC', 'WETH'] } } })).toEqual([guardianId('c')]);
    expect(marked(guardiansView([loan, { ...guardianRule(EVM_A, 'f', guardianView('YIELD')), guardian: null }], { wallets: [EVM_A] }), { op: 'DELETE', which: { ref: 'ALL', except: { types: ['YIELD'] } } }), 'one this FloFi cannot read may be of any kind').toEqual([guardianId('a')]);
  });
  it('an asset that is not watched is not in the name of the Guardian, and is said', () => {
    const said = new Chat().say('watch usdc and nope', { op: 'CREATE', guardians: [{ type: 'IDLE', assets: ['USDC', 'NOPE'] }] }), draft = card(said, 'DRAFT'); expect(said.text).toBe('Check the values and create it.\n\nFloFi did not find NOPE in your wallets.'); expect([draft.wholeName, draft.settings.name].join()).not.toContain('NOPE');
    const unread = new Chat(), read = guardianCalled({ op: 'CREATE', guardians: [{ type: 'IDLE', assets: ['SOL'] }] }, unread.given({ view: { ok: true, value: VIEW }, portfolio: { ok: false, code: 'PORTFOLIO_BUSY' } }), []); expect(read).toMatchObject({ text: 'Your wallets could not be read now, so FloFi did not find SOL. Try again in a moment.' });
  });
  it('a number only the model read in their words is beside those words, one that is not in the quote is marked, and none of it is in the note for the model', () => {
    const made = (words: string, guardian: object, language: Language = 'EN') => { const said = new Chat(language).say(words, { op: 'CREATE', guardians: [guardian] }); return [said.text.split('\n\n').slice(1).join('|'), card(said, 'DRAFT').starts, said.recall]; }, NEW = GUARDIAN_RECALL.CARD_NEW;
    expect(made('avísame si mi LTV sube de setenta por ciento durante media hora', { type: 'LENDING', conditions: [{ metric: 'LTV', comparison: 'GT', threshold: '70', said: 'setenta por ciento' }], sustainedMinutes: 30, timesSaid: { sustainedMinutes: 'media hora' } })).toEqual(['“setenta por ciento” → 70%\n“media hora” → 30 minutes', ['every', 'cooldown'], NEW]);
    expect(made('si la deuda pasa de 50 millones', { type: 'LENDING', conditions: [{ metric: 'DEBT_USD', comparison: 'GT', threshold: '50000000', said: '50 millones' }] })).toEqual(['“50 millones” → $50,000,000', ['every', 'cooldown'], NEW]);
    // A quote FloFi reads whole says its own number, or none.
    const balance = (threshold: string, said: string) => ({ type: 'IDLE', assets: ['USDC'], conditions: [{ metric: 'AVAILABLE_BALANCE', comparison: 'GT', threshold, said }] }); expect(made('tell me at 50 USDC idle', balance('50000', '50 USDC'))).toEqual(['', 'ALL', NEW]); expect(made('tell me at 50 USDC idle', balance('50', '50 USDC'))).toEqual(['', ['every', 'cooldown'], NEW]);
    expect(made('watch my loan', { type: 'LENDING', conditions: [HF('1.3', 'my loan')] })).toEqual(['', 'ALL', NEW]); expect(made('avisa se ficar 10 minutos fora', { type: 'LIQUIDITY', conditions: [{ metric: 'IN_RANGE' }], sustainedMinutes: 30, timesSaid: { sustainedMinutes: '10 minutos' } }, 'PT')).toEqual(['', 'ALL', NEW]);
    expect(made('si otro paga dos puntos más', { type: 'YIELD', conditions: [{ metric: 'BETTER_APY', comparison: 'GTE', threshold: '2', said: 'dos puntos', minTvlUsd: '10000000' }] })).toEqual(['“dos puntos” → 2 percentage points', ['every', 'cooldown', 'tvl'], NEW]);
    // What is built at once waits for the button when the number was read in words FloFi does not know.
    const chat = new Chat(), asked = chat.say('prepara el pago hasta uno coma ocho', { op: 'PREPARE', prepare: { step: 'REPAY', untilMetric: 'HEALTH_FACTOR', until: '1.8', said: 'uno coma ocho' } }); expect(asked.prepared).toBeUndefined(); expect(card(asked, 'PICK').items[0]!.label).toBe('Repay the loan (Until: health factor 1.8)'); expect(chat.press()).toMatchObject({ prepared: workflow });
  });
});
