// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the answers a suite gets from the real handlers, each held against what its tool declares (`tool-outputs.ts`). A suite passes every result through `declared`
 * and ends with `both`, so a tool whose success or refusal nobody ran is a failure and not a gap.
 */
import { expect } from 'vitest';
import { toolOutputIssue } from '../platform/tool-outputs';

export function declaredAnswers() {
  const seen = new Map<string, Set<'DONE' | 'REFUSED'>>();
  return {
    /** `result`, as it came. A name that is no tool of the set has no tool to declare anything. */
    declared<R extends { readonly name: string | null; readonly output: unknown }>(result: R): R {
      if (result.name === null) return result;
      expect(toolOutputIssue(result.name, result.output)).toBeNull();
      seen.set(result.name, (seen.get(result.name) ?? new Set()).add((result.output as { ok?: unknown }).ok === false ? 'REFUSED' : 'DONE'));
      return result;
    },
    /** Each of these was served in the suite, and refused. */
    both(names: readonly string[]): void { for (const name of names) expect([...seen.get(name) ?? []].sort(), name).toEqual(['DONE', 'REFUSED']); },
  };
}
