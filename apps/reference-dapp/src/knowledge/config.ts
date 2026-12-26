// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-RAG-001: `FLOFI_KNOWLEDGE=enabled` turns on FloFi's documents: on the worker it keeps them current, on the web it offers the agent the tool that searches them. Off by default, and anything else is off: the
 * tables come with an optional migration (0050) an operator applies first. Off, the agent has exactly the tools it had.
 */
export const knowledgeEnabled = (env: Readonly<Record<string, string | undefined>>): boolean => env.FLOFI_KNOWLEDGE?.trim() === 'enabled';
