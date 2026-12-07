// SPDX-License-Identifier: AGPL-3.0-only
// APPV2 (review CHAT-11): one workflow-run start at a time in the page, even when V2 remounts the control mid-start (Canvas opened or closed).
import { describe, expect, it, vi } from 'vitest';

vi.mock('../app/editor-run-action', () => ({ editorWorkflowRunAvailability: async () => ({ enabled: true }), startEditorWorkflowRun: async () => ({ ok: false, code: 'X' }) }));
const { claimRunStart, releaseRunStart } = await import('./editor-run-action');

describe('EditorRunAction start guard', () => {
  it('refuses a second start while one is in flight, whichever control instance asks, and frees it when the start settles', () => {
    expect(claimRunStart()).toBe(true);
    expect(claimRunStart()).toBe(false);
    releaseRunStart();
    expect(claimRunStart()).toBe(true);
    releaseRunStart();
    releaseRunStart();
    expect(claimRunStart()).toBe(true);
    releaseRunStart();
  });
});
