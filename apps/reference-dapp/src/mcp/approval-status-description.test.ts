// SPDX-License-Identifier: AGPL-3.0-only
/**
 * P0 universal execution (MCP review): what `get_approval_status` tells a host model about a stopped workflow. Resume is offered only while the
 * run view's `resumable` is true; a partial completion never implies nothing later was submitted (a later step may have been sent and failed);
 * a batch handed to the owner's wallet whose outcome is unknown is never reported as not run.
 */
import { describe, expect, it, vi } from 'vitest';
import type { HandoffStore } from '../platform/index.ts';
import { credentialDigest, newCredential } from './oauth/crypto';
import { readOAuthConfig, type OAuthConfig } from './oauth/config';
import { oauthEnv } from './oauth/oauth-test-harness';
import type { McpState } from './oauth/state';
import { session } from './gateway.test-harness';

describe('get_approval_status description', () => {
  it('describes `workflowRun.resumable`, the halted classifications honestly, and an unknown wallet batch outcome', async () => {
    const env = { FLOFI_MCP: 'enabled', ...oauthEnv() };
    const config = readOAuthConfig(env) as OAuthConfig, token = newCredential('access');
    const state = { oauth: { authenticate: async (digest: Buffer) => digest.equals(credentialDigest(config.keys.token, token)) ? { accountId: 'mcpacct_' + 'a'.repeat(26),
      grantId: 'grt_' + 'a'.repeat(26), clientId: 'https://claude.ai/client', clientName: 'Claude', scopes: ['flofi.strategy', 'flofi.runs', 'flofi.approval'],
      resource: config.resource, familyId: 'fam_' + 'a'.repeat(26), expiresAt: new Date(Date.now() + 3_600_000) } : null, allow: async () => true },
    handoffs: {} as HandoffStore, links: { active: async () => [] }, workflowRuns: {} } as unknown as McpState;
    const listed = await session({ env, token, state }).request('tools/list');
    const findPrivate = (result: unknown) => (result as { tools: { name: string; inputSchema: unknown }[] }).tools.find(t => t.name === 'prepare_private_operation');
    expect(findPrivate(listed.result)).toBeUndefined();
    try {
      vi.stubEnv('VERCEL_ENV','preview');
      vi.stubEnv('VERCEL_GIT_COMMIT_REF','staging');
      vi.stubEnv('FLOFI_PUBLIC_ORIGIN','https://staging.example');
      const staging = session({ env, token, state });
      const privateTool = findPrivate((await staging.request('tools/list')).result);
      expect(privateTool).toBeDefined();
      expect(JSON.stringify(privateTool!.inputSchema)).not.toMatch(/"amount"|"recipient"/);
      const response = await staging.request('tools/call', { name: 'prepare_private_operation', arguments: { action: 'payroll' } });
      expect(JSON.stringify(response.result)).toContain('https://staging.example/app/dashboard#cloak=');
      vi.stubEnv('VERCEL_ENV', 'production');
      vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'main');
      vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'a'.repeat(40));
      vi.stubEnv('FLOFI_PUBLIC_ORIGIN', 'https://flofi.xyz');
      vi.stubEnv('FLOFI_CLOAK_PRODUCTION', 'enabled');
      const production = session({ env, token, state });
      expect(findPrivate((await production.request('tools/list')).result)).toBeDefined();
      const handoff = await production.request('tools/call', { name: 'prepare_private_operation', arguments: { action: 'send' } });
      expect(JSON.stringify(handoff.result)).toContain('https://flofi.xyz/app/dashboard#cloak=');
      const refused = await production.request('tools/call', { name: 'prepare_private_operation', arguments: { action: 'send', amount: '12345', recipient: 'private-test' } });
      expect(JSON.stringify(refused)).not.toMatch(/handoffUrl|12345|private-test/);
    } finally { vi.unstubAllEnvs(); }
    const tool = ((listed.result as { tools: { name: string; description: string }[] }).tools).find(t => t.name === 'get_approval_status')!;
    expect(tool.description).toContain('Resume is possible only while `workflowRun.resumable` is true');
    // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: PARTIAL may hold only a bridge that was sent and still settles, which is never a completed step.
    expect(tool.description).toContain("an earlier step reconciled and stays done, or was sent and is still being checked (PARTIAL: read each step's state; a later step may have been sent and failed)");
    expect(tool.description).toMatch(/STEP_DELIVERED is a bridge whose delivery is verified and that still settles: never report it, or the workflow, as completed/);
    expect(tool.description).toContain('WALLET_BATCH_OUTCOME_UNKNOWN');
    // Never an unconditional resume offer, never "nothing later was submitted".
    expect(tool.description).not.toMatch(/\(resume or end\)|nothing later|nothing more was sent/i);
  });
});
