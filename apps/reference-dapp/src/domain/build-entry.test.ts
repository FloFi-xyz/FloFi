// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { baseAssetRegistry, referenceRegistry } from '@defi-workflow-engine/action-registry';
import { createReviewContext } from '@defi-workflow-engine/reference-linter';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { BUILD_ENTRY_SUGGESTIONS, buildEntryFresh, buildEntryLanding, buildEntryOutcome, type BuildEntrySnapshot } from './build-entry';
import { parseLocalCommand } from './commands';
import { conversationCopy } from './conversation-copy';
import { editorReducer } from './editor';
import { editorHistoryReducer, initialEditorHistory } from './editor-history';
import { introducedTestNetworks } from './network-scope';

const context = createReviewContext({ registryId: referenceRegistry.registryId, capabilityId: referenceRegistry.capabilities[0]!.id, actionId: referenceRegistry.actions[0]!.id, assets: baseAssetRegistry });
const owner = '0x' + '1'.repeat(40);
const fresh = initialEditorHistory();
const freshInput = { workflow: fresh.editor.workflow, restorationEpoch: 0, authoringIncomplete: false, executionSurface: false, execution: false, proposal: false };

describe('BUILD0-UX-001 Build 0 landing', () => {
  it('opens on Build 0 only in the public chat-first workspace at /app', () => {
    const app = { pathname: '/app', engineering: false, approval: false, surface: 'workspace' as const };
    expect(buildEntryLanding(app)).toBe(true);
    for (const pathname of ['/app/dashboard', '/app/workflows', '/approve', '/mcp/approve', '/__engineering', null, undefined])
      expect(buildEntryLanding({ ...app, pathname }), String(pathname)).toBe(false);
    expect(buildEntryLanding({ ...app, engineering: true })).toBe(false);
    expect(buildEntryLanding({ ...app, approval: true })).toBe(false);
    expect(buildEntryLanding({ ...app, surface: 'signing' })).toBe(false);
  });

  it('a fresh visit stays on the entry; a workflow, a restored document, a recovered run or a proposal moves past it', () => {
    expect(buildEntryFresh(freshInput)).toBe(true);
    const authored = editorReducer(fresh.editor, parseLocalCommand('Swap 50 USDC to SOL on Solana', fresh.editor.workflow, context), context);
    expect(authored.error).toBeNull();
    expect(buildEntryFresh({ ...freshInput, workflow: authored.workflow })).toBe(false);
    // A saved workflow reopened through the existing reducer keeps every byte and never lands behind the entry.
    const saved = JSON.parse(JSON.stringify(authored.workflow)) as SemanticWorkflow;
    const restored = editorHistoryReducer(fresh, { type: 'RESTORE_WORKFLOW', workflow: saved });
    expect(restored.editor.workflow).toEqual(authored.workflow);
    expect(buildEntryFresh({ ...freshInput, workflow: restored.editor.workflow, restorationEpoch: 1 })).toBe(false);
    expect(buildEntryFresh({ ...freshInput, restorationEpoch: 1 })).toBe(false);
    expect(buildEntryFresh({ ...freshInput, executionSurface: true })).toBe(false);
    expect(buildEntryFresh({ ...freshInput, execution: true })).toBe(false);
    expect(buildEntryFresh({ ...freshInput, proposal: true })).toBe(false);
    expect(buildEntryFresh({ ...freshInput, authoringIncomplete: true })).toBe(false);
  });

  it('P03: a Canvas this browser put back by itself (a finished workflow of an earlier visit) keeps /app on its home', () => {
    const authored = editorReducer(fresh.editor, parseLocalCommand('Swap 50 USDC to SOL on Solana', fresh.editor.workflow, context), context);
    const browser = { ...freshInput, workflow: authored.workflow, executionSurface: true, browserCanvas: true };
    expect(buildEntryFresh(browser)).toBe(true);
    // A live run, a run to recover, a proposal or an unfinished card still opens the Editor; an explicit reopen is never held behind the home.
    expect(buildEntryFresh({ ...browser, execution: true })).toBe(false);
    expect(buildEntryFresh({ ...browser, recovery: true })).toBe(false);
    expect(buildEntryFresh({ ...browser, proposal: true })).toBe(false);
    expect(buildEntryFresh({ ...browser, authoringIncomplete: true })).toBe(false);
    expect(buildEntryFresh({ ...browser, restorationEpoch: 1 })).toBe(false);
    expect(buildEntryFresh({ ...browser, browserCanvas: false })).toBe(false);
  });
});

describe('BUILD0-UX-001 Build 0 outcome (read from the stored workflow and FloFi’s reply)', () => {
  const before: BuildEntrySnapshot = { workflowId: 'workflow-local', revision: 0, proposal: null, messages: 1, question: null, automation: null };
  const intro = { role: 'system' as const, text: 'Hi FloFier!' };
  const you = { role: 'you' as const, text: 'Swap 50 USDC to SOL on Solana' };
  it('a committed request continues in Build 1', () => {
    expect(buildEntryOutcome(before, { ...before, revision: 1, messages: 3, log: [intro, you, { role: 'flofi', text: 'Swap added to your workflow.' }] })).toEqual({ kind: 'BUILT' });
    expect(buildEntryOutcome(before, { ...before, workflowId: 'workflow-2', log: [intro, you] })).toEqual({ kind: 'BUILT' });
  });
  it('a proposal that needs its review continues in Build 1 without being applied', () => {
    const proposal = { command: {} };
    expect(buildEntryOutcome(before, { ...before, proposal, messages: 3, log: [intro, you, { role: 'flofi', text: 'This would remove a step.' }] })).toEqual({ kind: 'PROPOSED' });
    // The same proposal that was already open is not a new outcome.
    expect(buildEntryOutcome({ ...before, proposal }, { ...before, proposal, messages: 3, log: [intro, you, { role: 'system', text: 'Not understood.' }] }).kind).toBe('REFUSED');
  });
  it('a question or a Copilot reply continues the same conversation in the Build 1 chat', () => {
    expect(buildEntryOutcome(before, { ...before, question: 'CONFIRM_WORKFLOW', messages: 3, log: [intro, you, { role: 'flofi', text: 'Review ready.' }] }).kind).toBe('CONVERSATION');
    expect(buildEntryOutcome(before, { ...before, messages: 3, log: [intro, you, { role: 'ai', text: 'Which asset do you want to supply?' }] }).kind).toBe('CONVERSATION');
    expect(buildEntryOutcome(before, { ...before, messages: 3, log: [intro, you, { role: 'system', text: 'Which wallet should I send it to?', options: ['Connect wallet'] }] }).kind).toBe('CONVERSATION');
    expect(buildEntryOutcome(before, { ...before, automation: { rule: 1 }, messages: 3, log: [intro, you, { role: 'system', text: 'Automation proposed.' }] }).kind).toBe('CONVERSATION');
  });
  // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: a positions answer and a missing-parameter question are the chat's, never "your text was kept".
  it('a Jupiter Perps positions answer or parameter question continues in the chat; an unsupported perps request stays a refusal', () => {
    const answered = (text: string, reply: string) => buildEntryOutcome(before, { ...before, messages: 3, log: [intro, { role: 'you', text }, { role: 'flofi', text: reply }] }, text).kind;
    expect(answered('Show my open perpetual positions.', 'You have 1 open position on Jupiter Perps (Solana mainnet).')).toBe('CONVERSATION');
    expect(answered('Mostre minhas posições de perpétuos abertas.', 'Você não tem posições abertas na Jupiter Perps.')).toBe('CONVERSATION');
    expect(answered('Open a SOL long with 2x leverage.', 'How much USDC collateral?')).toBe('CONVERSATION');
    expect(buildEntryOutcome(before, { ...before, messages: 3, log: [intro, { role: 'you', text: 'Open a SOL long with a limit order at 50' }, { role: 'system', text: 'Limit orders are not supported.' }] },
      'Open a SOL long with 20 USDC and 2x leverage, limit order at 50').kind).toBe('REFUSED');
  });
  // BUILD-FLOFI-CHAT-EDITOR-UX-001: a lifecycle answer or request typed on Chat is the conversation continuing (its progress, even a wallet
  // request, continues in the Editor's chat), never a refusal shown on Chat.
  it('an answer to an open lifecycle question continues in the Editor, never as a refusal', () => {
    const en = conversationCopy('EN');
    expect(buildEntryOutcome({ ...before, question: 'CONFIRM_EXECUTION' }, { ...before, messages: 3, log: [intro, { role: 'you', text: 'yes' }, { role: 'flofi', text: en.executing }] }, 'yes'))
      .toEqual({ kind: 'CONVERSATION' });
    for (const question of ['CONFIRM_WORKFLOW', 'CONFIRM_CONTINUE', 'CONFIRM_CONTINUE_REVIEW', 'RESOLVE_EDIT']) {
      expect(buildEntryOutcome({ ...before, question }, { ...before, messages: 3, log: [intro, { role: 'you', text: 'continue' }, { role: 'flofi', text: 'Progress.' }] }, 'continue').kind, question)
        .toBe('CONVERSATION');
    }
  });
  it('a lifecycle request the chat handles itself continues in the Editor, never as a refusal', () => {
    const en = conversationCopy('EN');
    expect(buildEntryOutcome(before, { ...before, messages: 3, log: [intro, { role: 'you', text: 'review workflow' }, { role: 'flofi', text: en.reviewStarting }] }, 'review workflow'))
      .toEqual({ kind: 'CONVERSATION' });
    expect(buildEntryOutcome({ ...before, question: 'NEXT_STEP' }, { ...before, messages: 3, log: [intro, { role: 'you', text: 'check status' }, { role: 'flofi', text: 'No execution yet.' }] }, 'check status'))
      .toEqual({ kind: 'CONVERSATION' });
    // NEXT_STEP is not a lifecycle question: an unrelated request with no reply of its own is still refused.
    expect(buildEntryOutcome({ ...before, question: 'NEXT_STEP' }, { ...before, messages: 3, log: [intro, you, { role: 'system', text: 'Not understood.' }] }, you.text).kind).toBe('REFUSED');
  });
  it('nothing changed: the entry shows FloFi’s own reason and keeps the request', () => {
    const reason = 'This request could not be understood. Check the action, amount, asset and chain, then try again.';
    expect(buildEntryOutcome(before, { ...before, messages: 3, log: [intro, you, { role: 'system', text: reason }] })).toEqual({ kind: 'REFUSED', message: reason, language: null });
    expect(buildEntryOutcome(before, { ...before, messages: 3, log: [intro, you, { role: 'flofi', text: 'Adicione uma ação primeiro.', language: 'PT' }] }))
      .toEqual({ kind: 'REFUSED', message: 'Adicione uma ação primeiro.', language: 'PT' });
    expect(buildEntryOutcome(before, { ...before, messages: 3, log: [intro, { role: 'you', text: 'Quero algo diferente' }, { role: 'flofi', text: 'Adicione uma ação primeiro.', language: 'PT' }] }, 'Quero algo diferente'))
      .toEqual({ kind: 'REFUSED', message: 'Adicione uma ação primeiro.', language: 'PT' });
    // Earlier conversation messages are never read as this request's answer.
    expect(buildEntryOutcome({ ...before, messages: 3 }, { ...before, messages: 4, log: [intro, you, { role: 'ai', text: 'Earlier reply' }, you] })).toEqual({ kind: 'REFUSED', message: null, language: null });
  });
});

describe('BUILD0-UX-001 suggestion chips', () => {
  it('fill editable examples that never name a test network, in English and Portuguese', () => {
    // P0 approved UX (board 03): the five intents in the board's order and wording.
    expect(BUILD_ENTRY_SUGGESTIONS.map(item => item.label)).toEqual(['Swap tokens', 'Earn yield', 'Provide liquidity', 'Use as collateral', 'Multi-step workflow']);
    for (const item of BUILD_ENTRY_SUGGESTIONS) for (const text of [item.example.EN, item.example.PT, item.template.EN, item.template.PT]) {
      expect(text).not.toMatch(/sepolia|devnet|testnet|\btest\b|dev(USDC|SOL)/i);
      expect(text.length).toBeGreaterThan(10);
    }
  });
  it('the exact-command examples author mainnet actions through the existing parser and editor', () => {
    const empty = fresh.editor;
    for (const [text, beneficiary] of [['Swap 50 USDC to SOL on Solana', null], ['Supply 100 USDC to Aave on Base', owner], ['Quero colocar 100 USDC no Aave na Base', owner]] as const) {
      const command = parseLocalCommand(text, empty.workflow, context, beneficiary);
      const next = editorReducer(empty, command, context);
      expect(next.error, text).toBeNull();
      expect(next.workflow.nodes.some(node => !node.actionType.startsWith('mock-')), text).toBe(true);
      expect(introducedTestNetworks(empty.workflow, next.workflow, 'PUBLIC_MAINNET'), text).toEqual([]);
    }
  });
});
