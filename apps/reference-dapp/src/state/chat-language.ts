// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AI-ORCHESTRATION-001: the language a person asked FloFi to write in, in a conversation opened again. */
import { accountRecall } from '../domain/account-action-text';
import type { ChatMessage } from '../domain/chat-message';
import { languageAskedIn } from '../domain/copilot-conversation';
import { learningCopy } from '../domain/copilot-learning-copy';

const FOLLOWS: ReadonlySet<string> = new Set((['EN', 'PT'] as const).map(language => learningCopy(language).languageFollows)), APP_LANGUAGE = accountRecall({ op: 'LANGUAGE' });
/**
 * What the person asked a model about the language of FloFi's own messages, in a conversation opened again: the last of it, by the lines its messages kept, never by their words. The language of the app counts
 * when that is what they changed last (`app`: the one it is in now); `asked`: FloFi's messages had one of their own before it too. `FOLLOW`: whichever they write in. Null: nothing was asked.
 */
export function languageChosenIn(messages: readonly Pick<ChatMessage, 'recall' | 'text'>[], app: 'EN' | 'PT'): { readonly language: 'EN' | 'PT'; readonly asked: boolean } | 'FOLLOW' | null {
  for (let at = messages.length - 1; at >= 0; at--) {
    const { recall, text } = messages[at]!, asked = recall ? languageAskedIn([recall]) : null;
    if (asked) return { language: asked, asked: true };
    if (recall && FOLLOWS.has(text)) return 'FOLLOW';
    if (recall === APP_LANGUAGE) return { language: app, asked: languageAskedIn(messages.slice(0, at).flatMap(message => message.recall ?? [])) !== null };
  }
  return null;
}
