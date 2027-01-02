// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: a chat channel with the agent. What the person types is the model's to read; what stays before it is an exact command, a pressed or exactly typed option, a value under
 * FloFi's own open question, a secret, a private operation and a code. One turn may ask FloFi for several things: they are done in order, one of them at most is a proposal, and everything of the account is a
 * link. The model is scripted (its calls are read by the readers the server uses, so nothing here says what a live model understands); balances, Guardians and tokens are invented.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readAutomationHandoff } from '../../domain/automation-link';
import { readAccountCall, type AccountToolName } from '../../domain/account-actions';
import { readAutomationCall } from '../../domain/automation-rules';
import type { CopilotAgentRequest, CopilotAgentResult, SurfaceAsk } from '../../domain/copilot-agent';
import { act } from '../../domain/copilot-session.test-harness';
import { GUARDIANS_PAGE, readGuardianLink } from '../../domain/guardian-link';
import { readGuardianCall } from '../../domain/guardian-spec';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../../domain/intelligence/intelligence.test-harness';
import { marketAskKey, type CopilotMarketFacts, type MarketDiscoveryView } from '../../domain/market-intelligence-chat';
import { setActiveNetworkScope } from '../../domain/network-scope';
import type { SnapshotWallet } from '../../domain/portfolio-snapshot';
import { answerYieldRead, yieldReadKey } from '../../domain/yield-chat';
import { workflowCall } from '../../server/copilot-agent';
import { guidedCall } from '../../server/copilot-guided-tools';
import { EVM_A, guardianRule, guardiansView, guardianView, NOW as AT, reading, report, target } from '../../test-utils/guardian-fixture';
import { FIXTURE_EVM, FIXTURE_OTHER_EVM, FIXTURE_SOLANA, fixtureSnapshot } from '../../test-utils/portfolio-snapshot-fixture';
import { yieldFixture } from '../../test-utils/yield-chat-fixture';
import { decideTurn, freshState, MAX_STATE_BYTES, parseState, type ChannelAgent, type ChannelState, type TurnDecision } from './conversation.ts';
import { outputSafe, pageLink } from './delivery.ts';
import type { TelegramPortfolio } from './portfolio.ts';
import type { InboundContent } from './types.ts';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
afterEach(() => { vi.useRealTimers(); });

type Raw = Record<string, unknown>;
type Answer = Extract<CopilotAgentResult, { ok: true }>;
// ── The model's calls, each read as the server reads it ──────────────────────────────────────────────────────────────────────────────────
const portfolio = (asked: Raw = { ask: 'TOTAL' }) => ({ kind: 'PORTFOLIO', asked }) as unknown as SurfaceAsk;
const earning = (scope: Raw = {}) => ({ kind: 'EARNING', asked: scope }) as unknown as SurfaceAsk;
const automations = (args: Raw): SurfaceAsk => { const read = readAutomationCall(args, Date.parse(AT)); if (!read.ok) throw new Error(`${read.code} ${read.field}: ${read.detail}`); return { kind: 'AUTOMATIONS', asked: read.call }; };
const guardians = (args: Raw): SurfaceAsk => { const read = readGuardianCall(args); if (!read.ok) throw new Error(`${read.code} ${read.field}`); return { kind: 'GUARDIANS', asked: read.call }; };
const guided = (args: Raw): SurfaceAsk => { const read = guidedCall(JSON.stringify(args), 'TELEGRAM'); if (!read.ok) throw new Error(JSON.stringify(read.output)); return { kind: 'GUIDED', asked: read.asked }; };
const account = (tool: AccountToolName, args: Raw): SurfaceAsk => { const read = readAccountCall(tool, args); if (!read.ok) throw new Error(read.detail); return { kind: 'ACCOUNT', asked: read.call }; };
const plan = (args: Raw, name = 'propose_workflow_steps'): Pick<Answer, 'intent' | 'typed'> => {
  const read = workflowCall(name, JSON.stringify({ language: 'EN', ...args }), null); if (!read?.ok || read.terminal.kind !== 'INTENT') throw new Error(JSON.stringify(read));
  return { intent: read.terminal.intent, ...read.terminal.typed ? { typed: read.terminal.typed } : {} };
};
const swap = (fields: Raw = {}) => plan({ actions: [act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '10', ...fields })] }), bridge = (more: Raw = {}) => plan({ actions: [act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'USDC', amount: '5' })], ...more });
const alert = (asset: string, side: string, value: string, more: Raw = {}) => ({ kind: 'CONDITION', condition: { root: 'c1', nodes: [{ id: 'c1', type: 'COMPARE', metric: 'PRICE', side, value, about: { type: 'ASSET', asset } }] }, ...more });
const propose = (...rules: readonly Raw[]) => automations({ op: 'PROPOSE', rules });
/** An alert on a name two contracts of Base have. */
const whichWif = () => propose({ kind: 'CONDITION', condition: { root: 'c1', nodes: [{ id: 'c1', type: 'COMPARE', metric: 'PRICE', side: 'GT', value: '2', about: { type: 'ASSET', asset: 'WIF', network: 'base' } }] } });
const says = (text: string, more: Partial<Answer> = {}): Answer => ({ ok: true, text, intent: null, lifecycle: null, ...more }), asks = (...list: readonly SurfaceAsk[]): Answer => says('', { asks: list });
const BUSY: CopilotAgentResult = { ok: false, code: 'COPILOT_BUSY' }, BTC = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', ANA = '0x3333333333333333333333333333333333333333';

// ── A chat ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const loan = guardianRule(EVM_A, 'b', guardianView('LENDING', { attention: 'ALERT', report: report([target({ alerted: true, readings: [reading('HEALTH_FACTOR', '1.4213', 'TRUE')] })]) }));
/** What no model may read of the person: the figures, names and addresses of the invented account. */
const PRIVATE = /7[,.]?162|5[,.]?662|1[,.]?500(?!\d)|2[,.]?162|5[,.]?112|cbBTC|1[.,]42|1\.4213|My loan|0xa1a1|0x1111|7xKX/;
const WIF = '0x' + 'f1'.repeat(20), WIF_TOO = '0x' + 'f2'.repeat(20);
/** A token search: two contracts called WIF on Base, and nothing by any other name. */
const found = (query: string, chain: string) => ({ mode: 'search', outcome: 'OK', coverage: {}, counts: {}, retrievedAt: AT, rows: query.toUpperCase() !== 'WIF' || chain !== 'eip155:8453' ? [] : [WIF, WIF_TOO].map(address => ({
  token: { chain, address, symbol: 'WIF', name: 'wif.example', decimals: 18 }, pool: { address: '0x' + '12'.repeat(20), name: 'WIF / USDC', dex: 'uniswap-v3' }, liquidityUsd: 1, volume24hUsd: 1, priceChange24h: 0, fdvUsd: null, marketCapUsd: null, ageHours: 1 })) }) as unknown as MarketDiscoveryView;
type Options = { language?: 'EN' | 'PT'; surface?: 'TELEGRAM' | 'WHATSAPP'; grant?: 'NONE' | 'NOT_HERE'; agent?: boolean; cloak?: boolean; /** The public yield markets are read here (invented rates). */ yields?: boolean; /** The reply language they saved. */ learning?: 'EN' | 'PT'; /** How many balance reads fail before one answers: a request with no network is then asked for one, as FloFi asks when it cannot see where the money is. */ unread?: number };
function chat({ language = 'EN', surface = 'TELEGRAM', grant, agent = true, cloak = false, yields = false, learning, unread = 0 }: Options = {}) {
  const requests: CopilotAgentRequest[] = [], searched: string[] = [], snapshot = vi.fn(async (wallets: readonly SnapshotWallet[]) => ({ ok: true as const, snapshot: fixtureSnapshot({ wallets }) })), view = vi.fn(async () => ({ ok: true as const, value: guardiansView([loan]) }));
  const access = { tag: 'grant-one', wallets: [{ namespace: 'eip155', address: FIXTURE_EVM }, { namespace: 'solana', address: FIXTURE_SOLANA }, { namespace: 'eip155', address: FIXTURE_OTHER_EVM }], port: { balances: vi.fn(), snapshot }, guardians: { view, histories: async () => [] } } as unknown as TelegramPortfolio;
  for (let failed = 0; failed < unread; failed++) snapshot.mockResolvedValueOnce({ ok: false, code: 'PORTFOLIO_UNAVAILABLE' } as never);
  let state: ChannelState = { ...freshState(language), greeted: true }, clock = Date.parse(AT), script: CopilotAgentResult[] = [];
  const model: ChannelAgent = async request => { requests.push(request); const next = script.shift(); if (!next) throw new Error('unexpected model call'); return next; };
  const turn = async (content: InboundContent, answers: readonly CopilotAgentResult[]) => {
    clock += 7_000; script = [...answers];
    const decided: TurnDecision = await decideTurn({ content, state, optedOut: false, interpret: async () => ({ ok: false, code: 'COPILOT_UNAVAILABLE' }), ...agent ? { agent: model } : {}, now: () => clock, support: 'support@flofi.test', privacy: 'https://flofi.test/privacy', surface,
      ...yields ? { yields: async (read, before = []) => [...before, { key: yieldReadKey(read), answer: await answerYieldRead(yieldFixture(), read) }] } : {}, ...cloak ? { cloakHandoff: 'https://flofi.test' } : {}, ...learning ? { learning: { memory: 'AVAILABLE' as const, owner: null, private: [], global: [], globalVersion: null, language: learning } } : {}, ...grant === 'NOT_HERE' ? {} : { portfolio: grant === 'NONE' ? null : access },
      market: async (read, facts): Promise<CopilotMarketFacts> => { if (read.kind !== 'DISCOVER') return facts ?? {}; searched.push(read.ask.query!); return { ...facts, discoveries: [...facts?.discoveries ?? [], ...(read.ask.chains ?? [read.ask.chain!]).map(chain => {
        const { chains: _chains, ...ask } = read.ask; void _chains; return { key: marketAskKey({ ...ask, chain }), view: found(read.ask.query!, chain) }; })] }; } });
    expect(script, 'every scripted answer was asked for').toEqual([]);
    state = parseState(JSON.stringify(decided.state), language);
    const all = [...decided.replies, ...decided.after ?? []];
    // Whatever the turn did, its messages fit the channel, and every link is a page of FloFi's own.
    for (const reply of all) { expect(reply.text.length).toBeLessThanOrEqual(4_096); expect(reply.link === null || pageLink(reply.link.url), reply.link?.url).toBe(true); expect(outputSafe({ ...reply, link: null }, 'https://flofi.test')).toBe(true); }
    return { ...decided, texts: decided.replies.map(reply => reply.text), text: all.map(reply => reply.text).join('\n'), links: all.flatMap(reply => reply.link?.url ?? []), choices: all.flatMap(reply => reply.choices) };
  };
  return { requests, searched, snapshot, view, say: (text: string, ...answers: readonly CopilotAgentResult[]) => turn({ kind: 'TEXT', text }, answers), tap: (id: string, ...answers: readonly CopilotAgentResult[]) => turn({ kind: 'CHOICE', id, label: id }, answers),
    get state() { return state; }, set state(value: ChannelState) { state = value; }, history: () => ((state.copilot as { transcript?: { role: string; text: string }[] } | null)?.transcript ?? []) };
}
const handoffs = (links: readonly string[]) => links.map(link => readAutomationHandoff(link.slice('/app/automations'.length)));

describe('several things in one message', () => {
  it('are done in the order they were asked, as one answer that leaves only under the grant, and the model reads nothing of it', async () => {
    const c = chat(), out = await c.say('my balance, my guardians, and warn me if ETH drops under 3000 or BTC passes 200000. what is an oracle?',
      { ...asks(portfolio(), guardians({ op: 'LIST' }), propose(alert('ETH', 'LT', '3000'), alert('BTC', 'GT', '200000'))), text: 'An oracle brings prices on chain.' });
    expect(out).toMatchObject({ action: 'REPLY', outcome: 'PORTFOLIO_READ', privateReport: true, command: null });
    const at = ['An oracle brings prices on chain.', 'You have $7,162.00', 'My loan · Monitoring', 'If the ETH price is below $3,000.', 'If the BTC price is above $200,000.'].map(said => out.text.indexOf(said)); expect(at.every(index => index >= 0)).toBe(true); expect(at).toEqual([...at].sort((a, b) => a - b));
    // One link for each thing that has one: each automation opens its own form, filled in.
    expect(out.links).toHaveLength(3); expect(out.links[0]).toBe('/app/agents'); expect(handoffs(out.links.slice(1))).toMatchObject([{ input: { kind: 'PRICE_TRIGGER', action: null } }, { input: { kind: 'PRICE_TRIGGER', action: null } }]);
    expect([c.snapshot.mock.calls.length, c.view.mock.calls.length]).toEqual([1, 1]);
    // The message is in the history once, with one line for each thing, and none of them says what is theirs.
    expect(c.history().map(entry => entry.role)).toEqual(['user', 'assistant', 'assistant', 'assistant', 'assistant']); expect(JSON.stringify(c.state)).not.toMatch(PRIVATE);
    await c.say('ok, make the ETH one 2800', { ...asks(automations({ op: 'PROPOSE', replaces: true, rules: [alert('ETH', 'LT', '2800')] })) }); expect(JSON.stringify(c.requests)).not.toMatch(PRIVATE);
    // One content-free record for each.
    expect([out.metrics, ...out.moreMetrics ?? []].map(record => record!.interpreted)).toEqual(['TEXT', 'PORTFOLIO', 'GUARDIANS', 'AUTOMATIONS']);
  });
  it('the proposal is one step among them: what was asked before it is said before, and the rest after it', async () => {
    const c = chat(), out = await c.say('quanto eu tenho? troca 10 USDC por ETH na Base, avisa se o BTC passar de 200000 e me diz o que é slippage', { ...swap(), ok: true, lifecycle: null, text: 'Slippage é a diferença de preço.', intentAt: 1, asks: [portfolio(), propose(alert('BTC', 'GT', '200000'))] });
    expect(out).toMatchObject({ action: 'PROPOSE', outcome: 'PROPOSED_INTERPRETED', aiInterpreted: true, privateReport: true }); expect(out.command).toMatchObject({ type: 'ADD_CRYPTO_ACTION' });
    expect(out.texts).toHaveLength(1); expect(out.texts[0]).toMatch(/^Slippage é a diferença de preço\.\n\nVocê tem US\$ 7\.162,00/); expect(out.after!.map(reply => reply.text.split('\n')[0])).toEqual(['Se o preço de BTC está acima de $200.000.']);
    expect(c.state.pending).toEqual(out.command);
    // The link is not the last thing that was said, so a "yes" is the model's to read.
    expect((await c.say('sim', says('Abra o link para assinar.'))).text).toBe('Abra o link para assinar.');
  });
  it('what the model writes comes first, so the link is the last thing said and a "yes" is about it, and an answer said beside a corrected call is not said again', async () => {
    const c = chat(), out = await c.say('swap 10 USDC to ETH on Base, and what is slippage?', { ...says('Slippage is a price gap.'), ...swap() }); expect([out.action, out.texts, out.after]).toEqual(['PROPOSE', ['Slippage is a price gap.'], undefined]);
    expect(await c.say('yes')).toMatchObject({ outcome: 'AUTHORIZATION_REFUSED', command: null }); expect(c.requests).toHaveLength(1); expect(c.history().slice(0, 3).map(entry => entry.role)).toEqual(['user', 'assistant', 'assistant']);
    // FloFi's question after the words is the one a network's name alone answers.
    const asked = chat({ unread: 1 }), question = await asked.say('swap 10 USDC to ETH, and what is Base?', { ...says('Base is a rollup.'), ...swap({ network: null }) }); expect(question.texts).toEqual(['Base is a rollup.', 'Swap 10 USDC for ETH. On which network?\nBalance not checked.']);
    expect((await asked.say('Base')).action).toBe('PROPOSE'); expect(asked.requests).toHaveLength(1);
    const wrong = propose({ kind: 'CONDITION', condition: { root: 'c1', nodes: [{ id: 'c1', type: 'COMPARE', metric: 'PRICE', side: 'GT', value: '2', about: { type: 'ASSET', asset: 'NOPE', network: 'base' } }] } });
    const again = await chat().say('what is an oracle? and warn me when nope passes 2', { ...asks(wrong), text: 'It brings prices on chain.' }, { ...asks(propose(alert('ETH', 'GT', '2'))), text: 'An oracle brings prices on chain. I used ETH.' });
    expect(again.texts).toHaveLength(2); expect(again.texts[0]).toBe('It brings prices on chain.'); expect(again.texts[1]).toMatch(/^If the ETH price is above \$2\./);
    // Words only the corrected answer has are shown.
    expect((await chat().say('warn me when nope passes 2', asks(wrong), { ...asks(propose(alert('ETH', 'GT', '2'))), text: 'I read it as ETH.' })).texts[0]).toBe('I read it as ETH.');
  });
  it('only one thing is prepared in a turn: a second is said not to be done, and changes nothing', async () => {
    const c = chat(), first = await c.say(`send 0.001 BTC to ${BTC} and swap 10 USDC to ETH on Base`, { ...swap(), ok: true, lifecycle: null, text: '', intentAt: 1, asks: [guided({ action: 'BITCOIN_SEND', amount: '0.001', amountUnit: 'BTC', recipient: BTC })] });
    expect(first).toMatchObject({ action: 'PROPOSE', command: { type: 'ADD_RH_TRANSFER' } }); expect(first.after!.map(reply => reply.text)).toEqual(['I prepare one thing at a time. Ask for the rest after this.']); expect(c.state.pending).toEqual(first.command);
    const other = chat({ language: 'PT' }), second = await other.say('troca 10 USDC por ETH na Base e converte vinte mil sats em USDC na Base', { ...swap(), ok: true, lifecycle: null, text: '', intentAt: 0, asks: [guided({ action: 'BITCOIN_CONVERT', asset: 'USDC', network: 'BASE', amount: '20000', amountUnit: 'SATS', amountSaid: 'vinte mil sats' })] });
    expect(second).toMatchObject({ action: 'PROPOSE', command: { type: 'ADD_CRYPTO_ACTION' } }); expect(second.after!.map(reply => reply.text)).toEqual(['Eu preparo uma coisa por vez. Peça o resto depois desta.']); expect(other.state.pending).toEqual(second.command);
  });
  it('two questions of one turn have their own buttons: one pressed under a message answers that message, and a number answers the last question', async () => {
    const ask = async () => { const c = chat({ unread: 1 }), out = await c.say('warn me if WIF on Base passes 2, and swap 10 USDC to ETH', { ...swap({ network: null }), ok: true, lifecycle: null, text: '', intentAt: 1, asks: [whichWif()] }); return { c, tokens: out.replies.find(reply => reply.choices[0]?.label.startsWith('WIF'))!.choices, networks: out.replies.at(-1)!.choices, ids: out.choices.map(choice => choice.id) }; };
    const { c, tokens, networks, ids } = await ask(); expect(tokens).toHaveLength(2); expect(networks.map(choice => choice.label)).toContain('Base'); expect(new Set(ids).size).toBe(ids.length);
    const picked = await c.tap(tokens[1]!.id); expect(picked).toMatchObject({ outcome: 'COPILOT_AUTOMATION_PROPOSAL', command: null }); expect(handoffs(picked.links)[0]).toMatchObject({ input: { expression: { root: { subject: { token: { network: 'base', mint: WIF_TOO } } } } } });
    // The swap is still waiting for its network, and the button under that question is the one that answers it. Pressed first, it leaves the other question, whose button then does nothing else.
    const other = await ask(); expect((await other.c.tap(other.networks.find(choice => choice.label === 'Base')!.id)).action).toBe('PROPOSE'); expect(await other.c.tap(other.tokens[1]!.id)).toMatchObject({ outcome: 'CHOICE_CLOSED', command: null });
    const swapped = await c.tap(networks.find(choice => choice.label === 'Base')!.id); expect(swapped).toMatchObject({ action: 'PROPOSE', command: { type: 'ADD_CRYPTO_ACTION' } }); expect(c.requests).toHaveLength(1);
    const typed = await ask(), at = typed.networks.findIndex(choice => choice.label === 'Base'), byNumber = await typed.c.say(String(at + 1)); expect(byNumber.action).toBe('PROPOSE'); expect(JSON.stringify(byNumber.command)).toContain('base'); expect(typed.c.requests).toHaveLength(1);
  });
  it('what FloFi read and the person did not write is said before the approval, whose picture has a short caption without it', async () => {
    for (const [language, text, fields, said] of [['EN', 'I want to swap 50 USDC to FOOBAR on Base', { outputAsset: 'DAI', amount: '50' }, "DAI is FloFi's reading of the conversation, not a token you named. Check it before you apply."],
      ['PT', 'quero trocar 50 USDC por ETH', { network: 'ARBITRUM', amount: '50' }, 'A rede é a leitura que a FloFi fez da conversa, não uma rede citada no seu último pedido. Confira antes de aplicar.']] as const) {
      const out = await chat({ language }).say(text, { ...says(''), ...plan({ language, actions: [act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', ...fields as Raw })] }) }); expect(out.action, text).toBe('PROPOSE'); expect(out.texts, text).toEqual([said]); expect(out.notes, text).not.toContain(said);
    }
    // Of two protocols they named, the one that is not used.
    const both = await chat().say('deposit 100 USDC on Kamino or Jupiter Lend, whichever pays more', { ...says(''), ...plan({ actions: [act.lending('SUPPLY', { protocol: 'KAMINO_LEND', network: 'SOLANA', asset: 'USDC', amount: '100' })] }) }); expect([both.action, both.texts]).toEqual(['PROPOSE', ['You also named Jupiter Lend. This step uses Kamino Lend.']]);
    // An address from an earlier message, and an amount said in words, in one message before the link.
    const c = chat(); await c.say(`my other wallet is ${ANA}`, says('Noted.')); const sent = await c.say('send ten thousand USDC there, on Base', { ...says(''), ...plan({ actions: [act.transfer({ network: 'BASE', asset: 'USDC', amount: '10000', amountSaid: 'ten thousand', recipient: ANA })] }) });
    expect(sent.action).toBe('PROPOSE'); expect(sent.texts).toHaveLength(1); expect(sent.texts[0]!.split('\n').sort()).toEqual(['The destination address comes from an earlier message of yours in this conversation. Check it before you apply.', '“ten thousand” → 10,000 USDC']);
  });
  it('what their own assets could earn leaves only under the grant while a question of FloFi\'s is open too', async () => {
    const c = chat({ yields: true, unread: 1 }); await c.say('swap 10 USDC to ETH', { ...says(''), ...swap({ network: null }) }); const out = await c.say('what could my tokens earn?', asks(earning()));
    expect(out.text).toMatch(/4\.12/); expect(out).toMatchObject({ action: 'REPLY', command: null, privateReport: true }); expect((c.state.copilot as { draft: unknown }).draft).not.toBeNull();
    // The public markets are nobody's.
    const none = chat({ yields: true, grant: 'NONE' }), refused = await none.say('what could my tokens earn?', asks(earning())); expect(refused.outcome).toBe('PORTFOLIO_CONSENT_REQUIRED'); expect(refused.privateReport).toBeUndefined();
  });
  it('a call the server did not run is said, once', async () => {
    const out = await chat().say('my balance and seven other things', { ...asks(portfolio()), notRun: 2 }); expect(out.text).toContain('You have $7,162.00'); expect(out.text.match(/The rest was not done\./g)).toHaveLength(1);
  });
  it('what the account keeps is never done from a chat, whatever a call says: the answer is the page', async () => {
    const c = chat(), out = await c.say(`save ${ANA} as Ana, forget my wallet and delete my Monday plan`, asks(account('manage_recipients', { op: 'SAVE', label: 'Ana', address: ANA }), account('manage_wallets', { op: 'REMOVE', ref: '1' }), account('manage_plans', { op: 'DELETE', ref: 'Monday' })));
    expect(out).toMatchObject({ action: 'REPLY', outcome: 'ACCOUNT_LINK', command: null }); expect(out.links).toEqual(['/app/credentials', '/app/workflows']); expect(new Set(out.texts)).toEqual(new Set(['Your account is in the FloFi app: see it and change it there.'])); expect(c.state.pending).toBeNull();
  });
});

describe('automations', () => {
  it('a new one is FloFi\'s sentence and its own link; what a link cannot carry is said, to be set in the form', async () => {
    // The end they name is read against today, so today is the day of this chat.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(AT) });
    const c = chat({ language: 'PT' }), out = await c.say('me avisa se o ETH cair de 3000, no máximo 3 vezes por semana, até 31 de março', asks(propose(alert('ETH', 'LT', '3000', { limits: { times: '3', timesPer: 'WEEK', until: '2027-03-31' } }))));
    expect(out).toMatchObject({ outcome: 'COPILOT_AUTOMATION_PROPOSAL', command: null }); expect(out.texts).toHaveLength(1);
    expect(out.text).toMatch(/^Se o preço de ETH está abaixo de \$3\.000\.\n[\s\S]*\nDefina no formulário: no máximo 3 vezes por semana, até qua\., 31 de mar\., 23:59 \(seu fuso\)\.\nRevise e crie no FloFi\.$/);
    // The form opens with the rest: a limit nobody set there is never written as if it were.
    expect(handoffs(out.links)[0]).toMatchObject({ complete: true, input: { limits: { maxOccurrencesPerPeriod: null }, expiresAt: null } });
    // A number that is not in their messages is said beside it.
    expect((await c.say('troca isso por três mil e pouco', asks(automations({ op: 'PROPOSE', replaces: true, rules: [alert('ETH', 'LT', '3100')] })))).text).toContain('$3.100');
  });
  it('the most a sale may use is asked in what it sells when it was said in dollars, and is said with its unit when it is known', async () => {
    const sale = (amount: string) => asks(propose(alert('ETH', 'GT', '4000', { trade: { side: 'SELL', asset: 'ETH', network: 'base', amount: '0.2', spend: 'ETH' }, limits: { amount, amountPer: 'WEEK' } })));
    // The model is told once, keeps its call, and the person gets FloFi's own question.
    const c = chat(), asked = await c.say('when ETH goes above 4000, sell 0.2 ETH on Base, at most 500 dollars a week', sale('500'), sale('500'), sale('500')); expect(asked.text).toContain('The limit of a sale is in ETH, what it sells. How much ETH per week, at most?'); expect(asked.links).toEqual([]);
    const said = await c.say('0.5 ETH', sale('0.5')); expect(said.outcome).toBe('COPILOT_AUTOMATION_PROPOSAL'); expect(said.text).toContain('Set in the form: at most 0.5 ETH a week.');
  });
  it('one that no link can hold is written in the form, and that is said', async () => {
    const out = await chat().say(`buy 20 USDC of BTC every Monday at 9 to ${BTC}`, asks(automations({ op: 'PROPOSE', rules: [{ kind: 'RECURRING_TRADE', schedule: { frequency: 'WEEKLY', weekday: 'MON', time: '09:00' }, trade: { side: 'BUY', asset: 'BTC', network: 'base', amount: '20', spend: 'USDC', quote: 'USDC', recipient: BTC } }] })));
    expect(out.outcome).toBe('COPILOT_AUTOMATION_PROPOSAL'); expect(out.links).toEqual(['/app/automations']); expect(out.text).toMatch(/a purchase of BTC with 20 USDC on Base, every week on Monday at 09:00[\s\S]*\nCreate it in FloFi: a link cannot carry this one, so write it in the form\.$/);
  });
  it('a saved one is seen and changed on its page: nothing is done here, and several requests about them are one answer', async () => {
    for (const [language, op, more, said] of [['EN', 'LIST', {}, 'Your saved automations are in FloFi, on the Automations page.'], ['PT', 'PAUSE', { asset: 'ETH' }, 'Uma automação salva é alterada no FloFi, na página Automações. Ela fica como está até lá.'],
      ['EN', 'ARCHIVE', {}, 'A saved automation is changed in FloFi, on the Automations page. It stays as it is until then.'], ['PT', 'PENDING', {}, 'O que espera por você está no FloFi, na página Automações.'], ['PT', 'WHY_NOT_RUN', {}, 'Suas automações salvas estão no FloFi, na página Automações.']] as const) {
      const c = chat({ language }), out = await c.say(language === 'PT' ? 'mexe nas minhas automações' : 'do that to my automations', asks(automations({ op, target: more }))); expect(out, op).toMatchObject({ outcome: 'AUTOMATIONS_LINK', command: null }); expect([out.text, out.links], op).toEqual([said, ['/app/automations']]); expect(c.history().at(-1)!.text).toContain('Nothing changed here');
    }
    // How strategies did is on the Agents page: a link, and no figure in this chat.
    for (const [language, said] of [['EN', 'How your strategies did is in FloFi, on the Agents page.'], ['PT', 'O resultado das suas estratégias está no FloFi, na página Agentes.']] as const) { const c = chat({ language }), out = await c.say(language === 'PT' ? 'qual foi o desempenho da minha estratégia de ETH?' : 'how did my ETH strategy do?', asks(automations({ op: 'PERFORMANCE', target: { asset: 'ETH' } }))); expect([out.outcome, out.text, out.links]).toEqual(['AUTOMATIONS_LINK', said, ['/app/agents#strategies']]); expect(c.history().at(-1)!.text).toContain('a link to the results of their strategies'); }
    const both = await chat().say('how did my ETH strategy do, and pause the BTC one', asks(automations({ op: 'PERFORMANCE', target: { asset: 'ETH' } }), automations({ op: 'PAUSE', target: { asset: 'BTC' } }))); expect(both.texts).toHaveLength(2); expect(both.links).toEqual(['/app/agents#strategies', '/app/automations']);
    const change = await chat().say('pause the ETH one and make the BTC one 210000', asks(automations({ op: 'PAUSE', target: { asset: 'ETH' } }), automations({ op: 'CHANGE', target: { asset: 'BTC' }, changes: [{ type: 'VALUE', op: 'SET', value: '210000' }] }))); expect(change.texts).toHaveLength(1);
  });
  it('one that was proposed is dropped by its place: the answer names it and says what its link still does, and the ones left keep their order', async () => {
    const open = (c: ReturnType<typeof chat>) => ((c.state.copilot as { proposals?: { input: { name: string } }[] }).proposals ?? []).map(item => JSON.stringify(item.input)), two = propose(alert('ETH', 'LT', '3000'), alert('BTC', 'GT', '200000')), drop = (...places: readonly string[]) => automations({ op: 'DISMISS', places });
    const c = chat(); await c.say('warn me if ETH drops under 3000 or BTC passes 200000', asks(two)); expect(open(c)).toHaveLength(2);
    const out = await c.say('drop the first one', asks(drop('1'))); expect(out).toMatchObject({ action: 'REPLY', outcome: 'COPILOT_ANSWER', command: null, links: ['/app/automations'] });
    expect(out.texts).toEqual(['Proposal dropped.\nIf the ETH price is below $3,000.\nIts link still opens the form. If you already created it, end it on the Automations page.']); expect(open(c)).toHaveLength(1); expect(open(c)[0]).toContain('200000');
    // The history says which one, and not that it was never created: the chat has no way to know.
    expect(c.history().at(-1)!.text).toBe('Flofi dropped this proposed automation from the conversation, as the user asked: if the ETH price is below $3,000. Alert only. The user may have created it in the FloFi app: that is not known here.');
    // "Make it 210000" is about the one that is left.
    expect((await c.say('make it 210000', asks(automations({ op: 'PROPOSE', replaces: true, rules: [alert('BTC', 'GT', '210000')] })))).text).toContain('$210,000'); expect(open(c)).toHaveLength(1);
    const pt = chat({ language: 'PT' }); await pt.say('me avisa se o ETH cair de 3000 ou o BTC passar de 200000', asks(two)); const both = await pt.say('cancela os dois alertas', asks(drop('ALL')));
    expect(both.texts).toEqual(['Propostas descartadas:\n1. Se o preço de ETH está abaixo de $3.000.\n2. Se o preço de BTC está acima de $200.000.\nOs links delas ainda abrem o formulário. Se você já criou alguma, encerre na página Automações.']); expect(open(pt)).toEqual([]);
    // A purchase on a schedule is named by what it does and when.
    const weekly = chat(); await weekly.say('buy 20 USDC of ETH on Base every Monday at 9', asks(automations({ op: 'PROPOSE', rules: [{ kind: 'RECURRING_TRADE', schedule: { frequency: 'WEEKLY', weekday: 'MON', time: '09:00' }, trade: { side: 'BUY', asset: 'ETH', network: 'base', amount: '20', spend: 'USDC', quote: 'USDC' } }] })));
    expect((await weekly.say('forget it', asks(drop('1')))).text).toMatch(/^Proposal dropped\.\nA purchase of ETH with 20 USDC on Base, every week on Monday at 09:00/);
    // FloFi's own question about something else is still open after it, and still said to be.
    const asking = chat({ unread: 1 }); await asking.say('warn me if ETH drops under 3000', asks(propose(alert('ETH', 'LT', '3000')))); await asking.say('swap 10 USDC to ETH', { ...says(''), ...swap({ network: null }) }); const aside = await asking.say('and drop that alert', asks(drop('1')));
    expect(aside.text).toMatch(/^Proposal dropped\.[\s\S]*Automations page\.\n[\s\S]*network/i); expect((asking.state.copilot as { draft: unknown }).draft).not.toBeNull(); expect(asking.history().at(-1)!.text).toContain('that is not known here');
    // The same message may ask for more, and an approval that is open is another thing altogether.
    const mixed = chat(); await mixed.say('10 USDC to ETH on Base, and warn me if ETH drops under 3000', { ...says(''), ...swap(), intentAt: 0, asks: [propose(alert('ETH', 'LT', '3000'))] }); const pending = mixed.state.pending; const more = await mixed.say('forget the alert, how much do I have?', asks(drop('1'), portfolio()));
    expect(more.texts[0]).toMatch(/^Proposal dropped\./); expect(more.text).toContain('You have $7,162.00'); expect(mixed.state.pending).toEqual(pending); expect(pending).not.toBeNull();
  });
  it('a place that is not there drops nothing: the model hears what there is, and one it cannot mean is said', async () => {
    const c = chat(); await c.say('warn me if ETH drops under 3000', asks(propose(alert('ETH', 'LT', '3000')))); const out = await c.say('cancel the third one', asks(automations({ op: 'DISMISS', places: ['3'] })), BUSY);
    expect(c.requests.at(-1)!.engine!.text).toContain('Nothing was dismissed'); expect(out.text).toBe('Only one automation is waiting to be created.'); expect((c.state.copilot as { proposals: unknown[] }).proposals).toHaveLength(1);
    // One that was created is a saved automation, and its page is where it ends.
    const saved = chat(), ended = await saved.say('cancel my ETH alert', asks(automations({ op: 'DISMISS', places: ['1'] })), asks(automations({ op: 'ARCHIVE', target: { asset: 'ETH' } }))); expect(ended).toMatchObject({ outcome: 'AUTOMATIONS_LINK', links: ['/app/automations'] });
  });
  it('which token a name means is a choice of buttons, read here and never by the model, and it lasts until something else is said', async () => {
    const ask = async () => { const c = chat({ language: 'PT' }), out = await c.say('me avisa se o WIF na Base passar de 2 dólares', asks(propose({ kind: 'CONDITION', condition: { root: 'c1', nodes: [{ id: 'c1', type: 'COMPARE', metric: 'PRICE', side: 'GT', value: '2', about: { type: 'ASSET', asset: 'WIF', network: 'base' } }] } }))); return { c, out }; };
    const { c, out } = await ask(); expect(out.outcome).toBe('COPILOT_ANSWER'); expect(c.searched).toEqual(['WIF']); expect(out.choices.map(choice => choice.label)).toEqual(['WIF · Base · 0xf1f1…f1f1', 'WIF · Base · 0xf2f2…f2f2']);
    // A name whoever listed the token wrote is no link in FloFi's own message.
    expect(out.text).not.toContain('wif.example');
    const picked = await c.tap(out.choices[1]!.id); expect(picked.outcome).toBe('COPILOT_AUTOMATION_PROPOSAL'); expect(handoffs(picked.links)[0]).toMatchObject({ input: { expression: { root: { subject: { token: { network: 'base', mint: WIF_TOO } } } } } }); expect(c.requests).toHaveLength(1);
    // By its number, and by its text as it was written.
    const second = await ask(); expect(handoffs((await second.c.say('1')).links)[0]).toMatchObject({ input: { expression: { root: { subject: { token: { mint: WIF } } } } } });
    const third = await ask(); expect((await third.c.say(third.out.choices[0]!.label)).outcome).toBe('COPILOT_AUTOMATION_PROPOSAL');
    // Anything else is the model's, and the choice is over: its button is not taken for the next question.
    const left = await ask(); expect((await left.c.say('deixa, o que é WIF?', says('É um token.'))).text).toBe('É um token.'); expect(await left.c.tap(left.out.choices[0]!.id)).toMatchObject({ outcome: 'CHOICE_CLOSED', command: null });
  });
  it('one FloFi cannot read goes back to the model once, and its corrected call is done in its place, the rest of the message included', async () => {
    const wrong = propose({ kind: 'CONDITION', condition: { root: 'c1', nodes: [{ id: 'c1', type: 'COMPARE', metric: 'PRICE', side: 'GT', value: '2', about: { type: 'ASSET', asset: 'NOPE', network: 'base' } }] } });
    const c = chat(), out = await c.say('warn me when nope passes 2, and show my balance', asks(wrong, portfolio()), asks(propose(alert('ETH', 'GT', '2'))));
    expect(c.requests[1]!.engine).toMatchObject({ intent: { kind: 'AUTOMATIONS' }, outcome: 'CLARIFICATION', final: false }); expect(c.requests[1]!.engine!.text).toContain('TOKEN_NOT_FOUND');
    expect(out.texts[0]).toContain('If the ETH price is above $2.'); expect(out.texts.at(-1)).toContain('You have $7,162.00');
    // Or the model asks for what only the person can say.
    const asked = await chat().say('warn me when nope passes 2', asks(wrong), says('Which token is that? Paste its address.')); expect(asked.text).toBe('Which token is that? Paste its address.');
    // Nothing to correct with: FloFi's own words.
    expect((await chat({ language: 'PT' }).say('me avisa quando a nope passar de 2', asks(wrong), BUSY)).text).toBe('O FloFi não conseguiu preparar essa automação. Peça de novo com outras palavras.');
  });
});

describe('native bitcoin', () => {
  it('is bought one question at a time: its options and a value on its own answer it here, and anything else is the model\'s', async () => {
    const c = chat({ language: 'PT' }), asked = await c.say('quero uns bitcoins com 100 dólares em usdc', asks(guided({ action: 'BITCOIN_BUY', asset: 'USDC', amount: '100', amountUnit: 'USD' })));
    expect(asked.outcome).toBe('BUY_BITCOIN_ASK_SOURCE'); expect(asked.choices.map(choice => choice.label)).toContain('Base');
    const address = await c.tap(asked.choices.find(choice => choice.label === 'Base')!.id); expect(address.outcome).toBe('BUY_BITCOIN_ASK_RECIPIENT');
    const ready = await c.say(BTC); expect(ready).toMatchObject({ action: 'PROPOSE', outcome: 'PROPOSED_EXACT', aiInterpreted: false, command: { type: 'ADD_UNIVERSAL_BRIDGE', input: { source: 'base', recipient: BTC, amount: '100' } } }); expect(c.requests).toHaveLength(1);
    expect(c.history().filter(entry => entry.role === 'assistant').every(entry => !entry.text.includes(BTC))).toBe(true);
    const other = chat(); await other.say('buy bitcoin with usdc on base', asks(guided({ action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE' })));
    expect((await other.say('hmm, how long does it take?', says('About an hour.'))).text).toBe('About an hour.'); expect(other.state.buyBitcoin).toBeNull();
  });
  it('the words of a request answered over several messages are all of it, and a number read from words is shown', async () => {
    const c = chat({ language: 'PT' }); await c.say('quero comprar bitcoin com vinte USDC', asks(guided({ action: 'BITCOIN_BUY', asset: 'USDC', amount: '20', amountUnit: 'ASSET', amountSaid: 'vinte USDC' })));
    const out = await c.say(`da Base mesmo, pra ${BTC}`, asks(guided({ action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE', amount: '20', amountUnit: 'ASSET', amountSaid: 'vinte USDC', recipient: BTC })));
    expect(out).toMatchObject({ action: 'PROPOSE', command: { input: { source: 'base', amount: '20', recipient: BTC } } }); expect(out.texts).toEqual(['“vinte USDC” → 20 USDC']);
  });
  it('is converted and sent only with what they wrote, in the language they wrote it in', async () => {
    const c = chat(), converted = await c.say('pasa veinte mil sats a USDC en Base', asks(guided({ action: 'BITCOIN_CONVERT', asset: 'USDC', network: 'BASE', amount: '20000', amountUnit: 'SATS', amountSaid: 'veinte mil sats' })));
    expect(converted).toMatchObject({ action: 'PROPOSE', command: { input: { source: 'bitcoin', outputAsset: 'USDC', destination: 'base', amount: '0.0002' } } }); expect(converted.texts).toEqual(['“veinte mil sats” → 20000 sats']);
    for (const [language, text, call, code, said] of [['EN', 'send 0.01 BTC to a friend', { action: 'BITCOIN_SEND', amount: '0.01', amountUnit: 'BTC' }, 'BITCOIN_TRANSFER_EXACT_REQUIRED', /^Enter an exact amount/], ['PT', 'manda meio bitcoin pro meu amigo', { action: 'BITCOIN_SEND', amount: '0.5', amountUnit: 'BTC', amountSaid: 'meio bitcoin' }, 'BITCOIN_TRANSFER_EXACT_REQUIRED', /^Informe um valor exato/],
      ['PT', 'qual a taxa da rede bitcoin agora?', { action: 'BITCOIN_STATUS', about: 'FEE' }, 'BITCOIN_FEE_IN_APP', /^O app da FloFi/]] as const) {
      const d = chat({ language }), out = await d.say(text, asks(guided(call))); expect(out, text).toMatchObject({ action: 'REPLY', outcome: code, command: null }); expect(out.text, text).toMatch(said);
    }
  });
  it('a sentence FloFi used to propose from its own reading is the model\'s now, conditions and later steps included', async () => {
    for (const text of ['convert 0.01 BTC to USDC on Base every Monday', 'convert 0.01 BTC to USDC on Base', 'converta 0,01 BTC em SOL na Solana e depois manda metade pra Ana', 'mande 0,01 BTC para a Ana', 'how do I send BTC to Lightning?'])
      expect(await chat().say(text, says('Tell me more.')), text).toMatchObject({ outcome: 'COPILOT_ANSWER', command: null, text: 'Tell me more.' });
  });
});

describe('the plan of a chat', () => {
  it('"then" goes on with the proposal shown, one of its own takes its place, and "cancel that" withdraws it', async () => {
    const c = chat(); await c.say('put 10 USDC into ETH on Base', { ...says(''), ...swap() }); const first = c.state.pending;
    const next = await c.say('then bridge 5 USDC from Base to Arbitrum', { ...says(''), ...bridge({ placement: 'CONTINUE' }) }); expect(next).toMatchObject({ action: 'PROPOSE', command: { type: 'ADD_ROUTER_BRIDGE' } }); expect(c.state.steps).toEqual([first]); expect(c.state.pending).toEqual(next.command);
    // The whole plan said again is not another step of itself.
    const again = chat(); await again.say('put 10 USDC into ETH on Base', { ...says(''), ...swap() }); const restated = await again.say('so: put 10 USDC into ETH on Base, and after it bridge 5 USDC to Arbitrum', { ...says(''), ...plan({ actions: [act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '10' }), act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'USDC', amount: '5' })], placement: 'CONTINUE' }) });
    expect([restated.action, restated.text]).toEqual(['PROPOSE', '']); expect(again.state.pending).toMatchObject({ type: 'ADD_SEQUENCE' }); expect(again.state.steps ?? []).toEqual([]);
    await c.say('forget all that, just swap 20 USDC to ETH on Base', { ...says(''), ...plan({ actions: [act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '20' })], placement: 'NEW' }) }); expect(c.state.steps).toEqual([]);
    expect(await c.say('cancel that', { ...says(''), ...plan({ target: { step: null, ordinal: null }, scope: 'PROPOSED' }, 'remove_workflow_step') })).toMatchObject({ action: 'CANCEL', state: { pending: null, steps: [], approvalId: null } }); expect(c.history().length).toBeGreaterThan(4);
  });
  it('an exact command needs no model, and ordinary words are no command', async () => {
    const c = chat(); expect(await c.say('swap 10 USDC to WETH on Base slippage 50 bps')).toMatchObject({ action: 'PROPOSE', outcome: 'PROPOSED_EXACT', aiInterpreted: false });
    expect((await c.say('add step')).action).toBe('ADD_STEP'); expect((await c.say('steps')).action).toBe('STEPS'); expect(c.requests).toHaveLength(0);
    for (const word of ['then', 'and then', 'depois', 'e depois']) expect((await c.say(word, says('What comes next?'))).text, word).toBe('What comes next?');
    // Without the agent they are what they were.
    expect((await chat({ agent: false }).say('depois')).outcome).toBe('STEP_NOTHING_PENDING');
  });
});

describe('an answer is to the last thing asked', () => {
  const network = { ...says(''), ...swap({ network: null }) };
  it('"yes" is about signing only right after the link: anywhere else the model reads it, with what it asked', async () => {
    const c = chat(); await c.say('should I use Base?', says('Base is cheap. Should I prepare it there?'));
    expect((await c.say('yes', says('How much?'))).text).toBe('How much?'); expect(c.requests.at(-1)!.messages.map(message => message.text)).toEqual(['should I use Base?', 'Base is cheap. Should I prepare it there?', 'yes']);
    await c.say('10 USDC to ETH', { ...says(''), ...swap() });
    for (const word of ['yes', 'sim, pode executar', 'go ahead']) expect(await c.say(word), word).toMatchObject({ outcome: 'AUTHORIZATION_REFUSED', command: null });
    expect(c.requests).toHaveLength(3); expect((await c.say('link')).action).toBe('LINK'); expect((await c.say('ok')).outcome).toBe('AUTHORIZATION_REFUSED');
    await c.say('what does it cost?', says('A fraction of a cent. Want the details?')); expect((await c.say('yes', says('Here.'))).text).toBe('Here.');
    // Without the agent it is always the notice.
    expect((await chat({ agent: false }).say('yes')).outcome).toBe('AUTHORIZATION_REFUSED');
  });
  it('a button under an older question is never taken for the same place in a newer one', async () => {
    const c = chat({ unread: 2 }), first = await c.say('swap 10 USDC to ETH', network), base = first.choices.find(choice => choice.label === 'Base')!; expect(first.text).toBe('Swap 10 USDC for ETH. On which network?\nBalance not checked.');
    // FloFi's question is still open after an answer about something else, so its own button still answers it.
    await c.say('what is Base?', says('A rollup.')); const answered = await c.tap(base.id); expect(answered).toMatchObject({ action: 'PROPOSE', command: { type: 'ADD_CRYPTO_ACTION' } });
    // Pressed again it is over, and nothing is proposed twice.
    expect(await c.tap(base.id)).toMatchObject({ action: 'REPLY', outcome: 'CHOICE_CLOSED', text: 'That question is over. Write what you want to do.' }); expect(c.requests).toHaveLength(2);
    const second = await c.say('swap 5 USDC to USDT', { ...says(''), ...swap({ network: null, outputAsset: 'USDT', amount: '5' }) }); expect(second.choices.length).toBeGreaterThan(0); expect(second.choices.map(choice => choice.id)).not.toContain(base.id); expect((await c.tap(base.id)).outcome).toBe('CHOICE_CLOSED');
    expect((await chat({ language: 'PT' }).tap('c1')).text).toBe('Essa pergunta já passou. Escreva o que você quer fazer.');
  });
  it('a network typed after another exchange, or in answer to a question of the model\'s own, is the model\'s to read', async () => {
    const c = chat({ unread: 1 }); await c.say('swap 10 USDC to ETH', network); await c.say('actually make it 20', says('Sure. Which network: Base or Arbitrum?'));
    expect((await c.say('Base', { ...says(''), ...swap({ amount: '20' }) })).action).toBe('PROPOSE'); expect(JSON.stringify(c.state.pending)).toContain('"20"'); expect(c.requests).toHaveLength(3);
    const own = chat(), asked = await own.say('0.1 usdc to eth', says('Which network?')); expect(asked.choices.map(choice => choice.label)).toContain('Base'); await own.tap(asked.choices[0]!.id, says('Got it.')); expect(own.requests.at(-1)!.messages.at(-1)!.text).toBe('Base');
    // Right under FloFi's question, its text or its number is the button.
    for (const word of ['base', '1']) { const d = chat({ unread: 1 }); await d.say('swap 10 USDC to ETH', network); expect((await d.say(word)).action, word).toBe('PROPOSE'); expect(d.requests, word).toHaveLength(1); }
  });
  it('"sair" asks before it ends the messages, and a private request is no mode to leave', async () => {
    {
      const c = chat({ language: 'PT' }); await c.say('swap 10 USDC to WETH on Base slippage 50 bps'); const asked = await c.say('sair');
      expect(asked).toMatchObject({ action: 'REPLY', outcome: 'OPT_OUT_ASKED', text: 'Para parar de receber mensagens, envie PARAR.' }); expect(c.state.pending).not.toBeNull(); expect(await c.tap(asked.choices[0]!.id)).toMatchObject({ action: 'OPT_OUT', outcome: 'OPTED_OUT' });
      expect((await chat({ language: 'PT' }).say('parar')).action).toBe('OPT_OUT');
      // Without the agent it ends them at once, as it always did.
      for (const word of ['sair', 'parar']) expect((await chat({ language: 'PT', agent: false }).say(word)).action, word).toBe('OPT_OUT');
    }
    const c = chat({ language: 'PT', cloak: true }), link = await c.say('quero ver meu saldo privado'); expect(link.outcome).toBe('PRIVACY_HANDOFF'); expect(link.links[0]).toMatch(/^\/app\/dashboard#cloak=/); expect(link.text).not.toMatch(/sair/i);
    // A value on its own right after it is still about the private request, and never a public one.
    expect(await c.say('100 USDC')).toMatchObject({ outcome: 'PRIVACY_HANDOFF', command: null });
    // The next request is read as itself; the model knows that something private was asked, and not what.
    await c.say('quais automações eu tenho?', asks(automations({ op: 'LIST', target: {} }))); expect(c.requests).toHaveLength(1); const sent = JSON.stringify(c.requests[0]); expect(sent).toContain('[asked for a private operation]'); expect(sent).not.toMatch(/saldo privado|100 USDC/);
    const question = chat({ cloak: true }); await question.say('how does Tornado Cash compare with using Cloak?'); expect((await question.say('how much do I have?', asks(portfolio()))).outcome).toBe('PORTFOLIO_READ');
    // Without the agent it holds until the word that leaves it, as before.
    const old = chat({ cloak: true, agent: false }); await old.say('Deposit 100 USDC into my private balance'); expect((await old.say('my automations')).outcome).toBe('PRIVACY_HANDOFF'); expect((await old.say('exit')).outcome).toBe('PRIVACY_EXIT');
  });
});

describe('a private request is completed in private', () => {
  const PAYEE = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
  it('a message with an address or a figure is answered with the private page, whatever else it says, and no model reads it and nothing public is prepared', async () => {
    for (const [language, first, texts, leave] of [['EN', 'Send 100 USDC privately', [`make it 50 USDC, to ${PAYEE}`, `to ${ANA}`, `it goes to ${BTC} please`, 'make it fifty: 50k USDC', 'only 50% of it', 'send ten USDC instead', 'swap 10 USDC to WETH on Base slippage 50 bps'], 'Type “exit” to leave private context.'],
      ['PT', 'quero mandar 100 USDC de forma confidencial', [`muda pra 50 USDC, para ${PAYEE}`, 'na verdade 50 mil', 'manda dez USDC', 'cinquenta USDC então', 'mejor cincuenta USDC'], 'Digite “sair” para encerrar o contexto privado.']] as const) for (const text of texts) {
      const c = chat({ language, cloak: true }); expect((await c.say(first)).outcome, text).toBe('PRIVACY_HANDOFF'); const out = await c.say(text);
      expect(out, text).toMatchObject({ action: 'REPLY', outcome: 'PRIVACY_HANDOFF', command: null }); expect(out.text, text).toContain(leave); expect(out.links[0], text).toMatch(/^\/app\/dashboard#cloak=/); expect(c.requests, text).toHaveLength(0); expect(c.state.pending, text).toBeNull(); expect(JSON.stringify(c.history()), text).not.toMatch(/50|7xKX|0x3333|bc1q|dez|ten USDC/);
    }
  });
  it('it stays open through other questions until they leave it, and then the same words are public again', async () => {
    const c = chat({ cloak: true }); await c.say('Send 100 USDC privately'); expect((await c.say('how long does that take?', says('A minute or so.'))).text).toBe('A minute or so.');
    expect(await c.say('put 10 USDC into ETH on Base')).toMatchObject({ outcome: 'PRIVACY_HANDOFF', command: null }); expect(c.requests).toHaveLength(1); expect((await c.say('exit')).outcome).toBe('PRIVACY_EXIT');
    expect((await c.say('put 10 USDC into ETH on Base', { ...says(''), ...swap() })).action).toBe('PROPOSE'); expect(JSON.stringify(c.requests)).not.toContain('100 USDC');
    // "Sair" closes the request it was told for, and never the messages. Starting over leaves it, and where private operations are off it is said the same way.
    const pt = chat({ language: 'PT', cloak: true }); await pt.say('quero ver meu saldo privado'); await pt.say('o que é slippage?', says('Uma diferença de preço.')); expect(await pt.say('sair')).toMatchObject({ action: 'REPLY', outcome: 'PRIVACY_EXIT' }); expect((await pt.say('sair')).outcome).toBe('OPT_OUT_ASKED');
    const over = chat({ cloak: true }); await over.say('Send 100 USDC privately'); await over.say('new'); expect((await over.say('put 10 USDC into ETH on Base', { ...says(''), ...swap() })).action).toBe('PROPOSE');
    const off = chat({ surface: 'WHATSAPP' }); await off.say('Send 100 USDC privately'); const kept = await off.say(`50 USDC to ${ANA} then`); expect(kept).toMatchObject({ outcome: 'PRIVACY_UNAVAILABLE', command: null }); expect(kept.text).toContain('Type “exit” to leave private context.');
  });
});

describe('when the provider does not answer', () => {
  it('FloFi reads the message once, and only a look at something is shown', async () => {
    for (const [text, outcome] of [['how much do I have?', 'PORTFOLIO_READ'], ['mostre meus Guardians', 'GUARDIANS_READ'], ['what is slippage?', 'COPILOT_ANSWER']] as const) { const c = chat(), out = await c.say(text, BUSY); expect(out, text).toMatchObject({ outcome, command: null }); expect(c.requests, text).toHaveLength(1); expect(c.history().map(entry => entry.role), text).toEqual(['user', 'assistant']); }
    for (const text of ['convert 0.01 BTC to USDC on Base', 'me avise quando o ETH cair abaixo de $3000', 'pause my loan Guardian', 'buy 10 USDC of ETH on Base every Monday at 9am', 'swap half my USDC for ETH', '20', 'yes']) {
      const c = chat(), out = await c.say(text, BUSY); expect(out, text).toMatchObject({ action: 'REPLY', outcome: 'COPILOT_FAILED', command: null }); expect(out.links, text).toEqual([]); expect(c.state.pending, text).toBeNull(); expect(c.history(), text).toEqual([]);
    }
  });
  it('what was open stays open, and an exact command still works', async () => {
    const c = chat({ unread: 1 }); await c.say('swap 10 USDC to ETH', { ...says(''), ...swap({ network: null }) }); expect((await c.say('how much do I have?', BUSY)).outcome).toBe('PORTFOLIO_READ');
    expect((await c.say('and what about gas on it all?', BUSY)).command).toBeNull(); expect((c.state.copilot as { draft: unknown }).draft).not.toBeNull(); expect((await chat().say('swap 1 USDC to WETH on Base slippage 50 bps')).action).toBe('PROPOSE');
  });
});

describe('what no model reads, and what each chat is', () => {
  it('a connection code with other words around it is not sent, kept or used', async () => {
    const c = chat({ language: 'PT' }), out = await c.say('meu código é ABCD-EFGH-JKLM'); expect(out).toMatchObject({ action: 'REPLY', outcome: 'CODE_ALONE', text: 'Para conectar este chat, envie só o código.' }); expect(c.requests).toHaveLength(0); expect(JSON.stringify(c.state)).not.toContain('ABCD'); expect((await c.say('ABCD-EFGH-JKLM')).action).toBe('SUBSCRIBE');
    // A phone may turn its hyphens into dashes: the code alone is still the code.
    for (const typed of ['ABCD–EFGH–JKLM', 'abcd—efgh—jklm', 'automations ABCD‑EFGH‑JKLM', 'automações ABCD−EFGH−JKLM']) expect(await chat().say(typed), typed).toMatchObject({ action: 'SUBSCRIBE', subscribeCode: 'ABCD-EFGH-JKLM' });
  });
  it('without the grant what is theirs is not read, and the rest of the message is done', async () => {
    const c = chat({ grant: 'NONE' }), out = await c.say('my balance, my guardians, what they earn, and warn me if ETH drops under 3000', asks(portfolio(), guardians({ op: 'LIST' }), propose(alert('ETH', 'LT', '3000'))));
    expect(out.outcome).toBe('PORTFOLIO_CONSENT_REQUIRED'); expect(out.privateReport).toBeUndefined(); expect(out.text.match(/allow read-only access/g)).toHaveLength(1); expect(out.links[0]).toBe('/app/automations'); expect(handoffs(out.links.slice(-1))[0]).toMatchObject({ complete: true }); expect([c.snapshot.mock.calls.length, c.view.mock.calls.length]).toEqual([0, 0]);
  });
  it('WhatsApp proposes and links automations, and reads nothing of the person\'s whatever a call says', async () => {
    const c = chat({ surface: 'WHATSAPP' }), out = await c.say('all of it', asks(portfolio(), earning(), guardians({ op: 'LIST' }), propose(alert('ETH', 'LT', '3000'))));
    expect(out.privateReport).toBeUndefined(); expect([c.snapshot.mock.calls.length, c.view.mock.calls.length]).toEqual([0, 0]); expect(out.text).toContain('This chat cannot read your portfolio.'); expect(handoffs(out.links.slice(-1))[0]).toMatchObject({ complete: true });
    expect(await c.say('compra bitcoin', asks(guided({ action: 'BITCOIN_BUY' })))).toMatchObject({ outcome: 'GUIDED_FLOW_NOT_HERE', command: null }); expect((await c.say('oi', says('Oi!'))).text).toBe('Oi!');
  });
  it('the model answers in the person\'s language and FloFi\'s own words follow the one it knows', async () => {
    const c = chat({ language: 'PT' }); expect((await c.say('how do I send BTC to Lightning?', says('You cannot, from here.'))).text).toBe('You cannot, from here.'); expect(c.state.language).toBe('EN');
    // Spanish is the model's to write; the card beside it is in one of FloFi's two.
    const es = chat({ language: 'EN' }), out = await es.say('avisame si ETH baja de 3000', { ...asks(propose(alert('ETH', 'LT', '3000'))), text: 'Listo, revísala en el enlace.' }); expect(out.texts[0]).toBe('Listo, revísala en el enlace.'); expect(out.texts.at(-1)).toMatch(/^(?:If the ETH price is below \$3,000|Se o preço de ETH está abaixo de \$3\.000)\./);
    for (const [language, text] of [['EN', 'how do I send no more than 1 BTC?'], ['PT', 'quanto eu tenho?']] as const) { const d = chat({ language: language === 'EN' ? 'PT' : 'EN' }); await d.say(text, says('.')); expect(d.state.language, text).toBe(language); }
    // With the agent "do" and "no" are not taken for Portuguese when the provider fails and FloFi answers alone. Without it the word list is what it was, and so is who it answers in Portuguese.
    expect((await chat().say('do I have no debt?', BUSY)).state.language).toBe('EN'); expect((await chat({ agent: false }).say('às 9h no meu fuso')).state.language).toBe('PT');
  });
});

describe('the language they ask for', () => {
  const speak = (language: 'EN' | 'PT' | 'FOLLOW'): SurfaceAsk => ({ kind: 'LANGUAGE', asked: { language } });
  it('is the one of everything FloFi says, whatever the next messages, commands and buttons are written in, on both chats', async () => {
    for (const surface of ['TELEGRAM', 'WHATSAPP'] as const) {
      const c = chat({ language: 'PT', surface }), set = await c.say('me responde em inglês daqui pra frente', asks(speak('EN'))); expect([set.text, c.state.language], surface).toEqual(['From now on I’ll reply in English.', 'EN']);
      const alerted = await c.say('me avisa se o ETH cair de 3000', asks(propose(alert('ETH', 'LT', '3000')))); expect(alerted.texts[0], surface).toMatch(/^If the ETH price is below \$3,000\./); expect(c.requests.at(-1), surface).toMatchObject({ replyLanguage: 'EN', languageAsked: true });
      expect((await c.say('ajuda')).text, surface).toContain('What I can do'); expect((await c.say('estado')).state.language, surface).toBe('EN'); expect((await c.say('quais automações eu tenho?', asks(automations({ op: 'LIST', target: {} })))).text, surface).toBe('Your saved automations are in FloFi, on the Automations page.');
      // It is kept when the conversation starts over, and when its provider does not answer.
      expect((await c.say('cancelar')).state.language, surface).toBe('EN'); expect(c.history(), surface).toEqual([]); expect((await c.say('o que é isso tudo?', BUSY)).state.language, surface).toBe('EN');
      // A later request is the one that holds, and going back to following them is one.
      expect((await c.say('fala em português de novo', asks(speak('PT')))).text, surface).toBe('A partir de agora, respondo em português.'); expect((await c.say('show my automations please', asks(automations({ op: 'LIST', target: {} })))).text, surface).toBe('Suas automações salvas estão no FloFi, na página Automações.');
      expect((await c.say('just answer in whatever I write in', asks(speak('FOLLOW')))).text, surface).toBe('From now on I’ll reply in the language you write in.'); expect((await c.say('quais automações eu tenho?', asks(automations({ op: 'LIST', target: {} })))).text, surface).toBe('Suas automações salvas estão no FloFi, na página Automações.');
      expect(c.requests.at(-1)!.languageAsked, surface).toBeUndefined();
    }
  });
  it('is of the rest of the same message too: the figures, the links and what the model is asked again', async () => {
    const c = chat({ language: 'PT' }), out = await c.say('quanto eu tenho? e responde em inglês, e mostra minhas automações', asks(portfolio(), speak('EN'), automations({ op: 'LIST', target: {} })));
    expect(out.text).toContain('You have $7,162.00'); expect(out.text).toContain('Your saved automations are in FloFi'); expect(out.text).not.toMatch(/Você tem|Suas automações/);
    const back = await c.say('volta a seguir o idioma em que eu escrevo, e quanto eu tenho?', asks(speak('FOLLOW'), portfolio())); expect(back.text).toContain('Você tem US$ 7.162,00'); expect(c.state.language).toBe('PT');
    const wrong = propose({ kind: 'CONDITION', condition: { root: 'c1', nodes: [{ id: 'c1', type: 'COMPARE', metric: 'PRICE', side: 'GT', value: '2', about: { type: 'ASSET', asset: 'NOPE', network: 'base' } }] } });
    const again = chat({ language: 'PT' }); await again.say('em inglês, e me avisa quando a nope passar de 2', asks(speak('EN'), wrong), says('Which token is that?')); expect(again.requests.map(request => [request.replyLanguage, request.languageAsked])).toEqual([['PT', undefined], ['EN', true]]);
  });
  it('a saved one holds from the start, a conversation from before it was kept opens, and a value that is no language is none', async () => {
    const c = chat({ language: 'PT', learning: 'EN' }); expect((await c.say('quais automações eu tenho?', asks(automations({ op: 'LIST', target: {} })))).text).toBe('Your saved automations are in FloFi, on the Automations page.');
    await c.say('me responde no idioma em que eu escrevo', asks(speak('FOLLOW'))); expect((await c.say('quais automações eu tenho?', asks(automations({ op: 'LIST', target: {} })))).text).toBe('Suas automações salvas estão no FloFi, na página Automações.');
    const old = chat(); await old.say('hello', says('Hi.')); const copilot = { ...(old.state.copilot as Raw) }; delete copilot.languageSet; old.state = parseState(JSON.stringify({ ...old.state, copilot }), 'EN'); expect((await old.say('quais automações eu tenho?', asks(automations({ op: 'LIST', target: {} })))).state.language).toBe('PT');
    for (const forged of ['ES', 7, { a: 1 }]) { old.state = parseState(JSON.stringify({ ...old.state, copilot: { ...(old.state.copilot as Raw), languageSet: forged } }), 'EN'); expect((await old.say('show my automations please', asks(automations({ op: 'LIST', target: {} })))).state.language).toBe('EN'); expect((old.state.copilot as Raw).languageSet).toBeNull(); }
  });
});

describe('a button under an approval', () => {
  const live = `apr_${'a'.repeat(26)}`, older = `apr_${'b'.repeat(26)}`;
  it('cancels, or adds a step to, the approval it was sent with; under another one it changes nothing', async () => {
    for (const agent of [true, false]) {
      const proposed = async () => { const c = chat({ agent }); await c.say('swap 10 USDC to WETH on Base slippage 50 bps'); c.state = { ...c.state, approvalId: live, lastApprovalId: live, namedActions: true }; return c; };
      expect((await (await proposed()).tap(`act:cancel:${live}`)).action).toBe('CANCEL'); expect((await (await proposed()).tap(`act:add:${live}`)).action).toBe('ADD_STEP');
      const c = await proposed(), before = c.state;
      for (const [id, outcome] of [[`act:cancel:${older}`, 'CANCEL_OVER'], [`act:add:${older}`, 'ADD_STEP_OVER'], ['act:cancel', 'CANCEL_OVER'], ['act:add', 'ADD_STEP_OVER']] as const) { expect(await c.tap(id), id).toMatchObject({ action: 'OVER', outcome, command: null, texts: [] }); expect(c.state, id).toEqual(before); }
      // What the words say is about the proposal of now, and so is a button of before they named one while no newer one did.
      expect((await c.say('cancel')).action).toBe('CANCEL'); const early = await proposed(); const { namedActions: _named, ...bare } = early.state; void _named; early.state = bare; expect((await early.tap('act:cancel')).action).toBe('CANCEL');
      // Once a step was kept, or the proposal cancelled, its own message is an older one too.
      const kept = await proposed(); await kept.tap(`act:add:${live}`); kept.state = { ...kept.state, approvalId: null }; const steps = kept.state.steps; expect((await kept.tap(`act:cancel:${live}`)).action).toBe('OVER'); expect(kept.state.steps).toEqual(steps);
      const over = await proposed(); await over.tap(`act:cancel:${live}`); expect((await over.tap(`act:cancel:${live}`)).action).toBe('OVER'); expect((await over.tap('act:add')).action).toBe('OVER');
      expect((await c.tap(`act:execute:${live}`)).action).toBe('REPLY');
    }
  });
});

describe('the conversation a chat keeps', () => {
  it('opens as an older version left it: nothing of the new fields is needed', async () => {
    const c = chat({ unread: 1 }); await c.say('swap 10 USDC to ETH', { ...says(''), ...swap({ network: null }) });
    // As the build before this one stored it: buttons by place alone, no newer field, and a private context that lasted.
    const { signing: _signing, asked: _asked, walletAsked: _wallet, ...old } = c.state, copilot = { ...(old.copilot as Raw) }; void _signing; void _asked; void _wallet; for (const field of ['proposals', 'rulesAsk', 'derived']) delete copilot[field];
    c.state = parseState(JSON.stringify({ ...old, copilot, choices: old.choices.map((choice, at) => ({ id: `c${at + 1}`, label: choice.label })) }), 'EN'); expect((await c.tap('c1')).action).toBe('PROPOSE');
    c.state = parseState(JSON.stringify({ ...c.state, signing: undefined, privateContext: true }), 'EN'); expect((await c.say('what is slippage?', says('A price gap.'))).text).toBe('A price gap.');
    c.state = parseState(JSON.stringify({ ...freshState('EN'), greeted: true, pending: c.state.pending }), 'EN'); expect((await c.say('yes')).outcome).toBe('AUTHORIZATION_REFUSED');
  });
  it('forgets a proposal or a choice it cannot read, and never acts on one that was changed', async () => {
    const c = chat(); await c.say('warn me when WIF on Base passes 2', asks(propose({ kind: 'CONDITION', condition: { root: 'c1', nodes: [{ id: 'c1', type: 'COMPARE', metric: 'PRICE', side: 'GT', value: '2', about: { type: 'ASSET', asset: 'WIF', network: 'base' } }] } })));
    const kept = c.state, open = (kept.copilot as { rulesAsk: Raw }).rulesAsk, label = (open.options as { label: string }[])[0]!.label;
    for (const forged of [{ ...open, pending: { call: { op: 'PROPOSE', rules: [] }, picks: [] } }, { ...open, pending: null }, { ...open, options: Array(60).fill((open.options as unknown[])[0]) }, { ...open, options: [{ label, pick: { at: 1 } }] }, { ...open, key: 7 }, 'x', 3]) {
      c.state = parseState(JSON.stringify({ ...kept, copilot: { ...(kept.copilot as Raw), rulesAsk: forged } }), 'EN'); const out = await c.say(label, says('Which one?')); expect(out, JSON.stringify(forged).slice(0, 60)).toMatchObject({ text: 'Which one?', command: null }); expect((c.state.copilot as Raw).rulesAsk ?? null).toBeNull();
    }
    const proposed = chat(); await proposed.say('warn me when ETH drops under 3000', asks(propose(alert('ETH', 'LT', '3000')))); const [real] = (proposed.state.copilot as { proposals: Raw[] }).proposals;
    proposed.state = parseState(JSON.stringify({ ...proposed.state, copilot: { ...(proposed.state.copilot as Raw), derived: ['12.5', '<b>', 7, '1e9'], proposals: [real, { ...real, input: { version: 1, kind: 'SCHEDULED_DCA' } }, { ...real, key: null }, 'x', ...Array(20).fill(real)] } }), 'EN');
    await proposed.say('hello', says('Hi.')); const after = proposed.state.copilot as { proposals: Raw[]; derived: string[] }; expect(after.proposals).toHaveLength(9); expect(after.proposals.every(item => JSON.stringify(item) === JSON.stringify(real))).toBe(true); expect(after.derived).toEqual(['12.5']);
    // Buttons that do not read as FloFi's are none.
    expect(parseState(JSON.stringify({ ...kept, choices: [{ id: 'a b', label: 'x' }, { id: 'c1' }, null, { id: 'c1.a', label: 'Base' }], asked: 'x' }), 'EN')).toMatchObject({ choices: [{ id: 'c1.a', label: 'Base' }], asked: [] });
  });
  it('stays within its bound: older automations go before the conversation, and the conversation before the proposal', async () => {
    const c = chat(); await c.say('put 10 USDC into ETH on Base', { ...says(''), ...swap() }); const { pending } = c.state;
    const rule = (at: number) => ({ kind: 'CONDITION', name: `Watch number ${at}`, condition: { root: 'all', nodes: [{ id: 'all', type: 'ALL', of: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'] }, ...['ETH', 'BTC', 'SOL', 'ETH', 'BTC', 'SOL'].map((asset, n) => ({ id: `c${n + 1}`, type: 'COMPARE', metric: 'PRICE', side: n < 3 ? 'GT' : 'LT', value: String(1_000 + at * 10 + n), about: { type: 'ASSET', asset } }))] } });
    for (let turn = 0; turn < 12; turn++) { await c.say(`and another three, ${'words '.repeat(80)}${turn}`, { ...asks(propose(rule(turn * 3), rule(turn * 3 + 1), rule(turn * 3 + 2))), text: 'some words '.repeat(170) }); expect(Buffer.byteLength(JSON.stringify(c.state), 'utf8')).toBeLessThanOrEqual(MAX_STATE_BYTES); expect(c.state.pending).toEqual(pending); }
    expect((c.state.copilot as { proposals: unknown[] }).proposals.length).toBeGreaterThanOrEqual(3); expect(c.history().length).toBeGreaterThan(3);
  });
});

it('a new Guardian and a change of one are links beside the rest of the message', async () => {
  const out = await chat({ language: 'PT' }).say('avisa se a saúde do meu empréstimo cair de 1.3 e troca 10 USDC por ETH na Base', { ...swap(), ok: true, lifecycle: null, text: '', intentAt: 1, asks: [guardians({ op: 'CREATE', guardians: [{ type: 'LENDING', conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.3' }] }] })] });
  expect(out).toMatchObject({ action: 'PROPOSE' }); expect(out.privateReport).toBeUndefined(); expect(readGuardianLink(out.links[0]!.slice(GUARDIANS_PAGE.length))).toMatchObject({ kind: 'DRAFT', draft: { type: 'LENDING' } });
});

describe('BUILD-FLOFI-UFA-003: where the money can come from', () => {
  const pays = (fields: Raw) => ({ ...says(''), ...plan({ actions: [act.transfer({ network: null, asset: null, amount: null, recipient: ANA, ...fields })] }) });
  it('a request with no network is the one balance that covers it, in the wallet that has it, under the grant and with one read', async () => {
    const c = chat({ language: 'PT' }), out = await c.say('troca 10 USDC por ETH', { ...says(''), ...swap({ network: null }) });
    expect(out).toMatchObject({ action: 'PROPOSE', command: { type: 'ADD_CRYPTO_ACTION' } }); expect(out.texts).toEqual(['Sai de: USDC · Base']); expect(c.snapshot).toHaveBeenCalledTimes(1);
    expect(c.state).toMatchObject({ portfolioTag: 'grant-one' }); expect(JSON.stringify(c.history())).not.toMatch(PRIVATE);
    // Dollars with no token: the one that covers them is a button, and what it becomes is under the grant too.
    const dollars = chat({ language: 'PT' }), asked = await dollars.say(`manda 20 dólares para ${ANA}`, pays({ share: { kind: 'USD', value: '20' } })); expect(asked).toMatchObject({ action: 'REPLY', privateReport: true }); expect(asked.choices.map(choice => choice.label)).toEqual(['USDC · Base']);
    expect((await dollars.tap(asked.choices[0]!.id)).action).toBe('PROPOSE'); expect(dollars.state.portfolioTag).toBe('grant-one');
    // The request that says its network reads nothing.
    const whole = chat(); await whole.say('put 10 USDC into ETH on Base', { ...says(''), ...swap() }); expect(whole.snapshot).not.toHaveBeenCalled(); expect(whole.state.portfolioTag).toBeUndefined();
  });
  it('dollars are converted, and said before the link', async () => {
    const c = chat({ language: 'PT' }), out = await c.say(`manda 20 dólares em USDC para ${ANA}`, pays({ asset: 'USDC', share: { kind: 'USD', value: '20' } })); expect(out.action).toBe('PROPOSE'); expect(out.texts[0]!.split('\n')).toEqual(['Sai de: USDC · Base', 'US$ 20 ≈ 20 USDC']);
  });
  it('what no balance covers is said with what there is, only under the grant, and no model hears it', async () => {
    const c = chat(), out = await c.say(`send 900000 USDC to ${ANA}`, pays({ asset: 'USDC', amount: '900000' })); expect(out).toMatchObject({ action: 'REPLY', command: null, privateReport: true }); expect(out.text).toMatch(/^Not enough balance\. Another amount\?\nAvailable: /);
    await c.say('why?', says('Because.')); expect(JSON.stringify(c.requests.at(-1))).not.toMatch(PRIVATE); expect(JSON.stringify(c.requests.at(-1))).not.toMatch(/Not enough|Available/);
  });
  const changed = (changes: Raw) => plan({ language: 'PT', mode: 'EDIT', target: { step: null, ordinal: null }, changes }, 'change_workflow_step');
  it('found a message before the request is whole: the proposal is still of that wallet and under the grant, until it takes something else', async () => {
    const c = chat({ language: 'PT' }), asked = await c.say('manda 20 dólares em USDC', { ...says(''), ...plan({ actions: [act.transfer({ network: null, asset: 'USDC', amount: null, recipient: null, share: { kind: 'USD', value: '20' } })] }) }); expect(asked).toMatchObject({ action: 'REPLY', privateReport: true }); expect(c.state.shareWallet).toBeUndefined();
    const whole = await c.say(`para ${ANA}`, { ...says(''), ...changed({ recipient: ANA }) }); expect(whole.action).toBe('PROPOSE'); expect(c.state).toMatchObject({ portfolioTag: 'grant-one', shareWallet: { namespace: 'eip155' } });
    const moved = await c.say('melhor pela Arbitrum', { ...says(''), ...changed({ network: 'ARBITRUM' }) }); expect(moved.action).toBe('PROPOSE'); expect(c.state.shareWallet).toBeUndefined();
  });
  it('without the grant, or on WhatsApp, nothing is read and the network is asked as before', async () => {
    for (const options of [{ grant: 'NONE' }, { surface: 'WHATSAPP' }] as const) { const c = chat(options), out = await c.say('swap 10 USDC to ETH', { ...says(''), ...swap({ network: null }) }); expect(out).toMatchObject({ action: 'REPLY', command: null }); expect(out.choices.map(choice => choice.label)).toContain('Base'); expect(c.snapshot).not.toHaveBeenCalled(); }
  });
});
