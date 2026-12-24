// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AI-ORCHESTRATION-001: which language a conversation opened again goes on in, from the lines its messages kept and never from anyone's words.
import { describe, expect, it } from 'vitest';
import { accountRecall } from '../domain/account-action-text';
import { answerAgentAsk, emptyConversation, type CopilotEnvironment } from '../domain/copilot-conversation';
import { contextFor } from '../domain/copilot-test-fixtures';
import { emptyWorkflow } from '../domain/initial-workflow';
import { languageChosenIn } from './chat-language';
import { streamedNames } from './copilot-agent-stream';

/** The message FloFi's engine answers such a request with, as the chat keeps it. */
function asked(language: 'EN' | 'PT' | 'FOLLOW', written = 'x') {
  const state = emptyConversation(), workflow = emptyWorkflow('workflow-x'), out = answerAgentAsk({ state: { ...state, segment: [written], transcript: [{ role: 'user', text: written }] }, before: state, snapshot: {} } as never, state, { kind: 'LANGUAGE', asked: { language } }, { agent: true, surface: 'WEB', workflow, context: contextFor(workflow), wallet: null, walletChainId: null, pending: null } as unknown as CopilotEnvironment, { first: true, result: { ok: true, text: '', intent: null, lifecycle: null } });
  if (out.kind !== 'REPLY') throw new Error(out.kind);
  return { text: out.reply.text, recall: out.reply.recall! };
}
const app = { text: 'FloFi is in Portuguese now.', recall: accountRecall({ op: 'LANGUAGE' }) }, said = (text: string) => ({ text });
describe('the language asked for in a conversation', () => {
  it('is the last one, whatever was said after it', () => {
    expect(languageChosenIn([said('reply in English'), said('Sure.')], 'PT')).toBeNull(); expect(languageChosenIn([asked('EN'), said('oi')], 'PT')).toEqual({ language: 'EN', asked: true }); expect(languageChosenIn([asked('EN'), asked('PT')], 'EN')).toEqual({ language: 'PT', asked: true });
  });
  it('is none again once they asked to be followed', () => { for (const words of ['in the language I write in', 'no idioma em que eu escrever, por favor']) expect(languageChosenIn([asked('EN'), asked('FOLLOW', words), said('oi')], 'PT')).toBe('FOLLOW'); });
  it('is that of the app when that is what they changed last', () => { expect(languageChosenIn([asked('EN'), app], 'PT')).toEqual({ language: 'PT', asked: true }); expect(languageChosenIn([app], 'PT')).toEqual({ language: 'PT', asked: false }); expect(languageChosenIn([app, asked('EN')], 'PT')).toEqual({ language: 'EN', asked: true }); });
});
describe('a contact in the words a model is writing', () => {
  const contacts = [{ id: 'a', label: 'Ana' }, { id: 'b', label: 'Bruno' }, { id: 'a', label: 'Ana Souza' }];
  it('is called as the message will call it: by its number, as it is called now', () => { expect(streamedNames('[#1] and [#2], not [#3] or [#x]', contacts)).toBe('Ana Souza and Bruno, not [#3] or [#x]'); expect(streamedNames('[#1]')).toBe('[#1]'); });
});
