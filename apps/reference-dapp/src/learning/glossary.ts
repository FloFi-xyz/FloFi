// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHAT-LEARNING-001: the glossary of one Copilot V2 request, for the web chat and Channel Core alike: the entries matched in its open request
 * (`replaySegment`: the user turns since FloFi's last proposal, answer or refusal), this conversation's own aliases first, then the verified
 * identity's saved meanings, then FloFi's global glossary; bounded and rendered as data (`server/copilot-glossary.ts`). BUILD-CHAT-LEARNING-002:
 * plus the meanings FloFi adapted in this conversation and learned for the identity, each labelled as inferred.
 *
 * BUILD-FLOFI-AI-ORCHESTRATION-001: an agent reads the person's words itself (`agent`), so it is told only what they said a word means, here or in what they saved, and the operator's reviewed
 * vocabulary: never a meaning FloFi inferred from them. Nor a line on the reply language, which its own request carries (`CopilotAgentRequest.replyLanguage`).
 */
import { glossaryEntries, LEXICON_LIMITS, statedSource, type LexiconEntry } from '../domain/copilot-lexicon.ts';
import { renderGlossary } from '../server/copilot-glossary.ts';
import { replaySegment } from '../server/copilot-service.ts';
import type { LearningSession } from './service.ts';

export function requestGlossary(session: LearningSession, messages: readonly { readonly role: string; readonly text: string }[], aliases: readonly LexiconEntry[],
  adapted: readonly LexiconEntry[] = [], agent = false): { readonly glossary: string | null; readonly entries: readonly LexiconEntry[] } {
  const segment = replaySegment(messages.map(message => ({ role: message.role, content: message.text }))).join('\n');
  // BUILD-CHAT-LEARNING-002: this conversation's adapted meanings come right after its stated ones, the identity's learned ones after its saved ones.
  const entries = [...glossaryEntries(segment, agent ? aliases.filter(entry => statedSource(entry.source)) : [...aliases, ...adapted]),
    ...glossaryEntries(segment, [...session.learning.private, ...agent ? [] : session.learning.learned ?? [], ...session.learning.global])]
    .filter((entry, index, all) => all.findIndex(e => e.term === entry.term) === index).slice(0, LEXICON_LIMITS.maxGlossary);
  return { glossary: renderGlossary(entries, agent ? null : session.learning.language), entries };
}
