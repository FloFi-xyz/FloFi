// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-003: from what a person wants done with their money to a proposal, or to the one thing only they can say. The model is scripted: each call is the arguments a provider would send, read by
 * the server's own `workflowCall`, so nothing here says what a live model understands. The balances are the shared snapshot fixture, and everything after the call is the real engine.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { awaitingAmount, emptyConversation, financialIntentOf, finishAgentTurn, resolveSourceAsked, sourceAsked, startTurn, type CopilotEnvironment } from './copilot-conversation';
import { CopilotSession, act } from './copilot-session.test-harness';
import { looksForSource, resolveSource, unitsWorth, type FinancialIntent, type Signers } from './financial-intent';
import { registerFixtureCatalogs } from './intelligence/intelligence.test-harness';
import { resetNetworkCatalogs } from './asset-catalogs';
import { setActiveNetworkScope } from './network-scope';
import { privateReport } from './portfolio-chat';
import type { PortfolioSnapshot, SnapshotHolds, SnapshotInput, SnapshotRowInput } from './portfolio-snapshot';
import type { SavedRecipient } from './saved-recipients';
import { workflowCall } from '../server/copilot-agent';
import { FIXTURE_SOLANA, FIXTURE_USDC, fixtureInput, fixtureRow, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });

const NOW = Date.parse('2026-12-24T00:00:00.000Z'), PEDRO = '0x6666666666666666666666666666666666666666', ARBITRUM_USDC = '0xaf88d065e77c8cc2239327c5edb3a432268e5831', SOLANA_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const contact = (id: string, label: string, address: string, ecosystem: SavedRecipient['ecosystem'] = 'EVM'): SavedRecipient => ({ id, label, address, ecosystem, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' });
const usdc = (units: string, more: Partial<SnapshotRowInput> = {}) => fixtureRow({ wallet: 0, network: 'base', symbol: 'USDC', address: FIXTURE_USDC, decimals: 6, units, usd: '1', group: 'USDC', ...more } as never);
const arbitrum = (units: string) => usdc(units, { network: 'arbitrum-one', address: ARBITRUM_USDC } as never), solana = (units: string, usd = '1') => usdc(units, { wallet: 1, network: 'solana', address: SOLANA_USDC, usd } as never);
const eth = (units: string, network = 'base') => fixtureRow({ wallet: 0, network, symbol: 'ETH', address: null, decimals: 18, units, usd: '4000', group: 'ETH' } as never);
/** The person's two wallets, every network read, and nothing held. */
function world(rows: readonly SnapshotRowInput[], more: Partial<SnapshotInput> = {}): PortfolioSnapshot {
  const base = fixtureInput(), at = base.observedAt, on = (wallet: number, network: string) => ({ wallet, network, status: 'COMPLETE' as const, discovery: 'COMPLETE' as const, observedAt: at, code: null });
  return fixtureSnapshot({ wallets: [{ ...base.wallets[0]! }, { namespace: 'solana', address: FIXTURE_SOLANA, verified: true, origin: 'CONNECTED' }], rows, networks: [...['ethereum', 'base', 'arbitrum-one', 'robinhood'].map(network => on(0, network)), on(1, 'solana')], protocols: [], risk: [],
    holds: [0, 1].map(wallet => ({ wallet, code: null, held: [], inTransit: [] })), ...more } as never);
}
class Chat {
  omitted = 0; reads = true; pressed = false;
  readonly s = new CopilotSession(); readonly snapshot: PortfolioSnapshot; last: ReturnType<typeof finishAgentTurn>['reply'] | null = null;
  constructor(snapshot: PortfolioSnapshot, recipients: readonly SavedRecipient[] = []) { this.snapshot = snapshot; this.s.walletChainId = 'eip155:8453'; if (recipients.length) this.s.recipients = recipients; }
  env(): CopilotEnvironment { return { ...this.s.env(), agent: true, surface: 'WEB', now: NOW, sourceReads: this.reads, balanceAnswer: this.pressed, interfaceLanguage: undefined as never }; }
  signers(): Signers { return { evm: this.snapshot.wallets[0]!.address, solana: FIXTURE_SOLANA }; }
  /** The person's message, the model's call, and then what a surface does: the balance is read once, and only when it can answer. */
  say(text: string, action: Record<string, unknown>, language: 'EN' | 'PT' = 'PT') { return this.call(text, 'propose_workflow_steps', { language, actions: [action] }); }
  call(text: string, name: string, args: Record<string, unknown>) {
    const call = workflowCall(name, JSON.stringify(args), null); if (!call?.ok || call.terminal.kind !== 'INTENT') throw new Error(JSON.stringify(call));
    const start = startTurn(this.s.state, text, this.env()); if (start.kind !== 'REMOTE') throw new Error(`read without the model: ${start.reply.text}`);
    const { intent, typed } = call.terminal, out = finishAgentTurn(start.turn, { ok: true, text: '', intent, lifecycle: null, ...typed ? { typed } : {} }, this.env());
    return this.settle(out);
  }
  /** A button of FloFi's question, or a bare value. */
  pick(text: string) { const start = startTurn(this.s.state, text, this.env()); if (start.kind !== 'LOCAL') throw new Error(`left to the model: ${text}`); return this.settle(start); }
  /** The model changes the open request. */
  change(text: string, changes: Record<string, unknown>) { return this.call(text, 'change_workflow_step', { language: 'PT', mode: 'EDIT', target: { step: null, ordinal: null }, changes }); }
  settle(out: Pick<ReturnType<typeof finishAgentTurn>, 'reply' | 'next'>) {
    this.s.state = out.next; let { reply } = out; const asked = reply.kind === 'CLARIFICATION' && sourceAsked(this.s.state, this.env());
    const found = asked ? resolveSourceAsked(this.s.state, this.env(), { ok: true, report: { snapshot: this.snapshot, omittedWallets: this.omitted, bitcoin: 'NONE' } }, this.signers()) : null;
    if (found) { this.s.state = found.next; ({ reply } = found); }
    this.last = reply; return { ...reply, read: asked };
  }
  /** Everything a model is told of the conversation later. */
  told() { return JSON.stringify([this.s.state.transcript, this.s.state.draft?.line ?? null]); }
}
const send = (more: Record<string, unknown> = {}) => ({ ...act.transfer({ network: null, asset: null, amount: null } as never), ...more }), swap = (more: Record<string, unknown> = {}) => ({ ...act.swap({ network: null, inputAsset: null, outputAsset: null, amount: null } as never), ...more });
const toPedro = { recipientRef: 'NAMED', recipientName: 'Pedro' }, usd = (value: string) => ({ share: { kind: 'USD', value } });
const command = (chat: Chat) => chat.last?.command as { readonly type: string; readonly input?: Record<string, unknown> } | undefined;

describe('no network in the request', () => {
  it('is the one place whose balance covers it, said on the proposal; and no balance is read when the request says everything', () => {
    const chat = new Chat(world([usdc('150000000'), solana('20000000')]), [contact('p', 'Pedro', PEDRO)]), reply = chat.say('Envie 100 USDC ao Pedro', send({ asset: 'USDC', amount: '100', ...toPedro }));
    expect(reply).toMatchObject({ kind: 'PROPOSAL', read: true }); expect(reply.notes).toContain('Sai de: USDC · Base'); expect(reply.sentence).toMatch(/100 USDC .*Base/i);
    expect(new Chat(world([usdc('150000000')])).say('Swap 100 USDC to ETH on Base', swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '100' }), 'EN')).toMatchObject({ kind: 'PROPOSAL', read: false });
  });
  it('is asked when two places cover it, with those two and no other, and the answer goes on to the proposal', () => {
    const chat = new Chat(world([usdc('150000000'), arbitrum('200000000')])), reply = chat.say('Troque 100 USDC por ETH', swap({ inputAsset: 'USDC', outputAsset: 'ETH', amount: '100' }));
    expect(reply).toMatchObject({ kind: 'CLARIFICATION', text: 'De qual saldo sai?', options: ['USDC · Arbitrum One', 'USDC · Base'] }); expect(chat.pick('USDC · Base')).toMatchObject({ kind: 'PROPOSAL' }); expect(chat.last!.sentence).toMatch(/Base/);
  });
  it('never crosses to an address of the other kind, nor to a network without the token that is wanted', () => {
    // The Solana balance is larger, and Pedro's address is on EVM.
    expect(new Chat(world([usdc('60000000'), solana('900000000')]), [contact('p', 'Pedro', PEDRO)]).say('Manda 50 USDC pro Pedro', send({ asset: 'USDC', amount: '50', ...toPedro })).notes).toContain('Sai de: USDC · Base');
    expect(new Chat(world([usdc('900000000'), solana('60000000')])).say('Buy SOL with 50 USDC', swap({ inputAsset: 'USDC', outputAsset: 'SOL', amount: '50' }), 'EN').notes).toContain('From: USDC · Solana');
  });
});
describe('dollars, tokens and shares', () => {
  it('a value in dollars is converted at the observed price, rounded down, and never read as that many USDC', () => {
    const chat = new Chat(world([solana('100000000', '0.998')])), reply = chat.say('Compre 50 dólares de SOL com USDC', swap({ inputAsset: 'USDC', outputAsset: 'SOL', ...usd('50') }));
    expect(reply).toMatchObject({ kind: 'PROPOSAL' }); expect(reply.notes).toEqual(expect.arrayContaining(['Sai de: USDC · Solana', 'US$ 50 ≈ 50,1002 USDC'])); expect(reply.sentence).toContain('50.1002 USDC');
  });
  it('also when the model gives the figure as an amount, or names the dollar token it is paid with', () => {
    for (const action of [swap({ inputAsset: 'USDC', outputAsset: 'SOL', amount: '50' }), swap({ network: 'SOLANA', inputAsset: 'USDC', outputAsset: 'SOL', amount: '50' })])
      expect(new Chat(world([solana('100000000', '0.998')])).say('Compre 50 dólares de SOL com USDC', action).sentence, JSON.stringify(action)).toContain('50.1002 USDC');
    // Fifty USDC is fifty USDC.
    for (const text of ['Troque 50 USDC por SOL', 'Troque $50 USDC por SOL']) expect(new Chat(world([solana('100000000', '0.998')])).say(text, swap({ inputAsset: 'USDC', outputAsset: 'SOL', amount: '50' })).sentence, text).toContain('swap 50 USDC');
  });
  it('with no token said it is asked, a dollar one first, also when only one covers it or when the model wrote one', () => {
    for (const asset of [null, 'USDC', 'USD']) { const chat = new Chat(world([usdc('30000000'), eth('1000000000000000000')]), [contact('p', 'Pedro', PEDRO)]);
      expect(chat.say('Envie 20 dólares ao Pedro', send({ asset, ...usd('20'), ...toPedro })), String(asset)).toMatchObject({ kind: 'CLARIFICATION', text: 'De qual saldo sai?', options: ['USDC · Base'] });
      expect(chat.pick('USDC · Base'), String(asset)).toMatchObject({ kind: 'PROPOSAL', notes: expect.arrayContaining(['US$ 20 ≈ 20 USDC']) }); }
    const chat = new Chat(world([eth('1000000000000000000')]), [contact('p', 'Pedro', PEDRO)]); expect(chat.say('Envie 20 dólares ao Pedro', send({ ...usd('20'), ...toPedro }))).toMatchObject({ kind: 'CLARIFICATION', options: ['ETH · Base'] });
    const picked = chat.pick('ETH · Base'); expect(picked).toMatchObject({ kind: 'PROPOSAL' }); expect(picked.notes).toContain('US$ 20 ≈ 0,005 ETH');
  });
  it('a share is of the one balance of that token, and the network comes from it', () => {
    const chat = new Chat(world([eth('500000000000000000'), usdc('5000000')])); chat.say('Venda 30% do meu Ethereum por USDC', swap({ inputAsset: 'ETH', outputAsset: 'USDC', share: { kind: 'PERCENT', value: '30' } }));
    expect(chat.s.state.draft).toMatchObject({ expected: ['amount'], relative: { kind: 'PERCENT', percent: '30' }, intent: { action: { network: 'BASE', inputAsset: 'ETH', amount: null } } });
    const two = new Chat(world([eth('500000000000000000'), eth('500000000000000000', 'arbitrum-one')])); expect(two.say('Venda tudo de ETH por USDC', swap({ inputAsset: 'ETH', outputAsset: 'USDC', share: { kind: 'ALL' } }))).toMatchObject({ kind: 'CLARIFICATION', text: 'De qual saldo sai?' });
  });
  it('converts exactly', () => {
    expect([unitsWorth('50', '0.998', 6), unitsWorth('20', '4000', 18), unitsWorth('19.90', '1', 6), unitsWorth('100', '95000', 8)]).toEqual([50_100_200n, 5_000_000_000_000_000n, 19_900_000n, 105_263n]);
    for (const [value, price] of [['0', '1'], ['20', '0'], ['-1', '1'], ['1e3', '1'], ['0.0000001', '4000']] as const) expect(unitsWorth(value, price, 6), value).toBeNull();
  });
});
describe('when no single balance does it', () => {
  it('several together would: the request is kept, what is known is prepared, and nothing is composed', () => {
    const chat = new Chat(world([usdc('50000000'), arbitrum('100000000')]), [contact('p', 'Pedro', PEDRO)]), reply = chat.say('Quero enviar 120 USDC ao Pedro', send({ asset: 'USDC', amount: '120', ...toPedro }));
    expect(reply).toMatchObject({ kind: 'CLARIFICATION', text: 'Nenhum saldo sozinho cobre isso, e cada operação usa um só. Outro valor?', notes: ['100 USDC · Arbitrum One', '50 USDC · Base'],
      funding: { format: 'flofi.funding-need.v1', goal: 'SEND', amount: { kind: 'TOKEN', value: '120' }, sources: [{ network: 'arbitrum-one', least: '100000000', signsHere: true }, { network: 'base', least: '50000000' }] } });
    expect(chat.last!.command).toBeUndefined(); expect(chat.pick('90')).toMatchObject({ kind: 'PROPOSAL' }); expect(command(chat)?.type).toBeTruthy(); expect(chat.last!.notes).toContain('Sai de: USDC · Arbitrum One');
  });
  it('says that there is not enough only when nothing could hide it, and that it did not check when it did not', () => {
    const ask = (snapshot: PortfolioSnapshot) => new Chat(snapshot).say('Swap 500 USDC to ETH', swap({ inputAsset: 'USDC', outputAsset: 'ETH', amount: '500' }), 'EN'), held = (units: string, sent: string): readonly SnapshotHolds[] => [{ wallet: 0, code: null, held: [{ asset: `base:${FIXTURE_USDC}`, units, sent, operations: 1 }], inTransit: [] }, { wallet: 1, code: null, held: [], inTransit: [] }];
    expect(ask(world([usdc('60000000')]))).toMatchObject({ text: 'Not enough balance. Another amount?', notes: ['Available: 60 USDC · Base'] });
    // Reserved by open work it is not there to use, and while its result is not known it is neither there nor gone.
    expect(ask(world([usdc('600000000')], { holds: held('200000000', '0') }))).toMatchObject({ text: 'Not enough balance. Another amount?' }); expect(ask(world([usdc('600000000')], { holds: held('200000000', '200000000') })).notes).toEqual(['Balance not checked.']);
    const base = world([usdc('60000000')]), unread = { ...base, coverage: { ...base.coverage, networks: base.coverage.networks.map(item => item.network === 'arbitrum-one' ? { ...item, status: 'UNAVAILABLE' as const, observedAt: null } : item) } };
    const reply = ask(unread); expect(reply.notes).toEqual(['Balance not checked.']); expect(reply.options).toContain('Base');
  });
  it('a wallet that cannot sign here is said, never used', () => {
    const chat = new Chat(world([usdc('500000000')])); chat.signers = () => ({ evm: '0x' + '9'.repeat(40), solana: null });
    expect(chat.say('Swap 100 USDC to ETH', swap({ inputAsset: 'USDC', outputAsset: 'ETH', amount: '100' }), 'EN')).toMatchObject({ kind: 'CLARIFICATION', text: 'The wallet that has it is not connected here.', notes: ['USDC · Base · 0x1111…1111'] });
  });
});
describe('a goal, and the other operations', () => {
  const goal = (source: Record<string, unknown>, target: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ language: 'PT', goal: { source: { network: null, asset: null, amount: null, ...source }, target: { network: null, asset: null, use: 'HOLD', ...target }, ...more } });
  it('200 dollars to earn: what it takes comes from the balance, and the protocol that is named is kept', () => {
    const chat = new Chat(world([usdc('300000000')])), asked = chat.call('Quero colocar 200 dólares para render na Aave', 'plan_workflow_for_goal', goal({}, { use: 'SUPPLY' }, { ...usd('200'), protocol: 'AAVE_V3' })); expect(asked).toMatchObject({ kind: 'CLARIFICATION', options: ['USDC · Base'] }); const reply = chat.pick('USDC · Base');
    expect(reply).toMatchObject({ kind: 'PROPOSAL', notes: expect.arrayContaining(['US$ 200 ≈ 200 USDC']) }); expect(reply.sentence).toMatch(/200 USDC .*Aave.*Base/i);
    // On Solana the protocol is theirs to choose, and Aave is not there.
    const solanaOnly = () => new Chat(world([solana('300000000')])); const lends = solanaOnly(); lends.call('Quero colocar 200 dólares para render', 'plan_workflow_for_goal', goal({}, { use: 'SUPPLY' }, usd('200'))); expect(lends.pick('USDC · Solana')).toMatchObject({ kind: 'CLARIFICATION', options: ['Kamino Lend', 'Jupiter Lend'] });
    expect(solanaOnly().call('Quero colocar 200 dólares na Aave', 'plan_workflow_for_goal', goal({}, { use: 'SUPPLY' }, { ...usd('200'), protocol: 'AAVE_V3' })).command).toBeUndefined();
  });
  it('a deposit and a bridge, asked for by name', () => {
    const lent = new Chat(world([usdc('300000000')])).say('Deposite 200 dólares de USDC na Aave', { type: 'SUPPLY', network: null, asset: 'USDC', amount: null, beneficiary: null, protocol: 'AAVE_V3', ...usd('200') }); expect(lent).toMatchObject({ kind: 'PROPOSAL' }); expect(lent.notes).toContain('US$ 200 ≈ 200 USDC');
    const moved = new Chat(world([usdc('300000000')])).say('Leve 50 USDC para a Arbitrum', { type: 'BRIDGE', sourceNetwork: null, destinationNetwork: 'ARBITRUM', asset: 'USDC', outputAsset: null, amount: '50', recipient: null }); expect(moved).toMatchObject({ kind: 'PROPOSAL' }); expect(moved.sentence).toContain('from Base to Arbitrum');
  });
  it('a figure in dollars nobody said is asked, never converted', () => {
    const chat = new Chat(world([usdc('300000000')])); for (const reply of [chat.say('Compre SOL', swap({ outputAsset: 'SOL', ...usd('75') })), chat.call('Quero render', 'plan_workflow_for_goal', goal({}, { use: 'SUPPLY' }, usd('75')))]) { expect(reply).toMatchObject({ kind: 'CLARIFICATION', read: false }); expect(JSON.stringify(reply.notes)).not.toContain('≈'); }
  });
});
describe('an open request in dollars, answered and changed', () => {
  const short = () => { const chat = new Chat(world([eth('8000000000000000')])); expect(chat.say('Troque 50 dólares de ETH por USDC na Base', swap({ network: 'BASE', inputAsset: 'ETH', outputAsset: 'USDC', ...usd('50') })).text).toBe('Saldo insuficiente. Outro valor?'); return chat; };
  it('another figure is dollars again, and any number of them may be tried', () => {
    const chat = short(); for (const value of ['45', '40', '35', '34', '33.5']) expect(chat.pick(value).text, value).toBe('Saldo insuficiente. Outro valor?');
    expect(chat.pick('20')).toMatchObject({ kind: 'PROPOSAL' }); expect(chat.last!.notes).toContain('US$ 20 ≈ 0,005 ETH');
  });
  it('no figure of the balance is offered for it, so none is ever taken for dollars or told to a model', () => { expect(awaitingAmount(short().s.state)).toBeNull(); });
  it('a change of the figure is a change of the value, and a token or a share ends it', () => {
    const less = short(); less.change('faz com 20', { amount: '20' }); expect(less.last).toMatchObject({ kind: 'PROPOSAL' }); expect(less.last!.notes).toContain('US$ 20 ≈ 0,005 ETH');
    const token = short(); token.change('faz com 0.004 ETH', { amount: '0.004' }); expect(token.last).toMatchObject({ kind: 'PROPOSAL' }); expect(token.last!.sentence).toContain('0.004 ETH'); expect(JSON.stringify(token.last!.notes)).not.toContain('≈');
    const half = short(); half.change('usa metade', { share: { kind: 'FRACTION', value: '1/2' } }); expect(half.s.state.draft).toMatchObject({ relative: { kind: 'FRACTION' } }); expect(JSON.stringify(half.s.state.draft!.extras)).not.toContain('worth');
  });
  it('where no balance is read, the token amount that is asked is answered as one', () => {
    const chat = new Chat(world([eth('8000000000000000')])); chat.reads = false; expect(chat.say('Troque 50 dólares de ETH por USDC na Base', swap({ network: 'BASE', inputAsset: 'ETH', outputAsset: 'USDC', ...usd('50') }))).toMatchObject({ kind: 'CLARIFICATION', read: false });
    expect(chat.pick('0.004')).toMatchObject({ kind: 'PROPOSAL' }); expect(chat.last!.sentence).toContain('0.004 ETH');
  });
  it('an amount with its token answers both, and what is said to be there can be sent', () => {
    const chat = new Chat(world([usdc('20000000')]), [contact('p', 'Pedro', PEDRO)]), asked = chat.say('Envie 50 dólares ao Pedro', send({ ...usd('50'), ...toPedro })); expect(asked).toMatchObject({ text: 'Saldo insuficiente. Outro valor?', notes: ['Disponível: 19,8412 USDC · Base'] });
    expect(chat.pick('19.8412 USDC')).toMatchObject({ kind: 'PROPOSAL' });
  });
  it('coming back to the question tells a model no more than the question did', () => {
    const chat = short(); chat.pick('Continuar meu pedido'); expect(chat.last!.text).toContain('Saldo insuficiente'); expect(chat.told()).not.toContain('insuficiente');
  });
});
describe('a balance that is there and cannot pay it here', () => {
  it('is never called too small', () => {
    // The money is on another network than the token wanted, or than the address paid; or the figure is finer than the token.
    for (const [text, action] of [['Troque 50 USDC por SOL', swap({ inputAsset: 'USDC', outputAsset: 'SOL', amount: '50' })], ['Troque 0.1234567 USDC por ETH', swap({ inputAsset: 'USDC', outputAsset: 'ETH', amount: '0.1234567' })]] as const) {
      const reply = new Chat(world([usdc('900000000')])).say(text, action); expect(reply.text, text).not.toContain('insuficiente'); expect(reply.command, text).toBeUndefined(); }
    expect(new Chat(world([solana('900000000')]), [contact('p', 'Pedro', PEDRO)]).say('Envie 50 USDC ao Pedro', send({ asset: 'USDC', amount: '50', ...toPedro })).text).not.toContain('insuficiente');
  });
  it('nor while a wallet of theirs was left out of the read', () => {
    const chat = new Chat(world([usdc('60000000')])); chat.omitted = 1; expect(chat.say('Troque 500 USDC por ETH', swap({ inputAsset: 'USDC', outputAsset: 'ETH', amount: '500' })).notes).toContain('Saldo não conferido.');
    const enough = new Chat(world([usdc('60000000')])); enough.omitted = 1; expect(enough.say('Troque 50 USDC por ETH', swap({ inputAsset: 'USDC', outputAsset: 'ETH', amount: '50' })).notes).toEqual(expect.arrayContaining(['Sai de: USDC · Base', 'Outros saldos não conferidos.']));
  });
  it('a bridge does not start where it ends, and a named protocol is where its deposit goes', () => {
    const chat = new Chat(world([usdc('60000000'), arbitrum('500000000')])); expect(chat.say('Leve 50 USDC para a Arbitrum', { type: 'BRIDGE', sourceNetwork: null, destinationNetwork: 'ARBITRUM', asset: 'USDC', outputAsset: null, amount: '50', recipient: null }).sentence).toContain('from Base to Arbitrum');
    const aave = new Chat(world([usdc('300000000'), solana('900000000')])); expect(aave.call('Coloca 200 dólares na Aave para mim', 'plan_workflow_for_goal', { language: 'PT', goal: { source: { network: null, asset: null, amount: null }, target: { network: null, asset: null, use: 'SUPPLY' }, ...usd('200'), protocol: 'AAVE_V3', recipientRef: 'SELF' } }).options).toEqual(['USDC · Base']);
  });
});
describe('what stays the person\'s', () => {
  it('an explicit network is never replaced by one with a better balance', () => {
    const chat = new Chat(world([usdc('10000000'), arbitrum('900000000')])), reply = chat.say('Troque 50 dólares de USDC por ETH na Base', swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', ...usd('50') }));
    expect(reply.command).toBeUndefined(); expect(reply.text).toBe('Saldo insuficiente. Outro valor?'); expect(JSON.stringify(reply.notes)).not.toContain('Arbitrum');
  });
  it('a request that says neither a token nor an amount is asked, and no balance is read for it', () => {
    const chat = new Chat(world([usdc('100000000')])); expect(chat.say('Converta parte dos meus recursos em stablecoins', swap({}))).toMatchObject({ kind: 'CLARIFICATION', read: false }); expect(looksForSource(financialIntentOf(chat.s.state))).toBe(false); expect(financialIntentOf(emptyConversation())).toBeNull();
  });
  it('no model is told what was found: neither a balance, nor that there was one', () => {
    const chat = new Chat(world([usdc('50000000'), arbitrum('100000000')])); chat.say('Troque 120 USDC por ETH', swap({ inputAsset: 'USDC', outputAsset: 'ETH', amount: '120' }));
    expect(chat.told()).toContain('which balance to use, or another amount'); expect(chat.told()).not.toMatch(/sozinho|Arbitrum|50 USDC|100 USDC/); expect(chat.last!.recall).toBe('which balance to use, or another amount'); expect(privateReport(chat.last!.recall!)).toBe(false);
  });
});
describe('the resolution itself', () => {
  const intent = (more: Partial<FinancialIntent> = {}): FinancialIntent => ({ goal: 'CONVERT', spends: 'USDC', receives: 'ETH', amount: { kind: 'TOKEN', value: '100' }, network: null, destination: null, pays: null, protocol: null, unresolved: ['network'], ...more }), signs = (snapshot: PortfolioSnapshot): Signers => ({ evm: snapshot.wallets[0]!.address, solana: FIXTURE_SOLANA });
  it('knows a token by its contract, never by its name, and counts FloFi\'s fee on top of what a payment sends', () => {
    const fake = world([usdc('900000000', { address: '0x' + '7'.repeat(40), catalog: false } as never)]); expect(resolveSource(intent(), fake, signs(fake))).toBeNull();
    const exact = world([usdc('100000000')]); expect(resolveSource(intent(), exact, signs(exact))).toMatchObject({ kind: 'RESOLVED' }); expect(resolveSource(intent({ goal: 'SEND', receives: null }), exact, signs(exact))).toMatchObject({ kind: 'SHORT' });
  });
  it('a deposit is offered only where FloFi takes that token', () => {
    const both = world([usdc('300000000'), usdc('300000000', { network: 'robinhood', address: '0x5fc5360d0400a0fd4f2af552add042d716f1d168', symbol: 'USDG' } as never)]);
    expect(resolveSource(intent({ goal: 'EARN', receives: null }), both, signs(both))).toMatchObject({ kind: 'RESOLVED', from: { network: 'BASE' } });
  });
});
