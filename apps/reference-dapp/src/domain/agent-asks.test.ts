// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: one agent turn that asks FloFi for several things, gone through as a surface does it: the steps in the order the model asked, each against the state the one before
 * it left. The "model" is scripted: every call is read by the reader the server uses, so nothing here says what a live model understands. The balances, positions and Guardians are invented.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EVM_A, guardianId, guardianRule, guardiansView, guardianView, NOW as AT, reading, report as guardianReport, target } from '../test-utils/guardian-fixture';
import { fixtureInput, fixtureRow, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { workflowCall } from '../server/copilot-agent';
import { readAccountCall, type AccountToolName } from './account-actions';
import { resetNetworkCatalogs } from './asset-catalogs';
import { proposalRecall, readAutomationCall, RULE_RECALL } from './automation-rules';
import { conditionSentence } from './condition-authoring';
import { expressionOfInput } from './condition-edit';
import { AGENT_MAX_ASKS, type CopilotAgentResult, type SurfaceAsk } from './copilot-agent';
import type { AutomationInput } from './copilot-automation';
import { agentTurnSteps, answerAgentAsk, contactsNamed, holdsLinkCode, languageAskedIn, preferredLanguage, keptFromModels, withContactsNamed, asksGuardians, asksPortfolio, asksYields, automationCreated, automationDismissed, automationZoned, emptyConversation, finishAgentTurn, localReadFallback, needsWallets, noteSurfaceReply, phraseAgentOutcome, saysNotDone, startTurn, type AgentAskAnswer, type AgentTurnResult,
  type CopilotEnvironment, type CopilotReply, type PortfolioReadResult } from './copilot-conversation';
import { act, CopilotSession } from './copilot-session.test-harness';
import type { GuardianCard } from './guardian-card';
import { GUARDIAN_RECALL, guardianMemoryOf, WAITING_BUTTON, type GuardianFacts } from './guardian-chat';
import { readGuardianCall } from './guardian-spec';
import { registerFixtureCatalogs } from './intelligence/intelligence.test-harness';
import { interpretedOf, parseTurnMetrics, turnMetrics } from './intelligence/turn-metrics';
import { setActiveNetworkScope } from './network-scope';
import { PORTFOLIO_RECALL } from './portfolio-chat';
import type { SavedRecipient } from './saved-recipients';
import { workflowSteps } from './workflow-steps';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });

type Raw = Record<string, unknown>;
type Call = { readonly ask: SurfaceAsk } | { readonly plan: Pick<Extract<CopilotAgentResult, { ok: true }>, 'intent' | 'lifecycle' | 'typed'> };
const NOW = Date.parse('2026-12-24T12:00:00Z'), ANA = '0x3333333333333333333333333333333333333333';
const BOOK: readonly SavedRecipient[] = [{ id: 'a', label: 'Ana', address: ANA, ecosystem: 'EVM', createdAt: AT, updatedAt: AT }];
// ── The calls, each read as the server reads it ──────────────────────────────────────────────────────────────────────────────────────────
const portfolio = (asked: Raw = { ask: 'TOTAL' }): Call => ({ ask: { kind: 'PORTFOLIO', asked: asked as never } });
const automations = (args: Raw): Call => { const read = readAutomationCall(args, NOW); if (!read.ok) throw new Error(`${read.code} ${read.field}: ${read.detail}`); return { ask: { kind: 'AUTOMATIONS', asked: read.call } }; };
const propose = (rules: readonly Raw[], more: Raw = {}): Call => automations({ op: 'PROPOSE', rules, ...more });
const guardians = (args: Raw): Call => { const read = readGuardianCall(args); if (!read.ok) throw new Error(`${read.code} ${read.field}`); return { ask: { kind: 'GUARDIANS', asked: read.call } }; };
const account = (tool: AccountToolName, args: Raw): Call => { const read = readAccountCall(tool, args); if (!read.ok) throw new Error(read.detail); return { ask: { kind: 'ACCOUNT', asked: read.call } }; };
const plan = (name: string, args: Raw): Call => { const read = workflowCall(name, JSON.stringify({ language: 'EN', ...args }), null); if (!read?.ok) throw new Error(JSON.stringify(read)); const { terminal } = read;
  return { plan: terminal.kind === 'INTENT' ? { intent: terminal.intent, lifecycle: null, ...terminal.typed ? { typed: terminal.typed } : {} } : { intent: null, lifecycle: terminal.step } }; };
const step = (step_: 'REVIEW' | 'STATUS' | 'COSTS' | 'BLOCKER'): Call => ({ plan: { intent: null, lifecycle: step_ } });
const steps = (...actions: readonly Raw[]) => plan('propose_workflow_steps', { actions }), swap = (fields: Raw = {}) => act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '10', ...fields });
const send = (fields: Raw = {}) => act.transfer({ network: 'BASE', asset: 'USDC', amount: '5', recipientRef: '#1', ...fields });
const remove = (target: Raw, more: Raw = {}) => plan('remove_workflow_step', { target: { step: null, ordinal: null, ...target }, ...more });
const price = (id: string, asset: string, side: string, value: string) => ({ id, type: 'COMPARE', metric: 'PRICE', side, value, about: { type: 'ASSET', asset } });
const rule = (nodes: readonly Raw[], root: string, more: Raw = {}) => ({ kind: 'CONDITION', condition: { root, nodes }, ...more }), alert = (asset: string, side: string, value: string) => rule([price('c1', asset, side, value)], 'c1');
const health = (value: string) => rule([{ id: 'c1', type: 'COMPARE', metric: 'HEALTH_FACTOR', side: 'LT', value, about: { type: 'MY_POSITION' } }], 'c1');
const sentence = (input: AutomationInput | undefined) => input?.kind === 'PRICE_TRIGGER' ? conditionSentence(expressionOfInput(input), 'EN', input.timezone) : null;
const answer = (calls: readonly Call[], text = '', more: Raw = {}): CopilotAgentResult => {
  const asks: SurfaceAsk[] = []; let planned: Raw = { intent: null, lifecycle: null };
  for (const call of calls) if ('ask' in call) asks.push(call.ask); else planned = { ...call.plan, intentAt: asks.length };
  return { ok: true, text, ...planned, ...asks.length ? { asks } : {}, ...more } as unknown as CopilotAgentResult;
};

// ── What the person has, and what of it no model may read ────────────────────────────────────────────────────────────────────────────────
const base = fixtureInput(), SECOND = 'eip155:1:Aave V3';
/** The invented portfolio, with a second Aave position so that "my health factor" is asked about. */
const holdings = fixtureSnapshot({ rows: [...base.rows, fixtureRow({ network: 'ethereum', symbol: 'WETH', address: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', decimals: 18, units: '1', usd: '4000', kind: 'SUPPLIED', protocol: 'Aave V3', positionId: SECOND, discovery: 'POSITION' })] });
const loan = guardianRule(EVM_A, 'a', guardianView('LENDING', { id: guardianId('a'), scope: { kind: 'WALLET', networks: [], protocols: ['Aave V3'], assets: [] }, attention: 'ALERT', report: guardianReport([target({ alerted: true, readings: [reading('HEALTH_FACTOR', '1.4242', 'TRUE')] })]) }), { name: 'My secret loan' });
const idle = guardianRule(EVM_A, 'd', guardianView('YIELD', { id: guardianId('d') }), { name: 'My hidden yield' });
const PRIVATE = /7[,.]?162|5[,.]?662|1[,.]?500(?!\d)|2[,.]?162|5[,.]?112|cbBTC|NOPE|0x[13]{6}|7xKX|1[.,]4242|secret|hidden|Aave V3 · |My /;

/** The web chat's turn: the reads FloFi asks for are made here, and what a surface does itself is only noted. */
class Chat {
  readonly s: CopilotSession; language: 'EN' | 'PT' | undefined; reads: string[] = []; surface: SurfaceAsk[] = []; feedback: AgentAskAnswer | AgentTurnResult | null = null; sent: string[] = [];
  /** What a surface ask changes before the next step, if anything. */ does: (ask: SurfaceAsk) => void = () => undefined;
  guards: GuardianFacts = { view: { ok: true, value: guardiansView([loan, idle], { wallets: [EVM_A], metrics: [] }) }, portfolio: { ok: true, value: holdings } };
  constructor(setup: readonly string[] = [], recipients: readonly SavedRecipient[] = []) { this.s = new CopilotSession(setup, '0x' + '1'.repeat(40)); this.s.walletChainId = 'eip155:8453'; if (recipients.length) this.s.recipients = recipients; }
  env(more: Partial<CopilotEnvironment> = {}): CopilotEnvironment {
    return { ...this.s.env(), agent: true, surface: 'WEB', now: NOW, timezone: 'America/Sao_Paulo', portfolioReads: true, yieldReads: true, conditionReads: true, marketReads: true, guardianReads: true, ...this.language ? { replyLanguage: this.language } : {}, ...more };
  }
  /** One step again with each read it asks for, as the web chat makes them. */
  settle<T extends { readonly reply: CopilotReply }>(run: (facts: Partial<CopilotEnvironment>) => T): T {
    let facts: Partial<CopilotEnvironment> = {}, out = run(facts);
    for (let i = 0; i < 4; i++) {
      const { portfolioRead, conditionRead, guardianRead } = out.reply;
      if (portfolioRead) facts = { ...facts, portfolioReport: { ok: true, report: { snapshot: holdings, omittedWallets: 0, bitcoin: 'NONE' } } as PortfolioReadResult };
      else if (conditionRead) facts = { ...facts, conditionFacts: { portfolio: { ok: true, snapshot: holdings } } };
      else if (guardianRead) facts = { ...facts, guardianFacts: this.guards };
      else return out;
      this.reads.push(portfolioRead ? 'PORTFOLIO' : conditionRead ? 'CONDITION' : 'GUARDIANS');
      out = run(facts);
    }
    throw new Error('still reading');
  }
  /** One typed message and everything the model answered it with. */
  turn(text: string, calls: readonly Call[], words = '', more: Raw = {}): readonly CopilotReply[] {
    const start = startTurn(this.s.state, text, this.env()); if (start.kind !== 'REMOTE') throw new Error(`read without the model: "${text}" => ${start.reply.text}`);
    this.sent.push(JSON.stringify([start.agentRequest, start.request])); this.feedback = null;
    const result = answer(calls, words, more), replies: CopilotReply[] = []; let state = start.turn.before, first = true;
    for (const item of agentTurnSteps(result)) {
      const from = state, opening = first; first = false;
      if (item.kind !== 'ASK') {
        const done = finishAgentTurn(start.turn, item.kind === 'WORDS' ? item.result : result, this.env(), opening ? undefined : from); state = done.next; replies.push(done.reply); if (done.feedback) this.feedback = done;
        if (done.reply.command) this.s.propose(done.reply.command); if (done.reply.dismiss) this.s.dismiss();
        if (done.lifecycle) replies.push({ kind: 'ANSWER', text: `[${done.lifecycle}]`, notes: [], options: [] });
        continue;
      }
      const done = answerAgentAsk(start.turn, from, item.ask, this.env(), { first: opening, result });
      if (done.kind === 'SURFACE') { this.surface.push(done.ask); state = noteSurfaceReply(done.next, opening ? text : '', `Flofi did what the user asked (${done.ask.kind}).`); this.does(done.ask); continue; }
      const settled = this.settle(facts => { const again = answerAgentAsk(start.turn, from, item.ask, this.env(facts), { first: opening, result }); if (again.kind !== 'REPLY') throw new Error(again.kind); return again; });
      state = settled.next; replies.push(settled.reply); if (settled.feedback) this.feedback = settled;
    }
    this.s.state = state;
    return replies;
  }
  /** A button, or an option typed exactly. Null: it went to the model. */
  press(text: string, structured = true): CopilotReply | null {
    const from = this.s.state, run = (facts: Partial<CopilotEnvironment>) => startTurn(from, text, this.env({ ...facts, ...structured ? { structured } : {} }));
    if (run({}).kind !== 'LOCAL') return null;
    const done = this.settle(facts => { const start = run(facts); if (start.kind !== 'LOCAL') throw new Error(start.kind); return start; }); this.s.state = done.next; return done.reply;
  }
  /** Everything the next message would take to the provider. */
  next(text = 'ok thanks'): string { const start = startTurn(this.s.state, text, this.env()); if (start.kind !== 'REMOTE') throw new Error(start.reply.text); return JSON.stringify([start.agentRequest, start.request]); }
  get history() { return this.s.state.transcript.map(entry => entry.role); }
  get open() { return (this.s.state.proposals ?? []).filter(item => !item.created).map(item => item.input); }
  get planned() { return workflowSteps(this.s.workflow, this.s.context).filter(item => item.kind !== 'TEMPLATE').map(item => item.kind); }
  get pending() { const command = this.s.pending?.command; return command?.type === 'ADD_SEQUENCE' ? command.steps.map(item => item.type) : command ? [command.type] : []; }
}
const cards = (reply: CopilotReply | undefined): readonly GuardianCard[] => reply?.guardianCards ?? [];
const lines = (chat: Chat) => chat.s.state.transcript.filter(entry => entry.role === 'assistant').map(entry => entry.text);

describe('the steps of a turn', () => {
  const kinds = (result: CopilotAgentResult) => agentTurnSteps(result).map(item => item.kind === 'ASK' ? item.ask.kind : item.kind);
  const LIST = guardians({ op: 'LIST' }), CREATE = guardians({ op: 'CREATE', guardians: [{ type: 'LENDING' }] });
  // KAN-159: the Guardian asked for with the deposit it would watch.
  it.each([['ORCA', 'EN'], ['ORCA', 'PT'], ['METEORA', 'EN'], ['METEORA', 'PT']] as const)('keeps the Guardian asked for with an %s deposit (%s), offers it once the position exists and creates nothing by itself', (protocol, language) => {
    const name = protocol === 'ORCA' ? 'Orca Whirlpools' : 'Meteora DLMM', chat = new Chat(), wallet = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', owner = { namespace: 'solana' as const, address: wallet }; chat.language = language;
    const open = steps(act.liquidity({ protocol, network: 'SOLANA', deposits: [{ asset: 'SOL', maxAmount: '0.01' }, { asset: 'USDC', maxAmount: '1' }] }));
    const watch = guardians({ op: 'CREATE', guardians: [{ type: 'REWARDS', networks: ['solana'], protocols: [name], checkEveryMinutes: 1440, conditions: [{ metric: 'FEES_USD', comparison: 'GTE', threshold: '2' }], prepare: { step: 'COLLECT_BRIDGE' } }] });
    const said = chat.turn('Add liquidity to the SOL/USDC pool with 1 USDC and 0.01 SOL. Check my fees every day. When they reach $2, prepare a plan to claim them, bridge to Arbitrum and swap to ETH. I approve each time.', [open, watch], 'It will all happen by itself.'), told = said.find(reply => reply.guardians?.waiting)!;
    // Said as it is: not created, what is kept, when it is offered and what has to be signed.
    expect(chat.reads).toEqual([]); expect(chat.s.state.guardianCards).toBeFalsy(); for (const words of language === 'EN' ? ['is not created yet', 'at or above $2', '1 day', 'send them to Arbitrum as ETH', 'press Create', 'FloFi never signs for you'] : ['ainda não foi criado', '$2', '1 dia', 'enviar para a Arbitrum como ETH', 'apertar Criar', 'nunca assina por você']) expect(told.text).toContain(words);
    expect(said.map(reply => reply.text).join()).not.toContain('by itself');
    // Kept with the message, so the page can be closed; for these wallets alone.
    const memory = guardianMemoryOf(JSON.parse(JSON.stringify(told.guardians)))!; expect(memory.waiting).toEqual(chat.s.state.guardians!.waiting); expect(guardianMemoryOf({ ...memory, waiting: [{ type: 'REWARDS', key: 'x' }] })!.waiting).toBeUndefined();
    const later = new Chat(); later.language = language; later.s.state = { ...emptyConversation(), language, guardians: memory }; const button = language === 'EN' ? WAITING_BUTTON : 'Criar o Guardian que você pediu';
    const position = `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:${name}:${wallet}`, row = fixtureRow({ network: 'solana', symbol: 'USDC', address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6, units: '1000000', usd: '1', kind: 'LIQUIDITY', protocol: name, positionId: position, discovery: 'POSITION' });
    later.guards = { view: { ok: true, value: guardiansView([], { wallets: [owner], metrics: [] }) }, portfolio: { ok: true, value: fixtureSnapshot({ rows: [...base.rows, row] }) } };
    const card = cards(later.press(button)!)[0]!; expect(card).toMatchObject({ kind: 'DRAFT', settings: { type: 'REWARDS', mode: 'PREPARE', recipe: { kind: 'COLLECT_BRIDGE', to: 'arbitrum-one:native' }, expression: { checkEveryMinutes: 1440, root: { metric: 'FEES_USD', comparison: 'GTE', value: '2' } } } });
    // Another Guardian of the same type is not the one that waits.
    const aside = new Chat(); aside.language = language; aside.s.state = { ...emptyConversation(), language, guardians: memory }; aside.guards = later.guards;
    aside.turn('Also tell me when fees reach $50', [guardians({ op: 'CREATE', guardians: [{ type: 'REWARDS', networks: ['solana'], conditions: [{ metric: 'FEES_USD', comparison: 'GTE', threshold: '50' }] }] })]); expect(aside.s.state.guardianCards).toHaveLength(1); expect(aside.s.state.guardians?.waiting).toEqual(memory.waiting);
    // On a card it waits no more; created it is only by the button of that card, which this suite never presses.
    expect(later.s.state.guardians?.waiting).toBeUndefined(); expect(later.surface).toEqual([]);
    const other = new Chat(); other.s.state = { ...emptyConversation(), language, guardians: { ...memory, key: 'somebody-else' } }; expect(other.press(button)?.guardianCards ?? []).toEqual([]);
  });
  it('keeps the immediate Orca plan without looking up an unopened pool or relaying a promise', () => {
    const open = steps(act.liquidity({ protocol: 'ORCA', deposits: [{ asset: 'SOL', maxAmount: null }, { asset: 'USDC', maxAmount: '1' }] }));
    const watch = guardians({ op: 'CREATE', guardians: [{ type: 'REWARDS', assets: ['SOL', 'USDC'], conditions: [{ metric: 'FEES_USD', comparison: 'GTE', threshold: '2' }], prepare: { step: 'COLLECT' } }] });
    for (const [message, calls] of [
      ['Add liquidity to the SOL/USDC pool on Orca with 1 USDC. Check my fees every day. When they reach $2, prepare a plan to claim them, bridge to Arbitrum and swap to ETH. I approve each time.', [open, watch]],
      ['Adicione liquidez na Orca com 1 USDC no par SOL/USDC. Confira as taxas todo dia e prepare a coleta aos $2.', [watch, open]],
    ] as const) {
      const chat = new Chat(), promise = 'Unsupported model promise';
      expect(kinds(answer(calls, promise))).not.toContain('WORDS');
      const replies = chat.turn(message, calls, promise);
      expect(chat.reads).toEqual([]); expect(chat.feedback).toBeNull();
      expect(replies.map(r => r.kind).sort()).toEqual(['ANSWER', 'CLARIFICATION']);
      expect(chat.s.state.guardianCards).toBeFalsy();
      expect(chat.s.state.draft).toBeTruthy();
    }
  });
  it('follow the order the model asked in, with the change of the plan where it was', () => {
    expect(kinds(answer([portfolio(), steps(swap()), propose([alert('ETH', 'LT', '3000')])]))).toEqual(['PORTFOLIO', 'PLAN', 'AUTOMATIONS']);
    expect(kinds(answer([steps(swap()), portfolio()]))).toEqual(['PLAN', 'PORTFOLIO']); expect(kinds(answer([portfolio(), step('REVIEW')]))).toEqual(['PORTFOLIO', 'PLAN']);
    // An answer that does not say where the plan change was: the asks first.
    expect(kinds({ ...answer([steps(swap()), portfolio()]), intentAt: undefined } as never)).toEqual(['PORTFOLIO', 'PLAN']);
  });
  it('the model\'s own words come first, what was not done last, and an ask alone has no plan', () => {
    expect(kinds(answer([portfolio()]))).toEqual(['PORTFOLIO']); expect(kinds(answer([portfolio()], 'Slippage is a price gap.'))).toEqual(['WORDS', 'PORTFOLIO']); expect(kinds(answer([portfolio()], 'Slippage is a price gap.', { notRun: 1 }))).toEqual(['WORDS', 'PORTFOLIO', 'PLAN']);
    expect(kinds(answer([portfolio(), step('REVIEW')], 'Slippage is a price gap.'))).toEqual(['WORDS', 'PORTFOLIO', 'PLAN']); expect(kinds(answer([portfolio()], '', { yields: { text: 'x', context: {} } }))).toEqual(['WORDS', 'PORTFOLIO']); expect(kinds(answer([], 'Hello.'))).toEqual(['PLAN']); expect(kinds({ ok: false, code: 'COPILOT_BUSY' })).toEqual(['PLAN']);
  });
  it('what the model answered beside a change of the plan is a step of its own', () => {
    expect(kinds(answer([steps(swap()), portfolio()], 'Slippage is a price gap.'))).toEqual(['WORDS', 'PLAN', 'PORTFOLIO']); expect(kinds(answer([step('STATUS')], 'Here it is.'))).toEqual(['PLAN']);
    expect(agentTurnSteps(answer([steps(swap())], 'A gap.', { truncated: true, notRun: 1 }))).toEqual([{ kind: 'WORDS', result: { ok: true, text: 'A gap.', intent: null, lifecycle: null, truncated: true, apart: { guardians: false, plans: true } } }, { kind: 'PLAN' }]);
    expect(agentTurnSteps(answer([steps(swap()), portfolio()], 'A gap.')).map(item => interpretedOf(answer([steps(swap()), portfolio()], 'A gap.'), item))).toEqual(['TEXT', 'ACTION', 'PORTFOLIO']);
    expect([answer([step('REVIEW')]), answer([], 'Hi.'), { ok: false, code: 'COPILOT_BUSY' } as const].map(result => interpretedOf(result, { kind: 'PLAN' }))).toEqual(['LIFECYCLE', 'TEXT', null]);
    const metrics = turnMetrics(emptyConversation(), { kind: 'CLARIFICATION', text: 'x', notes: [], options: [] }, emptyConversation(), 'AUTOMATIONS', 'WEB'); expect(metrics.mismatch).toBe(true); expect(parseTurnMetrics(JSON.parse(JSON.stringify(metrics)))).toEqual(metrics);
  });
  it('all the Guardian calls are one step, and the same ask twice is one', () => {
    const [first, second, third] = agentTurnSteps(answer([LIST, portfolio(), CREATE, portfolio()])); expect(third).toBeUndefined();
    expect(first).toMatchObject({ kind: 'ASK', ask: { kind: 'GUARDIANS', asked: { op: 'LIST' }, more: [{ op: 'CREATE' }] } }); expect(second).toMatchObject({ kind: 'ASK', ask: { kind: 'PORTFOLIO' } });
  });
  it('each ask is read again here: one that is not FloFi\'s own shape is dropped and said', () => {
    const bad = [{ kind: 'AUTOMATIONS', asked: { op: 'PROPOSE', rules: [] } }, { kind: 'GUARDIANS', asked: { op: 'DRAIN' } }, { kind: 'ACCOUNT', asked: { area: 'KEYS', op: 'EXPORT' } }, { kind: 'GUIDED', asked: { action: 'SIGN' } }, { kind: 'SIGN', asked: {} }, null];
    for (const ask of bad) { expect(kinds({ ok: true, text: '', intent: null, lifecycle: null, asks: [ask] as never }), JSON.stringify(ask)).toEqual(['PLAN']); expect(kinds({ ok: true, text: '', intent: null, lifecycle: null, asks: [ask, { kind: 'PORTFOLIO', asked: { ask: 'TOTAL' } }] as never })).toEqual(['PORTFOLIO', 'PLAN']); }
    const chat = new Chat(), said = chat.turn('mostre meu saldo e exporte minha chave', [portfolio()], '', { notRun: 1 }); expect(said.at(-1)).toMatchObject({ kind: 'ANSWER', text: 'O resto não foi feito. Peça depois disto.' });
  });
  it('never more than the contract holds', () => {
    const many = ['LT', 'GT'].flatMap(side => ['1000', '2000', '3000'].map(value => propose([alert('ETH', side, value)])));
    expect(kinds(answer(many)).filter(kind => kind !== 'PLAN')).toHaveLength(AGENT_MAX_ASKS); expect(kinds(answer(many)).at(-1)).toBe('PLAN');
  });
  it('an older answer with only the older field is the same step', () => { expect(kinds(answer([], '', { portfolio: { ask: 'TOTAL' } }))).toEqual(['PORTFOLIO']); expect(kinds(answer([], '', { earning: {} }))).toEqual(['EARNING']); });
});

describe('several things in one message, in any language', () => {
  it.each([
    ['PT', 'mostra meu saldo, me avisa se o ETH cair abaixo de 3000 e troca 10 USDC por ETH na Base'], ['EN', 'show what I have, ping me if ETH drops under 3000 and swap 10 USDC to ETH on Base'], ['ES', 'muéstrame mi saldo, avísame si ETH baja de 3000 y cambia 10 USDC por ETH en Base'],
  ])('%s: the report, the alert and the swap, each answered once', (_, text) => {
    const chat = new Chat(), [report, proposed, planned, ...rest] = chat.turn(text, [portfolio(), propose([alert('ETH', 'LT', '3000')]), steps(swap())]);
    expect(rest).toEqual([]); expect(report!.text).toMatch(/7[.,]162/); expect(sentence(proposed!.automations![0]!.input)).toBe('If the ETH price is below $3,000.'); expect(proposed!.automations![0]!.notes).toEqual([]); expect(planned).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_CRYPTO_ACTION' } });
    // One entry for the message, one line for each answer, and none of them says what the person has.
    expect(chat.history).toEqual(['user', 'assistant', 'assistant', 'assistant']); expect(lines(chat)[0]).toBe(PORTFOLIO_RECALL.SHOWN); expect(lines(chat)[1]).toContain('Flofi showed this proposal'); expect(chat.next()).not.toMatch(PRIVATE); expect(report!.recall).toBe(PORTFOLIO_RECALL.SHOWN);
  });
  it('the plan first and the rest after it is the same turn the other way round', () => {
    const chat = new Chat(), said = chat.turn('swap 10 USDC to ETH on Base and then tell me what I hold', [steps(swap()), portfolio()]);
    expect(said.map(reply => reply.kind)).toEqual(['PROPOSAL', 'ANSWER']); expect(chat.history).toEqual(['user', 'assistant', 'assistant']); expect(chat.pending).toEqual(['ADD_CRYPTO_ACTION']); expect(chat.next()).not.toMatch(PRIVATE);
  });
  it('what a surface does itself passes through, and the send after it still pays who was typed', () => {
    const chat = new Chat([], BOOK), said = chat.turn('renomeie a Ana para Aninha e mande 5 USDC para ela na Base', [account('manage_recipients', { op: 'RENAME', ref: '[#1]', label: 'Aninha' }), steps(send())]);
    expect(chat.surface).toMatchObject([{ kind: 'ACCOUNT', asked: { area: 'RECIPIENTS', op: 'RENAME' } }]); expect(said).toHaveLength(1); expect(said[0]!.command).toMatchObject({ type: 'ADD_RH_TRANSFER', input: { recipient: ANA } });
    expect(chat.history).toEqual(['user', 'assistant', 'assistant']); expect(chat.next()).not.toContain('Ana'); expect(chat.next()).not.toContain(ANA);
  });
  it('an address another call of the message is about is not asked about: saving a contact beside a swap or a send to somebody else', () => {
    const MARIA = `0x${'5'.repeat(40)}`, save = account('manage_recipients', { op: 'SAVE', label: 'Maria', address: MARIA });
    const [swapped] = new Chat([], BOOK).turn(`save ${MARIA} as Maria and swap 10 USDC to ETH on Base`, [save, steps(swap())]); expect(swapped).toMatchObject({ kind: 'PROPOSAL' });
    const [sent] = new Chat([], BOOK).turn(`save ${MARIA} as Maria and send 5 USDC to Ana on Base`, [save, steps(send())]); expect(sent).toMatchObject({ kind: 'PROPOSAL', command: { input: { recipient: ANA } } });
    // Said by no other call it is asked about, as before; and what would go to the own wallet without saying so always is.
    const [alone] = new Chat([], BOOK).turn(`${MARIA} swap 10 USDC to ETH on Base`, [steps(swap())]); expect(alone).toMatchObject({ kind: 'CLARIFICATION' });
    const bridge = steps(act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'USDC', amount: '5' })); const [bridged] = new Chat([], BOOK).turn(`bridge 5 USDC from Base to Arbitrum to ${MARIA} and save it as Maria`, [save, bridge]); expect(bridged!.command).toBeUndefined();
  });
  it('a saved automation, a guided flow and an account change are the surface\'s, whatever comes with them', () => {
    const chat = new Chat(); expect(chat.turn('pause my ETH alert and open settings', [automations({ op: 'PAUSE', target: { asset: 'ETH' } }), account('open_page', { page: 'AUTOMATIONS' })])).toEqual([]);
    expect(chat.surface.map(ask => ask.kind)).toEqual(['AUTOMATIONS', 'ACCOUNT']); expect(chat.history).toEqual(['user', 'assistant', 'assistant']);
  });
  it('the words of the model come before what it asked for, and FloFi\'s open question is still open behind them, said once', () => {
    const chat = new Chat(); chat.turn('swap some USDC to ETH on Base', [steps(swap({ amount: null }))]); expect(chat.s.state.draft).not.toBeNull();
    const [words, report, ...rest] = chat.turn('how much do I have? and what is slippage?', [portfolio()], 'The gap between two prices.'); expect(rest).toEqual([]);
    expect(words).toMatchObject({ text: 'The gap between two prices.', agent: true, notes: [], options: [] }); expect(report!.text).toMatch(/7[.,]162/); expect(report!.notes.join()).toContain('still open'); expect(chat.s.state.draft?.question).toBeTruthy();
    expect(chat.history).toEqual(['user', 'assistant', 'user', 'assistant', 'assistant']); expect(lines(chat).at(-1)).toBe(PORTFOLIO_RECALL.SHOWN); expect(chat.next()).not.toMatch(PRIVATE);
    expect(chat.press('25', false)).toBeNull(); expect(chat.press('25')?.command).toMatchObject({ input: { amount: '25' } });
  });
  it('a question answered beside a swap is not lost, and FloFi\'s own question about the swap is the last thing said, so its answer is the next message', () => {
    const chat = new Chat(), [words, planned, ...rest] = chat.turn('swap 10 USDC to ETH on Base. what is slippage?', [steps(swap())], 'The gap between two prices.'); expect(rest).toEqual([]);
    expect(words).toMatchObject({ kind: 'ANSWER', text: 'The gap between two prices.', agent: true, notes: [] }); expect(planned!.kind).toBe('PROPOSAL'); expect(planned!.text).not.toContain('gap'); expect(chat.history).toEqual(['user', 'assistant', 'assistant']);
    const open = new Chat(), [said, asked] = open.turn('troca uns USDC por ETH na Base, e o que é slippage?', [steps(swap({ amount: null }))], 'A diferença entre dois preços.'); expect(said).toMatchObject({ text: 'A diferença entre dois preços.', notes: [], options: [] }); expect(asked!.kind).toBe('CLARIFICATION');
    expect(open.s.state.draft?.question).toBeTruthy(); expect(open.press('25', false)?.command).toMatchObject({ input: { amount: '25' } });
  });
  it('words beside several things: said once, first, with the rest that was not done last', () => {
    const chat = new Chat(), said = chat.turn('mostra meu saldo, cria um alerta de ETH a 3000, o que é slippage, e mais umas coisas', [portfolio(), propose([alert('ETH', 'LT', '3000')])], 'A diferença entre dois preços.', { notRun: 1 });
    expect(said.map(reply => reply.kind)).toEqual(['ANSWER', 'ANSWER', 'AUTOMATION_PROPOSAL', 'ANSWER']); expect(said[0]!.text).toBe('A diferença entre dois preços.'); expect(said.at(-1)!.text).toBe('O resto não foi feito. Peça depois disto.'); expect(said.filter(reply => reply.text.includes('diferença'))).toHaveLength(1);
    const step_ = new Chat(), [first, , journey, started] = step_.turn('what is slippage? show my balance and simulate it', [portfolio(), step('REVIEW')], 'A gap.'); expect(first!.text).toBe('A gap.'); expect(journey!.text).toBe(''); expect(started!.text).toBe('[REVIEW]');
  });
  it('a payment the words ask about waits for its answer, whatever else the message asked', () => {
    const chat = new Chat([], [...BOOK, { ...BOOK[0]!, id: 'c', label: 'Caio', address: `0x${'4'.repeat(40)}` }]); chat.turn('enviar 5 USDC para Ana e Caio, e mostra meu saldo', [portfolio()], 'Em qual rede?'); expect(chat.s.state.batchQuestion?.words).toEqual(['enviar 5 USDC para Ana e Caio, e mostra meu saldo']);
    chat.turn('o que é slippage?', [], 'Uma diferença de preço.'); expect(chat.s.state.batchQuestion ?? null).toBeNull();
  });
  it('words before a Guardian answer keep the cards the turn is about, and before anything else let them go', () => {
    const chat = new Chat(); expect(cards(chat.turn('watch my loan', [guardians({ op: 'CREATE', guardians: [{ type: 'LENDING', conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.5' }] }] })])[0])).not.toHaveLength(0); const held = chat.s.state.guardianCards;
    const [about] = chat.turn('and what is a health factor? list my guardians too', [guardians({ op: 'LIST' })], 'How far a loan is from liquidation.'); expect(cards(about)).toEqual(held);
    const other = new Chat(); other.turn('watch my loan', [guardians({ op: 'CREATE', guardians: [{ type: 'LENDING', conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.5' }] }] })]); const [said] = other.turn('what is slippage? show my balance', [portfolio()], 'A gap.'); expect(cards(said)).toEqual([]); expect(other.s.state.guardianCards ?? []).toEqual([]);
  });
  it('an open request answered in the same message is not said to be waiting', () => {
    const chat = new Chat(); chat.turn('swap 10 USDC to ETH', [steps(swap({ network: null }))]);
    const [report, planned] = chat.turn('Base, and show my balance', [portfolio(), steps(swap())]); expect(report!.notes).toEqual([]); expect(planned!.kind).toBe('PROPOSAL'); expect(chat.s.state.draft).toBeNull();
  });
  it('names what was not done when the turn says what it was, in the language of the answer, and never more than that', () => {
    const last = (language: 'EN' | 'PT', more: Raw) => { const chat = new Chat(); chat.language = language; const [reply] = chat.turn('swap 10 USDC to ETH on Base and more', [steps(swap())], '', more); expect(reply!.kind).toBe('PROPOSAL'); return reply!.notes.at(-1)!; };
    expect(last('PT', { notRun: 2, notRunKinds: ['PLAN', 'AUTOMATIONS'] })).toBe('Não fiz: o outro pedido sobre o plano e uma automação. Peça de novo.'); expect(last('EN', { notRun: 1, notRunKinds: ['AUTOMATIONS'] })).toBe('Not done: an automation. Ask for it again.');
    // Fewer names than what was lost says there is more, a name FloFi does not know is not repeated, and none at all is the plain sentence.
    const some = last('PT', { notRun: 3, notRunKinds: ['AUTOMATIONS'] }); expect(some).toBe('Não fiz: uma automação e o resto da mensagem. Peça de novo.'); expect(last('PT', { notRun: 1, notRunKinds: ['<b>x</b>'] })).toBe('O resto não foi feito. Peça depois disto.');
    for (const language of ['EN', 'PT'] as const) for (const more of [{ notRun: 1 }, { notRun: 2, notRunKinds: ['PLAN', 'GUARDIANS'] }]) expect(saysNotDone(last(language, more))).toBe(true); expect(saysNotDone('Kept from step 1.')).toBe(false);
  });
  it('an open request is worded in the language of the answer, whatever language it was asked in', () => {
    const chat = new Chat(); chat.turn('I would love some ETH for my USDC, over on Base', [steps(swap({ amount: null }))]); chat.language = 'PT'; const [reply] = chat.turn('e o que é slippage?', [], 'É a variação de preço que você aceita.');
    const notes = reply!.notes.join('\n'); expect(notes).toMatch(/pedido continua aberto.*Quanto USDC/); expect(notes).not.toMatch(/Your request is still open|How much/);
  });
  it('says once, in the language of the answer, that the rest was not done', () => {
    const chat = new Chat(), [reply] = chat.turn('swap 10 USDC to ETH on Base and also bridge 5 to Arbitrum', [steps(swap())], '', { notRun: 1 }); expect(reply).toMatchObject({ kind: 'PROPOSAL' }); expect(reply!.notes.at(-1)).toBe('The rest was not done. Ask for it after this.');
    const pt = new Chat(); pt.language = 'PT'; expect(pt.turn('oi', [], 'Oi.', { notRun: 2 })[0]!.notes).toEqual(['O resto não foi feito. Peça depois disto.']);
    // Said in the model's words, the refusal keeps it.
    const asked = new Chat(), start = startTurn(asked.s.state, 'swap USDC to ETH and more', asked.env()); if (start.kind !== 'REMOTE') throw new Error('local');
    const stopped = finishAgentTurn(start.turn, { ...answer([steps(swap({ network: null }))]), notRun: 1 } as never, asked.env()); expect(stopped.feedback?.text).not.toContain('The rest'); expect(phraseAgentOutcome(stopped, { ok: true, text: 'Which network?', intent: null, lifecycle: null }).reply).toMatchObject({ text: 'Which network?', notes: ['The rest was not done. Ask for it after this.'] });
  });
});

describe('one of two, and all of them', () => {
  const two = (chat: Chat) => chat.turn('swap 10 USDC to ETH on Base and send 5 USDC to Ana', [steps(swap(), send())]);
  it.each([['cancel the first one', { ordinal: 'FIRST' }], ['cancela o primeiro', { ordinal: 'FIRST' }], ['cancela la primera y deja la otra', { ordinal: 'FIRST' }], ['keep the second plan', { step: 'SWAP' }], ['fica só com o segundo', { step: 'SWAP' }]])('"%s" keeps the second', (text, target) => {
    const chat = new Chat([], BOOK); two(chat); expect(chat.pending).toEqual(['ADD_CRYPTO_ACTION', 'ADD_RH_TRANSFER']);
    const [report, left] = chat.turn(`${text}, and show my balance`, [portfolio(), remove(target)]); expect(report!.text).toMatch(/7[.,]162/); expect(left!.kind).toBe('PROPOSAL'); expect(chat.pending).toEqual(['ADD_RH_TRANSFER']); expect(chat.s.pending!.command).toMatchObject({ input: { recipient: ANA, amount: '5' } });
  });
  it.each([['remove both', {}], ['tira os dois', {}], ['quita todo', { scope: 'WORKFLOW' }]])('"%s" takes every step out of the plan in one change', (text, more) => {
    const chat = new Chat(['swap 2 USDC to WETH on Base slippage 50 bps', 'swap 3 USDC to WETH on Base slippage 50 bps']); expect(chat.planned).toEqual(['SWAP', 'SWAP']);
    const [reply] = chat.turn(text, [remove({}, { all: true, ...more })]); expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'REMOVE_MANY', source: 'CHAT' } }); chat.s.apply(); expect(chat.planned).toEqual([]);
  });
});

describe('automations from typed rules', () => {
  it.each([['cria dois alertas: ETH abaixo de 3000 e SOL acima de 200', 'PT', 'Revise cada uma antes de criar.'], ['two alerts please: ETH under 3000, SOL over 200', 'EN', 'Review each one before you create it.'], ['dos alertas: ETH por debajo de 3000 y SOL por encima de 200', 'EN', 'Review each one before you create it.']] as const)('two alerts are two: "%s"', (text, language, said) => {
    const chat = new Chat(); chat.language = language; const [reply] = chat.turn(text, [propose([alert('ETH', 'LT', '3000'), alert('SOL', 'GT', '200')])]);
    expect(reply).toMatchObject({ kind: 'AUTOMATION_PROPOSAL', text: said }); expect(reply!.automation).toBeUndefined(); expect(reply!.automations!.map(item => sentence(item.input))).toEqual(['If the ETH price is below $3,000.', 'If the SOL price is above $200.']); expect(chat.open).toHaveLength(2);
    // The model reads what it proposed, whole, so it can change it; and the history keeps one line.
    expect(chat.history).toEqual(['user', 'assistant']); for (const { input } of reply!.automations!) expect(chat.next()).toContain(JSON.stringify(proposalRecall(input)).slice(1, -1));
  });
  it('three long ones are kept whole for the model, so one number of one can be changed', () => {
    const night = (asset: string, value: string) => rule([price('c1', asset, 'LT', value), price('c2', 'BTC', 'LT', '90000'), { id: 'o', type: 'ANY', of: ['c1', 'c2'] }, { id: 't', type: 'TIME', weekdays: ['MON', 'TUE', 'WED'], from: '00:00', to: '06:00' }, { id: 'n', type: 'NOT', of: ['t'] }, { id: 'r', type: 'ALL', of: ['o', 'n'] }], 'r');
    const chat = new Chat(), [reply] = chat.turn('three alerts', [propose([night('ETH', '3000'), night('SOL', '150'), night('ETH', '2500')])]); expect(lines(chat)[0]!.length).toBeGreaterThan(600); for (const { input } of reply!.automations!) expect(lines(chat)[0]).toContain(proposalRecall(input)); expect(reply!.recall!.length).toBeLessThanOrEqual(600);
  });
  it.each(['cancel the first alert', 'cancela o primeiro alerta', 'quita la primera alerta'])('"%s" keeps the second one', text => {
    const chat = new Chat(); chat.turn('ETH under 3000 and SOL over 200', [propose([alert('ETH', 'LT', '3000'), alert('SOL', 'GT', '200')])]);
    const [reply] = chat.turn(text, [propose([alert('SOL', 'GT', '200')], { replaces: true })]); expect(reply).toMatchObject({ automationsReplace: true, automation: { kind: 'PRICE_TRIGGER' } }); expect(chat.open.map(sentence)).toEqual(['If the SOL price is above $200.']);
  });
  it.each(['tell me if ETH stays under 3000 for two hours', 'me avise se o ETH ficar duas horas abaixo de 3000', 'avísame si ETH sigue dos horas por debajo de 3000'])('two hours in a row is one clock of 120 minutes: "%s"', text => {
    const chat = new Chat(), [reply] = chat.turn(text, [propose([rule([price('c1', 'ETH', 'LT', '3000'), { id: 'h', type: 'HOLDS', of: ['c1'], minutes: '120' }], 'h')])]); expect(reply!.automation).toMatchObject({ expression: { root: { op: 'SUSTAINED', minutes: 120 } } });
  });
  const WEEKEND = [price('c1', 'SOL', 'LT', '150'), { id: 't1', type: 'TIME', weekdays: ['SAT', 'SUN'] }, { id: 'n1', type: 'NOT', of: ['t1'] }, { id: 'all', type: 'ALL', of: ['c1', 'n1'] }];
  it.each(['SOL under 150, but not on weekends', 'SOL abaixo de 150, menos no fim de semana', 'SOL por debajo de 150, salvo los fines de semana'])('an exception stays in the rule: "%s"', text => {
    const chat = new Chat(), [reply] = chat.turn(text, [propose([rule(WEEKEND, 'all')])]); expect(sentence(reply!.automation)).toBe('If the SOL price is below $150 and not (the day is Sat, Sun (America/Sao_Paulo)).');
    // "Make it 140": one parameter, and the exception is still there.
    const [changed] = chat.turn('make it 140', [propose([rule([price('c1', 'SOL', 'LT', '140'), ...WEEKEND.slice(1)], 'all')], { replaces: true })]); expect(sentence(changed!.automation)).toBe('If the SOL price is below $140 and not (the day is Sat, Sun (America/Sao_Paulo)).'); expect(changed!.text).toMatch(/^Updated|^Atualizado/); expect(chat.open).toHaveLength(1);
  });
  it('one more is beside the ones on screen, a change is only of the ones there when it was written, and the button of one is about that one', () => {
    const chat = new Chat(); chat.turn('ETH under 3000', [propose([alert('ETH', 'LT', '3000')])]); chat.turn('and SOL over 200', [propose([alert('SOL', 'GT', '200')])]); expect(chat.open.map(sentence)).toEqual(['If the ETH price is below $3,000.', 'If the SOL price is above $200.']);
    // Two calls of one message: the second replaces what was on screen, never what the first just proposed.
    chat.turn('BTC under 90000, and instead of those two only ETH under 2500', [propose([alert('BTC', 'LT', '90000')]), propose([alert('ETH', 'LT', '2500')], { replaces: true, dropsRest: true })]); expect(chat.open.map(sentence)).toEqual(['If the BTC price is below $90,000.', 'If the ETH price is below $2,500.']);
    const [bitcoin, ether] = chat.open; chat.s.state = automationCreated(chat.s.state, bitcoin!); expect(chat.open).toEqual([ether]); chat.s.state = automationZoned(chat.s.state, 'UTC', ether!); expect(chat.open[0]).toMatchObject({ timezone: 'UTC' }); chat.s.state = automationDismissed(chat.s.state, chat.open[0]!); expect(chat.open).toEqual([]);
    expect(chat.s.state.proposals).toMatchObject([{ input: bitcoin, created: true }]); expect(automationCreated(chat.s.state)).toBe(chat.s.state);
  });
  it.each(['make the ETH one 2800', 'muda o do ETH pra 2800'])('"%s", with two on screen and only that one in the call: nothing is dropped, and the model hears how many there are', text => {
    const both = () => { const chat = new Chat(); chat.turn('ETH under 3000 and BTC over 120000', [propose([alert('ETH', 'LT', '3000'), alert('BTC', 'GT', '120000')])]); return chat; }, kept = ['If the ETH price is below $3,000.', 'If the BTC price is above $120,000.'];
    const chat = both(), [refused] = chat.turn(text, [propose([alert('ETH', 'LT', '2800')], { replaces: true })]); expect(refused!.automations).toBeUndefined(); expect(chat.open.map(sentence)).toEqual(kept);
    // Said whole, the other stays as it was. Said to go, it goes.
    chat.turn(text, [propose([alert('ETH', 'LT', '2800'), alert('BTC', 'GT', '120000')], { replaces: true })]); expect(chat.open.map(sentence)).toEqual(['If the ETH price is below $2,800.', 'If the BTC price is above $120,000.']);
    const alone = both(); alone.turn(text, [propose([alert('ETH', 'LT', '2800')], { replaces: true, dropsRest: true })]); expect(alone.open.map(sentence)).toEqual(['If the ETH price is below $2,800.']);
  });
  describe('of several that wait, a call that takes their place', () => {
    const OPEN = { ETH: alert('ETH', 'LT', '3000'), BTC: alert('BTC', 'GT', '120000'), SOL: alert('SOL', 'GT', '200'), HIGH: alert('ETH', 'GT', '5000') };
    const waiting = (...names: readonly (keyof typeof OPEN)[]) => { const chat = new Chat(); for (let at = 0; at < names.length; at += 3) chat.turn('alerts', [propose(names.slice(at, at + 3).map(name => OPEN[name]))]); expect(chat.open).toHaveLength(names.length); return chat; };
    const assets = (chat: Chat) => chat.open.map(input => /(ETH|BTC|SOL)/.exec(sentence(input)!)![1]), named = (value: object, name: string) => ({ ...value, name });
    // A rename, one split in two, and one more beside a change: each says nothing of the BTC one.
    it.each([['a new name', [named(OPEN.ETH, 'Compra')]], ['two in the place of one', [alert('ETH', 'LT', '2800'), alert('ETH', 'LT', '2500')]], ['a change and one more', [alert('ETH', 'LT', '2800'), OPEN.SOL]]] as const)('%s drops none that nobody named', (_, rules) => {
      const chat = waiting('ETH', 'BTC'); chat.turn('change it', [propose(rules as never, { replaces: true })]); expect(assets(chat)).toEqual(['ETH', 'BTC']); expect((chat.feedback as AgentTurnResult).feedback!.text).toContain('PROPOSALS_LEFT_OUT');
    });
    it('also when another one was already created: a change of that one leaves the ones that wait to the page', () => {
      const chat = waiting('SOL', 'ETH', 'BTC'); chat.s.state = automationCreated(chat.s.state, chat.open[0]!); expect(assets(chat)).toEqual(['ETH', 'BTC']);
      chat.turn('make the ETH one 2800', [propose([alert('ETH', 'LT', '2800')], { replaces: true })]); expect(assets(chat)).toEqual(['ETH', 'BTC']); expect((chat.feedback as AgentTurnResult).feedback!.text).toContain('PROPOSALS_LEFT_OUT');
      const [reply] = chat.turn('make the SOL one 250', [propose([alert('SOL', 'GT', '250')], { replaces: true })]); expect(reply!.automationsReplace).toBe(true);
    });
    it('is taken when it names what became of each: another asset in the place of one, or a whole new list', () => {
      const one = waiting('ETH', 'BTC'); one.turn('make the BTC one SOL', [propose([OPEN.ETH, OPEN.SOL], { replaces: true })]); expect(assets(one)).toEqual(['ETH', 'SOL']);
      const all = waiting('ETH', 'BTC'); all.turn('two of SOL instead of both', [propose([OPEN.SOL, alert('SOL', 'LT', '100')], { replaces: true })]); expect(assets(all)).toEqual(['SOL', 'SOL']);
      const alone = waiting('ETH'); alone.turn('SOL instead', [propose([OPEN.SOL], { replaces: true })]); expect(assets(alone)).toEqual(['SOL']);
    });
    it('of more than a call holds, the model is told how one is changed: its place is dismissed and the new one proposed', () => {
      const chat = waiting('ETH', 'BTC', 'SOL', 'HIGH'); chat.turn('make the ETH one 2800', [propose([alert('ETH', 'LT', '2800')], { replaces: true })]); expect(assets(chat)).toHaveLength(4); expect((chat.feedback as AgentTurnResult).feedback!.text).toContain('DISMISS');
      chat.turn('make the ETH one 2800', [automations({ op: 'DISMISS', places: [1] }), propose([alert('ETH', 'LT', '2800')])]); expect(assets(chat)).toEqual(['BTC', 'SOL', 'ETH', 'ETH']);
    });
  });
  it('a number the person did not write is on the card, and an address only the model wrote proposes nothing', () => {
    const chat = new Chat(); expect(chat.turn('ping me if ether loses three grand', [propose([alert('ETH', 'LT', '3000')])])[0]!.automations![0]!.notes).toEqual(['Check these numbers: $3,000.']); expect(chat.open).toHaveLength(1);
    const [refused] = chat.turn('buy 50 USDC of BTC on Base every Monday at 9', [propose([{ kind: 'RECURRING_TRADE', schedule: { frequency: 'WEEKLY', weekday: 'MON', time: '09:00' }, trade: { side: 'BUY', asset: 'BTC', network: 'base', amount: '50', spend: 'USDC', recipient: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq' } }])]);
    expect(refused).toMatchObject({ kind: 'CLARIFICATION', text: 'FloFi could not prepare that automation. Say it again in other words.' }); expect(refused!.automations).toBeUndefined(); expect(chat.open).toHaveLength(1);
    // The model hears why, with its own call, and what it then says takes FloFi's sentence's place.
    const { feedback } = chat.feedback as AgentTurnResult; expect(feedback).toMatchObject({ outcome: 'CLARIFICATION', options: [], intent: { kind: 'AUTOMATIONS', call: { op: 'PROPOSE' } } }); expect(feedback!.text).toContain('ADDRESS_NOT_SAID at rules[0].trade.recipient');
    const phrased = phraseAgentOutcome(chat.feedback as AgentTurnResult, { ok: true, text: 'Which Bitcoin address should receive it?', intent: null, lifecycle: null }); expect(phrased.reply).toMatchObject({ agent: true, text: 'Which Bitcoin address should receive it?' }); expect(phrased.reply.recall).toBeUndefined(); expect(phrased.next.transcript.at(-1)!.text).toBe('Which Bitcoin address should receive it?');
  });
  it.each([
    ['cancel both alerts', 'ALL', [0, 1], 'Proposals dismissed.'], ['drop the first one', [1], [0], 'Proposal dismissed.'], ['fica só com o segundo', [1], [0], 'Proposta descartada.'], ['quita los dos', [1, 2], [0, 1], 'Proposals dismissed.'],
  ] as const)('"%s": the ones nobody created are dropped at once, and only those', (text, places, gone, said) => {
    const chat = new Chat(); if (said.startsWith('Proposta')) chat.language = 'PT'; else chat.language = 'EN';
    chat.turn('two alerts', [propose([alert('ETH', 'LT', '3000'), alert('SOL', 'GT', '200')])]); const before = chat.open; expect(before).toHaveLength(2);
    const [reply, ...rest] = chat.turn(text, [automations({ op: 'DISMISS', places })]); expect(rest).toEqual([]); expect(chat.surface).toEqual([]);
    expect(reply).toMatchObject({ kind: 'ANSWER', text: said, notes: [], options: [], automationsDismissed: gone.map(at => before[at]) }); expect(chat.open).toEqual(before.filter((_, at) => !(gone as readonly number[]).includes(at)));
    // The model reads which ones went, from the same public line they were proposed with; "make it 25" is then about the one that is left.
    for (const at of gone) expect(chat.next()).toContain(JSON.stringify(proposalRecall(before[at]!).split('button:')[1]).slice(1, -1)); expect(lines(chat).at(-1)).toMatch(/^Flofi dismissed a proposed automation/); expect(reply!.recall!.length).toBeLessThanOrEqual(600);
  });
  it('a place that is not there drops nothing, a created one is not a proposal, and the model hears what there is', () => {
    const chat = new Chat(); chat.language = 'EN'; chat.turn('two alerts', [propose([alert('ETH', 'LT', '3000'), alert('SOL', 'GT', '200')])]); const [ether, solana] = chat.open;
    const [third] = chat.turn('cancel the third', [automations({ op: 'DISMISS', places: [3] })]); expect(third).toMatchObject({ text: 'Which one? 2 automations are waiting to be created.' }); expect(third!.automationsDismissed).toBeUndefined(); expect(chat.open).toEqual([ether, solana]);
    expect((chat.feedback as AgentTurnResult).feedback).toMatchObject({ outcome: 'CLARIFICATION', intent: { kind: 'AUTOMATIONS', call: { op: 'DISMISS', places: [3] } }, text: expect.stringContaining('there are 2 proposals') });
    // Once created it is a saved automation: the first that still waits is the other one.
    chat.s.state = automationCreated(chat.s.state, ether!); chat.turn('cancel the first', [automations({ op: 'DISMISS', places: [1] })]); expect(chat.open).toEqual([]); expect(chat.s.state.proposals).toMatchObject([{ input: ether, created: true }]);
    const [none] = chat.turn('cancel it', [automations({ op: 'DISMISS', places: 'ALL' })]); expect(none).toMatchObject({ text: 'No automation is waiting to be created.' }); expect((chat.feedback as AgentTurnResult).feedback!.text).toContain('ARCHIVE'); expect(chat.s.state.proposals).toHaveLength(1);
  });
  it('its places are of what was on screen when the person wrote, whatever the same message adds or drops, and of nobody else\'s wallet', () => {
    const chat = new Chat(); chat.turn('two alerts', [propose([alert('ETH', 'LT', '3000'), alert('SOL', 'GT', '200')])]); chat.turn('a BTC one at 90000 instead of both', [propose([alert('BTC', 'LT', '90000')]), automations({ op: 'DISMISS', places: 'ALL' })]); expect(chat.open.map(sentence)).toEqual(['If the BTC price is below $90,000.']);
    const each = new Chat(); each.turn('three alerts', [propose([alert('ETH', 'LT', '3000'), alert('SOL', 'GT', '200'), alert('BTC', 'LT', '90000')])]); each.turn('drop the first and the second', [automations({ op: 'DISMISS', places: [1] }), automations({ op: 'DISMISS', places: [2] })]); expect(each.open.map(sentence)).toEqual(['If the BTC price is below $90,000.']);
    const other = new Chat(); other.turn('ETH under 3000', [propose([alert('ETH', 'LT', '3000')])]); other.s.wallet = '0x' + '2'.repeat(40); other.turn('cancel it', [automations({ op: 'DISMISS', places: 'ALL' })]); expect(other.s.state.proposals).toHaveLength(1);
  });
  it('what the model\'s own tools just read is what the call may name', () => {
    const BONK = { address: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', symbol: 'BONK', name: 'Bonk', decimals: 5 }, chat = new Chat(), about = rule([{ id: 'c1', type: 'COMPARE', metric: 'PRICE', side: 'GT', value: '0.00005', about: { type: 'ASSET', asset: `${BONK.address}@5` } }], 'c1');
    const [reply] = chat.turn('watch bonk above 0.00005', [propose([about])], '', { market: { focus: [BONK] }, tools: ['research_token'] }); expect(reply!.automation).toMatchObject({ expression: { root: { subject: { token: { mint: BONK.address } } } } });
    expect(new Chat().turn('watch bonk above 0.00005', [propose([about])])[0]!.kind).toBe('CLARIFICATION');
  });
});

describe('the language of FloFi\'s own answers, asked for in words', () => {
  const language = (value: 'EN' | 'PT' | 'FOLLOW'): Call => ({ ask: { kind: 'LANGUAGE', asked: { language: value } } });
  it('is of the whole message that asks for it, and of every one after it, until another is asked for', () => {
    const chat = new Chat(); chat.language = 'PT';
    const [set, planned] = chat.turn('troca 10 USDC por ETH na Base, e me responde em inglês daqui pra frente', [steps(swap({ network: null })), language('EN')]); expect(set).toMatchObject({ kind: 'ANSWER', text: 'From now on I’ll reply in English.', languageSet: 'EN' }); expect(planned!.text).toMatch(/network/i);
    expect(chat.s.state).toMatchObject({ languageSet: 'EN', language: 'EN' });
    // Every answer of the message that asks for it, and not only the plan.
    const both = new Chat(); both.language = 'PT'; const [, shown, watched] = both.turn('mostra meu saldo, cria um alerta de ETH a 3000 e responde em inglês', [portfolio(), propose([alert('ETH', 'LT', '3000')]), language('EN')]); expect(shown!.text).toContain('You have'); expect(watched!.text).toBe('Review it before you create it.');
    // The surface still reads Portuguese in what they write; the request says which language was asked for, so the model keeps to it as well.
    const [report] = chat.turn('quanto eu tenho?', [portfolio()]); expect(report!.text).toContain('You have'); expect(chat.sent.at(-1)).toContain('"replyLanguage":"EN","languageAsked":true'); expect(chat.sent[0]).not.toContain('languageAsked');
    const [back] = chat.turn('agora volta pro português', [language('PT')]); expect(back).toMatchObject({ text: 'A partir de agora, respondo em português.', languageSet: 'PT' });
    const [follow] = chat.turn('answer in whatever I write', [language('FOLLOW')]); expect(follow).toMatchObject({ text: 'From now on I’ll reply in the language you write in.', languageSet: null }); expect(chat.s.state.languageSet).toBeNull(); expect(chat.turn('quanto eu tenho?', [portfolio()])[0]!.text).toContain('Você tem'); expect(chat.sent.at(-1)).not.toContain('languageAsked');
  });
  it('closes nothing: FloFi\'s open question and the cards on screen are as they were', () => {
    const chat = new Chat(); chat.turn('swap some USDC to ETH on Base', [steps(swap({ amount: null }))]); const [set] = chat.turn('em português, por favor', [language('PT')]); expect(set!.text).toBe('A partir de agora, respondo em português.'); expect(set!.notes).toHaveLength(1); expect(chat.press('25')?.text).toMatch(/Revise|Interpretei/);
    const watched = new Chat(); watched.turn('watch my loan', [guardians({ op: 'CREATE', guardians: [{ type: 'LENDING', conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.5' }] }] })]); const held = watched.s.state.guardianCards; expect(held).not.toHaveLength(0); expect(cards(watched.turn('in English please', [language('EN')])[0])).toEqual(held);
  });
  it('is read back from the lines a conversation kept, and the language of the app asked for later is the last word', () => {
    const chat = new Chat(); chat.turn('reply in English', [language('EN')]); expect(languageAskedIn(lines(chat))).toBe('EN'); chat.turn('em português', [language('PT')]); expect(languageAskedIn(lines(chat))).toBe('PT'); chat.turn('whatever I write in', [language('FOLLOW')]); expect(languageAskedIn(lines(chat))).toBeNull(); expect(languageAskedIn(['Hello.'])).toBeNull();
    const app = new Chat(); app.turn('reply in English', [language('EN')]); app.turn('põe o app em português', [account('manage_settings', { op: 'LANGUAGE', value: 'PT' })]); expect(app.s.state.languageSet).toBe('PT');
  });
  it('without the agent the language of the turn is the surface\'s, as it was', () => {
    const chat = new Chat(); chat.s.state = { ...chat.s.state, languageSet: 'EN' }; const env = { ...chat.env(), agent: false, replyLanguage: 'PT' } as CopilotEnvironment; expect(preferredLanguage(chat.s.state, env)).toBe('PT'); expect(preferredLanguage(chat.s.state, { ...env, agent: true })).toBe('EN');
  });
});

describe('what a portfolio report cannot do', () => {
  it.each([[{ ask: 'BALANCE', assets: ['USDC'], unserved: 'EXCLUDED' }, 'FloFi cannot leave a part out of a total', /ETH|SOL|cbBTC/], [{ ask: 'TOTAL', unserved: 'CONVERTED' }, 'FloFi shows values in US dollars only.', /7,162/], [{ ask: 'TOTAL', unserved: 'PAST' }, 'This is what you have now', /7,162/]] as const)('is said in one sentence above the report: %j', (asked, said, shown) => {
    const chat = new Chat(); chat.language = 'EN'; const [report, ...rest] = chat.turn('how much is it all, except my stablecoins?', [portfolio(asked)]); expect(rest).toEqual([]); expect(report!.text.startsWith(said)).toBe(true); expect(report!.text).toMatch(shown);
    // Said once: the next question does not carry it, and no model reads any of it.
    expect(JSON.stringify(chat.s.state.portfolio)).not.toContain('unserved'); expect(chat.next()).not.toMatch(PRIVATE);
  });
});

describe('FloFi\'s own choice about an automation', () => {
  const asked = () => { const chat = new Chat(); const [reply] = chat.turn('me avisa se meu fator de saude cair de 1.5', [propose([health('1.5')])]); return { chat, reply: reply! }; };
  it('is made with a button or the same words, by FloFi alone: no model hears the options or the answer', () => {
    for (const structured of [true, false]) {
      const { chat, reply } = asked(); expect(chat.reads).toEqual(['CONDITION']); expect(reply.options).toEqual(['Aave V3 · Base · cbBTC, USDC', 'Aave V3 · Ethereum · WETH']); expect(reply).toMatchObject({ kind: 'ANSWER', recall: RULE_RECALL.ASKED, verbatimOptions: true }); expect(chat.s.state.rulesAsk).toBeTruthy();
      const done = chat.press(reply.options[1]!, structured)!; expect(done.automation).toMatchObject({ expression: { root: { value: '1.5', subject: { network: 'ethereum', positionId: SECOND } } } }); expect(chat.s.state.rulesAsk).toBeNull();
      expect(chat.history).toEqual(['user', 'assistant', 'user', 'assistant']); expect(chat.next('make it 1.3')).not.toMatch(PRIVATE); expect(chat.next()).toContain('[chose one of the options FloFi listed]');
      // "Make it 1.3": the whole rule again, and the position chosen once is not asked about twice.
      const [changed] = chat.turn('make it 1.3', [propose([health('1.3')], { replaces: true })]); expect(changed!.automation).toMatchObject({ expression: { root: { value: '1.3', subject: { network: 'ethereum' } } } });
      // Nor after it was created: the surface then shows the change to the saved one.
      chat.s.state = automationCreated(chat.s.state, changed!.automation!); expect(chat.turn('now 1.2', [propose([health('1.2')], { replaces: true })])[0]).toMatchObject({ automationsReplace: true, automation: { expression: { root: { subject: { network: 'ethereum' } } } } });
    }
  });
  it('anything else is the model\'s and closes it; a choice kept by a chat that no longer reads is said, never sent', () => {
    const { chat, reply } = asked(); expect(chat.press('the one on ethereum', false)).toBeNull(); expect(chat.next('the one on ethereum')).not.toMatch(PRIVATE); expect(JSON.parse(chat.next('the one on ethereum'))[0]).toMatchObject({ awaiting: true });
    chat.turn('never mind', [], 'OK.'); expect(chat.s.state.rulesAsk ?? null).toBeNull(); expect(chat.press(reply.options[1]!, false)).toBeNull();
    const stale = asked(); stale.chat.s.state = { ...stale.chat.s.state, rulesAsk: { ...stale.chat.s.state.rulesAsk!, pending: { call: { op: 'LIST' }, picks: [] } as never } }; expect(stale.chat.press(stale.reply.options[0]!)).toMatchObject({ kind: 'CLARIFICATION' }); expect(stale.chat.open).toEqual([]);
  });
  it('is of the wallet it was asked about, and so is what was proposed: neither is anybody else\'s', () => {
    const { chat, reply } = asked(); chat.s.wallet = '0x' + '2'.repeat(40); expect(chat.press(reply.options[1]!)).toMatchObject({ kind: 'CLARIFICATION' });
    const mine = asked(); mine.chat.press(mine.reply.options[1]!); mine.chat.s.wallet = '0x' + '2'.repeat(40); const [other] = mine.chat.turn('make it 1.3', [propose([health('1.3')], { replaces: true })]); expect(other!.automation).toBeUndefined(); expect(other!.recall).toBe(RULE_RECALL.TOLD);
  });
  it('waits while the assistant is down: only a read is answered then', () => {
    const { chat } = asked(), read = localReadFallback(chat.s.state, 'quanto eu tenho na carteira?', chat.env()); expect(read?.kind === 'LOCAL' && read.reply.portfolioRead).toBe(true); expect(read?.kind === 'LOCAL' && read.next.rulesAsk).toEqual(chat.s.state.rulesAsk);
    for (const text of ['me avisa se o ETH cair de 3000', 'pausa meus alertas', 'troca 10 USDC por ETH na Base']) expect(localReadFallback(chat.s.state, text, chat.env()), text).toBeNull();
  });
});

describe('a plan after something else', () => {
  it('is discarded when the ask changed the plan it was made for, and the message stays in the history with what became of it', () => {
    const chat = new Chat(), other = new Chat(['swap 2 USDC to WETH on Base slippage 50 bps']).s.workflow; chat.does = () => { chat.s.workflow = other; };
    const [reply] = chat.turn('open my savings plan and swap 10 USDC to ETH on Base', [account('manage_plans', { op: 'OPEN', ref: 'savings' }), steps(swap())]); expect(reply).toMatchObject({ kind: 'FAILED' }); expect(reply!.command).toBeUndefined(); expect(chat.pending).toEqual([]);
    expect(chat.history).toEqual(['user', 'assistant', 'assistant']); expect(lines(chat).at(-1)).toMatch(/^Flofi declined: /); expect(chat.feedback).toBeNull();
    const review = new Chat(); review.does = () => { review.s.workflow = other; }; expect(review.turn('open it and review', [account('manage_plans', { op: 'OPEN', ref: 'savings' }), step('REVIEW')]).map(item => item.kind)).toEqual(['FAILED']);
  });
  it('FloFi\'s own lines change nothing about it, and words or a question about the plan are of the one that is open now', () => {
    const chat = new Chat(['swap 2 USDC to WETH on Base slippage 50 bps']), [, planned] = chat.turn('what do I have? and make the swap 20', [portfolio(), plan('change_workflow_step', { mode: 'EDIT', target: { step: 'SWAP', ordinal: null }, changes: { amount: '20' } })]); expect(planned).toMatchObject({ kind: 'PROPOSAL', command: { type: 'SET_SWAP_AMOUNT', amount: '20' } });
    for (const [calls, words] of [[[account('manage_plans', { op: 'OPEN', ref: 'savings' })], 'It is a small swap.'], [[account('manage_plans', { op: 'OPEN', ref: 'savings' }), step('COSTS')], '']] as const) {
      const opened = new Chat(); opened.does = () => { opened.s.workflow = chat.s.workflow; }; expect(opened.turn('open savings and tell me about it', calls, words).at(-1)).toMatchObject({ kind: 'ANSWER', text: words || '[COSTS]' });
    }
  });
  it.each([['COSTS', 'quanto isso vai me custar?'], ['BLOCKER', 'por que não consigo continuar?']] as const)('%s is FloFi\'s to answer, on the surface', (named, text) => { const chat = new Chat(); expect(chat.turn(text, [step(named)]).at(-1)!.text).toBe(`[${named}]`); expect(lines(chat).at(-1)).toMatch(/^Flofi answered what/); });
});

describe('the Guardian cards on screen', () => {
  const HF = (threshold: string) => ({ op: 'EDIT', which: { ref: 'CARD' }, set: { threshold: { value: threshold, unit: 'RATIO', metric: 'HEALTH_FACTOR' } } });
  const drafted = () => { const chat = new Chat(), [reply] = chat.turn('create a guardian for my loan at 1.5', [guardians({ op: 'CREATE', guardians: [{ type: 'LENDING', conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.5' }] }] })]); expect(cards(reply).map(item => item.kind)).toEqual(['DRAFT']); return { chat, shown: reply!.guardianCards! }; };
  it.each(['make it 1.8', 'muda pra 1.8', 'ponlo en 1.8'])('stay through an ordinary answer, so "%s" is still about the one there', text => {
    const { chat, shown } = drafted(), [words] = chat.turn('what is a health factor?', [], 'How far a loan is from liquidation.'); expect(words!.guardianCards).toBe(shown);
    const [edited] = chat.turn(text, [guardians(HF('1.8'))]); expect(cards(edited)[0]).toMatchObject({ kind: 'DRAFT', settings: { expression: { root: { value: '1.8' } } } }); expect(chat.next()).not.toMatch(PRIVATE); expect(chat.sent.join()).not.toMatch(PRIVATE);
  });
  it('are left behind by a plan, a journey step or another question about something else', () => {
    for (const calls of [[steps(swap())], [step('STATUS')], [portfolio()], [propose([alert('ETH', 'LT', '3000')])], [account('show_activity', {})]]) { const { chat } = drafted(), said = chat.turn('something else', calls); expect(chat.s.state.guardianCards ?? null).toBeNull(); expect(chat.s.state.guardians?.last).toBeUndefined(); expect(said.flatMap(cards)).toEqual([]); }
  });
  it('stay when the same message is about them too, before or after the rest', () => {
    const { chat } = drafted(), [report, edited] = chat.turn('show my balance and make the guardian 1.8', [portfolio(), guardians(HF('1.8'))]); expect(cards(report)).toHaveLength(1); expect(cards(edited)[0]).toMatchObject({ settings: { expression: { root: { value: '1.8' } } } });
    const other = new Chat(), said = other.turn('guard my loan and swap 10 USDC to ETH on Base', [guardians({ op: 'CREATE', guardians: [{ type: 'LENDING' }] }), steps(swap())]); expect(said.map(item => cards(item).length)).toEqual([1, 1]); expect(said[1]!.kind).toBe('PROPOSAL');
  });
  it('several calls are one read, one answer and one line; the second of the list is the second one shown', () => {
    const chat = new Chat(), [list] = chat.turn('mostra meus guardians', [guardians({ op: 'LIST' })]); expect(list!.text).toContain('My secret loan'); expect(chat.reads).toEqual(['GUARDIANS']); expect(lines(chat)).toEqual([GUARDIAN_RECALL.SHOWN]);
    chat.turn('what do they do?', [], 'They watch positions.'); const [paused] = chat.turn('pausa o segundo e cria um pro meu emprestimo', [guardians({ op: 'PAUSE', which: { ref: 'PLACES', places: [2] } }), guardians({ op: 'CREATE', guardians: [{ type: 'LENDING' }] })]);
    expect(cards(paused).map(item => item.kind)).toEqual(['CHANGE', 'DRAFT']); expect(cards(paused)[0]).toMatchObject({ chosen: [guardianId('d')] }); expect(chat.history.slice(-2)).toEqual(['user', 'assistant']); expect(chat.next()).not.toMatch(PRIVATE);
  });
  it('a number of an earlier message is the person\'s, one of none is a starting point', () => {
    const chat = new Chat(); chat.turn('cria um guardian pro meu emprestimo, limite 1.35, depois te falo onde', [], 'Em qual protocolo?');
    const create = (threshold: string) => guardians({ op: 'CREATE', guardians: [{ type: 'LENDING', protocols: ['Aave V3'], conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold }] }] });
    expect(cards(chat.turn('na Aave', [create('1.35')])[0])[0]).toMatchObject({ starts: ['every', 'cooldown'] }); expect(cards(new Chat().turn('na Aave', [create('1.35')])[0])[0]).toMatchObject({ starts: 'ALL' });
  });
  it('a surface that reads none says where they are, and the rest of the message goes on', () => {
    const chat = new Chat(), start = startTurn(chat.s.state, 'show my guardians', chat.env({ guardianReads: false })); if (start.kind !== 'REMOTE') throw new Error('local'); const result = answer([guardians({ op: 'LIST' })]);
    expect(finishAgentTurn(start.turn, result, chat.env({ guardianReads: false }))).toMatchObject({ reply: { text: 'Your Guardians are on the Agents page.', recall: GUARDIAN_RECALL.ELSEWHERE } });
  });
});

describe('nothing private is in the next request, after each kind of ask', () => {
  it.each<[string, readonly Call[]]>([
    ['the portfolio', [portfolio({ ask: 'OVERVIEW' })]], ['one asset', [portfolio({ ask: 'BALANCE', assets: ['USDC'] })]], ['Guardians', [guardians({ op: 'LIST' })]], ['what needs attention', [guardians({ op: 'ATTENTION' })]], ['a Guardian card', [guardians({ op: 'EDIT', which: { ref: 'MATCHING' }, where: { types: ['LENDING'] }, set: { threshold: { value: '1.9', unit: 'RATIO' } } })]],
    ['an alert about a position', [propose([health('1.5')])]], ['an account change', [account('manage_wallets', { op: 'LIST' })]], ['all of them', [portfolio(), guardians({ op: 'LIST' }), propose([health('1.5')]), account('show_activity', {})]],
  ])('%s', (_, calls) => { const chat = new Chat([], BOOK); chat.turn('tell me', calls); for (const text of ['ok thanks', 'e agora?', 'the second one']) expect(chat.next(text)).not.toMatch(PRIVATE); expect(chat.history.filter(role => role === 'user')).toHaveLength(1); });
  it('what their assets could earn is read whole before it is answered, and a surface that reads none says where it is', () => {
    const chat = new Chat(), start = startTurn(chat.s.state, 'onde meu USDC rende mais?', chat.env()); if (start.kind !== 'REMOTE') throw new Error('local');
    const result = answer([{ ask: { kind: 'EARNING', asked: { assets: ['USDC'] } } }, portfolio()]), [first] = agentTurnSteps(result), from = start.turn.before; if (first?.kind !== 'ASK') throw new Error('no ask');
    const asked = answerAgentAsk(start.turn, from, first.ask, chat.env(), { first: true, result }); expect(asked).toMatchObject({ kind: 'REPLY', reply: { yieldRead: { kind: 'HOLDINGS' }, portfolioRead: true } }); expect(asked.next).toBe(from);
    const none = answerAgentAsk(start.turn, from, first.ask, chat.env({ yieldReads: false }), { first: true, result }); expect(none).toMatchObject({ reply: { kind: 'ANSWER', recall: PORTFOLIO_RECALL.WALLET } }); expect(none.next.transcript.map(entry => entry.role)).toEqual(['user', 'assistant']);
  });
  it('an amount FloFi took from the balance stays out of it whatever else the message asked for', () => {
    const chat = new Chat(); chat.s.state = { ...chat.s.state, derived: ['4321.98'], transcript: [{ role: 'user', text: 'swap all my USDC to ETH on Base' }, { role: 'assistant', text: 'Flofi proposed: swap 4321.98 USDC to ETH on Base' }] };
    chat.turn('what do I have? and alert me if ETH drops under 3000', [portfolio(), propose([alert('ETH', 'LT', '3000')])]); expect(chat.next()).not.toContain('4321');
  });
});

describe('with the agent, no reader of words runs beside it', () => {
  it('the page asks its own readers only about an action', () => {
    const chat = new Chat(), typed = chat.env(), pressed = chat.env({ structured: true }), alone = chat.env({ agent: false });
    for (const [text, reads] of [['quanto eu tenho na carteira?', asksPortfolio], ['quanto eu tenho na carteira?', needsWallets], ['where can I get the best yield for USDC?', asksYields], ['show my Guardians', asksGuardians]] as const) { expect(Boolean(reads(chat.s.state, text, typed)), text).toBe(false); expect(Boolean(reads(chat.s.state, text, pressed)), text).toBe(true); expect(Boolean(reads(chat.s.state, text, alone)), text).toBe(true); }
  });
  it('a refusal in the model\'s words stands: it has a call for the report, and it was told no figure', () => {
    for (const text of ['how much do I have?', 'where can my USDC earn the most?']) { const chat = new Chat(), [reply] = chat.turn(text, [], 'I cannot see your balance here.'); expect(reply).toMatchObject({ text: 'I cannot see your balance here.', agent: true }); expect(chat.reads).toEqual([]); }
  });
  it('FloFi\'s offer to keep an address is answered by its buttons and by yes or no; a sentence is the model\'s', () => {
    const offered = () => { const chat = new Chat(); chat.s.recipientWrites = true; const typed = '0x4444444444444444444444444444444444444444', [reply] = chat.turn(`send 5 USDC on Base to ${typed}`, [steps(act.transfer({ network: 'BASE', asset: 'USDC', amount: '5', recipient: typed }))]); expect(reply!.offer).toBeTruthy(); return { chat, offer: reply!.offer! }; };
    for (const text of ['salva como Ana e manda 10 pra ela', 'save it as Maria', 'Maria']) expect(offered().chat.press(text, false), text).toBeNull();
    { const { chat, offer } = offered(); expect(chat.press(offer.options[0]!, false)).toMatchObject({ kind: 'CLARIFICATION' }); expect(chat.press('Maria', false)).toBeNull(); } { const { chat } = offered(); expect(chat.press('não', false)).toMatchObject({ kind: 'ANSWER' }); }
  });
});

describe('what FloFi learned of the person\'s words', () => {
  const entry = (term: string, target: string, source: string) => ({ term, target, source }) as never;
  const learning = (more: Raw = {}) => ({ memory: 'AVAILABLE', owner: null, private: [], global: [], globalVersion: null, language: null, automatic: 'ON', ...more }) as never;
  it('never changes or questions what the model typed, and nothing new is inferred from an agent\'s turn', () => {
    const chat = new Chat(); chat.s.learning = learning({ learned: [entry('rede azul', 'network:ARBITRUM', 'LEARNED')], global: [entry('rede azul', 'network:ARBITRUM', 'GLOBAL')] }); chat.s.state = { ...chat.s.state, adapted: [entry('rede azul', 'network:ARBITRUM', 'ADAPTED')] };
    const [reply] = chat.turn('swap 10 USDC to ETH on the rede azul', [steps(swap())]); expect(reply!.command).toMatchObject({ input: { selection: { network: 'Base' }, amount: '10' } }); expect(reply!.notes.join()).not.toContain('rede azul'); expect(reply!.learning?.observations ?? []).toEqual([]); expect(chat.s.state.adapted).toHaveLength(1); expect(chat.s.state.referents[0]!.readings).toBeUndefined();
  });
  it('is not taught by a second reading either: with the assistant down, only a read is answered', () => {
    const chat = new Chat(); chat.s.learning = learning(); for (const text of ['when I say rede azul I mean Base', 'answer me in English from now on', 'forget rede azul']) expect(localReadFallback(chat.s.state, text, chat.env()), text).toBeNull();
    expect(localReadFallback(chat.s.state, 'what is slippage?', chat.env())).toMatchObject({ reply: { kind: 'ANSWER' } });
  });
  it('keeps what they said a word means', () => {
    const chat = new Chat(); chat.s.learning = learning({ private: [entry('rede azul', 'network:BASE', 'PRIVATE')] }); const [reply] = chat.turn('swap 10 USDC to ETH on the rede azul', [steps(swap())]); expect(reply!.command).toMatchObject({ input: { selection: { network: 'Base' } } }); expect(reply!.notes.join()).toContain('rede azul');
  });
});

describe('what no model reads of a message', () => {
  const PUBLIC: CopilotEnvironment = { ...new CopilotSession().env(), agent: true };
  /** 64 bytes in base58, the last of them `last`: what a Solana wallet exports as its key, and what a transaction's signature looks like. */
  const sixtyFour = (last: number) => { const digits = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'; let value = BigInt(`0x${'7f'.repeat(63)}${last.toString(16).padStart(2, '0')}`), text = ''; while (value > 0n) { text = digits[Number(value % 58n)]! + text; value /= 58n; } return text; };
  it('a key in any shape a wallet exports it in stays here, and what anyone may read does not', () => {
    for (const secret of ['5Kb8kLf9zgWQnogidDA76MzPL6TsZZY36hWXMssSzNydYXYB9KF', `L${'1'.repeat(51)}`, `my key: ${sixtyFour(0xa3)}`, `what happened to ${sixtyFour(0x0f)}?`, sixtyFour(0), `[${Array.from({ length: 64 }, () => 12).join(', ')}]`]) {
      expect(startTurn(emptyConversation(), secret, PUBLIC)).toMatchObject({ kind: 'LOCAL', reply: { kind: 'UNSUPPORTED' }, next: { transcript: [] } }); expect(keptFromModels(secret)).toBe(true); expect(noteSurfaceReply(emptyConversation(), secret, 'Flofi answered.').transcript).toEqual([]);
      // BUILD-BITCOIN-WALLET-005 (P09): nor without an agent, where the interpreter would read it.
      expect(startTurn(emptyConversation(), secret, { ...PUBLIC, agent: false })).toMatchObject({ kind: 'LOCAL', reply: { kind: 'UNSUPPORTED' }, next: { transcript: [] } });
    }
    for (const open of ['9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', `0x${'5'.repeat(40)}`, 'swap 10 USDC to ETH on Base', '[1, 2, 3]']) expect(keptFromModels(open)).toBe(false);
  });
  it('a Telegram code is one however a phone writes it, and words with hyphens are words', () => {
    for (const code of ['ABCD-EFGH-JK23', 'abcd-efgh-jk23', 'code ABCD\u2011EFGH\u2011JK23.', 'ABCD-EFGH-JKLM']) expect(holdsLinkCode(code)).toBe(true); for (const words of ['this-that-them', 'ABCD-EFGH', '2026-12-24', 'eip155-8453-base', '0x5555-5555']) expect(holdsLinkCode(words)).toBe(false);
  });
  it('a contact is masked by the name a message had for them, with the number it had, and one that is gone is nobody', () => {
    const [ana] = BOOK, named = contactsNamed('pay Ana', BOOK); expect(named).toEqual([{ id: 'a', label: 'Ana' }]); const zoe = { ...ana!, label: 'Zoe' }, bob = { ...ana!, id: 'b', label: 'Bob', address: `0x${'4'.repeat(40)}` };
    const heard = (recipients: readonly SavedRecipient[], state = withContactsNamed({ ...emptyConversation(), transcript: [{ role: 'user', text: 'pay Bob and Ana', agent: true }] }, [{ id: 'b', label: 'Bob' }, ...named], recipients)) => { const start = startTurn(state, 'send 5 USDC on Base', { ...PUBLIC, recipients }); if (start.kind !== 'REMOTE') throw new Error('expected a request'); return start; };
    expect(heard([zoe, bob]).agentRequest!.messages[0]!.text).toBe('pay [#1] and [#2]'); expect(heard([]).agentRequest!.messages[0]!.text).toBe('pay [#1] and [#2]');
    const paid = (recipients: readonly SavedRecipient[], ref: string) => finishAgentTurn(heard(recipients).turn, answer([steps(send({ recipientRef: ref }))]), { ...PUBLIC, recipients }).reply;
    expect(JSON.stringify(paid([zoe], '#2').command ?? null)).toContain(ANA); expect(paid([zoe], '#1').command).toBeUndefined();
  });
});
