// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-POSITION-GUARDIAN-001 (P09, P17): Guardians in the conversation, through the real functions of the web chat (`startTurn`, `finishTurn`, `finishAgentTurn`, `portfolioOnlyTurn`) in its
// three modes. Doubles only: what the surface would read (closed Guardians, positions, histories and preparations of invented wallets) and the model's answer. No network, wallet or signature.
import { describe, expect, it } from 'vitest';
import { guardianPreset, type GuardianRecipe } from '../automations/guardian';
import type { GuardiansView, PreparedWorkflowView } from '../automations/views';
import type { Language } from '../i18n/language';
import { translate } from '../i18n/translate';
import { alertOf, EVM_A, EVM_B, guardianId, guardianRule, guardiansView, guardianView, minutesAgo, NOW, poolTarget, reading, report, ruleId, SOL_A, target } from '../test-utils/guardian-fixture';
import { fixtureRow, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { openGuardianCards, type ChatMessage } from './chat-message';
import { storedMessage } from './conversation-persistence';
import type { SurfaceAsk } from './copilot-agent';
import { asksGuardians, emptyConversation, finishAgentTurn, finishTurn, guardianCardsShown, guardianChosenTurn, guardiansSaved, portfolioKeyOf, portfolioOnlyTurn, startTurn, withRecall, type CopilotConversation, type CopilotEnvironment, type CopilotReply, type TurnStart } from './copilot-conversation';
import { CopilotSession } from './copilot-session.test-harness';
import type { GuardianCard, GuardianThen } from './guardian-card';
import { GUARDIAN_RECALL, GUARDIAN_READS_PER_TURN, guardianMemoryOf, prepareKey, type GuardianFacts, type GuardianRead } from './guardian-chat';
import { readGuardianCall } from './guardian-spec';
import { targetMark } from '../automations/guardian';
import type { PortfolioSnapshot } from './portfolio-snapshot';

const MODES = ['agent', 'interpreter', 'none'] as const;
type Mode = (typeof MODES)[number];
const WETH = '0x4200000000000000000000000000000000000006', USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', AAVE = 'eip155:8453:Aave V3', pool = (id: number) => `eip155:8453:Uniswap V3:${id}`;
const poolRows = (id: number, wallet = 0, out = false) => [['WETH', WETH, 18, '1000000000000000000', '3000'], ['USDC', USDC, 6, '4321000000', '1']].map(([symbol, address, decimals, units, usd]) =>
  fixtureRow({ wallet, symbol: symbol as string, address: address as string, decimals: decimals as number, units: units as string, usd: usd as string, kind: 'LIQUIDITY', protocol: 'Uniswap V3', positionId: pool(id), discovery: 'POSITION', rangeState: out ? 'ABOVE_RANGE' : 'IN_RANGE' }));
const covered = (wallet: number, network: string, protocol: string, lending: boolean) => ({ wallet, network, protocol, status: 'COMPLETE' as const, observedAt: NOW, lending, gap: 'NONE' as const });
/** Two EVM wallets and a Solana one: a loan and one pool in the first, one pool in the second. */
function snapshot(rows = [...poolRows(4021), ...poolRows(5005, 1)]): PortfolioSnapshot {
  return fixtureSnapshot({ observedAt: NOW, risk: [], wallets: [{ ...EVM_A, verified: true, origin: 'CONNECTED' }, { ...EVM_B, verified: true, origin: 'ACCOUNT' }, { ...SOL_A, verified: true, origin: 'ACCOUNT' }],
    rows: [fixtureRow({ symbol: 'USDC', address: USDC, units: '777000000', usd: '1' }), fixtureRow({ symbol: 'WETH', address: WETH, decimals: 18, units: '2000000000000000000', usd: '3000', kind: 'SUPPLIED', protocol: 'Aave V3', positionId: AAVE, discovery: 'POSITION' }),
      fixtureRow({ symbol: 'USDC', address: USDC, units: '1500000000', usd: '1', kind: 'DEBT', protocol: 'Aave V3', positionId: AAVE, discovery: 'POSITION' }), ...rows],
    protocols: [covered(0, 'base', 'Aave V3', true), covered(0, 'base', 'Uniswap V3', false), covered(1, 'base', 'Uniswap V3', false), covered(2, 'solana', 'Kamino Lend', true)] });
}
const aaveScope = { kind: 'WALLET', networks: [], protocols: ['Aave V3'], assets: [] } as const, all = { kind: 'WALLET', networks: [], protocols: [], assets: [] } as const;
const loan = guardianRule(EVM_A, 'a', guardianView('LENDING', { id: guardianId('a'), scope: aaveScope, attention: 'ALERT', report: report([target({ alerted: true, readings: [reading('HEALTH_FACTOR', '1.4242', 'TRUE')] })]) }), { name: 'My secret loan', version: 3 });
const liquidity = [EVM_A, EVM_B].map((owner, at) => guardianRule(owner, at ? 'c' : 'b', guardianView('LIQUIDITY', { id: guardianId('b'), scope: all, report: report([poolTarget({ positionId: pool(at ? 5005 : 4021) })]) }), { name: 'My hidden pools', version: 4 + at }));
const yields = guardianRule(EVM_A, 'd', guardianView('YIELD', { id: guardianId('d'), scope: all }), { name: 'My quiet yield', state: 'PAUSED', version: 9 });
const VIEW = guardiansView([loan, ...liquidity, yields], { wallets: [EVM_A, EVM_B, SOL_A], metrics: [] });
const PRIVATE = /1[.,]4242|secret|hidden|quiet yield|Aave V3|WETH\/USDC|4021|5005|777|4[.,]?321|0xa1a1|0xb2b2/i;
const preparedView = (over: Partial<PreparedWorkflowView> = {}): PreparedWorkflowView => ({ recipe: 'REBALANCE', owner: EVM_A, network: 'base', stage: { step: 1, of: 2 }, limits: ['GUARDIAN_LIMIT_STEP_2_LATER'], observedAt: NOW,
  command: { type: 'ADD_SEQUENCE', source: 'CHAT', baseRevision: 0, steps: [] } as unknown as PreparedWorkflowView['command'], steps: [{ EN: 'Close WETH/USDC and collect the fees', PT: 'Encerrar WETH/USDC e coletar as taxas' }],
  figures: [{ label: { EN: 'You get back', PT: 'Você recebe de volta' }, value: { EN: '4,321 USDC', PT: '4.321 USDC' }, kind: 'ESTIMATE' }], ...over });

/** The web chat with one of its three ways to answer. `model`: what the model would say, only when it is asked. */
class Talk {
  readonly mode: Mode; state: CopilotConversation = emptyConversation(); reads: GuardianRead[] = []; sent: string[] = []; view: GuardiansView = VIEW; positions: PortfolioSnapshot = snapshot(); account = 'account-one'; wallet: string | null = EVM_A.address;
  prepare: (read: NonNullable<GuardianRead['prepare']>) => NonNullable<GuardianFacts['prepared']>['read'] = () => ({ ok: true, value: preparedView() });
  readonly base = new CopilotSession([], EVM_A.address); readonly messages: ChatMessage[] = [];
  /** BUILD-FLOFI-AI-ORCHESTRATION-001: with the agent FloFi reads words only of an action (a button, one of its options, an exact command). What a person types is the model's. */ typed = false;
  constructor(mode: Mode = 'agent') { this.mode = mode; }
  env(facts?: GuardianFacts): CopilotEnvironment {
    return { ...this.base.env(), wallet: this.wallet, accountKey: this.account, surface: 'WEB', timezone: 'America/Sao_Paulo', now: Date.parse(NOW), guardianReads: true, portfolioReads: true, yieldReads: true, marketReads: true, conditionReads: true, canvasDrafts: true, ...this.mode === 'agent' ? { agent: true, ...this.typed ? {} : { structured: true } } : {}, ...facts ? { guardianFacts: facts } : {} };
  }
  read(read: GuardianRead, facts: GuardianFacts): GuardianFacts {
    this.reads.push(read);
    return { ...facts, ...read.view ? { view: { ok: true, value: this.view } } : {}, ...read.portfolio ? { portfolio: { ok: true, value: this.positions } } : {}, ...read.prepare ? { prepared: { key: prepareKey(read.prepare), read: this.prepare(read.prepare) } } : {},
      ...read.history ? { history: read.history.map(({ ruleId: id }) => ({ ruleId: id, read: { ok: true, value: { rule: this.view.rules.find(rule => rule.ruleId === id)!, occurrences: [], entries: [
        { at: minutesAgo(30), outcome: 'TRIGGERED', occurrenceId: null, observation: null, detail: null, targets: [target({ readings: [reading('HEALTH_FACTOR', '1.4242', 'TRUE')] })] }, { at: minutesAgo(3_000), outcome: 'AUTOMATION_CREATED', occurrenceId: null, observation: null, detail: null }] } } })) } : {} };
  }
  private settle(answer: (facts?: GuardianFacts) => TurnStart | null): TurnStart | null {
    let facts: GuardianFacts = {}, start = answer();
    for (let reads = 0; start?.kind === 'LOCAL' && start.reply.guardianRead && reads < GUARDIAN_READS_PER_TURN; reads++) { facts = this.read(start.reply.guardianRead, facts); start = answer(facts); }
    return start;
  }
  private keep(start: TurnStart | null, text: string | null): CopilotReply | null {
    if (start?.kind !== 'LOCAL') return null;
    const reply = withRecall(start.reply, start.next); this.state = start.next;
    if (text !== null) this.messages.push({ id: this.messages.length, role: 'you', text });
    this.messages.push({ id: this.messages.length, role: 'ai', text: reply.text, ...reply.markdown ? { rich: true } : {}, ...reply.recall ? { recall: reply.recall } : {}, ...reply.guardians ? { guardians: reply.guardians } : {},
      ...reply.guardianCards?.length ? { guardianCards: reply.guardianCards.map((card, at) => ({ proposalId: 'abcdefgh'[at]!.repeat(26), key: portfolioKeyOf(this.env()), card })) } : {} });
    return reply;
  }
  /** One message. Null: FloFi left it to a model that was not scripted (or there is none). */
  say(text: string, model?: { readonly asks: readonly SurfaceAsk[] } | { readonly text: string }): CopilotReply | null {
    const before = this.state;
    if (this.mode === 'none') return this.keep(this.settle(facts => portfolioOnlyTurn(before, text, this.env(facts))), text);
    const start = this.settle(facts => startTurn(before, text, this.env(facts)));
    if (start?.kind !== 'REMOTE') return this.keep(start, text);
    this.sent.push(JSON.stringify([start.request, start.agentRequest]));
    if (!model) { this.state = { ...before, transcript: [...before.transcript, { role: 'user', text }] }; return null; }
    const finish = (facts?: GuardianFacts): TurnStart => ({ kind: 'LOCAL', ...this.mode === 'agent' ? finishAgentTurn(start.turn, { ok: true, text: '', intent: null, lifecycle: null, ...model }, this.env(facts)) : finishTurn(start.turn, { ok: false, code: 'COPILOT_UNAVAILABLE' }, this.env(facts)) });
    return this.keep(this.settle(finish), text);
  }
  choose(then: GuardianThen): CopilotReply { const before = this.state; return this.keep(this.settle(facts => guardianChosenTurn(before, then, this.env(facts))), null)!; }
  /** As this browser or the account's history gives the conversation back. */
  restored(): Talk {
    const talk = new Talk(this.mode), messages = this.messages.map(message => storedMessage(JSON.parse(JSON.stringify(message)))!), last = messages.at(-1)!, memory = guardianMemoryOf(messages.findLast(message => message.guardians)?.guardians);
    talk.state = { ...talk.state, transcript: messages.map(message => ({ role: message.role === 'you' ? 'user' : 'assistant', text: message.recall ?? message.text })), guardians: memory && !last.guardians ? { ...memory, last: undefined as never } : memory, guardianCards: openGuardianCards(messages).map(record => record.card) };
    talk.messages.push(...messages); talk.view = this.view; talk.positions = this.positions; talk.prepare = this.prepare;
    return talk;
  }
}
const cards = (reply: CopilotReply | null): readonly GuardianCard[] => reply?.guardianCards ?? [];
const card = <K extends GuardianCard['kind']>(reply: CopilotReply | null, kind: K): Extract<GuardianCard, { kind: K }> => { const found = cards(reply).find(item => item.kind === kind); if (!found) throw new Error(`no ${kind} card: ${JSON.stringify(reply)?.slice(0, 400)}`); return found as Extract<GuardianCard, { kind: K }>; };
const wallets = (list: readonly { readonly address: string }[]) => list.map(item => item.address);
/** Nothing of the owner's in the note, in the transcript or in a request that was sent. */
const quiet = (talk: Talk) => { for (const entry of talk.state.transcript) if (entry.role === 'assistant') expect(entry.text).not.toMatch(PRIVATE); for (const message of talk.messages) if (message.role === 'ai') expect(message.recall, message.text).toBeTruthy(); expect(talk.sent.join()).not.toMatch(/1\.4242|secret|hidden/); };

/** Every sentence of the owner's list, in both languages, and what the chat answers with. */
const SENTENCES: readonly (readonly [en: string, pt: string, check: (reply: CopilotReply, language: Language) => void])[] = [
  ['Monitor all my DeFi positions.', 'Monitore todas as minhas posições DeFi.', reply => { expect(cards(reply).map(item => item.kind === 'DRAFT' && item.settings.type)).toEqual(['LENDING', 'LIQUIDITY']);
    // Everything was asked for, so every wallet that can have it is marked.
    expect(cards(reply).map(item => item.kind === 'DRAFT' && item.wallets.length)).toEqual([3, 3]); }],
  ['Which positions currently require attention?', 'Quais posições precisam de atenção agora?', reply => { expect(reply.text).toMatch(/1[.,]42/); expect(reply.text).toContain('My secret loan'); expect(reply.text).not.toContain('quiet'); }],
  ['Show my active Guardians.', 'Mostre meus Guardians ativos.', reply => { expect(reply.text).toMatch(/^1\. \*\*My secret loan\*\*/); expect(reply.text).toContain('2. **My hidden pools**'); expect(reply.text).not.toContain('quiet'); expect(reply.guardians!.ids).toEqual([guardianId('a'), guardianId('b')]); }],
  ['Pause my Yield Guardian.', 'Pause meu Guardian de rendimento.', (reply, language) => expect(reply).toMatchObject({ text: translate(language, 'It is not running, so there is nothing to pause.') })],
  ['Change my liquidation alert to 1.8.', 'Mude meu alerta de liquidação para 1,8.', reply => { const edit = card(reply, 'EDIT'); expect(edit.id).toBe(guardianId('a')); expect(edit.settings.expression.root).toMatchObject({ metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.8' }); expect(edit.settings.name).toBe('My secret loan'); }],
  ['Notify me when my pool goes out of range.', 'Me avise quando minha pool sair do intervalo.', reply => { const draft = card(reply, 'DRAFT'); expect(draft.settings).toMatchObject({ type: 'LIQUIDITY', mode: 'NOTIFY', scope: all, timezone: 'America/Sao_Paulo' }); expect(wallets(draft.wallets)).toEqual([EVM_A.address]); expect(draft.places).toHaveLength(2); }],
  ['Prepare a rebalance for my pool.', 'Prepare um rebalanceamento para minha pool.', reply => expect(card(reply, 'PICK').items.map(item => item.then.op)).toEqual(['PREPARE', 'PREPARE'])],
  ['Monitor all my wallets for depeg events.', 'Monitore todas as minhas carteiras para eventos de depeg.', reply => { const draft = card(reply, 'DRAFT'); expect(draft).toMatchObject({ starts: 'ALL', settings: { type: 'STABLECOIN', scope: all } }); expect(draft.settings.expression).toEqual(guardianPreset('STABLECOIN').expression); expect(draft.wallets).toHaveLength(3); }],
  ['Show the last alerts from my borrowing positions.', 'Mostre os últimos alertas das minhas posições de empréstimo.', (reply, language) => { expect(reply.text).toContain(language === 'PT' ? 'Alerta' : 'Alert'); expect(reply.text).toContain(language === 'PT' ? '1,42' : '1.42'); expect(reply.text).not.toMatch(/Created|Criado/); }],
  ['Create a Guardian for my Aave position.', 'Crie um Guardian para minha posição na Aave.', reply => { const draft = card(reply, 'DRAFT'); expect(draft).toMatchObject({ starts: 'ALL', settings: { type: 'LENDING', scope: aaveScope, expression: { root: { metric: 'HEALTH_FACTOR', value: '1.5' } } } }); expect(wallets(draft.wallets)).toEqual([EVM_A.address]); }],
  ['Pause all my liquidity Guardians.', 'Pause todos os meus Guardians de liquidez.', reply => expect(card(reply, 'CHANGE')).toMatchObject({ change: 'PAUSE', items: [{ id: guardianId('b') }], chosen: [guardianId('b')] })],
];

describe.each(MODES)('the owner\'s sentences, answered by FloFi (%s)', mode => {
  it.each(SENTENCES.flatMap(([en, pt, check]) => [[en, 'EN', check], [pt, 'PT', check]] as const))('%s', (text, language, check) => {
    const talk = new Talk(mode), reply = talk.say(text);
    expect(reply, text).not.toBeNull();
    // The figures are written in the language of the message.
    check(reply!, language);
    expect(talk.sent, 'no model was asked').toEqual([]);
    quiet(talk);
  });
});

it('what a person types with the agent on is the model\'s to understand, whatever FloFi could read in it: nothing is answered, read or asked first', () => {
  for (const [en, pt] of SENTENCES) for (const text of [en, pt, 'pausa esse guardiao', 'Prepare the repayment']) {
    const talk = new Talk(); talk.typed = true;
    expect(talk.say(text), text).toBeNull(); expect(talk.sent, text).toHaveLength(1); expect(talk.reads, text).toEqual([]);
  }
});
it('answers the same whatever model there is', () => {
  for (const [en, pt] of SENTENCES) for (const text of [en, pt]) {
    const [agent, interpreter, none] = MODES.map(mode => { const talk = new Talk(mode), reply = talk.say(text)!; return JSON.stringify([reply.kind, reply.text, reply.guardianCards, reply.guardians, reply.recall, talk.reads]); });
    expect(interpreter, text).toBe(agent); expect(none, text).toBe(agent);
  }
});

describe('a card is the only thing that changes a Guardian', () => {
  it('points to the button for "yes", "create it" and "confirm", keeps the same card, and never says it was done', () => {
    for (const mode of MODES) for (const text of ['yes', 'Create it', 'confirm', 'sim', 'pode criar', 'Yes, create it.']) {
      const talk = new Talk(mode), draft = card(talk.say('Create a Guardian for my Aave position.'), 'DRAFT'), reply = talk.say(text)!;
      expect(reply.text, `${mode} ${text}`).toMatch(/^(?:Use the Create button on the card|Use o botão Criar do cartão)\.$/);
      expect(cards(reply)[0], 'the very same card, so asking twice never makes two').toBe(draft);
      expect(talk.sent).toEqual([]);
    }
  });
  it('closes with "cancel", and says that nothing changed', () => {
    const talk = new Talk(); talk.say('Pause all my liquidity Guardians.');
    expect(talk.say('cancel')).toMatchObject({ text: 'Nothing was changed.' });
    expect(talk.state.guardianCards).toBeNull();
  });
  it('changes a draft that nobody created yet with the next message, and asks about what does not fit', () => {
    const talk = new Talk(); talk.say('Create a Guardian for my Aave position.');
    expect(card(talk.say('make it 1.8'), 'DRAFT').settings.expression.root).toMatchObject({ metric: 'HEALTH_FACTOR', value: '1.8' });
    expect(card(talk.say('check it every 5 minutes'), 'DRAFT').settings.expression).toMatchObject({ checkEveryMinutes: 5, root: { value: '1.8' } });
    // A value changed on the card itself is what the next words start from.
    const shown = card(talk.say('make it 1.7'), 'DRAFT'); talk.state = guardianCardsShown(talk.state, [{ ...shown, settings: { ...shown.settings, cooldownMinutes: 60 } }]);
    expect(card(talk.say('make it 1.6'), 'DRAFT').settings).toMatchObject({ cooldownMinutes: 60, expression: { root: { value: '1.6' } } });
  });
  it('of two that match one word, leaves the choice to the owner; "all" and one alone are marked', () => {
    const talk = new Talk(); talk.view = guardiansView([loan, { ...loan, ruleId: ruleId('e'), name: 'Other loan', guardian: { ...loan.guardian!, id: guardianId('e') } }], { wallets: [EVM_A] });
    expect(card(talk.say('Pause my Aave Guardian'), 'CHANGE')).toMatchObject({ items: [{ id: guardianId('a') }, { id: guardianId('e') }], chosen: [] });
    expect(card(talk.say('Pause all my Aave Guardians'), 'CHANGE').chosen).toHaveLength(2);
    const pick = card(talk.say('Change my Aave Guardian to 1.8'), 'PICK');
    expect(pick.items.map(item => item.label)).toEqual(['My secret loan', 'Other loan']);
    expect(card(talk.choose(pick.items[1]!.then), 'EDIT')).toMatchObject({ id: guardianId('e'), settings: { expression: { root: { value: '1.8' } } } });
    quiet(talk);
  });
});

describe('what comes after', () => {
  it.each(MODES)('"the 2nd", "it", its history and "all of them" mean the Guardians just shown (%s)', mode => {
    const talk = new Talk(mode); talk.say('Show my Guardians');
    expect(card(talk.say('pause the second one'), 'CHANGE')).toMatchObject({ items: [{ id: guardianId('b') }], chosen: [guardianId('b')] });
    expect(talk.say('and its history?')!.text).toContain('My hidden pools');
    talk.say('Show my Guardians');
    expect(card(talk.say('pause all of them'), 'CHANGE').chosen).toEqual([guardianId('a'), guardianId('b')]);
    talk.say('Show my Guardians');
    expect(talk.say('show me the 9th')).toMatchObject({ text: 'There is no number 9 in that list.' });
    quiet(talk);
  });
  it.each(MODES)('goes on after a reload, from ids alone, and the card comes back with its values (%s)', mode => {
    const talk = new Talk(mode); talk.say('Mostre meus Guardians');
    const again = talk.restored();
    expect(card(again.say('pausa o segundo'), 'CHANGE').chosen).toEqual([guardianId('b')]);
    const drafting = new Talk(mode), made = card(drafting.say('Create a Guardian for my Aave position.'), 'DRAFT'), back = drafting.restored();
    expect(back.state.guardianCards).toEqual([{ ...made, places: [] }]);
    expect(card(back.say('make it 1.8'), 'DRAFT').settings.expression.root).toMatchObject({ value: '1.8' });
    quiet(again);
  });
  it('is nobody\'s on another wallet or account: "it" means nothing there and no card is left', () => {
    for (const change of [(talk: Talk) => { talk.account = 'account-two'; }, (talk: Talk) => { talk.wallet = EVM_B.address; }]) {
      const talk = new Talk('none'); talk.say('Show my Guardians'); change(talk);
      expect(talk.say('pause the second one')).toBeNull();
      const drafting = new Talk('none'); drafting.say('Create a Guardian for my Aave position.'); change(drafting);
      expect(drafting.say('create it')).toBeNull();
    }
  });
  it('a Guardian just created is what "it" means', () => {
    const talk = new Talk(); talk.say('Create a Guardian for my Aave position.');
    talk.state = guardiansSaved(guardianCardsShown(talk.state, []), [loan.ruleId], portfolioKeyOf(talk.env()));
    expect(card(talk.say('pause it'), 'CHANGE').chosen).toEqual([guardianId('a')]);
  });
  it('ends the list of markets before it, and a list of the portfolio ends this one', () => {
    const talk = new Talk('none'); talk.state = { ...talk.state, yields: { ids: ['aave-v3:base:USDC'], ask: 'DISCOVER', scope: {}, last: true }, market: { list: [], ask: null, focus: [] } };
    talk.say('Show my Guardians');
    expect(talk.state).toMatchObject({ yields: null, market: null });
    const report = startTurn(talk.state, 'What tokens do I have?', { ...talk.env(), portfolioReport: { ok: true, report: { snapshot: snapshot(), omittedWallets: 0, bitcoin: 'NONE' } } });
    expect(report.kind === 'LOCAL' && report.next.guardians).toBeNull();
  });
  it('asks for what is missing in the person\'s own request, and reads the answer into it', () => {
    for (const mode of MODES) {
      const talk = new Talk(mode), asked = talk.say('When my health factor falls below 1.5, prepare a repayment')!;
      expect(asked).toMatchObject({ kind: 'ANSWER', recall: GUARDIAN_RECALL.ASKED, text: 'Until which health factor or LTV?' });
      expect(card(talk.say('2'), 'DRAFT').settings).toMatchObject({ mode: 'PREPARE', recipe: { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '2' } }, expression: { root: { value: '1.5' } } });
      const open = new Talk(mode), options = open.say('Crie um guardião')!.options;
      expect(options).toHaveLength(6);
      expect(card(open.say(options[1]!), 'DRAFT').settings.type).toBe('LIQUIDITY');
    }
  });
});

describe('preparing', () => {
  const recipe: GuardianRecipe = { kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps: 100 };
  it.each(MODES)('builds one pool\'s rebalance at once, says it is the first of two, and goes on to the second (%s)', mode => {
    const talk = new Talk(mode); talk.positions = snapshot(poolRows(4021));
    const first = talk.say('Prepare a rebalance for my WETH/USDC pool')!, asked = { owner: { ...EVM_A }, request: { from: 'POSITION', network: 'base', protocol: 'Uniswap V3', positionId: pool(4021), asset: null, recipe } };
    expect(talk.reads.at(-1)).toEqual({ prepare: asked });
    expect(first).toMatchObject({ guardianPrepared: { stage: { step: 1, of: 2 } }, recall: GUARDIAN_RECALL.PREPARED });
    // The exit ran: the pool is in no list any more, and FloFi knows which one it was.
    for (const text of ['Prepare the new position', 'prepara a nova posição', 'Prepare a rebalance for my pool', 'prepare step 2']) {
      const next = talk.restored(); next.positions = snapshot([]); next.prepare = () => ({ ok: true, value: preparedView({ stage: { step: 2, of: 2 } }) });
      expect(next.say(text), text).toMatchObject({ guardianPrepared: { stage: { step: 2, of: 2 } } });
      expect(next.reads.at(-1), text).toEqual({ prepare: asked });
      expect(next.state.guardians?.reopen, 'the second half is not offered twice').toBeUndefined();
    }
    quiet(talk);
  });
  it('from an alert asks for the alert, and from a Guardian without one for the Guardian', () => {
    const guarded = guardianRule(EVM_A, 'b', guardianView('LIQUIDITY', { id: guardianId('b'), mode: 'PREPARE', recipe, attention: 'PREPARE', report: report([poolTarget({ alerted: true, readings: [reading('IN_RANGE', '0', 'TRUE')] })]) })), mark = targetMark(poolTarget().key);
    for (const [pending, request] of [[[alertOf(guarded, 'x')], { from: 'OCCURRENCE', occurrenceId: `occ_${'x'.repeat(26)}`, target: mark }], [[], { from: 'RULE', ruleId: ruleId('b'), target: mark }]] as const) {
      const talk = new Talk(); talk.view = guardiansView([guarded], { pending }); talk.say('Which positions need attention?');
      expect(talk.say('prepare the first one')).toMatchObject({ guardianPrepared: {} });
      expect(talk.reads.at(-1)).toEqual({ prepare: { owner: { ...EVM_A }, request } });
      expect(talk.state.guardians!.reopen).toMatchObject({ place: { positionId: pool(4021) }, recipe });
    }
  });
  it('makes a choice a button, sends it back with the request, and says a refusal in words with its figures', () => {
    const talk = new Talk(); talk.positions = snapshot([]);
    const choice = (asset: string, label: string) => ({ asset, market: null, label: { EN: label, PT: label }, detail: { EN: `needs ${label}`, PT: `precisa de ${label}` } });
    talk.prepare = ({ request }) => request.choice ? { ok: false, code: 'GUARDIAN_PREPARE_WALLET_SHORT', detail: { figures: [{ label: { EN: 'Missing', PT: 'Falta' }, value: { EN: '777 USDC', PT: '777 USDC' }, kind: 'EXACT' }] } }
      : { ok: false, code: 'GUARDIAN_PREPARE_CHOOSE_ASSET', detail: { choices: [choice(`base:${USDC}`, '1,500 USDC'), choice(`base:${WETH}`, '1 WETH')] } };
    const asked = talk.say('Prepare a repayment to bring my health factor to 2')!, pick = card(asked, 'PICK');
    expect(asked.text).toBe('More than one token can do this. Choose one.');
    expect(pick.items.map(item => [item.label, item.detail])).toEqual([['1,500 USDC', 'needs 1,500 USDC'], ['1 WETH', 'needs 1 WETH']]);
    const refused = talk.choose(pick.items[0]!.then);
    expect(refused).toMatchObject({ kind: 'UNSUPPORTED', text: 'This wallet does not have enough of the token this needs.\n\n- Missing: 777 USDC' });
    expect(talk.reads.at(-1)!.prepare!.request).toMatchObject({ from: 'POSITION', positionId: AAVE, choice: { asset: `base:${USDC}`, market: null } });
    expect(refused.guardianPrepared).toBeUndefined();
    // What was chosen is on the card and nowhere in the conversation a model reads.
    expect(JSON.stringify(talk.state.transcript)).not.toMatch(/1,500|777/);
  });
  it('drops an answer that arrives for another account', () => {
    const talk = new Talk(); talk.read = () => ({ view: { ok: false, code: 'ACCOUNT_CHANGED' } });
    expect(talk.say('Show my Guardians')).toMatchObject({ text: 'The account changed. Open the page again.', recall: GUARDIAN_RECALL.UNREAD });
    expect(talk.say('Prepare a rebalance for my pool')!.guardianPrepared).toBeUndefined();
  });
});

describe('what is not known is said', () => {
  it('a wallet that did not answer, no wallet at all, and one nobody verified are three different things', () => {
    const partly = new Talk(); partly.view = { ...guardiansView([]), wallets: [EVM_A], unread: [{ ...EVM_A, code: 'AUTOMATION_UNAVAILABLE' }] };
    expect(partly.say('Show my Guardians')!.text).toMatch(/could not be read/);
    const nobody = new Talk(); nobody.view = guardiansView([], { wallets: [] });
    expect(nobody.say('Show my Guardians')).toMatchObject({ text: 'Verify this wallet to continue.', link: { path: '/app/agents' } });
    nobody.wallet = null;
    expect(nobody.say('Show my Guardians')).toMatchObject({ options: ['Connect wallet'] });
  });
  it('finds what needs attention without a Guardian only in what the protocol states, and says when it could not look', () => {
    const talk = new Talk(); talk.view = guardiansView([], { wallets: [EVM_A] }); talk.positions = snapshot([...poolRows(4021), ...poolRows(5005, 1, true)]);
    const text = talk.say('Which positions need attention?')!.text;
    expect(text.match(/Out of range/g)).toHaveLength(1);
    talk.positions = snapshot([]);
    expect(talk.say('Which positions need attention?')!.text).toBe('You have no Guardian yet, and no pool of yours is out of range.');
    const read = talk.read.bind(talk); talk.read = (asked, facts) => ({ ...read(asked, facts), portfolio: { ok: false, code: 'PORTFOLIO_BUSY' } });
    expect(talk.say('Which positions need attention?')!.text).toBe('Your positions could not be read.');
  });
  it('of a pair with two pools creates nothing before one is chosen, and names one pool by itself', () => {
    const talk = new Talk(), draft = card(talk.say('Create a Guardian for my WETH/USDC pool'), 'DRAFT');
    expect(draft).toMatchObject({ choose: true, wallets: [] });
    talk.positions = snapshot(poolRows(4021));
    expect(card(talk.say('Create a Guardian for my WETH/USDC pool'), 'DRAFT')).toMatchObject({ settings: { scope: { kind: 'POSITION', positionId: pool(4021) } }, wallets: [EVM_A] });
    expect(talk.say('Create a Guardian for my SOL/USDC pool')).toMatchObject({ text: 'No position of yours matches that.' });
  });
});

describe('what a model may ask for', () => {
  /** The call as the server hands it over: read by the call's own reader, there and here. */
  const asked = (value: unknown) => { const read = readGuardianCall(value); if (!read.ok) throw new Error(`${read.code} ${read.field}`); return { asks: [{ kind: 'GUARDIANS' as const, asked: read.call }] }; };
  it('keeps closed fields alone, whatever it sends: a call that is not one never reaches the person\'s Guardians', () => {
    for (const value of [{ op: 'SEND_ALL', where: { types: ['LENDING'] } }, { op: 'LIST', note: 'they owe 777' }, { op: 'LIST', where: { assets: ['0x' + '1'.repeat(40)] } }, null]) {
      expect(readGuardianCall(value).ok, JSON.stringify(value)).toBe(false);
      const talk = new Talk(), start = startTurn(talk.state, 'Zeig mir meine Wächter', talk.env()); if (start.kind !== 'REMOTE') throw new Error('expected the model');
      expect(finishAgentTurn(start.turn, { ok: true, text: '', intent: null, lifecycle: null, asks: [{ kind: 'GUARDIANS', asked: value as never }] }, talk.env()).reply).toMatchObject({ kind: 'FAILED', code: 'COPILOT_RESPONSE_INVALID' });
      expect(talk.reads).toEqual([]);
    }
  });
  it('gets FloFi\'s own answer for words no reader knows, with nothing back', () => {
    const talk = new Talk(), reply = talk.say('Zeig mir meine Wächter', asked({ op: 'LIST' }))!;
    expect(reply.text).toContain('My secret loan');
    expect(talk.sent).toHaveLength(1);
    expect(card(talk.say('Halte den zweiten an', asked({ op: 'PAUSE', which: { ref: 'PLACES', places: [2] } })), 'CHANGE').chosen).toEqual([guardianId('b')]);
    quiet(talk);
  });
  it('sets the number of the call, and marks as a starting point one the person did not write', () => {
    const create = (text: string, threshold: string) => card(new Talk().say(text, asked({ op: 'CREATE', guardians: [{ type: 'LENDING', protocols: ['Aave V3'], conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold }] }] })), 'DRAFT');
    expect(create('Warne mich bei einem Gesundheitsfaktor von 1,3 auf Aave', '1.3')).toMatchObject({ starts: ['every', 'cooldown'], settings: { expression: { root: { metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.3' } } } });
    expect(create('Warne mich, bevor es auf Aave gefährlich wird', '1.3')).toMatchObject({ starts: 'ALL', settings: { expression: { root: { value: '1.3' } } } });
  });
  it('never creates, changes or confirms: each operation that would is a card', () => {
    const which = { ref: 'MATCHING' }, where = { types: ['LENDING'] };
    for (const [call, kind] of [[{ op: 'CREATE', guardians: [{ type: 'LENDING' }] }, 'DRAFT'], [{ op: 'EDIT', which, where }, 'EDIT'], [{ op: 'PAUSE', which, where }, 'CHANGE'], [{ op: 'DELETE', which, where }, 'CHANGE']] as const)
      expect(cards(new Talk().say('Mach das bitte', asked(call))).map(item => item.kind), call.op).toEqual([kind]);
  });
  it('is told where they are on a surface that reads none', () => {
    const talk = new Talk(), start = startTurn(talk.state, 'Zeig mir meine Wächter', { ...talk.env(), guardianReads: false });
    if (start.kind !== 'REMOTE') throw new Error('expected the model');
    expect(finishAgentTurn(start.turn, { ok: true, text: '', intent: null, lifecycle: null, asks: [{ kind: 'GUARDIANS', asked: { op: 'LIST' } }] }, { ...talk.env(), guardianReads: false }).reply).toMatchObject({ text: 'Your Guardians are on the Agents page.', link: { path: '/app/agents' } });
  });
});

describe('the readers beside it keep their sentences', () => {
  it.each(MODES)('the portfolio, yields, prices, balances, swaps and automations (%s)', mode => {
    for (const text of ['How much do I have?', 'Is any of my positions at risk?', 'Tem alguma posição minha em risco?', 'Where can I earn the most with USDC?', 'Notify me if ETH falls below $3,000', 'Me avise se o ETH cair abaixo de $3.000', 'Notify me if my debt goes above $2,000', 'Pause my automations', 'Pausar minhas automações',
      'Swap 10 USDC to ETH on Base', 'Monitor BONK on Solana', 'watch ETH every day at 9am', 'What is a Guardian?', 'O que é um Guardian?', 'yes', 'create it', 'pause it', 'the second one']) {
      const talk = new Talk(mode);
      expect(asksGuardians(talk.state, text, talk.env()), text).toBeNull();
      talk.say(text);
      expect(talk.reads, text).toEqual([]);
    }
  });
  it('a condition on screen keeps "make it 1.8", and a Guardian card takes it from there', () => {
    const talk = new Talk(); const alert = startTurn(talk.state, 'Notify me if my debt goes above $2,000', { ...talk.env(), conditionFacts: { portfolio: { ok: true, snapshot: snapshot() } } });
    if (alert.kind !== 'LOCAL' || !alert.reply.automation) throw new Error('expected a proposal');
    talk.state = alert.next;
    const changed = startTurn(talk.state, 'make it 2500', talk.env());
    expect(changed.kind === 'LOCAL' && changed.reply.automation).toBeTruthy();
    talk.say('Create a Guardian for my Aave position.');
    expect(talk.state.automation).toBeNull();
    expect(card(talk.say('make it 1.8'), 'DRAFT')).toBeTruthy();
  });
});
