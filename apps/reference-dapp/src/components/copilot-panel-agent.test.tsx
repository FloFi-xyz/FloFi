// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the panel of a conversation a model reads. What is proven here: a button of FloFi's is sent as pressed (with the message it was on), a suggestion the model wrote is
 * not, every message of the last answer keeps its buttons, and several cards are there at once, each below the message that brought it, moved and never mounted again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TreeHarness, treeNodes, treeText, type TreeNode } from '../test-utils/tree-harness';
import type { ChatMessage, FlofiConversation } from '../state/flofi-conversation';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks, useContext: () => ({}), useSyncExternalStore: (_: unknown, get: () => unknown) => get(), useId: () => 'id' }));
const spoken = vi.hoisted((): (string | null)[] => []);
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ language: 'EN', t: (value: string, ...args: unknown[]) => value.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)])) }), translate: (_: string, value: string) => value, SpokenLanguage: ({ language, children }: { language: string | null; children: unknown }) => { spoken.push(language); return children; } }));
vi.mock('./copilot-automation-proposal', () => ({ CopilotAutomationProposal: () => 'ONE', CopilotAutomationProposals: ({ cards }: { cards: readonly { proposalId: string }[] }) => `PROPOSAL ${cards.map(card => card.proposalId).join()}` }));
vi.mock('./copilot-automation-calls', () => ({ CopilotAutomationCalls: ({ call }: { call: { op: string } }) => `SAVED ${call.op}` }));
vi.mock('./copilot-account-card', () => ({ AccountCards: ({ records }: { records: readonly { proposalId: string }[] }) => `ACCOUNT ${records.map(record => record.proposalId).join()}` }));
vi.mock('./copilot-guardian-card', () => ({ GuardianCards: ({ records }: { records: readonly unknown[] }) => `GUARDIANS ${records.length}` }));
const { CopilotPanel, focusAfterCard } = await import('./copilot-panel');
const { CopilotAutomationProposals } = await import('./copilot-automation-proposal'), { CopilotAutomationCalls } = await import('./copilot-automation-calls'), { GuardianCards } = await import('./copilot-guardian-card'), accountCard = await import('./copilot-account-card'), proposalCard = await import('./copilot-automation-proposal');

const input = { version: 1, kind: 'PRICE_TRIGGER', name: 'Alert: ETH', timezone: 'UTC', condition: { asset: 'ETH', type: 'PRICE_BELOW', threshold: '3000' }, action: null, limits: { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, expiresAt: null };
const messages: ChatMessage[] = [{ id: 1, role: 'you', text: 'two alerts, my contacts and remove Ana' }, { id: 2, role: 'ai', text: 'Two proposals.', options: ['Undo this change'] }, { id: 3, role: 'ai', text: 'Remove Ana?', options: ['Review workflow'] }];
const send = vi.fn(), created = vi.fn();
function conversation(more: Partial<Record<keyof FlofiConversation, unknown>> = {}): FlofiConversation {
  const at: Record<string, number> = { a: 2, b: 2, c: 3 };
  return { messages, input: '', setInput: vi.fn(), send, submit: vi.fn(), busy: false, direct: true, question: null, execution: null, phase: 'AUTHORING', copilot: { mode: 'live', enabled: true, busy: false, mayInterpret: true, portfolio: vi.fn() }, automation: null, dismissAutomation: vi.fn(),
    anchored: true, cardAt: (id: string) => at[id] ?? null, pressable: (id: number) => id > 1, theirWords: () => [], ruleMemory: { places: [], last: null }, account: {}, accountCards: [{ proposalId: 'c', key: 'k', card: { kind: 'LIST', area: 'RECIPIENTS' } }], automationCalls: [],
    automationCards: [{ proposalId: 'a', key: 'k', input }, { proposalId: 'b', key: 'k', input }], automationCardChanged: { dismiss: vi.fn(), zone: vi.fn(), created, report: vi.fn(), alert: vi.fn() }, automationCallChanged: { report: vi.fn(), dismiss: vi.fn() }, accountCardChanged: vi.fn(), chooseAccount: vi.fn(), guardianCards: [], ...more } as unknown as FlofiConversation;
}
let tree: TreeHarness;
const draw = (chat: FlofiConversation, more: Record<string, unknown> = {}) => tree.render(CopilotPanelElement({ conversation: chat, ...more }));
const CopilotPanelElement = (props: Record<string, unknown>) => ({ $$typeof: Symbol.for('react.transitional.element'), type: CopilotPanel, key: null, props, _store: {} }) as unknown as TreeNode;
const button = (value: ReturnType<typeof draw>, label: string) => { const found = treeNodes(value).find(node => node.type === 'button' && treeText(node) === label); if (!found) throw new Error(`${label}: ${treeNodes(value).filter(node => node.type === 'button').map(treeText).join(' | ')}`); return found as unknown as { props: { onClick(): void; disabled?: boolean } }; };
beforeEach(() => { tree = new TreeHarness(); send.mockReset(); created.mockReset(); spoken.length = 0; vi.stubGlobal('window', { matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }), addEventListener: () => undefined, removeEventListener: () => undefined }); });
afterEach(() => { tree.unmount(); vi.unstubAllGlobals(); });

describe('what is sent', () => {
  it('a button of FloFi\'s is pressed, with the message it was on; both messages of the last answer keep theirs', () => {
    const shown = draw(conversation()); button(shown, 'Undo this change').props.onClick(); button(shown, 'Review workflow').props.onClick();
    expect(send.mock.calls).toEqual([['Undo this change', { pressed: true, from: 2 }], ['Review workflow', { pressed: true, from: 3 }]]);
  });
  it('without a model reading, only the last message keeps its buttons', () => { const shown = draw(conversation({ anchored: false, pressable: undefined })); expect(() => button(shown, 'Undo this change')).toThrow(); button(shown, 'Review workflow'); });
});

describe('while it is being answered', () => {
  const asked: ChatMessage[] = [{ id: 1, role: 'you', text: 'what is slippage? and my balance' }], words: ChatMessage = { id: 2, role: 'ai', text: 'Slippage is a price move.', rich: true };
  /** The rows of the conversation, each by what it says. */
  const rows = (more: { messages?: readonly ChatMessage[]; streamed?: unknown; reading?: boolean; anchored?: boolean }) => { const value = draw(conversation({ automationCards: [], accountCards: [], busy: true, reading: more.reading ?? false, messages: more.messages ?? asked, ...more.anchored === undefined ? {} : { anchored: more.anchored }, copilot: { mode: 'live', enabled: true, busy: true, mayInterpret: true, portfolio: vi.fn(), streamed: more.streamed ?? null } }));
    return treeNodes(value).filter(node => typeof (node as { props?: { className?: unknown } }).props?.className === 'string' && /^chat-row /.test((node as unknown as { props: { className: string } }).props.className)).map(node => treeText(node).replace(/^FLOFI COPILOT · AI|^FLOFI|^YOU/, '').trim()); };
  it('the words are a row of their own and the wait is the row below, in one text from the question to the whole answer: when they become a message, no row changes', () => {
    const tools = { progress: 'TOOLS', tools: ['show_portfolio_report'] }; expect(rows({ reading: true })).toEqual(['what is slippage? and my balance', 'Interpreting your message…']);
    const writing = rows({ reading: true, streamed: { text: words.text, ...tools } }); expect(writing).toEqual(['what is slippage? and my balance', 'Slippage is a price move.', 'Interpreting your message…']); expect(rows({ messages: [...asked, words], streamed: { text: '', ...tools } })).toEqual(writing);
    for (const running of [tools, { progress: 'TOOLS', tools: ['get_quote'] }, { progress: 'WORKFLOW', tools: [] }]) expect(rows({ reading: true, streamed: { text: '', ...running } })).toEqual(['what is slippage? and my balance', 'Interpreting your message…']);
    expect(rows({ reading: true, streamed: { text: words.text, progress: null, tools: [] } })).toEqual(writing.slice(0, 2));
  });
  it('a message that has been read is not said to be read again, under an answer or while a change of the plan lands', () => { expect(rows({ messages: [...asked, words] })).toHaveLength(2); expect(rows({ reading: false })).toHaveLength(1); });
  it('without a model reading, the line is there until the answer is, as before', () => { expect(rows({ anchored: false })).toEqual(['what is slippage? and my balance', 'Interpreting your message…']); expect(rows({ anchored: false, messages: [...asked, words] }).at(-1)).toBe('Interpreting your message…'); });
});

describe('several cards at once', () => {
  it('each is below the message that brought it, and stays the same card when a later message comes', () => {
    const text = treeText(draw(conversation())); expect(text.indexOf('Two proposals.')).toBeLessThan(text.indexOf('PROPOSAL a')); expect(text.indexOf('PROPOSAL a')).toBeLessThan(text.indexOf('PROPOSAL b')); expect(text.indexOf('PROPOSAL b')).toBeLessThan(text.indexOf('Remove Ana?')); expect(text.indexOf('Remove Ana?')).toBeLessThan(text.indexOf('ACCOUNT c'));
    const later = treeText(draw(conversation({ messages: [...messages, { id: 4, role: 'you', text: 'thanks' }, { id: 5, role: 'ai', text: 'You are welcome.' }] }))); expect(later.indexOf('PROPOSAL b')).toBeLessThan(later.indexOf('Remove Ana?')); expect(later.indexOf('ACCOUNT c')).toBeLessThan(later.indexOf('You are welcome.')); expect(later.match(/PROPOSAL a/g)).toHaveLength(1);
  });
  it('are in the language FloFi was asked to answer in, and otherwise as the page', () => { draw(conversation({ spokenLanguage: 'PT' })); expect(spoken.filter(language => language === 'PT')).toHaveLength(3); spoken.length = 0; draw(conversation()); expect(spoken.filter(language => language !== null)).toEqual([]); });
  it('a message in another language than the page\'s is whole in it, with a model reading; its buttons send it as it is', () => {
    const english: ChatMessage = { id: 2, role: 'ai', text: 'Proposal dismissed.', options: ['Undo this change'], language: 'EN', fixedLanguage: true }, own = (more = {}) => { spoken.length = 0; draw(conversation({ automationCards: [], accountCards: [], messages: [messages[0]!, english], ...more })); return [...spoken]; };
    expect(own()).toEqual(['EN']); expect(own({ anchored: false })).toEqual([null]); expect(own({ messages: [messages[0]!, { ...english, fixedLanguage: undefined }] })).toEqual([null]);
  });
  it('no single proposal is drawn beside them, and without anchors they come after the last message', () => {
    expect(treeText(draw(conversation({ automation: input })))).not.toContain('ONE'); const text = treeText(draw(conversation({ anchored: false }))); expect(text.indexOf('Remove Ana?')).toBeLessThan(text.indexOf('PROPOSAL a'));
    expect(treeText(draw(conversation({ automationCards: [], accountCards: [], automation: input })))).toContain('ONE');
  });
  it('each automation and Guardian card is given the account of the page, for the server to compare; none without a model reading, nor signed out', () => {
    const given = (more: Record<string, unknown>) => { draw(conversation({ automationCalls: [{ proposalId: 'd', key: 'k', call: { op: 'LIST' } }], guardianCards: [{ proposalId: 'e', key: 'k', card: {} }], accountScope: 'page', ...more })); return [CopilotAutomationProposals, CopilotAutomationCalls, GuardianCards].map(card => (tree.propsOf(card as never)[0] as unknown as { scope?: string }).scope); };
    expect(given({})).toEqual(['page', 'page', 'page']); for (const more of [{ anchored: false }, { accountScope: null }]) expect(given(more)).toEqual([undefined, undefined, undefined]);
  });
  it('the account cards and the one proposal of an older conversation are given it too', () => {
    const { AccountCards } = accountCard, { CopilotAutomationProposal } = proposalCard, given = (more: Record<string, unknown>) => { draw(conversation({ automationCards: [], automation: input, accountScope: 'page', ...more })); return [AccountCards, CopilotAutomationProposal].map(card => (tree.propsOf(card as never)[0] as unknown as { scope?: string }).scope); };
    expect(given({})).toEqual(['page', 'page']); for (const more of [{ anchored: false }, { accountScope: null }]) expect(given(more)).toEqual([undefined, undefined]);
  });
  it('what became of a button is told with the wallet it was pressed for', () => {
    const wallet = { namespace: 'eip155', address: `0x${'1'.repeat(40)}` }, chat = conversation(); draw(chat, { automation: { owner: wallet, kind: null, proof: null, walletFor: () => ({ owner: wallet }), principals: [] } }); const report = { text: null, recall: 'x' };
    (tree.propsOf(CopilotAutomationProposals)[0] as unknown as { onReport(id: string, report: unknown): void }).onReport('a', report); expect(chat.automationCardChanged.report).toHaveBeenCalledExactlyOnceWith('a', report, wallet);
  });
  it('a created one is kept with the wallet it was created in', () => {
    const wallet = { namespace: 'eip155', address: `0x${'1'.repeat(40)}` }, refreshed = vi.fn(); draw(conversation(), { automation: { owner: wallet, kind: null, proof: null, walletFor: () => ({ owner: wallet }), principals: [], onCreated: refreshed } });
    (tree.propsOf(CopilotAutomationProposals)[0] as unknown as { onCreated(id: string, rule: string): void }).onCreated('a', 'rule'); expect(created).toHaveBeenCalledWith('a', 'rule', wallet); expect(refreshed).toHaveBeenCalledTimes(1);
  });
});

describe('the keyboard, when the card it was on is gone', () => {
  const place = (more: object = {}) => ({ isConnected: true, focus: vi.fn(), setAttribute: vi.fn(), ...more }) as unknown as HTMLElement & { focus: ReturnType<typeof vi.fn> };
  it('goes to the newest message, and is taken from nobody who is somewhere else or whose card is still there', () => {
    const message = place(), log = { querySelectorAll: () => [place(), message] } as unknown as HTMLElement, body = place(), document = { activeElement: body, body } as unknown as Document;
    expect(focusAfterCard(place(), log, document)).toBe(false); expect(focusAfterCard(null, log, document)).toBe(false); expect(message.focus).not.toHaveBeenCalled();
    expect(focusAfterCard(place({ isConnected: false }), log, { activeElement: place(), body } as unknown as Document)).toBe(true); expect(message.focus).not.toHaveBeenCalled();
    expect(focusAfterCard(place({ isConnected: false }), log, document)).toBe(true); expect(message.setAttribute).toHaveBeenCalledWith('tabindex', '-1'); expect(message.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
  });
});
