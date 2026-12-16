// SPDX-License-Identifier: AGPL-3.0-only
import { isPristineDraft } from './initial-workflow';
import { lifecycleRequest } from './conversation-lifecycle';
import { decidePerpsTurn } from './jupiter-perps-chat';

/**
 * BUILD0-UX-001: Build 0, the intent entry before the existing builder (Build 1). It owns no workflow, interpreter or execution state: a request
 * typed here is sent to the same FloFi conversation the Build 1 chat uses, which commits to (or proposes on) the canonical workflow.
 */
export const BUILD_ENTRY = 'Build 0' as const;
export type BuildEntrySection = typeof BUILD_ENTRY;

/**
 * Only the public chat-first workspace opens on Build 0. Approval surfaces (/approve, MCP, channels), the engineering workspace, the Dashboard
 * and the secondary workspaces keep their own landing.
 */
export function buildEntryLanding(input: { pathname: string | null | undefined; engineering: boolean; approval: boolean; surface: 'workspace' | 'signing' }): boolean {
  return input.pathname === '/app' && !input.engineering && !input.approval && input.surface === 'workspace';
}

/**
 * Whether this visit is still a fresh start. A restored or reopened workflow, a run recovered from this browser, a live execution, a pending
 * proposal or an unfinished Canvas card belongs in Build 1 (or its own stage), never behind the entry. While the shell is still reading a run
 * persisted in this browser the answer is not known yet: the caller waits for that read to settle.
 */
export function buildEntryFresh(input: {
  workflow: { readonly revision: number; readonly nodes: readonly { readonly actionType: string }[] };
  restorationEpoch: number; authoringIncomplete: boolean; executionSurface: boolean; execution: boolean; proposal: boolean;
  /**
   * BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P03): the Canvas is the one this browser put back by itself when the visit began (nobody opened
   * it), and `recovery`: one of its runs needs recovery. Such a Canvas — a finished workflow of an earlier visit included — no longer replaces
   * the home: it stays available (Recents, "Build on the canvas", History), and only a live run, a recovery, a proposal or an unfinished card
   * still opens the Editor.
   */
  browserCanvas?: boolean; recovery?: boolean;
}): boolean {
  if (input.authoringIncomplete || input.execution || input.proposal || input.recovery) return false;
  if (input.browserCanvas && input.restorationEpoch === 0) return true;
  return isPristineDraft(input.workflow) && input.restorationEpoch === 0 && !input.executionSurface;
}

type EntryMessage = { readonly role: 'you' | 'system' | 'ai' | 'flofi'; readonly text: string; readonly language?: 'EN' | 'PT' | undefined;
  readonly options?: readonly string[] | undefined; readonly question?: string | undefined; readonly review?: unknown };
export type BuildEntrySnapshot = {
  readonly workflowId: string; readonly revision: number; readonly proposal: unknown; readonly messages: number; readonly question: string | null; readonly automation: unknown;
};
export type BuildEntryOutcome =
  /** The request changed the canonical workflow, or left a proposal to review on the Canvas: continue in Build 1. */
  | { readonly kind: 'BUILT' | 'PROPOSED' }
  /** FloFi answered with a question or a conversational reply: the conversation continues in the Build 1 chat. */
  | { readonly kind: 'CONVERSATION' }
  /** Nothing changed and nothing is pending: the entry says why, keeping the request editable. */
  | { readonly kind: 'REFUSED'; readonly message: string | null; readonly language: 'EN' | 'PT' | null };

/**
 * Classifies what the existing conversation did with one request typed in Build 0, from the stored workflow and FloFi's own reply.
 * BUILD-FLOFI-CHAT-EDITOR-UX-001: an answer to FloFi's open lifecycle question (a workflow or execution confirmation, a continuation, an
 * unapplied Canvas amount) and a lifecycle request the chat handles itself ("review workflow", "check status", "execute"…) are part of the
 * conversation, never a refusal: their progress (a simulation, a wallet request) continues in the Editor's chat. `request` is the typed text.
 */
export function buildEntryOutcome(before: BuildEntrySnapshot, after: BuildEntrySnapshot & { readonly log: readonly EntryMessage[] }, request = ''): BuildEntryOutcome {
  if (after.workflowId !== before.workflowId || after.revision !== before.revision) return { kind: 'BUILT' };
  if (after.proposal && after.proposal !== before.proposal) return { kind: 'PROPOSED' };
  if ((before.question && before.question !== 'NEXT_STEP') || lifecycleRequest(request) !== null) return { kind: 'CONVERSATION' };
  // Jupiter Perps: a positions question is answered in the chat (it changes no workflow), and a request missing a parameter is asked there.
  // V2 Build 001: a question about the actual positions ("what is my perps PnL?") is answered there too.
  const perps = decidePerpsTurn(request, null).kind;
  if (perps === 'POSITIONS' || perps === 'INFO' || perps === 'ASK') return { kind: 'CONVERSATION' };
  const replies = after.log.slice(before.messages).filter(message => message.role !== 'you');
  if (after.question || (after.automation && after.automation !== before.automation)
    || replies.some(message => message.role === 'ai' || message.question || message.review || message.options?.length)) return { kind: 'CONVERSATION' };
  const last = replies.at(-1);
  return { kind: 'REFUSED', message: last?.text ?? null, language: last?.language ?? null };
}

/**
 * The suggestion chips only fill the composer with editable text: nothing is sent, simulated or signed until the owner submits it. Every example
 * names a mainnet (the public product never suggests a test network); amounts are illustrative, not recommendations.
 */
/**
 * P0 approved UX (board 03): the five intents. A chip fills the request field with an editable sentence `template` (bracketed parts to replace) and
 * focuses it; it never submits. `example` is the earlier ready-made sentence, kept for the conversation's own suggestions.
 */
export const BUILD_ENTRY_SUGGESTIONS = Object.freeze([
  { id: 'swap', label: 'Swap tokens', icon: 'swap', example: { EN: 'Swap 50 USDC to SOL on Solana', PT: 'Trocar 50 USDC por SOL na Solana' },
    template: { EN: 'Swap [amount] [token] for [token] on [network]', PT: 'Trocar [valor] [token] por [token] na [rede]' } },
  { id: 'yield', label: 'Earn yield', icon: 'yield', example: { EN: 'Supply 100 USDC to Aave on Base', PT: 'Quero colocar 100 USDC no Aave na Base' },
    template: { EN: 'Supply [amount] [token] to Aave on [network]', PT: 'Aplicar [valor] [token] no Aave na [rede]' } },
  { id: 'liquidity', label: 'Provide liquidity', icon: 'liquidity', example: { EN: 'Provide liquidity with SOL and USDC on Solana', PT: 'Fornecer liquidez com SOL e USDC na Solana' },
    template: { EN: 'Provide liquidity with [token] and [token] on [network]', PT: 'Prover liquidez com [token] e [token] na [rede]' } },
  { id: 'collateral', label: 'Use as collateral', icon: 'collateral', example: { EN: 'Use my ETH as collateral on Aave to borrow USDC on Base', PT: 'Usar meu ETH como colateral no Aave para pegar USDC emprestado na Base' },
    template: { EN: 'Use [amount] [token] as collateral on Aave to borrow [token] on [network]', PT: 'Usar [valor] [token] como garantia no Aave para pegar [token] emprestado na [rede]' } },
  { id: 'multi', label: 'Multi-step workflow', icon: 'multi', example: { EN: 'Bridge 50 USDC from Base to Arbitrum, then swap it to WETH', PT: 'Fazer bridge de 50 USDC da Base para a Arbitrum e depois trocar por WETH' },
    template: { EN: 'Swap [amount] [token] for [token] on [network], then bridge it to [network]', PT: 'Trocar [valor] [token] por [token] na [rede] e depois enviar pela ponte para a [rede]' } },
] as const);
/** The first bracketed part of a template ([amount], [valor], …): selected after a chip fills the field, so typing replaces it. */
export function firstPlaceholder(text: string): { readonly start: number; readonly end: number } | null {
  const match = /\[[^\]]{1,24}\]/.exec(text);
  return match ? { start: match.index, end: match.index + match[0].length } : null;
}
export type BuildEntrySuggestion = (typeof BUILD_ENTRY_SUGGESTIONS)[number];
