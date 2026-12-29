// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConversationWalletContext } from './canvas-step-action';
import { CopilotPanel, CopilotPresentationContext, planCardPlace } from './copilot-panel';
import { EditorOverviewPanel } from './editor-overview-panel';
import { NetworkChoices, networkChoiceOptions, orderNetworkChoices } from './conversation-cards';
const kept = vi.hoisted(() => ({ portfolio: null as unknown }));
vi.mock('../appv2/portfolio-store', async original => ({ ...await original<typeof import('../appv2/portfolio-store')>(), useKeptPortfolio: () => ({ evm: null, solana: null, at: 0, loading: false, failed: false, refresh: () => undefined, ...kept }) }));
import type { EditorOverview, EditorStep } from '../domain/editor-overview';
import { FLOFI_WELCOME, FLOFI_WELCOME_COMMANDS } from '../domain/assistant-welcome';
import { LocaleProvider, translate } from '../i18n/locale';
import { conversationCopy } from '../domain/conversation-copy';
import { automationZoneNote, shownMessage } from '../domain/chat-message';
import type { ChatMessage, FlofiConversation } from '../state/flofi-conversation';

// Presentation unit: the conversation itself is covered by the lifecycle and interpreter suites.
function conversation(direct: boolean, messages: ChatMessage[] = []): FlofiConversation {
  return { messages: [{ id: 0, role: 'system', text: direct ? FLOFI_WELCOME_COMMANDS
    : 'Review each proposed change before applying it.' }, ...messages], input: '', setInput: vi.fn(), send: vi.fn(), busy: false,
    copilot: { mode: 'off', enabled: false, busy: false, mayInterpret: false }, automation: null, dismissAutomation: vi.fn(), phase: direct ? 'AUTHORING' : null,
    question: null, execution: null, direct } as unknown as FlofiConversation;
}
describe('Copilot product presentation', () => {
  it('moves only a bound wallet confirmation into the plan and keeps the decline option', () => {
    const copy = conversationCopy('EN');
    const view = conversation(true, [{ id: 1, role: 'flofi', text: 'Pending', executionNotice: true },
      { id: 2, role: 'flofi', text: 'Request', options: [copy.executeYes, copy.executeNo] }]);
    const render = (question: FlofiConversation['question']) => renderToStaticMarkup(
      <LocaleProvider initialLanguage="EN"><CopilotPresentationContext.Provider value={{ executing: true, walletRow: true,
        after: <ConversationWalletContext.Consumer>{control => <section>{control}</section>}</ConversationWalletContext.Consumer> }}>
        <CopilotPanel conversation={{ ...view, question }}/>
      </CopilotPresentationContext.Provider></LocaleProvider>);
    const html = render('CONFIRM_EXECUTION');
    expect(html.match(/data-lifecycle-action="conversation-wallet"/g)).toHaveLength(1);
    expect(html).not.toContain('>Pending<');
    expect(html).toContain(copy.executeNo);
    expect(render(null)).not.toContain('conversation-wallet');
  });
  it('BUILD-FLOFI-BRIDGE-LIVE-FIX-003: is the FloFi Assistant (official symbol + title), with a product prompt and no internal guidance', () => {
    const html = renderToStaticMarkup(createElement(CopilotPanel, { conversation: conversation(false) }));
    expect(html).toMatch(/<h2 class="assistant-title"><span class="flofi-avatar flofi-avatar-title" aria-hidden="true">.*\/brand\/flofi-symbol-light\.svg.*<\/span><span>FloFi Assistant<\/span><\/h2>/);
    expect(html).toContain('aria-label="FloFi Assistant"');
    expect(html).not.toContain('ASSISTANT'); expect(html).not.toContain('<h2>Copilot</h2>');
    // P0 approved UX (board 04): the label stays for assistive technology, visually hidden.
    expect(html).toContain('<label for="mock-prompt" class="sr-only">Describe your flow</label>');
    expect(html).toContain('Review each proposed change before applying it.');
    // Exclude the legacy input id: it is not visible copy and stays compatible with integrations.
    const visibleCopy = html.replace(/<[^>]*>/g, '');
    expect(visibleCopy).not.toMatch(/GRYLOO|mock|demo|local command|no model|slippage 50 bps|ticks/i);
  });
  it('BUILD-FLOFI-CONVERSATIONAL-001 / BUILD-FLOFI-BRIDGE-LIVE-FIX-003: the workspace chat welcomes briefly: simulate, review, and execute with the wallet', () => {
    // The signing and risk disclosures live at the Review card and the wallet request (covered by the conversation-card and lifecycle suites).
    const html = renderToStaticMarkup(createElement(CopilotPanel, { conversation: conversation(true) }));
    expect(html).toContain('data-conversation-phase="AUTHORING"');
    expect(html).toContain('Then simulate, review, and execute with your wallet.');
    expect(html).not.toContain('Review each proposed change before applying it.');
  });
  it('offers suggested answers only on FloFi’s latest message, so an older button cannot answer a newer question', () => {
    const html = renderToStaticMarkup(createElement(CopilotPanel, { conversation: conversation(true, [
      { id: 1, role: 'flofi', language: 'EN', text: 'Swap added to your workflow: 1 USDC.', question: 'Would you like to add another action or review your workflow?', options: ['Add another action', 'Review workflow'] },
      { id: 2, role: 'you', text: 'Review workflow' },
      { id: 3, role: 'flofi', language: 'EN', text: 'Here is the review of your workflow.', question: 'Do you confirm this workflow?', options: ['Yes, I confirm', 'No'] },
    ]) }));
    expect(html).toContain('Yes, I confirm'); expect(html).toContain('Do you confirm this workflow?');
    expect(html).not.toContain('>Add another action</button>'); expect(html).not.toContain('>Review workflow</button>');
    expect(html.match(/class="copilot-options"/g)).toHaveLength(1);
  });
  it('never shows the line that keeps the clock of a proposal, and the message before it is still the latest', () => {
    const html = renderToStaticMarkup(createElement(CopilotPanel, { conversation: conversation(true, [{ id: 1, role: 'flofi', language: 'EN', text: 'Which day?', question: 'Which day?', options: ['Monday', 'Friday'] }, { id: 2, role: 'system', text: automationZoneNote('Europe/Lisbon') }]) }));
    expect(html).toContain('Monday'); expect(html).not.toMatch(/Europe\/Lisbon|time zone/);
  });
});

describe('board 06: while the whole-workflow Review is open beside the cards', () => {
  it('shows no second Review card; FloFi\'s text, its requote note and its answers stay', () => {
    const review = { steps: [], fees: [], totals: { additional: [], ceilings: [], excludes: [] }, unknown: [], flofiFee: { recorded: false, value: 'None', note: '' },
      expiresAt: null, account: null, network: null, warnings: [], limits: [], approvals: [], sequence: null } as unknown as NonNullable<ChatMessage['review']>;
    const messages: ChatMessage[] = [{ id: 1, role: 'flofi', language: 'EN', text: 'Here is the review of your workflow.', review,
      notes: ['The quote changed since your last Review.'], question: 'Do you confirm this workflow?', options: ['Yes, I confirm', 'No'] } as ChatMessage];
    const shown = renderToStaticMarkup(createElement(CopilotPanel, { conversation: conversation(true, messages) }));
    expect(shown).toContain('class="conversation-review"');
    const open = renderToStaticMarkup(createElement(CopilotPanel, { conversation: conversation(true, messages), reviewInPanel: true }));
    expect(open).not.toContain('class="conversation-review"');
    expect(open).toContain('Here is the review of your workflow.');
    expect(open).toContain('The quote changed since your last Review.');
    expect(open).toContain('>Yes, I confirm</button>');
  });
});

describe('BUILD-FLOFI-BRIDGE-LIVE-FIX-003 FloFi Assistant avatars and welcome', () => {
  const chat = (language: 'EN' | 'PT', mode: 'live' | 'replay' | 'unavailable') => ({ messages: [{ id: 0, role: 'system', text: FLOFI_WELCOME_COMMANDS },
    { id: 1, role: 'you', text: 'Swap 0.001 ETH to USDC on Base' }, { id: 2, role: 'flofi', text: 'Swap added to your workflow.', language }],
    input: '', setInput: () => undefined, send: () => undefined, busy: false, copilot: { mode, enabled: true, busy: false, mayInterpret: true },
    automation: null, dismissAutomation: () => undefined, phase: null, question: null, execution: null, direct: true }) as unknown as Parameters<typeof CopilotPanel>[0]['conversation'];
  it('shows the official FloFi symbol beside the assistant and a person beside the owner, keeping each role name for screen readers', () => {
    const html = renderToStaticMarkup(createElement(CopilotPanel, { conversation: chat('EN', 'live') }));
    expect(html.match(/class="chat-row chat-row-flofi"><span class="flofi-avatar flofi-avatar-message"/g)).toHaveLength(2);
    expect(html).toMatch(/class="chat-row chat-row-you"><div class="message you"><small class="sr-only">YOU<\/small><p>Swap 0.001 ETH to USDC on Base<\/p><\/div><span class="user-avatar" aria-hidden="true"><svg/);
    expect(html).toContain('<small class="sr-only">FLOFI</small>');
    expect(html).not.toMatch(/<img[^>]+src="(?!\/brand\/flofi-symbol-(?:light|dark)\.svg)/);
  });
  it('welcomes in one short paragraph (EN exact), and says so when no AI model reads the words', () => {
    expect(renderToStaticMarkup(createElement(CopilotPanel, { conversation: chat('EN', 'live') }))).toContain(`<p>${FLOFI_WELCOME}</p>`);
    expect(FLOFI_WELCOME).toBe('Hi FloFier! Describe an action in your own words, change a step, or ask about this workflow. Then simulate, review, and execute with your wallet.');
    expect(renderToStaticMarkup(createElement(CopilotPanel, { conversation: chat('EN', 'replay') }))).toContain('Replay mode: recorded answers, no AI model.');
    expect(renderToStaticMarkup(createElement(CopilotPanel, { conversation: chat('EN', 'unavailable') }))).toContain('as an exact command');
  });
  it('the PT-BR welcome is the exact approved copy', () => {
    expect(translate('PT', FLOFI_WELCOME)).toBe('Olá, FloFier! Descreva uma ação com suas palavras, altere uma etapa ou tire dúvidas sobre seu fluxo. Depois simule, revise e execute com sua carteira.');
    // P0 approved UX (board 16 §4, intentional change): the approved Brazilian Portuguese name.
    expect(translate('PT', 'FloFi Assistant')).toBe('Assistente FloFi');
  });
});

describe('P0 approved UX: the FloFi panel (board 04) and choosing the network in the chat (board 05)', () => {
  it('Send is an icon button inside the field, neutral until there is text, with the approved placeholder', () => {
    const empty = renderToStaticMarkup(createElement(CopilotPanel, { conversation: conversation(true) }));
    expect(empty).toMatch(/<div class="chat-input"><input id="mock-prompt"[^>]*placeholder="Ask or request a change"[^>]*\/><button type="submit" class="chat-send" aria-label="Send message" title="Send message" disabled=""><svg[^>]*aria-hidden="true"/);
    // Empty: disabled, so it never looks inert while being clickable.
    expect(empty).not.toContain('data-ready');
    expect(empty).not.toMatch(/>Send<\/button>/);
    const typed = renderToStaticMarkup(createElement(CopilotPanel, { conversation: { ...conversation(true), input: 'swap 1 usdc for eth' } as FlofiConversation }));
    expect(typed).toContain('class="chat-send" aria-label="Send message" title="Send message" data-ready="true"');
    const busy = renderToStaticMarkup(createElement(CopilotPanel, { conversation: { ...conversation(true), input: 'x', busy: true } as FlofiConversation }));
    expect(busy).toMatch(/class="chat-send" aria-label="Send message" title="Send message" aria-busy="true" disabled=""><span class="chat-send-spinner" aria-hidden="true">/);
  });

  const step = (n: number, kind: EditorStep['status']['kind'] = 'configured'): EditorStep => ({ nodeId: `n${n}`, step: n, action: 'Swap', flow: 'USDC → WETH',
    status: { kind, label: kind === 'configured' ? 'Configured' : kind === 'draft' ? 'Draft' : 'Needs attention', detail: 'detail' } });
  const plan = (steps: EditorStep[]): EditorOverview => ({ count: steps.length, steps, networks: ['Base'], state: 'configured',
    attention: steps.filter(item => item.status.kind === 'attention'), drafts: 0, invalid: false });
  it('shows no workflow summary for one step, and one collapsed "Plan · n steps" line for two or more, without repeating "Configured"', () => {
    const showStep = vi.fn();
    expect(renderToStaticMarkup(createElement(EditorOverviewPanel, { overview: plan([step(1)]), showStep }))).toBe('');
    expect(renderToStaticMarkup(createElement(EditorOverviewPanel, { overview: plan([]), showStep }))).toBe('');
    const html = renderToStaticMarkup(createElement(CopilotPanel, { conversation: conversation(true), overview: createElement(EditorOverviewPanel, { overview: plan([step(1), step(2)]), showStep }) }));
    expect(html).toMatch(/<button type="button" class="editor-overview-toggle" aria-expanded="false" aria-controls="([^"]+)"><span>Plan · 2 steps<\/span>[\s\S]*?<div id="\1" class="editor-overview-body" hidden="">/);
    expect(html).not.toMatch(/Workflow summary|Configured|editor-state-pill/);
    // Each step brings its own card into view (the expanded list), with its label only when something needs doing.
    expect(html).toContain('aria-label="Show step 1: Swap"');
    const attention = renderToStaticMarkup(createElement(EditorOverviewPanel, { overview: plan([step(1), step(2, 'attention')]), showStep }));
    expect(attention).toContain('aria-label="Show step 2: Swap (Needs attention)"');
    expect(attention).toMatch(/<span>Plan · 2 steps<\/span><span class="editor-card-status" data-card-status="attention">Needs attention<\/span>/);
    expect(showStep).not.toHaveBeenCalled();
  });
  it('MASTER-003 P10: each step of the plan beside the Canvas has its provider\'s mark and name; a bridge has neither until its route is selected, then follows it', () => {
    const bridge = { ...step(2), action: 'Bridge', flow: 'USDC → SOL · Base → Solana' }, supply = { ...step(3), action: 'Supply', flow: 'USDC → Aave V3' };
    const shown = (route: string) => renderToStaticMarkup(createElement(EditorOverviewPanel, { overview: plan([step(1), bridge, supply]), showStep: vi.fn(), providers: { n1: 'Uniswap V3', n2: route, n3: 'Aave V3' } }));
    const marks = (html: string) => [...html.matchAll(/data-provider="([^"]*)"/g)].map(match => match[1]);
    const flows = (html: string) => [...html.matchAll(/editor-overview-step-flow">([^<]*)</g)].map(match => match[1]);
    expect(marks(shown('Universal Router'))).toEqual(['Uniswap', 'none', 'Aave']);
    // The lending line already names its protocol: it is not written twice.
    expect(flows(shown('Universal Router'))).toEqual(['USDC → WETH · Uniswap V3', 'USDC → SOL · Base → Solana', 'USDC → Aave V3']);
    expect(marks(shown('Relay'))[1]).toBe('Relay'); expect(flows(shown('Relay'))[1]).toBe('USDC → SOL · Base → Solana · Relay');
    expect(marks(shown('Mayan'))[1]).toBe('Mayan'); expect(flows(shown('Mayan'))[1]).toBe('USDC → SOL · Base → Solana · Mayan');
    // The step's name for assistive technology is unchanged.
    expect(shown('Relay')).toContain('aria-label="Show step 2: Bridge"');
  });

  const networkQuestion: ChatMessage = { id: 1, role: 'ai', text: 'Which network should Flofi use for the swap?', options: ['Base Sepolia', 'Base', 'Arbitrum One', 'Ethereum'] };
  it('lists the answers to a network question as 48 px network buttons (icon + name) instead of chips, each sending its own answer', () => {
    const send = vi.fn();
    const html = renderToStaticMarkup(createElement(CopilotPanel, { conversation: { ...conversation(true, [networkQuestion]), send } as FlofiConversation }));
    expect(html).toContain('<div class="conversation-network-choices" role="group" aria-label="Choose a network">');
    expect(html).not.toContain('class="copilot-options"');
    expect([...html.matchAll(/class="conversation-network-choice"[^>]*aria-label="([^"]+)"/g)].map(match => match[1])).toEqual(['Base Sepolia', 'Base', 'Arbitrum One', 'Ethereum']);
    expect(html.match(/<span class="conversation-network-icon" aria-hidden="true">/g)).toHaveLength(4);
    // Nothing is chosen or sent by showing the list, and no answer is marked as the wallet's without a connected wallet.
    expect(html).not.toMatch(/data-wallet|aria-pressed|Your wallet/);
    expect(send).not.toHaveBeenCalled();
    // Answers that are not networks keep the suggestion chips.
    expect(networkChoiceOptions(['Add another action', 'Review workflow'])).toBeNull();
    expect(networkChoiceOptions(['Base'])).toBeNull();
    expect(networkChoiceOptions(['Base (8453)', 'Arbitrum One'])).toEqual(['Base (8453)', 'Arbitrum One']);
  });

  it('BUILD-FLOFI-PRODUCT-FIX-010 (P11): says that the wallet holds none of the token to spend, or what it holds on each network, and nothing before the wallet was read', () => {
    const draw = (read: unknown, language: 'EN' | 'PT' = 'PT') => { kept.portfolio = read; return renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: language, children: createElement(NetworkChoices, { options: ['Base', 'Arbitrum One'], walletChain: 'eip155:8453', spends: 'ETH', onPick: vi.fn() }) })); };
    const networks = [['base', 'eip155:8453'], ['arbitrum-one', 'eip155:42161']].map(([id, chain]) => ({ id, chain, status: 'READ', ecosystem: 'evm', tokens: 'ALL' }));
    expect(draw({ networks, holdings: [] })).toContain('Você não tem ETH em nenhuma destas redes.');
    const held = draw({ networks, holdings: [{ networkId: 'base', chain: 'eip155:8453', address: null, native: true, symbol: 'ETH', decimals: 18, units: '900000000000000', displayUnits: '900000000000000', displayBasis: 'RAW', unavailableCode: null, valueUsd: null }] });
    expect(held).toContain('0,0009 ETH'); expect(held).not.toContain('Você não tem'); expect(held.match(/conversation-network-balance/g)).toHaveLength(1);
    expect(draw(null)).not.toMatch(/Você não tem|conversation-network-balance/); kept.portfolio = null;
  });
  it('lists the connected wallet’s network first, tagged "Your wallet", without selecting it', () => {
    const options = ['Arbitrum One', 'Ethereum', 'Base', 'Robinhood Chain'];
    expect(orderNetworkChoices(options, 'eip155:8453')).toEqual({ options: ['Base', 'Arbitrum One', 'Ethereum', 'Robinhood Chain'], wallet: 'Base' });
    expect(orderNetworkChoices(options, 'eip155:10')).toEqual({ options, wallet: null });
    expect(orderNetworkChoices(options, null)).toEqual({ options, wallet: null });
    const onPick = vi.fn();
    const html = renderToStaticMarkup(createElement(NetworkChoices, { options, walletChain: 'eip155:8453', onPick }));
    expect(html).toMatch(/<div class="conversation-network-choices" role="group" aria-label="Choose a network"><button type="button" class="conversation-network-choice" data-wallet="true" aria-label="Base" aria-describedby="([^"]+)">[\s\S]*?<span id="\1" class="conversation-network-wallet">Your wallet<\/span><\/button>/);
    expect(html.match(/data-wallet/g)).toHaveLength(1);
    expect(html).not.toMatch(/aria-pressed|aria-checked|aria-selected/);
    expect(onPick).not.toHaveBeenCalled();
    expect(translate('PT', 'Your wallet')).toBe('Sua carteira'); expect(translate('PT', 'Choose a network')).toBe('Escolha uma rede');
  });
});

// P0 hotfix (locale contract): FloFi's deterministic messages are rendered in both languages when written and shown in the CURRENT language, so
// switching language never leaves "Review workflow" or "Step 2 of 2" behind in a Portuguese chat (or Portuguese in an English one).
describe('chat messages follow the current interface language', () => {
  const both = (build: (c: ReturnType<typeof conversationCopy>) => { text: string; options?: string[]; question?: string }) =>
    ({ EN: build(conversationCopy('EN')), PT: build(conversationCopy('PT')) });
  const written: ChatMessage = { id: 1, role: 'flofi', language: 'EN', text: conversationCopy('EN').stepCompleted(2, 2, null),
    variants: both(c => ({ text: c.stepCompleted(2, 2, null), question: c.nextQuestion, options: [c.addAnother, c.review] })) };
  const page = (language: 'EN' | 'PT', messages: ChatMessage[]) => renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: language,
    children: createElement(CopilotPanel, { conversation: conversation(true, messages) }) }));
  it('a message written in English is shown in Portuguese after the switch, and back', () => {
    const pt = page('PT', [written]), en = page('EN', [written]);
    expect(pt).toContain(conversationCopy('PT').stepCompleted(2, 2, null)); expect(pt).toContain(conversationCopy('PT').review);
    for (const english of ['Review workflow', 'Step 2 of 2', conversationCopy('EN').nextQuestion]) expect(pt, english).not.toContain(english);
    expect(en).toContain('Step 2 of 2'); expect(en).toContain('Review workflow'); expect(en).not.toContain(conversationCopy('PT').review);
    expect(shownMessage(written, 'PT')).toMatchObject({ language: 'PT', text: conversationCopy('PT').stepCompleted(2, 2, null) });
  });
  it('a catalog system message carries its values as parameters, rendered in the current language', () => {
    const proposal: ChatMessage = { id: 2, role: 'system', text: 'Proposal: {0}. Review against revision {1} before applying.', params: ['swap 2 USDC to WETH', '3'] };
    expect(page('PT', [proposal])).toContain(translate('PT', 'Proposal: {0}. Review against revision {1} before applying.', 'swap 2 USDC to WETH', '3'));
    expect(page('EN', [proposal])).toContain('Proposal: swap 2 USDC to WETH. Review against revision 3 before applying.');
  });
  it('a message without renderings (model text) stays as written; the catalog translates what it knows', () => {
    const model: ChatMessage = { id: 3, role: 'ai', text: 'Simulate again', options: ['Base'] };
    expect(page('PT', [model])).toContain(translate('PT', 'Simulate again'));
    expect(shownMessage(model, 'PT')).toBe(model);
  });
});

// FloFi's suggested answers: FloFi's next step is the primary blue CTA, a choice stays neutral, an undo/discard/delete takes the danger tone —
// the same component and classes for deterministic (question/Review) and AI replies. Presentation only: each button still sends its own answer.
describe('chat answers carry a presentational variant', () => {
  const variants = (html: string) => [...html.matchAll(/<button type="button" class="chat-action" data-variant="([a-z]+)"[^>]*>([^<]+)<\/button>/g)].map(match => [match[2], match[1]]);
  const page = (language: 'EN' | 'PT', messages: ChatMessage[], busy = false) => renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: language,
    children: createElement(CopilotPanel, { conversation: { ...conversation(true, messages), busy } as FlofiConversation }) }));
  for (const language of ['EN', 'PT'] as const) {
    const c = conversationCopy(language);
    it(`${language}: a FloFi question (deterministic) shows Add another action and Review workflow as primary, Undo as destructive`, () => {
      const html = page(language, [{ id: 1, role: 'flofi', language, text: c.added('Swap', '1 USDC'), question: c.nextQuestion, options: [c.addAnother, c.review, c.undo] }]);
      expect(variants(html)).toEqual([[c.addAnother, 'primary'], [c.review, 'primary'], [c.undo, 'destructive']]);
      expect(html).not.toContain('class="quiet"');
    });
    it(`${language}: Yes, I confirm is primary and No stays a secondary choice`, () => {
      const html = page(language, [{ id: 1, role: 'flofi', language, text: c.reviewReady, question: c.confirmWorkflow, options: [c.confirmYes, c.confirmNo] }]);
      expect(variants(html)).toEqual([[c.confirmYes, 'primary'], [c.confirmNo, 'secondary']]);
    });
    it(`${language}: an AI reply uses the same buttons: its lifecycle answers primary, its clarification answers secondary`, () => {
      expect(variants(page(language, [{ id: 1, role: 'ai', language, text: c.added('Swap', '1 USDC'), options: [c.addAnother, c.review, c.undo] }])))
        .toEqual([[c.addAnother, 'primary'], [c.review, 'primary'], [c.undo, 'destructive']]);
      expect(variants(page(language, [{ id: 1, role: 'ai', text: 'Which token should Flofi supply?', options: ['USDC', 'WETH', 'WBTC'] }])))
        .toEqual([['USDC', 'secondary'], ['WETH', 'secondary'], ['WBTC', 'secondary']]);
    });
  }
  it('the user’s own saved names are always choices, even when one reads like an action', () => {
    expect(variants(page('EN', [{ id: 1, role: 'ai', text: 'Which saved recipient?', options: ['Review workflow', 'Alice'], verbatim: true }])))
      .toEqual([['Review workflow', 'secondary'], ['Alice', 'secondary']]);
  });
  it('while FloFi is answering every answer is disabled (never blue-active) and the group is busy; clicking still sends the same answer', () => {
    const busy = page('EN', [{ id: 1, role: 'flofi', language: 'EN', text: 'x', question: 'q', options: ['Review workflow', 'No'] }], true);
    expect(busy).toContain('<div class="copilot-options" role="group" aria-label="Suggested answers" aria-busy="true">');
    expect(busy.match(/<button type="button" class="chat-action" data-variant="[a-z]+" disabled="">/g)).toHaveLength(2);
    const idle = page('EN', [{ id: 1, role: 'flofi', language: 'EN', text: 'x', question: 'q', options: ['Review workflow'] }]);
    expect(idle).not.toContain('aria-busy'); expect(idle).toContain('<button type="button" class="chat-action" data-variant="primary">Review workflow</button>');
    const css = readFileSync(new URL('../app/approved-ux-editor.css', import.meta.url), 'utf8');
    expect(css).toContain('.copilot-options .chat-action[data-variant="primary"]{border-color:var(--primary);background:var(--primary);color:var(--on-accent)}');
    expect(css).toContain('.copilot-options .chat-action:disabled{border-color:var(--line);background:var(--soft);color:var(--muted)}');
    expect(css).toContain('.copilot-options .chat-action:focus-visible{outline:2px solid var(--accent);outline-offset:2px}');
  });
  it('FloFi\'s answers are 44 px touch targets on touch screens and at ≤ 800 px; the desktop chip keeps its size', () => {
    const css = readFileSync(new URL('../app/approved-ux-editor.css', import.meta.url), 'utf8');
    const block = (start: string) => { const from = css.indexOf(start); let depth = 0;
      for (let i = from; i < css.length; i++) { if (css[i] === '{') depth++; else if (css[i] === '}' && --depth === 0) return css.slice(from, i + 1); } return ''; };
    expect(block('@media(pointer:coarse){')).toContain('.copilot-options .chat-action{min-width:44px;min-height:44px}');
    expect(block('@media(max-width:800px){')).toContain('.copilot-options .chat-action{min-height:44px}');
    // Outside those blocks the answer chip sets no height of its own (the globals' 32 px minimum stays on desktop).
    const desktop = css.replace(block('@media(pointer:coarse){'), '').replace(block('@media(max-width:800px){'), '');
    expect(desktop.match(/\.copilot-options \.chat-action\{[^}]*\}/)?.[0]).toBe('.copilot-options .chat-action{max-width:100%;padding:6px 10px;border:1px solid var(--line);background:var(--soft);color:var(--ink);text-align:center;overflow-wrap:anywhere}');
    expect(desktop).not.toMatch(/\.chat-action[^{]*\{[^}]*(?:min-)?height/);
  });
});

/** BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (P1-03): a chat change's confirmation offers "View in plan" for its card, in the interface language. */
describe('P1-03: "View in plan" on a chat change', () => {
  const page = (language: 'EN' | 'PT', messages: ChatMessage[]) => renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: language,
    children: createElement(CopilotPanel, { conversation: conversation(true, messages), showStep: vi.fn() }) }));
  it('is shown only on a message that names its step', () => {
    const change: ChatMessage = { id: 1, role: 'flofi', language: 'EN', text: 'Swap: 10 → 5 USDC.', focus: 'node-002' };
    expect(page('EN', [change])).toContain('>View in plan</button>');
    expect(page('PT', [change])).toContain('>Ver no plano</button>');
    const { focus: _focus, ...plain } = change; void _focus;
    expect(page('EN', [plain])).not.toContain('View in plan');
  });
  it('BUILD-FLOFI-PRODUCT-FIX-010: is in the language of its message when the person writes in another one than the page\'s', () => {
    const change: ChatMessage = { id: 1, role: 'flofi', language: 'PT', fixedLanguage: true, text: 'Swap: 10 → 5 USDC.', focus: 'node-002' };
    expect(page('EN', [change])).toContain('>Ver no plano</button>');
  });
  it('MASTER-003 P10: a confirmation shows the mark of each step it names before its words, which stay readable as they are; any other message has none', () => {
    const change: ChatMessage = { id: 1, role: 'flofi', language: 'EN', text: 'Swap: 10 → 5 USDC.' }, steps = [{ action: 'Swap', provider: 'Uniswap V3' }, { action: 'Bridge', provider: 'Universal Router' }];
    const html = page('EN', [{ ...change, steps }]);
    expect(html).toMatch(/<p><span class="provider-mark" data-provider="Uniswap" aria-hidden="true"><img[^>]*src="\/brand\/crypto\/tokens\/uni\.svg"[^>]*\/><\/span><span class="provider-mark" data-provider="none" aria-hidden="true"><svg.*?<\/svg><\/span>Swap: 10 → 5 USDC\.<\/p>/);
    expect(html.replace(/<span class="provider-mark".*?<\/span>/g, '')).toContain('<p>Swap: 10 → 5 USDC.</p>');
    expect(page('EN', [change])).not.toContain('provider-mark');
  });
  it('MASTER-003 P12: is not offered while the plan card, with its own way to the Canvas, is in the conversation; beside the Canvas (no plan card) it stays', () => {
    const change: ChatMessage = { id: 1, role: 'flofi', language: 'EN', text: 'Swap: 10 → 5 USDC.', focus: 'node-002', plan: true, question: 'Would you like to add another action or review your workflow?', options: ['Add another action', 'Review workflow', 'Undo this change'] };
    const shown = (language: 'EN' | 'PT', after: ReturnType<typeof createElement> | undefined) => renderToStaticMarkup(createElement(LocaleProvider, { initialLanguage: language,
      children: createElement(CopilotPresentationContext.Provider, { value: { after, reviews: Boolean(after) } }, createElement(CopilotPanel, { conversation: conversation(true, [change]), showStep: vi.fn() })) }));
    const card = createElement('button', { type: 'button' }, 'Edit on the canvas');
    for (const [language, link] of [['EN', 'View in plan'], ['PT', 'Ver no plano']] as const) {
      const html = shown(language, card);
      expect(html).toContain('Edit on the canvas'); expect(html).not.toContain(link); expect(html).not.toContain('chat-view-in-plan');
      // Only that link leaves: the question and every answer (review, undo) stay.
      expect(html).toContain('conversation-question'); expect(html.match(/class="chat-action"/g)).toHaveLength(3);
      expect(shown(language, undefined)).toContain(`>${link}</button>`);
    }
  });
});

/**
 * MASTER-003 P11: "Continue my request" and "Discard request" were laid out at the conversation column's left edge (against the sidebar): the one group between the
 * messages and the composer that had no side padding of its own. It takes the composer's measure, open or beside the Canvas.
 */
describe('MASTER-003 P11: the pending request\'s answers line up with the composer', () => {
  const pending = (interactive = true, busy = false) => {
    const base = conversation(true, [{ id: 1, role: 'ai', text: 'Slippage is a limit.' }]);
    return renderToStaticMarkup(createElement(CopilotPanel, { interactive, conversation: { ...base, busy, copilot: { ...base.copilot, pendingAside: () => true } } as typeof base }));
  };
  it('BUILD-FLOFI-PRODUCT-FIX-010: is in the language of the conversation, not of the page, when the person writes in another one', () => {
    const base = conversation(true, [{ id: 1, role: 'you', text: 'troca 1.000 USDC por ETH' }, { id: 2, role: 'ai', language: 'PT', fixedLanguage: true, text: 'Em qual rede?' }]);
    const html = renderToStaticMarkup(createElement(CopilotPanel, { conversation: { ...base, copilot: { ...base.copilot, pendingAside: () => true } } as typeof base }));
    expect(html).toMatch(/>Continuar meu pedido</); expect(html).toMatch(/>Descartar pedido</); expect(html).not.toMatch(/Continue my request|Discard request/);
  });
  it('is one group, right above the composer, with both answers once: the way on first, the discard as a plain choice', () => {
    const html = pending();
    expect(html).toMatch(/<\/div><div class="copilot-pending"><div class="copilot-options" role="group"[^>]*>(?:<button[^>]*>[^<]*<\/button>){2}<\/div><\/div><form class="chat-form">/);
    expect(html.match(/>Continue my request</g)).toHaveLength(1); expect(html.match(/>Discard request</g)).toHaveLength(1);
    expect(html).toMatch(/data-variant="primary"[^>]*>Continue my request/); expect(html).toMatch(/data-variant="secondary"[^>]*>Discard request/);
    // While FloFi answers it is not shown; a page that is not interactive yet shows it disabled.
    expect(pending(true, true)).not.toContain('copilot-pending'); expect(pending(false).match(/<button[^>]*disabled=""[^>]*>(?:Continue my|Discard) request/g)).toHaveLength(2);
  });
  it('takes exactly the composer\'s side padding, with and beside the Canvas, and wraps', () => {
    const css = readFileSync(new URL('../appv2/editor.module.css', import.meta.url), 'utf8');
    const rule = (selector: string) => { const at = css.indexOf(`${selector} {`); return at < 0 ? '' : css.slice(at + selector.length + 2, css.indexOf('}', at)); };
    const side = (text: string) => /padding: \S+ (max\(24px, calc\(50% - 380px\)\)|12px)/.exec(text)?.[1];
    expect(side(rule('.editor .conversation :global(.copilot-pending)'))).toBe('max(24px, calc(50% - 380px))');
    expect(side(rule('.editor .conversation :global(.copilot-pending)'))).toBe(side(rule('.editor .conversation :global(.copilot .chat-form)')));
    expect(rule('.editor[data-canvas="open"] .conversation :global(.copilot-pending)')).toContain('padding: 12px 12px 0;');
    expect(rule('.editor[data-canvas="open"] .conversation :global(.copilot .chat-form)')).toContain('padding: 12px;');
    expect(rule('.editor .conversation :global(.copilot-options)')).toContain('flex-wrap: wrap;');
  });
});

describe('BUILD-FLOFI-UX-AUTOMATION-001: the plan card stays with the turn that changed the plan', () => {
  const messages: ChatMessage[] = [{ id: 1, role: 'you', text: 'swap 2 USDC to WETH on Base' }, { id: 2, role: 'flofi', text: 'Swap added to your workflow.', plan: true },
    { id: 3, role: 'you', text: 'what is slippage?' }, { id: 4, role: 'ai', text: 'Slippage is the most the price may move against you.' }];
  it('places it before the person\'s next message after the marked turn, at the end when that turn is the latest, and at the end with no mark', () => {
    expect(planCardPlace(messages)).toBe(2);
    expect(planCardPlace(messages.slice(0, 2))).toBeNull();
    expect(planCardPlace(messages.map(({ plan: _plan, ...message }) => { void _plan; return message; }))).toBeNull();
    // The latest marked turn wins (a later change of the plan moves the card to it).
    expect(planCardPlace([...messages, { id: 5, role: 'you', text: 'make it 3' }, { id: 6, role: 'flofi', text: 'Changed.', plan: true }])).toBeNull();
  });
  it('renders the card after the turn that changed the plan, with the unrelated question and its answer below it', () => {
    const html = renderToStaticMarkup(createElement(CopilotPresentationContext.Provider, { value: { after: createElement('div', { id: 'plan-card-probe' }) } },
      createElement(CopilotPanel, { conversation: conversation(true, messages) })));
    const at = (text: string) => html.indexOf(text);
    expect(at('Swap added to your workflow.')).toBeLessThan(at('plan-card-probe'));
    expect(at('plan-card-probe')).toBeLessThan(at('what is slippage?'));
    expect(at('what is slippage?')).toBeLessThan(at('Slippage is the most'));
    expect(html.match(/plan-card-probe/g)).toHaveLength(1);
  });
});

it('separates a restored plan without a turn marker from a later suggestion', () => {
  const messages: ChatMessage[] = [{ id: 1, role: 'you', text: 'Quero comprar 200 USDT em WBTC, rede da Arbitrum.' },
    { id: 2, role: 'ai', text: 'Would you prefer using 200 USDC?' }];
  const html = renderToStaticMarkup(createElement(CopilotPresentationContext.Provider, { value: { after: createElement('div', null, '750 USDC → WBTC') } },
    createElement(CopilotPanel, { conversation: conversation(true, messages) })));
  expect(html.indexOf('750 USDC')).toBeGreaterThan(-1);
  expect(html.indexOf('750 USDC')).toBeLessThan(html.indexOf('Quero comprar'));
});
