// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { currentConversationScope } from '../server/conversation-scope';

// This action never accepts wallet material or a user-supplied identity.
export async function currentPrivacyScope() {
  if (process.env.VERCEL_ENV !== 'preview' || process.env.VERCEL_GIT_COMMIT_REF !== 'staging') return null;
  return currentConversationScope();
}
