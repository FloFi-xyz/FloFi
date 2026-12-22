// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { createContext } from 'react';
import type { ChatMessage } from '../domain/chat-message';
import type { SavedClarification, SavedPerpsContext } from '../domain/conversation-history';

/**
 * BUILD-FLOFI-CONVERSATION-HISTORY-001 (FloFi V2): the conversation this thread is, by its own identity instead of the workflow's. Absent (every
 * other surface), a thread is the workflow's, exactly as before. `restore` hands over, once, a conversation read back from the account's
 * history: its messages (read-only history) and at most one open authoring question.
 */
export type ConversationIdentity = { readonly id: string; readonly restore?: ((id: string, accountScope: string | null) => RestoredThread | null) | undefined };
export type RestoredThread = { readonly messages: readonly ChatMessage[]; readonly clarification: SavedClarification | null; readonly perps?: SavedPerpsContext };

/**
 * BUILD-FLOFI-CONVERSATION-HISTORY-001 (FloFi V2): the conversation the workspace's chat is, given by the V2 presentation around the one existing
 * workspace. Absent (every other surface), the chat's thread is its workflow's, exactly as before. `renew` is called where the workspace starts a
 * new workflow from scratch (its existing "new" actions), so the conversation that follows is a new one too; nothing else is reset by it.
 */
export type ConversationBinding = ConversationIdentity & { readonly renew: () => void };
/** The placeholder identity while the page does not know yet which conversation it shows (hydration, a returning visit): never a real one. */
export const HYDRATING_CONVERSATION = 'cnv-hydrating';
export const ConversationBindingContext = createContext<ConversationBinding | null>(null);
