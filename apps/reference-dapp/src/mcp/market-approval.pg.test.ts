// SPDX-License-Identifier: AGPL-3.0-only
/**
 * CG-009: a token found through the MCP market tools, by its canonical identity, through the existing approval handoff on a disposable PostgreSQL:
 * compose_strategy with the `strategyAsset` (mint@decimals) → request_user_approval → the approval link the owner opens to review and sign in their
 * own wallet. An ordinary FloFi account (OAuth), no Chat or Canvas step, and no execution path is ever reached here: nothing is simulated with
 * authority, signed or sent. Another account never reads or cancels the request.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { session } from './gateway.test-harness.ts';
import { oauthClient, oauthEnv, signIn } from './oauth/oauth-test-harness.ts';
import { createPgOAuthStore } from './oauth/pg-store.ts';
import { stateOf } from './oauth/state.ts';
import type { McpRuntime } from './runtime.ts';

let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });

const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
// A token as discover_solana_tokens and research_solana_token return it: its exact mint and decimals, never a symbol.
const SWAP = { action: 'swap', network: 'solana', inputAsset: 'USDC', outputAsset: `${BONK}@5`, amount: '10' };

describe('CG-009: a discovered Solana token through the existing MCP approval handoff', () => {
  it('compose_strategy(mint@decimals) → request_user_approval: a pending approval link bound to the exact mint, no authority, nothing executed; another account sees none of it', async () => {
    const env = { FLOFI_MCP: 'enabled', ...oauthEnv({ FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'solana' }) };
    const calls: string[] = [];
    const never = async (): Promise<never> => { calls.push('EXECUTION_PATH'); throw new Error('NEVER'); };
    const runtime = { kind: 'embedded', mode: async () => 'live', info: async () => ({ executionEnabled: true }), preview: never, run: never, journal: never, evidence: never } as unknown as McpRuntime;
    const store = createPgOAuthStore(t.db, 'default'), state = stateOf({ db: t.db, tenantId: 'default' });
    const scope = 'flofi.strategy flofi.approval flofi.runs';
    const owner = session({ env, token: (await signIn(oauthClient({ env, store }), { scope })).access_token, runtime, state });
    const other = session({ env, token: (await signIn(oauthClient({ env, store }), { scope })).access_token, runtime, state });

    const composed = await owner.callTool('compose_strategy', { strategy: SWAP });
    expect(composed.isError, composed.text.slice(0, 300)).toBe(false);
    const { strategy, workflowHash, workflow } = composed.output as unknown as { strategy: Record<string, unknown>; workflowHash: string;
      workflow: { nodes: { inputs: [{ value: { asset: { address: string; decimals: number } } }, { value: { address: string; decimals: number } }] }[] } };
    // The canonical workflow names both sides by mint and decimals: USDC by its own mint, the discovered token exactly as given.
    expect(workflow.nodes[0]!.inputs[0].value.asset).toMatchObject({ address: USDC, decimals: 6 });
    expect(workflow.nodes[0]!.inputs[1].value).toMatchObject({ address: BONK, decimals: 5 });

    const requested = await owner.callTool('request_user_approval', { strategy, workflowHash });
    expect(requested.isError, requested.text.slice(0, 300)).toBe(false);
    const approval = requested.output as Record<string, unknown> & { approvalId: string; approvalUrl: string };
    expect(approval).toMatchObject({ ok: true, status: 'PENDING', authority: 'NONE' });
    expect(approval.approvalUrl).toEqual(expect.stringContaining('/approve'));
    // The request is a link for the owner's own Review and wallet: no approval, signature or run exists, and no execution path was touched.
    expect((await owner.callTool('get_approval_status', { approvalId: approval.approvalId })).output).toMatchObject({ ok: true, status: 'PENDING' });
    expect(calls).toEqual([]);

    // Another FloFi account cannot read or cancel it (the same answer as an approval that does not exist).
    const foreign = await other.callTool('get_approval_status', { approvalId: approval.approvalId });
    expect(foreign.isError).toBe(true);
    expect(foreign.text).not.toContain(BONK);
    expect((await other.callTool('cancel_approval', { approvalId: approval.approvalId })).isError).toBe(true);
    expect((await other.callTool('list_approvals', {})).text).not.toContain(approval.approvalId);
    // Its owner can list and cancel it; a cancelled request authorizes nothing.
    expect((await owner.callTool('list_approvals', {})).text).toContain(approval.approvalId);
    const cancelled = await owner.callTool('cancel_approval', { approvalId: approval.approvalId });
    expect(cancelled.isError, cancelled.text.slice(0, 300)).toBe(false);
    expect((await owner.callTool('get_approval_status', { approvalId: approval.approvalId })).output).not.toMatchObject({ status: 'PENDING' });
    expect(calls).toEqual([]);
  });
});
