// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { createContext } from 'react';
import type { ConversationIdentity } from './flofi-conversation';

/**
 * BUILD-FLOFI-CONVERSATION-HISTORY-001 (FloFi V2): the conversation the workspace's chat is, given by the V2 presentation around the one existing
 * workspace. Absent (every other surface), the chat's thread is its workflow's, exactly as before. `renew` is called where the workspace starts a
 * new workflow from scratch (its existing "new" actions), so the conversation that follows is a new one too; nothing else is reset by it.
 */
export type ConversationBinding = ConversationIdentity & { readonly renew: () => void };
export const ConversationBindingContext = createContext<ConversationBinding | null>(null);
