// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-006 (P03): whether a settings form's own edit may apply without a proposal, by the rules a proposal is held to: the editor
 * accepts it, and it brings no network this product does not offer. `why` names that network (an EN catalog message), for the control that waits.
 */
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import type { Command } from './commands';
import { editorReducer, type EditorState } from './editor';
import { activeNetworkScope, introducedTestNetworks, testNetworkMessage } from './network-scope';

export function directEdit(state: EditorState, context: ReviewContext, author: () => Command): { readonly valid: boolean; readonly why?: string } {
  try {
    const preview = editorReducer(state, author(), context);
    if (preview.error) return { valid: false };
    const introduced = introducedTestNetworks(state.workflow, preview.workflow, activeNetworkScope());
    return introduced.length ? { valid: false, why: testNetworkMessage(introduced) } : { valid: true };
  } catch { return { valid: false }; }
}
