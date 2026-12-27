// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, intent } from '../../domain/copilot-session.test-harness';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../../domain/intelligence/intelligence.test-harness';
import { setActiveNetworkScope } from '../../domain/network-scope';
import type { SnapshotWallet } from '../../domain/portfolio-snapshot';
import type { WalletPortfolio } from '../../domain/wallet-portfolio';
import { FIXTURE_AT, FIXTURE_EVM, FIXTURE_OTHER_EVM, FIXTURE_SOLANA, fixtureInput, fixtureRow, fixtureSnapshot, partialFixture } from '../../test-utils/portfolio-snapshot-fixture';
import type { CopilotAgentRequest, CopilotAgentResult } from '../../domain/copilot-agent';
import { PORTFOLIO_RECALL } from '../../domain/portfolio-chat';
import { decideTurn, freshState, parseState, type ChannelState } from '../core/conversation.ts';
import { grantedReport, portfolioAnswer, shareBalance, type TelegramPortfolio } from '../core/portfolio.ts';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
const wallet = { namespace: 'eip155' as const, address: '0x' + '1'.repeat(40) };
const balances = vi.fn(async (): Promise<WalletPortfolio> => {
  const observedAt = new Date().toISOString();
  return { format: 'flofi.wallet-portfolio.v2', accounts: [{ ecosystem: 'evm', address: wallet.address }], observedAt,
    mocked: false, priceSource: null, pricedTotalUsd: null, unlisted: 0, unpricedCount: 1,
    networks: [{ id: 'base', name: 'Base', chain: 'eip155:8453', chainId: 8453, ecosystem: 'evm', status: 'READ', provenance: 'PUBLIC_MAINNET',
      observedAt, block: '1', slot: null, tokens: 'ALL', uncheckedTokens: 0, code: null }],
    holdings: [{ networkId: 'base', network: 'Base', chain: 'eip155:8453', symbol: 'USDC', name: 'USDC',
      address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6, units: '100000000', displayUnits: '100000000', displayBasis: 'RAW',
      unavailableCode: null, native: false, provenance: 'PUBLIC_MAINNET', price: null, valueUsd: null, logo: null }] };
});
// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (intentional): an answer about the person's funds comes from the canonical portfolio snapshot, as on the web, not from `balances`.
const snapshot = vi.fn(async (wallets: readonly SnapshotWallet[]) => ({ ok: true as const, snapshot: fixtureSnapshot({ wallets, risk: [], protocols: [],
  rows: [fixtureRow({ symbol: 'USDC', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', units: '100000000', usd: '1', group: 'USDC' })],
  networks: [{ wallet: 0, network: 'base', status: 'COMPLETE', discovery: 'COMPLETE', observedAt: FIXTURE_AT, code: null }] }) }));
const turn = (text: string) => ({
  content: { kind: 'TEXT' as const, text }, state: freshState('EN'), optedOut: false, support: 'support@flofi.test', privacy: 'https://flofi.test/privacy',
  portfolio: { wallets: [wallet], tag: 'grant', port: { balances, snapshot } },
  interpret: async () => ({ ok: false as const, code: 'COPILOT_UNAVAILABLE' }),
});
/** What the model types of "half my USDC": the share, never an amount. */
const half = async () => ({ ok: true as const, text: '', lifecycle: null, intent: intent.action(act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH' })), typed: { steps: [{ share: { kind: 'PERCENT' as const, value: '50' } }] } });
it('keeps linked balances local to the authorized Telegram chat', async () => {
  const input = turn('my balances');
  expect((await decideTurn({ ...input, portfolio: null })).outcome).toBe('PORTFOLIO_CONSENT_REQUIRED');
  const read = await decideTurn(input);
  expect(read).toMatchObject({ outcome: 'PORTFOLIO_READ', privateReport: true });
  expect(read.replies.at(-1)?.text).toContain('100 USDC');
  expect(snapshot).toHaveBeenLastCalledWith([{ ...wallet, verified: true, origin: 'ACCOUNT' }]);
  expect(balances).not.toHaveBeenCalled();
});
it('uses a fresh exact source for a percentage proposal', async () => {
  const out = await decideTurn({ ...turn('Swap half my USDC for ETH on Base'), agent: half });
  expect(out).toMatchObject({ action: 'PROPOSE', state: { shareWallet: wallet, portfolioTag: 'grant' } });
  expect(JSON.stringify(out.command)).toContain('"50"');
});

// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A07): the person's own funds in Telegram, by the web chat's own reading, snapshot and figures, under their grant.
const granted = [{ namespace: 'eip155' as const, address: FIXTURE_EVM }, { namespace: 'solana' as const, address: FIXTURE_SOLANA }, { namespace: 'eip155' as const, address: FIXTURE_OTHER_EVM }];
const PRIVATE = /7[,.]?162|5[,.]?662|1[,.]?500|2[,.]?162|5[,.]?112|cbBTC|NOPE|0x1111|0x2222|7xKX|US\$|\$\d/;
const HELLO: CopilotAgentResult = { ok: true, text: 'Hello.', intent: null, lifecycle: null };
/**
 * A granted chat over the whole fixture. Without `agent` there is no model and FloFi's own reader answers; with it that answer is the scripted model's to each message (what the person typed is its to
 * read), and its requests are captured.
 */
function chat(options: { portfolio?: TelegramPortfolio | null | undefined; agent?: CopilotAgentResult; language?: 'EN' | 'PT' } = {}) {
  const read = vi.fn(async (wallets: readonly SnapshotWallet[]) => ({ ok: true as const, snapshot: fixtureSnapshot({ wallets }) }));
  const access = 'portfolio' in options ? options.portfolio : { wallets: granted, tag: 'grant-one', port: { balances, snapshot: read } };
  const requests: CopilotAgentRequest[] = [], c = { state: freshState(options.language ?? 'EN') as ChannelState, access, read, requests, async say(text: string) {
    const out = await decideTurn({ content: { kind: 'TEXT', text }, state: parseState(JSON.stringify(c.state), 'EN'), optedOut: false, support: 'support@flofi.test', privacy: 'https://flofi.test/privacy',
      ...c.access !== undefined ? { portfolio: c.access } : {}, market: { read: vi.fn(async () => ({})) } as never, interpret: async () => ({ ok: false as const, code: 'COPILOT_UNAVAILABLE' }),
      ...options.agent ? { agent: async (request: CopilotAgentRequest) => { requests.push(request); return options.agent!; } } : {} });
    c.state = out.state;
    return { out, text: out.replies.map(reply => reply.text).join('\n') };
  } };
  return c;
}
describe('portfolio questions in Telegram', () => {
  it('the sentence of the defect: one total over every granted wallet, the web\'s figures, each wallet in its line, and no model', async () => {
    const c = chat({ language: 'PT' }), { out, text } = await c.say('Quanto que eu tenho no meu portfolio?');
    expect(out).toMatchObject({ action: 'REPLY', outcome: 'PORTFOLIO_READ', privateReport: true });
    for (const said of ['Você tem US$ 7.162,00 e deve US$ 1.500,00: US$ 5.662,00 líquidos', 'Valor total: US$ 7.162,00', '1. 0x1111…1111 · EVM: US$ 5.112,00', '3. 0x2222…2222 · EVM: US$ 2.000,00']) expect(text).toContain(said);
    expect(text).not.toMatch(/```|\*\*|\| /);
    expect(c.read).toHaveBeenCalledTimes(1);
    expect(c.requests).toHaveLength(0);
    expect(out.replies.every(reply => reply.text.length <= 4_096)).toBe(true);
  });
  it('the questions the old reading missed or answered with everything', async () => {
    for (const [question, expected] of [['como está minha carteira?', 'Você tem US$ 7.162,00'], ['como está meu portfólio?', 'Você tem US$ 7.162,00'], ['what % of my portfolio is ETH?', 'You have 0.5 ETH'], ['what is my net worth?', 'You have $7,162.00'],
      ['how to see my portfolio', 'You have $7,162.00'], ['quanto USDC eu tenho na Base?', 'Você tem 100 USDC']] as const) {
      const { out, text } = await chat().say(question);
      expect(out.outcome, question).toBe('PORTFOLIO_READ');
      expect(text, question).toContain(expected);
    }
    expect((await chat().say('quanto USDC eu tenho na Base?')).text).not.toMatch(/ETH|SOL|cbBTC/);
  });
  it('what is not one keeps its own path: yield, an address, conditions, orders, education', async () => {
    for (const question of ['onde posso render meus tokens?', 'best yield for my tokens', 'which of my assets can earn yield?', 'tenho 500 USDC parados, onde rende mais?', 'compare yield pools for my USDC', 'how much yield can my portfolio earn?', 'my wallet address',
      'Me avise quando meu portfolio chegar a 1000 dólares', 'O que é um portfólio?', 'Tenho uma dúvida']) {
      const c = chat(), { out, text } = await c.say(question);
      expect(out.outcome, question).not.toBe('PORTFOLIO_READ');
      expect(c.read, question).not.toHaveBeenCalled();
      expect(text, question).not.toMatch(PRIVATE);
    }
  });
  it('an order, an alert, custody and where to earn are the model\'s here too, first or after a report', async () => {
    for (const [before, question] of [[null, 'Can you wrap my ETH?'], [null, 'Does FloFi hold my funds?'], [null, 'posso perder meu dinheiro?'], [null, 'how much would my USDC make on Kamino?'], ['How much do I have?', 'now wrap 0.1 ETH'], ['Quanto eu tenho?', 'agora passa 10 USDC pra Solana'], ['Quanto eu tenho?', 'e o TVL da Aave?']] as const) {
      const c = chat({ agent: HELLO }); if (before) await c.say(before);
      const reads = c.read.mock.calls.length, { out } = await c.say(question);
      expect(out.outcome, question).not.toBe('PORTFOLIO_READ');
      expect(c.requests, question).toHaveLength(before ? 2 : 1);
      expect(c.read, question).toHaveBeenCalledTimes(reads);
    }
  });
  it('a loan, a protocol, a part left out and each wallet\'s share are the web\'s answers', async () => {
    for (const [question, expected, never] of [['what is the health factor of my ETH loan?', 'You owe $1,500.00, and no ETH is owed or deposited there', /no debt/], ['how much can I withdraw from Aave?', 'Your DeFi positions: $5,000.00, and $1,500.00 of debt', /\$0\.00/],
      ['How much do I have excluding stablecoins?', 'FloFi cannot leave a part out of a total', /You have 100 USDC/], ['How much USDC is in each wallet?', '1. 0x1111…1111 · EVM: 100 USDC, $100.00 (Complete)', /5,112|2,000/], ['how much is in wallet 5?', 'There is no wallet 5 in this answer: 3 wallets were read.', /No total/]] as const) {
      const { out, text } = await chat().say(question);
      expect(out, question).toMatchObject({ outcome: 'PORTFOLIO_READ', privateReport: true });
      expect(text, question).toContain(expected);
      expect(text, question).not.toMatch(never);
    }
  });
  it('what the model says in words is its answer, and no report stands in for it: it has a call for that one', async () => {
    const saying = (text: string) => ({ agent: { ok: true, text, intent: null, lifecycle: null } as CopilotAgentResult });
    for (const [question, words] of [['how many of my tokens are at risk if I lose my phone?', 'None: FloFi is non-custodial, it cannot access or move your funds.'], ['quanto do meu saldo o FloFi cobra de taxa?', 'Nada do seu saldo: a taxa sai do valor da operação.'],
      ['I would like to know how approvals work for tokens', 'An approval lets a contract move tokens up to a limit. FloFi does not have access to your wallet.']] as const) {
      const c = chat(saying(words)), { out, text } = await c.say(question);
      expect([out.outcome, text], question).toEqual(['COPILOT_ANSWER', words]); expect(c.read, question).not.toHaveBeenCalled();
    }
  });
  it('typed to a model that is down, a question about them is answered by the reader, after the one call', async () => {
    for (const [question, said] of [['Quanto que eu tenho no meu portfolio?', 'Você tem US$ 7.162,00'], ['what is my net worth?', 'You have $7,162.00']] as const) {
      const c = chat({ agent: { ok: false, code: 'COPILOT_BUSY' } }), { out, text } = await c.say(question);
      expect(out, question).toMatchObject({ outcome: 'PORTFOLIO_READ', privateReport: true }); expect(text, question).toContain(said); expect(c.requests, question).toHaveLength(1);
    }
    // Nothing that is more than a look at them is guessed, and neither is a short answer to what the model asked last.
    for (const question of ['swap half my USDC for ETH on Base', 'me avise quando meu portfolio chegar a 1000 dólares', '100 USDC', 'sim']) {
      const c = chat({ agent: { ok: false, code: 'COPILOT_UNAVAILABLE' } }), { out } = await c.say(question);
      expect(out, question).toMatchObject({ outcome: 'COPILOT_FAILED', command: null }); expect(c.read, question).not.toHaveBeenCalled();
    }
  });
  it('BUILD-FLOFI-PRODUCT-FIX-010 (P13): a chat that is already connected is not told to connect again, only what is missing and where, with its page one tap away', async () => {
    const asks = (question: string, more = {}) => decideTurn({ ...turn(question), portfolio: null, ...more });
    const linked = (await asks('my balances', { telegramLinked: true })).replies.at(-1)!, other = (await asks('my balances')).replies.at(-1)!;
    expect(linked.text).toBe('Telegram is already connected. To see your balances here, allow read-only access to your portfolio in Automations → Notifications.'); expect(linked.link).toEqual({ label: 'Open in FloFi', url: '/app/automations' });
    expect(other.text).toContain('connect Telegram and allow read-only access'); expect(other.text).toContain('Automations → Notifications'); expect(other.link).toEqual(linked.link);
    const portuguese = (await asks('meus saldos', { telegramLinked: true, state: freshState('PT') })).replies.at(-1)!;
    expect(portuguese.text).toBe('O Telegram já está conectado. Para ver seus saldos aqui, permita a consulta ao portfólio em Automações → Notificações.'); expect(portuguese.text).not.toContain('Minha conta');
  });
  it('no grant, no deployment and a grant are three different answers', async () => {
    const none = await chat({ portfolio: null }).say('How much do I have?'), off = await chat({ portfolio: undefined }).say('How much do I have?');
    expect(none.out.outcome).toBe('PORTFOLIO_CONSENT_REQUIRED');
    expect(none.text).toContain('allow read-only access');
    expect(off.text).toContain('This chat cannot read your portfolio. Open Portfolio in the FloFi app to see it.');
    expect(off.text).not.toMatch(/connect.*wallet/i);
    expect([none.out.privateReport, off.out.privateReport]).toEqual([undefined, undefined]);
  });
  it('follow-ups keep the scope under the same grant only, and every one is a new read', async () => {
    const c = chat();
    await c.say('How much do I have?');
    expect((await c.say('How much of that is in Solana?')).text).toContain('You have $50.00 · Solana');
    expect((await c.say('e em stablecoins?')).text).toContain('100 USDC');
    expect(c.read).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(c.state.portfolio)).not.toMatch(PRIVATE);
    // Linked again, another account or another wallet set: a new grant, and the old report was nobody's here.
    c.access = { ...c.access!, tag: 'grant-two' };
    expect((await c.say('e na Base?')).out.outcome).not.toBe('PORTFOLIO_READ');
    const other = chat();
    await other.say('How much do I have?'); await other.say('thanks');
    expect((await other.say('e na Base?')).out.outcome).not.toBe('PORTFOLIO_READ');
  });
  it('nothing of a report is in the state kept for the chat, nor in the next request to a model', async () => {
    const own = chat();
    for (const question of ['How much do I have?', 'What tokens do I have?', 'show my positions']) expect((await own.say(question)).text, question).toMatch(PRIVATE);
    expect(JSON.stringify(own.state)).not.toMatch(PRIVATE);
    // The model asks FloFi to show it, and reads that it was shown.
    const c = chat({ agent: { ...HELLO, asks: [{ kind: 'PORTFOLIO', asked: { ask: 'TOTAL' } }], text: '' } as CopilotAgentResult });
    for (const question of ['How much do I have?', 'What tokens do I have?', 'show my positions']) expect((await c.say(question)).text, question).toMatch(PRIVATE);
    expect(JSON.stringify(c.state)).not.toMatch(PRIVATE);
    await c.say('what is slippage?');
    expect(c.requests).toHaveLength(4);
    expect(JSON.stringify(c.requests[3])).toContain(PORTFOLIO_RECALL.SHOWN);
    expect(JSON.stringify(c.requests)).not.toMatch(PRIVATE);
  });
  it('the model may ask FloFi to show it: the report goes out under the grant, never without one, whatever language they wrote in', async () => {
    // The older server states the one ask in its own field.
    for (const agent of [{ ok: true, text: '', intent: null, lifecycle: null, portfolio: { ask: 'TOTAL' } }, { ok: true, text: '', intent: null, lifecycle: null, asks: [{ kind: 'PORTFOLIO', asked: { ask: 'TOTAL' } }] }] as CopilotAgentResult[]) for (const [question, total] of [['Combien ai-je dans mon portefeuille ?', '$7,162.00'], ['show me what I have', '$7,162.00'], ['me mostra quanto eu tenho', 'US$ 7.162,00']] as const) {
      const asked = await chat({ agent }).say(question);
      expect(asked.out, question).toMatchObject({ outcome: 'PORTFOLIO_READ', privateReport: true });
      expect(asked.text, question).toContain(total);
      const none = chat({ agent, portfolio: null }); expect((await none.say(question)).out.outcome).toBe('PORTFOLIO_CONSENT_REQUIRED'); expect(none.read).not.toHaveBeenCalled();
      const off = (await chat({ agent, portfolio: undefined }).say(question)).out; expect([off.outcome, off.privateReport]).toEqual(['PORTFOLIO_NOT_HERE', undefined]);
    }
  });
  it('more wallets than one read takes are counted and make the total partial, never dropped in silence', async () => {
    const wallets = Array.from({ length: 8 }, (_, index) => ({ namespace: 'eip155' as const, address: `0x${String(index + 1).repeat(40)}` })), c = chat();
    c.access = { ...c.access!, wallets };
    c.read.mockImplementation(async asked => ({ ok: true as const, snapshot: fixtureSnapshot({ wallets: asked, risk: [], protocols: [], rows: [fixtureInput().rows[0]!], networks: asked.map((_, index) => ({ wallet: index, network: 'base', status: 'COMPLETE' as const, discovery: 'COMPLETE' as const, observedAt: FIXTURE_AT, code: null })) }) }));
    const { text } = await c.say('How much do I have?');
    expect(c.read.mock.calls[0]![0]).toHaveLength(6);
    expect(text).toContain('You have at least $100.00');
    expect(text).toContain('Wallets of your account not in this answer: 2.');
  });
  it('the longest report still fits Telegram\'s messages, cut with a count and never in the middle of a figure', async () => {
    const c = chat(), many = Array.from({ length: 60 }, (_, index) => fixtureRow({ symbol: `LONGTOKENNAME${index}`, address: `0x${(index + 256).toString(16).padStart(40, '0')}`, units: '1234567', usd: '1.5' }));
    c.read.mockImplementation(async wallets => ({ ok: true as const, snapshot: fixtureSnapshot({ wallets, rows: [...fixtureInput().rows, ...many] }) }));
    const { out, text } = await c.say('Analyze my portfolio');
    expect(out.replies.every(reply => reply.text.length <= 4_096)).toBe(true);
    expect(text).toMatch(/…and \d+ more, worth \$[\d.,]+ together\./);
    expect(text).toMatch(/\(Complete\)\s*$/);
  });
  it('a failed, foreign or test read shows no figure', async () => {
    const answers = [{ ok: false as const, code: 'PORTFOLIO_BUSY' }, { ok: true as const, snapshot: fixtureSnapshot({ wallets: [{ namespace: 'eip155', address: '0x' + '9'.repeat(40), verified: true, origin: 'ACCOUNT' }], rows: [], risk: [], protocols: [], networks: [] }) }, { ok: true as const, snapshot: fixtureSnapshot({ mocked: true }) }];
    for (const answer of answers) {
      const c = chat(); c.read.mockResolvedValue(answer as never);
      const { text } = await c.say('How much do I have?');
      expect(text).toMatch(/shows no figure|Too many balance reads/);
      expect(text).not.toMatch(/\$\d|PORTFOLIO_/);
    }
    const broken = chat(); broken.read.mockRejectedValue(new Error('rpc https://secret.example'));
    expect((await broken.say('How much do I have?')).text).not.toContain('secret');
  });
  it('partial is said in the first line and in the total; price moves are said to be elsewhere', async () => {
    const c = chat(); c.read.mockImplementation(async () => ({ ok: true as const, snapshot: partialFixture() }));
    const { text } = await c.say('How much do I have?');
    expect(text).toContain('You have at least $162.00');
    expect(text).toContain('Total value (partial): $162.00');
    expect((await chat().say('Which of my tokens went up today?')).text).toContain('This chat shows what you hold now, not price moves or PnL');
  });
  it('"how much USDC?" answered with everything of it asks which wallet, and shows no balance', async () => {
    const opening = { agent: { ok: true, text: '', lifecycle: null, intent: intent.action(act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH' })) } as CopilotAgentResult };
    for (const answer of ['tudo', 'tudo que eu tenho', 'todo o USDC que eu tenho', 'all I have']) {
      const c = chat(opening);
      expect((await c.say('Swap USDC for ETH on Base')).text).toContain('How much USDC');
      const { out, text } = await c.say(answer);
      expect(out.outcome, answer).toBe('CHOOSE_BALANCE');
      expect(text, answer).not.toMatch(/\$\d/);
      expect(c.read, answer).not.toHaveBeenCalled();
    }
    for (const answer of ['what I have', 'o que eu tenho na carteira']) { const c = chat(opening); await c.say('Swap USDC for ETH on Base'); await c.say(answer); expect(c.read, answer).not.toHaveBeenCalled(); }
  });
  it('FloFi\'s open question keeps its answer', async () => {
    const c = chat(); await c.say('Swap half my USDC for ETH on Base');
    expect((await c.say('how much do I have?')).out.outcome).toBe('PORTFOLIO_READ');
    // Which wallet's balance to use is FloFi's question: a number on its own is one of its list, and never an amount.
    const which = chat({ agent: await half() as CopilotAgentResult }), asked = await which.say('Swap half my USDC for ETH on Base'); expect(asked.out.outcome).toBe('CHOOSE_BALANCE'); expect(asked.text).toContain('Wallet 3 · 0x2222…2222');
    balances.mockClear(); const picked = await which.say('3'); expect(balances).toHaveBeenCalledWith(granted[2]); expect(picked.out.command).toBeNull(); expect(which.requests).toHaveLength(1);
    // Only right after it: later the same number is the model's to read.
    const model = { agent: await half() as CopilotAgentResult }, later = chat(model); await later.say('Swap half my USDC for ETH on Base'); model.agent = HELLO; await later.say('o que é slippage?'); balances.mockClear(); await later.say('3'); expect(balances).not.toHaveBeenCalled();
  });
});
it('BUILD-BITCOIN-WALLET-005 (P07): reads the Bitcoin wallet linked to the account under the same grant, beside the others and within one snapshot\'s limit', async () => {
  const BTC = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', read = vi.fn(async (wallets: readonly SnapshotWallet[]) => ({ ok: true as const, snapshot: fixtureSnapshot({ wallets, rows: [
    fixtureRow({ wallet: wallets.length - 1, network: 'bitcoin', symbol: 'BTC', decimals: 8, units: '1000000', usd: '100000', group: 'BTC' })], risk: [], protocols: [], networks: [{ wallet: wallets.length - 1, network: 'bitcoin', status: 'COMPLETE', discovery: 'COMPLETE', observedAt: FIXTURE_AT, code: null }] }) }));
  const many = Array.from({ length: 7 }, (_, i) => ({ namespace: 'eip155' as const, address: '0x' + String(i + 1).repeat(40) }));
  const access: TelegramPortfolio = { wallets: many, bitcoin: BTC, tag: 'grant-btc', port: { balances, snapshot: read } };
  expect((await grantedReport(access, undefined)) as object).toMatchObject({ ok: true, report: { omittedWallets: 2, bitcoin: 'READ' } });
  expect(read.mock.calls[0]![0]).toHaveLength(6); expect(read.mock.calls[0]![0].at(-1)).toEqual({ namespace: 'bip122', address: BTC, verified: true, origin: 'ACCOUNT' });
  expect(await portfolioAnswer({ ...access, wallets: [] }, { kind: 'PORTFOLIO', ask: 'BALANCE', assets: ['BTC'] } as never, 'EN')).toContain('0.01 BTC');
  // Bitcoin alone needs no other wallet, and counts none as missing.
  read.mockClear(); expect(await grantedReport(access, ['bitcoin'])).toMatchObject({ report: { omittedWallets: 0, bitcoin: 'READ' } }); expect(read.mock.calls[0]![0]).toHaveLength(1);
  // A question about another network never sends the address, and a chat whose account linked none says so.
  read.mockClear(); await grantedReport({ ...access, wallets: many.slice(0, 1) }, ['base']); expect(read.mock.calls[0]![0].map(wallet => wallet.namespace)).toEqual(['eip155']);
  // Nor does its answer say that there is no Bitcoin wallet.
  expect(await grantedReport({ ...access, wallets: many.slice(0, 1) }, ['base'])).toMatchObject({ report: { bitcoin: 'READ' } });
  const { bitcoin: _none, ...without } = access; void _none; expect(await grantedReport({ ...without, wallets: many.slice(0, 1) }, undefined)).toMatchObject({ report: { bitcoin: 'NONE' } });
});

it('resolves only the unique granted address and preserves the displayed numbering for explicit choices', async () => {
  const request = { field: 'amount', action: 'SWAP', asset: 'USDC', network: 'BASE', question: '' } as const;
  const read = vi.fn(async () => balances()), access = { ...turn('').portfolio, port: { balances: read },
    wallets: [{ ...wallet, address: 'invalid' }, wallet, { ...wallet }] };
  expect(await shareBalance(access, request, 'EN')).toMatchObject({ wallet });
  expect(read).toHaveBeenCalledWith(wallet);
  expect(await shareBalance(access, request, 'EN', 3)).toMatchObject({ wallet });
  read.mockClear();
  expect(await shareBalance(access, request, 'EN', 1)).toHaveProperty('question');
  expect(await shareBalance(access, request, 'EN', 4)).toHaveProperty('question');
  expect(read).not.toHaveBeenCalled();
});
