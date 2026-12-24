// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: wordings whose RIGHT call FloFi still answers with a question, because a reader of phrases checks the typed value against words it does not know. In each of them FloFi asks
 * and changes nothing: it never does another thing. They are counted apart and the closed suite fails when one of them starts to work, so this list only gets shorter: remove the entry then.
 * There is none now. A new one is an entry here, never a loosened scenario.
 */
export type OpenDefect = { readonly scenario: string; readonly turn: number; readonly surfaces: readonly ('WEB' | 'TELEGRAM')[]; readonly why: string; readonly says: readonly string[] };
export const OPEN_DEFECTS: readonly OpenDefect[] = Object.freeze<OpenDefect[]>([]);
export const openDefect = (scenario: string, surface: 'WEB' | 'TELEGRAM', turn: number, typed: string): OpenDefect | null => OPEN_DEFECTS.find(defect => defect.scenario === scenario && defect.turn === turn && defect.surfaces.includes(surface) && defect.says.includes(typed)) ?? null;
