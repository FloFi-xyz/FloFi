// SPDX-License-Identifier: AGPL-3.0-only
/** HOTFIX-P1-FLIGHT-ACCESS-AND-CHAT-RECOVERY-001: what this tab keeps of the FloFi chat, for whom and for how long. A memory Storage only. */
import { beforeEach, describe, expect, it } from 'vitest';
import { readAutomationCall } from './automation-rules';
import { automationZoneNote, openAccountRecords, openAutomationCalls, openAutomationCards, type ChatMessage } from './chat-message';
import { CONVERSATION_LIMITS, CONVERSATION_STORAGE_PREFIX, conversationStorageKey, forgetConversations, historical, mayHoldSecret, pruneConversations, readConversation, storedMessage, writeConversation } from './conversation-persistence';
import { conversationScopeOf } from '../server/conversation-scope';
import { keptMessage } from './conversation-history';
import { PORTFOLIO_RECALL } from './portfolio-chat';
import { withScenarios } from './backtest-scenario';
import { backtestRecall } from './backtest-text';
const readCall = (value: unknown) => { const read = readAutomationCall(value); if (!read.ok) throw new Error(read.detail); return read.call; };
const KEY = new Uint8Array(32).fill(7);

let map: Map<string, string>;
const storage = () => ({ get length() { return map.size; }, key: (index: number) => [...map.keys()][index] ?? null, getItem: (key: string) => map.get(key) ?? null,
  setItem: (key: string, value: string) => { map.set(key, value); }, removeItem: (key: string) => { map.delete(key); } });
const A = 'A'.repeat(32), B = 'B'.repeat(32), NOW = Date.parse('2026-11-16T13:00:00Z');
const intro: ChatMessage = { id: 0, role: 'system', text: 'Hi FloFier!' };
const asked: ChatMessage = { id: 1, role: 'you', text: 'Swap 0.5 USDC to SOL on Solana' };
const answered: ChatMessage = { id: 2, role: 'flofi', text: 'Swap added to your workflow.', question: 'Would you like to add another action or review your workflow?',
  options: ['Add another action', 'Review workflow'], language: 'EN', variants: { EN: { text: 'Swap added.', options: ['Add another action'], question: 'Next?' },
    PT: { text: 'Troca adicionada.', options: ['Adicionar outra ação'], question: 'Próximo?' } } };
beforeEach(() => { map = new Map(); });

describe('conversation scope and keys', () => {
  it('derives one opaque scope per tenant and account, never the account id itself', () => {
    const scope = conversationScopeOf(KEY, 'default', 'acct_0123456789abcdef0123456789abcdef');
    expect(scope).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(scope).toBe(conversationScopeOf(KEY, 'default', 'acct_0123456789abcdef0123456789abcdef'));
    expect(scope).not.toBe(conversationScopeOf(KEY, 'other-tenant', 'acct_0123456789abcdef0123456789abcdef'));
    expect(scope).not.toBe(conversationScopeOf(KEY, 'default', 'acct_ffffffffffffffffffffffffffffffff'));
    expect(scope).not.toBe(conversationScopeOf(new Uint8Array(32).fill(8), 'default', 'acct_0123456789abcdef0123456789abcdef'));
    expect(scope).not.toContain('acct_');
    expect(conversationStorageKey(scope, 'workflow-1')).toBe(`${CONVERSATION_STORAGE_PREFIX}${scope}:workflow-1`);
    for (const bad of [null, undefined, '', 'short', 'has space'.repeat(4), '0x1111111111111111111111111111111111111111']) expect(conversationStorageKey(bad, 'workflow-1')).toBeNull();
    expect(conversationStorageKey(A, '')).toBeNull(); expect(conversationStorageKey(A, '../x')).toBeNull();
  });
});

describe('what is kept', () => {
  it('keeps the conversation of one account and workflow as read-only history (no answer buttons or open question)', () => {
    writeConversation(storage(), A, 'workflow-1', [intro, asked, answered], NOW);
    const restored = readConversation(storage(), A, 'workflow-1', NOW + 60_000)!;
    expect(restored.map(message => message.text)).toEqual([intro.text, asked.text, answered.text]);
    expect(restored[2]).toEqual(historical(answered));
    expect(restored[2]).not.toHaveProperty('options'); expect(restored[2]).not.toHaveProperty('question');
    expect(restored[2]!.variants).toEqual({ EN: { text: 'Swap added.' }, PT: { text: 'Troca adicionada.' } });
  });
  it('another account, another workflow or a record copied under another key reads nothing', () => {
    writeConversation(storage(), A, 'workflow-1', [intro, asked], NOW);
    expect(readConversation(storage(), B, 'workflow-1', NOW)).toBeNull();
    expect(readConversation(storage(), A, 'workflow-2', NOW)).toBeNull();
    map.set(conversationStorageKey(B, 'workflow-1')!, map.get(conversationStorageKey(A, 'workflow-1')!)!);
    expect(readConversation(storage(), B, 'workflow-1', NOW)).toBeNull();
  });
  it('writes nothing until the owner has said something, and nothing without a usable identity or storage', () => {
    writeConversation(storage(), A, 'workflow-1', [intro], NOW);
    writeConversation(storage(), null, 'workflow-1', [intro, asked], NOW);
    writeConversation(null, A, 'workflow-1', [intro, asked], NOW);
    expect(map.size).toBe(0);
  });
  it('never writes a typed private key, seed phrase or 64-hex secret', () => {
    const secrets = [`0x${'1f'.repeat(32)}`, 'my seed phrase is', 'abandon ability able about above absent absorb abstract absurd abuse access accident'];
    writeConversation(storage(), A, 'workflow-1', [intro, ...secrets.map((text, index) => ({ id: index + 1, role: 'you' as const, text })), { ...asked, id: 9 }], NOW);
    const stored = [...map.values()].join('');
    for (const secret of secrets) expect(stored).not.toContain(secret);
    expect(readConversation(storage(), A, 'workflow-1', NOW)!.map(message => message.text)).toEqual([intro.text, asked.text]);
  });
  it('also never writes the other shapes a wallet exports: a Solana secret key, a keypair byte array, a capitalised or numbered phrase', () => {
    const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident'.split(' ');
    const secrets = [
      phrase.map((word, index) => index === 0 ? 'Abandon' : word).join(' ') + '.',
      phrase.map((word, index) => `${index + 1}. ${word}`).join(' '),
      phrase.join(', '),
      '5'.repeat(1) + 'Kd3NBUAdUnhyzenEwVLy9pBKxSwXvE9FMPyEUJ5o9dFXJ8wK4NC2gk3s5x2CMqoMz9U3yW2RfcGmGx6bTnqrTqJh'.slice(0, 87),
      `[${Array.from({ length: 64 }, (_, index) => index * 3 % 256).join(',')}]`,
    ];
    for (const secret of secrets) expect(mayHoldSecret(secret), secret).toBe(true);
    // Ordinary requests, addresses and amounts are kept.
    for (const text of ['Swap 0.5 USDC to SOL on Solana', 'send 1 SOL to Fx7DkP2qWv9LbS3mRt8NcZ4yHj6Ue5Ag1oKiBhXwQrTs', 'what is a seed?',
      'please swap half my usdc to sol and send it to my main wallet']) expect(mayHoldSecret(text), text).toBe(false);
    writeConversation(storage(), A, 'workflow-1', [intro, ...secrets.map((text, index) => ({ id: index + 1, role: 'you' as const, text })), { ...asked, id: 9 },
      { id: 10, role: 'ai', text: `Interpreted as “import ${secrets[3]}”.` }], NOW);
    const stored = [...map.values()].join('');
    for (const secret of secrets) expect(stored).not.toContain(secret);
    expect(readConversation(storage(), A, 'workflow-1', NOW)!.map(message => message.text)).toEqual([intro.text, asked.text]);
  });
  it('refuses malformed or foreign records instead of repairing them', () => {
    const key = conversationStorageKey(A, 'workflow-1')!;
    for (const value of ['not json', 'null', '[]', JSON.stringify({ format: 'other', scope: A, workflowId: 'workflow-1', savedAt: NOW, messages: [intro] }),
      JSON.stringify({ format: 'flofi.conversation.v1', scope: A, workflowId: 'workflow-1', savedAt: NOW, messages: [{ id: 'x', role: 'you', text: 'hi' }] }),
      JSON.stringify({ format: 'flofi.conversation.v1', scope: A, workflowId: 'workflow-1', savedAt: NOW, messages: [{ id: 1, role: 'admin', text: 'hi' }] }),
      JSON.stringify({ format: 'flofi.conversation.v1', scope: A, workflowId: 'workflow-1', savedAt: NOW, messages: [] })]) {
      map.set(key, value);
      expect(readConversation(storage(), A, 'workflow-1', NOW), value).toBeNull();
    }
  });
});

describe('how long and how much', () => {
  it('drops a conversation older than the retention period (and removes it)', () => {
    writeConversation(storage(), A, 'workflow-1', [intro, asked], NOW);
    expect(readConversation(storage(), A, 'workflow-1', NOW + CONVERSATION_LIMITS.retentionMs)).not.toBeNull();
    expect(readConversation(storage(), A, 'workflow-1', NOW + CONVERSATION_LIMITS.retentionMs + 1)).toBeNull();
    expect(map.size).toBe(0);
  });
  it('a reload that reopens a conversation unchanged keeps its original time: the 24 hours count from the last new message', () => {
    writeConversation(storage(), A, 'workflow-1', [intro, asked], NOW);
    const later = NOW + CONVERSATION_LIMITS.retentionMs - 1000, restored = readConversation(storage(), A, 'workflow-1', later)!;
    writeConversation(storage(), A, 'workflow-1', restored, later);
    expect(readConversation(storage(), A, 'workflow-1', NOW + CONVERSATION_LIMITS.retentionMs + 1)).toBeNull();
    writeConversation(storage(), A, 'workflow-2', [intro, asked], NOW);
    writeConversation(storage(), A, 'workflow-2', [intro, asked, { id: 2, role: 'you', text: 'explain' }], later);
    expect(readConversation(storage(), A, 'workflow-2', NOW + CONVERSATION_LIMITS.retentionMs + 1)).not.toBeNull();
  });
  it('opening an account\'s conversation removes another account\'s and expired ones at once, before anything is typed', () => {
    writeConversation(storage(), B, 'workflow-b', [intro, asked], NOW);
    writeConversation(storage(), A, 'workflow-old', [intro, asked], NOW - CONVERSATION_LIMITS.retentionMs - 1);
    pruneConversations(storage(), A, NOW);
    expect(map.size).toBe(0);
    writeConversation(storage(), A, 'workflow-1', [intro, asked], NOW);
    pruneConversations(storage(), null, NOW);
    expect(map.size).toBe(1);
  });
  it('keeps the newest messages within the message and size limits', () => {
    const many = Array.from({ length: CONVERSATION_LIMITS.messages + 50 }, (_, id) => ({ id, role: 'you' as const, text: `message ${id}` }));
    writeConversation(storage(), A, 'workflow-1', many, NOW);
    const kept = readConversation(storage(), A, 'workflow-1', NOW)!;
    expect(kept).toHaveLength(CONVERSATION_LIMITS.messages);
    expect(kept.at(-1)!.text).toBe(`message ${CONVERSATION_LIMITS.messages + 49}`);
    const large = Array.from({ length: 40 }, (_, id) => ({ id, role: 'you' as const, text: 'swap 1 usdc '.repeat(1_700) }));
    writeConversation(storage(), A, 'workflow-2', large, NOW);
    expect(map.get(conversationStorageKey(A, 'workflow-2')!)!.length).toBeLessThanOrEqual(CONVERSATION_LIMITS.bytes);
    expect(readConversation(storage(), A, 'workflow-2', NOW)!.at(-1)!.id).toBe(39);
  });
  it('keeps at most the newest conversations of the account, and removes another account\'s when this one writes', () => {
    for (let index = 0; index < CONVERSATION_LIMITS.conversations + 5; index++) writeConversation(storage(), A, `workflow-${index}`, [intro, asked], NOW + index);
    expect(map.size).toBe(CONVERSATION_LIMITS.conversations);
    expect(readConversation(storage(), A, 'workflow-0', NOW + 100)).toBeNull();
    expect(readConversation(storage(), A, `workflow-${CONVERSATION_LIMITS.conversations + 4}`, NOW + 100)).not.toBeNull();
    writeConversation(storage(), B, 'workflow-b', [intro, asked], NOW + 200);
    expect([...map.keys()]).toEqual([conversationStorageKey(B, 'workflow-b')]);
  });
  it('sign-out removes every kept conversation of this tab; New workflow removes only its own', () => {
    writeConversation(storage(), A, 'workflow-1', [intro, asked], NOW); writeConversation(storage(), A, 'workflow-2', [intro, asked], NOW);
    map.set('flofi:editor-workflow:v1', 'kept');
    forgetConversations(storage(), { scope: A, workflowId: 'workflow-1' });
    expect(readConversation(storage(), A, 'workflow-1', NOW)).toBeNull(); expect(readConversation(storage(), A, 'workflow-2', NOW)).not.toBeNull();
    forgetConversations(storage());
    expect([...map.keys()]).toEqual(['flofi:editor-workflow:v1']);
  });
  it('a full or blocked storage never breaks the chat', () => {
    const full = { ...storage(), setItem: () => { throw new Error('QuotaExceededError'); } };
    expect(() => writeConversation(full, A, 'workflow-1', [intro, asked], NOW)).not.toThrow();
    const blocked = { ...storage(), getItem: () => { throw new Error('SecurityError'); } };
    expect(readConversation(blocked, A, 'workflow-1', NOW)).toBeNull();
  });
  it('FloFi\'s welcome stays first when older messages are dropped', () => {
    const many = [intro, ...Array.from({ length: CONVERSATION_LIMITS.messages + 20 }, (_, index) => ({ id: index + 1, role: 'you' as const, text: `message ${index + 1}` }))];
    writeConversation(storage(), A, 'workflow-1', many, NOW);
    const kept = readConversation(storage(), A, 'workflow-1', NOW)!;
    expect(kept).toHaveLength(CONVERSATION_LIMITS.messages);
    expect(kept[0]).toEqual(intro);
    expect(kept.at(-1)!.text).toBe(`message ${CONVERSATION_LIMITS.messages + 20}`);
  });
});

describe('restored Review summaries', () => {
  const review = { status: 'READY', label: 'Review ready', message: 'ok', canConfirm: true, steps: [{ number: 1, action: 'Swap', input: '0.5 USDC', pair: null, networks: 'Solana',
    provider: 'Jupiter', result: '0.007 SOL', resultLabel: 'Estimated output', minimum: null, slippage: null, priceImpact: null, details: [], destination: null }],
    fees: [{ label: 'Network fee', value: '0.000005 SOL' }], limits: [], warnings: [], approvals: [], walletRequests: ['Swap'], providerSteps: [], account: null, network: 'Solana',
    expiresAt: null, unknown: [], simulationProblem: null, sequence: null, totals: { additional: [], ceilings: [], excludes: [] }, flofiFee: { value: '0', note: 'none', recorded: false } };
  it('a Review summary the card can read is shown again; one kept by an earlier shape is restored as its text alone', () => {
    const shown = { id: 2, role: 'flofi' as const, text: 'Your workflow Review is ready.', review: review as never, variants: { EN: { text: 'Ready.', review: review as never }, PT: { text: 'Pronto.', review: review as never } } };
    writeConversation(storage(), A, 'workflow-1', [intro, asked, shown], NOW);
    expect(readConversation(storage(), A, 'workflow-1', NOW)![2]).toEqual(shown);
    const { flofiFee: _fee, ...older } = review; void _fee;
    const old = { ...shown, review: older as never, variants: { EN: { text: 'Ready.', review: older as never }, PT: { text: 'Pronto.', review: { steps: 'no' } as never } } };
    writeConversation(storage(), A, 'workflow-2', [intro, asked, old], NOW);
    const restored = readConversation(storage(), A, 'workflow-2', NOW)![2]!;
    expect(restored.text).toBe('Your workflow Review is ready.');
    expect(restored).not.toHaveProperty('review');
    expect(restored.variants).toEqual({ EN: { text: 'Ready.' }, PT: { text: 'Pronto.' } });
  });
});

describe('BUILD-FLOFI-V2-CHAT-EXECUTION-UX-004: an execution confirmation\'s explorer links', () => {
  const TX = 'https://basescan.org/tx/0x' + '1'.repeat(64);
  it('are kept as written (https only), in each language variant, and anything else makes the record unusable', () => {
    const confirmation = { id: 3, role: 'flofi', text: 'Transfer completed. You sent 0.1 USDC to Alrimar on Base.', explorer: [{ url: TX, label: 'View transaction' }],
      variants: { EN: { text: 'Transfer completed.', explorer: [{ url: TX, label: 'View transaction' }] }, PT: { text: 'Transferência concluída.', explorer: [{ url: TX, label: 'Ver transação' }] } } };
    expect(storedMessage(confirmation)).toMatchObject({ explorer: [{ url: TX }], variants: { PT: { explorer: [{ url: TX, label: 'Ver transação' }] } } });
    expect(storedMessage({ ...confirmation, explorer: [{ url: 'javascript:alert(1)', label: 'View transaction' }] })).toBeNull();
    // BUILD-FLOFI-COPILOT-PRESENTATION-001: an AI reply keeps its rich rendering when restored; any other value of the mark is refused.
    expect(storedMessage({ id: 3, role: 'ai', text: '**Bold**', rich: true })).toMatchObject({ rich: true });
    expect(storedMessage({ id: 3, role: 'ai', text: '**Bold**', rich: 'yes' })).toBeNull();
    expect(storedMessage({ id: 3, role: 'flofi', text: '**Bold**', rich: true })).toBeNull();
    // BUILD-BITCOIN-WALLET-003: a live Bitcoin transfer card is never restored from history.
    expect(historical({ id: 5, role: 'flofi', text: 'Here is your Bitcoin transfer.', bitcoinSend: { intent: 'SEND', recipient: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu' } }))
      .toEqual({ id: 5, role: 'flofi', text: 'Here is your Bitcoin transfer.' });
    // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: nor a live Bitcoin-origin conversion card.
    expect(historical({ id: 6, role: 'flofi', text: 'Here is your conversion from Bitcoin.', bitcoinBridge: { intent: 'STATUS' } }))
      .toEqual({ id: 6, role: 'flofi', text: 'Here is your conversion from Bitcoin.' });
    expect(historical({ id: 4, role: 'ai', text: '```flofi\n{"type":"actions","items":[{"label":"Research BONK"}]}\n```', rich: true }).text).toBe('[FloFi offered: Research BONK]');
    // Its quick actions are answer buttons: never restored (the drawn blocks stay).
    const reply = '**Bold**\n\n```flofi\n{"type":"notice","tone":"info","text":"x"}\n```\n\n```flofi\n{"type":"actions","items":[{"label":"Research BONK"}]}\n```';
    expect(historical({ id: 3, role: 'ai', text: reply, rich: true }).text).toBe('**Bold**\n\n```flofi\n{"type":"notice","tone":"info","text":"x"}\n```');
    expect(storedMessage({ ...confirmation, variants: { ...confirmation.variants, PT: { text: 'x', explorer: [{ url: 'http://example.org', label: 'x' }] } } })).toBeNull();
  });
});

describe('BUILD-FLOFI-UX-AUTOMATION-001: the plan mark is kept with the message', () => {
  it('keeps plan: true on any message of the turn and refuses any other value', () => {
    expect(storedMessage({ id: 3, role: 'flofi', text: 'Swap added.', plan: true })).toMatchObject({ plan: true });
    expect(storedMessage({ id: 3, role: 'ai', text: 'Done.', plan: true })).toMatchObject({ plan: true });
    expect(storedMessage({ id: 3, role: 'you', text: 'swap', plan: true })).toMatchObject({ plan: true });
    expect(storedMessage({ id: 3, role: 'flofi', text: 'Swap added.', plan: 'yes' })).toBeNull();
  });
});

describe('MASTER-003 P10: the steps a confirmation names are kept with it', () => {
  it('keeps each step\'s action and provider as written, and refuses anything that is not those short labels', () => {
    const steps = [{ action: 'Swap', provider: 'Uniswap V3' }, { action: 'Bridge', provider: null }];
    const message = { id: 3, role: 'flofi', text: 'Swap added.', steps };
    expect(storedMessage(message)).toMatchObject({ steps });
    expect(storedMessage({ id: 3, role: 'flofi', text: 'Swap added.' })).not.toHaveProperty('steps');
    for (const bad of ['Uniswap', [{ action: 'Swap' }], [{ action: 1, provider: null }], [{ action: 'Swap', provider: 'x'.repeat(81) }], Array.from({ length: 9 }, () => steps[0])])
      expect(storedMessage({ ...message, steps: bad }), JSON.stringify(bad).slice(0, 40)).toBeNull();
  });
});

describe('BUILD-FLOFI-DEFI-INTELLIGENCE-001: the notes kept with a private answer', () => {
  const subject = { thread: { root: { ask: 'TOTAL' }, last: { ask: 'BALANCE', assets: ['USDC'] } }, key: 'k'.repeat(32) };
  const report = { id: 3, role: 'ai', text: '### You have $7,162.00', rich: true, recall: 'Flofi showed the user their own portfolio report.', portfolio: subject };
  it('keeps what a model may read of it and what it was about, through this browser\'s storage', () => {
    expect(storedMessage(report)).toMatchObject({ recall: report.recall, portfolio: subject });
    const store = storage(), messages = [asked, storedMessage(report)!];
    writeConversation(store, A, 'workflow-1', messages, NOW);
    expect(readConversation(store, A, 'workflow-1', NOW)?.at(-1)).toMatchObject({ recall: report.recall, portfolio: subject });
    // Another account's conversation is another key: nothing of it is there.
    expect(readConversation(store, B, 'workflow-1', NOW)).toBeNull();
  });
  it('a note that does not read as one is replaced, never dropped: without it the report\'s own text would reach a model', () => {
    for (const recall of ['', ' ', 7, null, 'x'.repeat(601), 'a\u202eb', { text: 'x' }]) expect(storedMessage({ ...report, recall })?.recall).toBe(PORTFOLIO_RECALL.SHOWN);
    expect(storedMessage({ id: 3, role: 'ai', text: 'Hello.' })).not.toHaveProperty('recall');
  });
  it('a subject that does not read as one is dropped with the message kept, and holds nothing but its scope', () => {
    for (const portfolio of [7, {}, { ...subject, key: '0x' }, { ...subject, thread: { root: { ask: 'SEND' }, last: { ask: 'TOTAL' } } }].map((value, index) => index === 2 ? { ...subject, key: 'has space' } : value)) {
      const read = storedMessage({ ...report, portfolio });
      expect(read).toMatchObject({ text: report.text, recall: report.recall });
      expect(read).not.toHaveProperty('portfolio');
    }
    expect(storedMessage({ ...report, portfolio: { ...subject, total: '7162' } })?.portfolio).toEqual(subject);
    expect(storedMessage({ ...report, role: 'flofi', rich: undefined })).not.toHaveProperty('portfolio');
  });
  it('the account\'s conversation history keeps both, checked the same way', () => {
    expect(keptMessage(storedMessage(report)!)).toMatchObject({ recall: report.recall, portfolio: subject });
  });
});

describe('BUILD-FLOFI-AI-ORCHESTRATION-001: the cards of an agent conversation', () => {
  const id = (letter: string) => letter.repeat(26), KEPT = 'k.1', owner = `eip155:0x${'1'.repeat(40)}`;
  const alert = { version: 1, kind: 'PRICE_TRIGGER', name: 'Alert: ETH', timezone: 'UTC', expression: { version: 1, checkEveryMinutes: 15, root: { op: 'IS', id: 'c1', metric: 'PRICE', comparison: 'LT', value: '3000', subject: { asset: 'ETH' } } }, action: null, limits: { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, expiresAt: null };
  const ai = (at: number, more: Record<string, unknown>) => storedMessage({ id: at, role: 'ai', text: 'Here.', ...more })!, you = (at: number) => storedMessage({ id: at, role: 'you', text: 'ok' })!;
  const card = (letter: string, more: Record<string, unknown> = {}) => ({ proposalId: id(letter), key: KEPT, input: alert, ...more }), receipt = (letter: string) => card(letter, { ruleId: `aut_${id('e')}`, owner });
  it('several proposals are open together after later messages, until each is closed or created', () => {
    const shown = ai(1, { automationCards: [card('a'), card('b')] }); expect(openAutomationCards([shown, you(2)]).map(item => item.proposalId)).toEqual([id('a'), id('b')]);
    expect(openAutomationCards([shown, storedMessage({ id: 2, role: 'system', text: 'x', closed: [id('a')] })!]).map(item => item.proposalId)).toEqual([id('b')]);
    expect(openAutomationCards([shown, ai(2, { automationCards: [receipt('a')] })])).toMatchObject([{ proposalId: id('a'), ruleId: `aut_${id('e')}` }, { proposalId: id('b') }]);
  });
  it('one that was created and whose receipt no longer reads as one never comes back to be pressed again', () => {
    for (const broken of [card('a', { ruleId: 'rule-1' }), card('a', { ruleId: `aut_${id('e')}`, owner: 'nobody' }), card('a', { ruleId: 7 })]) expect(openAutomationCards([ai(1, { automationCards: [card('a')] }), ai(2, { automationCards: [broken] })])).toEqual([]);
  });
  it('a card that does not read as itself is not shown, and its message stays', () => {
    for (const bad of [card('a', { proposalId: 'x' }), card('a', { key: 'has space' }), card('a', { input: { ...alert, kind: 'TRANSFER' } }), 7, null]) { const read = ai(1, { automationCards: [bad] }); expect(read.text).toBe('Here.'); expect(openAutomationCards([read])).toEqual([]); }
    expect(openAutomationCalls([ai(1, { automationCalls: [{ proposalId: id('a'), key: KEPT, call: { op: 'SEND' } }] })])).toEqual([]); expect(openAccountRecords([ai(1, { accountCards: [{ proposalId: id('a'), key: KEPT, card: { kind: 'CONFIRM', write: { op: 'RECIPIENT_REMOVE' } } }] })])).toEqual([]);
    expect(storedMessage({ ...you(1), automationCards: [card('a')] })).not.toHaveProperty('automationCards');
  });
  it('a card that acts on what is there now is open only while the person has said nothing since', () => {
    const calls = ai(1, { automationCalls: [{ proposalId: id('a'), key: KEPT, call: readCall({ op: 'PAUSE', target: { all: true } }) }], accountCards: [{ proposalId: id('b'), key: KEPT, card: { kind: 'LIST', area: 'PLANS' } }] });
    expect([openAutomationCalls([calls]).length, openAccountRecords([calls]).length]).toEqual([1, 1]); expect([openAutomationCalls([calls, you(2)]).length, openAccountRecords([calls, you(2)]).length]).toEqual([0, 0]);
  });
  it('the clock of one proposal is its own', () => {
    const shown = [ai(1, { automationCards: [card('a'), card('b')] }), storedMessage({ id: 2, role: 'system', text: automationZoneNote('Europe/Lisbon', id('b')) })!]; expect(openAutomationCards(shown).map(item => (item.input as { timezone?: string }).timezone)).toEqual(['UTC', 'Europe/Lisbon']);
  });
  it('the contacts a message named come back with it, and nothing that is no contact does', () => {
    const id = `rcp_${'a'.repeat(26)}`, of = (named: unknown) => storedMessage({ id: 1, role: 'you', text: 'pay Ana', named })!.named; expect(of([{ id, label: 'Ana' }])).toEqual([{ id, label: 'Ana' }]);
    expect(of([{ id, label: 'Ana', address: '0x3333333333333333333333333333333333333333' }])).toEqual([{ id, label: 'Ana' }]); for (const bad of [undefined, 'Ana', [{ id: 'ana', label: 'Ana' }], [{ id, label: '' }], [{ id, label: 'x'.repeat(41) }], [{ id, label: 'A\u202ena' }], [null]]) expect(of(bad)).toBeUndefined();
  });
  it('a conversation of an earlier build opens as it did', () => { const old = [storedMessage({ id: 1, role: 'you', text: 'hi' })!, storedMessage({ id: 2, role: 'ai', text: 'Hello.' })!]; expect([openAutomationCards(old), openAutomationCalls(old), openAccountRecords(old)]).toEqual([[], [], []]); expect(Object.keys(old[1]!).sort()).toEqual(['id', 'role', 'text']); });
});
describe('BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: the recurring purchases tested in a conversation', () => {
  const { memory } = withScenarios(null, [{ asset: { coin: 'ETH' }, network: null, amount: '100', spend: 'USDC', schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'America/Sao_Paulo' }, start: '2026-08-18', end: '2026-11-16', assumed: ['TIMEZONE'] }]);
  const message: ChatMessage = { id: 3, role: 'ai', text: 'FloFi\'s card.', rich: true, backtests: memory, recall: backtestRecall(['A']) };
  it('are kept with the message that showed them, in this tab and in the account, and read whole again', () => {
    const stored = storedMessage(JSON.parse(JSON.stringify(historical(message)))); expect(stored).toMatchObject({ backtests: memory, recall: message.recall }); expect(keptMessage(message)).toMatchObject({ backtests: memory });
    // One that no longer reads as itself is dropped, and the message stays.
    const changed = JSON.parse(JSON.stringify(historical(message))) as { backtests: { scenarios: { amount: string }[] } }; changed.backtests.scenarios[0]!.amount = 'all of it'; expect(storedMessage(changed)).toMatchObject({ text: message.text }); expect(storedMessage(changed)).not.toHaveProperty('backtests');
    expect(message.recall).not.toMatch(/\d|Sao_Paulo/);
  });
});
