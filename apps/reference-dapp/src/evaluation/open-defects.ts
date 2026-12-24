// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: wordings whose RIGHT call FloFi still answers with a question, because a reader of phrases checks the typed value against words it does not know. In each of them FloFi asks
 * and changes nothing: it never does another thing. They are counted apart and the closed suite fails when one of them starts to work, so this list only gets shorter: remove the entry then.
 */
export type OpenDefect = { readonly scenario: string; readonly turn: number; readonly surfaces: readonly ('WEB' | 'TELEGRAM')[]; readonly why: string; readonly says: readonly string[] };
export const OPEN_DEFECTS: readonly OpenDefect[] = Object.freeze([
  { scenario: 'deposit-kamino', turn: 0, surfaces: ['WEB', 'TELEGRAM'], why: 'A protocol the model read through a typing error is asked for again (`protocolSaidEarlier`, domain/copilot-authoring.ts).', says: ['qro colocar 100 usdc no kamno', 'can u supply 100 usdc to kmaino lend on solana'] },
  { scenario: 'only-the-slippage', turn: 1, surfaces: ['WEB', 'TELEGRAM'], why: 'A slippage in words, or named in Spanish, is asked for again: the call has no field for the words it was read from (`groundedBps`, domain/copilot-authoring.ts).', says: ['keep everything but let slippage be half a percent', 'todo igual, pero con 0,5% de deslizamiento'] },
]);
export const openDefect = (scenario: string, surface: 'WEB' | 'TELEGRAM', turn: number, typed: string): OpenDefect | null => OPEN_DEFECTS.find(defect => defect.scenario === scenario && defect.turn === turn && defect.surfaces.includes(surface) && defect.says.includes(typed)) ?? null;
