// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHAT-E2E-001: a multi-step workflow from a Telegram conversation, end to end on a disposable loopback PostgreSQL through the real webhook
 * handler, Channel Core, approval surface, workflow run store and scheduled dispatch. The chat authors the steps (ADD STEP), receives ONE approval
 * link with the authorization count, the owner claims and signs each step in FloFi (the owner's flow runs are recorded by the isolated
 * flow-runtime test double), and the chat hears each reconciled step, "step 2 is ready" with the continuation link, and the completion. LINK
 * never restarts a running workflow. Evidence MOCKED; nothing leaves the process.
 */
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../../packages/cloud-runtime/test/pg-harness.ts';
import { applyApproval, claimApproval, workflowRunContinue, type EngineRuntime, type WalletRef } from '../../platform/index.ts';
import { UNIVERSAL_QUOTE_SUBJECTS } from '@defi-workflow-engine/workflow-contracts';
import { approvalSurface } from '../../server/approval-surface.ts';
import { createPgWorkflowRunStore } from '../../workflow-runs/pg-store.ts';
import { advanceRun } from '../../workflow-runs/runner.ts';
import { ownerFlowRuntime } from '../../workflow-runs/workflow-run.test-harness.ts';
import { handleChannelDispatch } from '../dispatch-http.ts';
import { botApi, telegramEnv, telegramRequest, textUpdate } from './fixtures.test-harness.ts';
import { handleTelegramWebhook } from './handler.ts';
import type { ChannelInterpreter } from '../core/conversation.ts';
import { intent } from '../../domain/copilot-session.test-harness.ts';
import type { FlowName } from '../../../backend/flows.ts';
import type { UserFundedFacts } from '../../workflow-runs/execution-groups.ts';

const OWNER = '0x1111111111111111111111111111111111111111';
const SWAP = 'swap 1 USDC to WETH on Base Sepolia slippage 50 bps', BRIDGE = 'bridge 5 USDC from Base Sepolia to Arbitrum Sepolia via auto slippage 50 bps';
let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
const evm = (address: string): WalletRef => ({ namespace: 'eip155', address });

async function deployment(options: { interpreter?: ChannelInterpreter; flows?: readonly FlowName[]; env?: Record<string, string | undefined>;
  preview?: EngineRuntime['preview'];
  /** No picture: the complete text is sent, not the caption under the picture. */ textOnly?: true;
  /** The deployment's user-funded execution facts (none: user-funded groups are not enabled here). */ userFunded?: UserFundedFacts } = {}) {
  const tenantId = `wf-${randomBytes(6).toString('hex')}`;
  await t.db.query('INSERT INTO tenants (tenant_id) VALUES ($1)', [tenantId]);
  const token = randomBytes(24).toString('base64url'), tg = telegramEnv();
  const env = { ...tg.env, ...options.env, TENANT_ID: tenantId, FLOFI_WORKFLOW_RUNS: 'enabled',
    ...options.interpreter ? { FLOFI_CHANNEL_COPILOT: 'enabled' } : {}, FLOFI_CHANNEL_DISPATCH_TOKEN_SHA256: createHash('sha256').update(token).digest('hex') };
  const api = botApi(), host = { db: t.db, tenantId };
  const now = () => new Date();
  // The harness reports the deployment's workflow-run facts as given; user-funded facts ride along exactly as a deployment's runtime reports them.
  const sequences = { enabled: true, delegation: null, ...options.userFunded ? { userFunded: options.userFunded } : {} };
  const flows = ownerFlowRuntime(options.flows ?? ['base-sepolia-swap', 'crosschain-router-testnet'], sequences, now);
  const runtime = options.preview ? { ...flows.runtime, preview: options.preview } : flows.runtime;
  const common = { env, host, runtime, interpreter: options.interpreter ?? null, ...options.textOnly ? { visuals: async () => null } : {}, now, sleep: async () => undefined, random: () => 0.5 };
  const say = async (text: string) => { const r = await handleTelegramWebhook(telegramRequest(textUpdate(text), tg.webhookSecret), { ...common, fetch: api.fetch }); expect(r.status).toBe(200); };
  const sweep = async () => { const r = await handleChannelDispatch(new Request('http://127.0.0.1:3100/api/channels/dispatch', { headers: { authorization: `Bearer ${token}` } }),
    { ...common, seams: { telegramFetch: api.fetch } }); expect(r.status).toBe(200); };
  const surface = () => approvalSurface(env, () => undefined, { host, runtime: flows.runtime });
  const store = createPgWorkflowRunStore(t.db, tenantId);
  /** What the deployment's worker does between dispatches: it observes the owner's step runs (read-only) and advances the run. */
  const worker = (runId: string) => advanceRun({ store, runtime: flows.runtime, delegation: null, policyFor: () => null, now, log: () => undefined }, runId);
  return { env, api, flows, say, sweep, surface, store, worker, tenantId };
}

describe('BUILD-CHAT-E2E-001 Telegram multi-step workflow (PostgreSQL, Bot API double, MOCKED flows)', () => {
  it('quotes 5 USDC to SOL before any wallet proof and keeps the original approval handoff', async () => {
    const preview = vi.fn<EngineRuntime['preview']>().mockResolvedValue({ ok: true, value: {
      format: 'flofi.jupiter-quote-preview.v1', expectedOut: '32000000', minimumOut: '31000000', amount: '5000000',
      input: { symbol: 'USDC', decimals: 6 }, output: { symbol: 'SOL', decimals: 9 },
      expiresAt: new Date(Date.now() + 30_000).toISOString(), provenance: 'MOCKED',
    } });
    const d = await deployment({ textOnly: true, flows: ['jupiter-swap'], preview, env: { FLOFI_NETWORK_SCOPE: undefined,
      FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'solana', FLOFI_TELEGRAM_ACCESS_MODE: undefined } });
    await d.say('swap 5 USDC to SOL on Solana slippage 50 bps');
    expect(preview).toHaveBeenCalledExactlyOnceWith('jupiter-swap', [expect.any(Object), UNIVERSAL_QUOTE_SUBJECTS.SOLANA], 'QUOTE', expect.any(AbortSignal));
    expect(d.api.texts().at(-1)).toContain('Market quote (MOCKED) estimates 0.032 SOL');
    expect(d.api.texts().at(-1)).toContain('Connect a Solana wallet in FloFi');
    expect(d.api.lastLink()).toBeTruthy();
  });
  it('retains a naturally planned mainnet goal as the complete canonical sequence when LINK renews the approval', async () => {
    const interpreter: ChannelInterpreter = async () => ({ ok: true, intent: intent.goal({ network: 'BASE', asset: 'USDC', amount: '10' },
      { network: 'ARBITRUM', use: 'SUPPLY' }, { recipient: OWNER }) });
    const d = await deployment({ interpreter, flows: ['crosschain-router', 'arbitrum-aave'],
      env: { FLOFI_NETWORK_SCOPE: undefined, FLOFI_TELEGRAM_ACCESS_MODE: undefined, FLOFI_CHANNEL_SIMULATION: 'disabled' } });
    await d.say(`I have 10 USDC on Base and want to supply it on Aave on Arbitrum beneficiary ${OWNER}`);
    // P07: the two steps are in the picture (one photo); the caption is the short one.
    expect(d.api.texts().at(-1)).toMatch(/^Workflow ready\./);
    expect(d.api.delivered().filter(c => d.api.linkOf(c)).at(-1)!.method).toBe('sendPhoto');
    const first = d.api.lastLink();
    await d.say('link');
    expect(d.api.lastLink()).not.toBe(first);
    const rows = (await t.db.query('SELECT strategy, workflow_hash FROM mcp_handoffs WHERE tenant_id = $1 ORDER BY created_at', [d.tenantId])).rows;
    expect(rows).toHaveLength(2);
    expect(rows[0]!.workflow_hash).toBe(rows[1]!.workflow_hash);
    for (const row of rows) expect(row.strategy).toMatchObject({ version: 2, steps: [{ action: 'bridge' }, { action: 'supply' }], bindings: [{ step: 1, amountFrom: 0 }] });
  });
  it('BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: where user-funded groups are offered, the ready reply counts their wallet interactions (at least), paid by the owner\'s wallet', async () => {
    const d = await deployment({ textOnly: true, userFunded: { enabled: true, code: null, chains: ['eip155:84532'], bundlerChains: [], solanaNonceAccounts: true } });
    await d.say(SWAP);
    await d.say('add step');
    await d.say('swap 0.001 WETH to USDC on Base Sepolia slippage 50 bps');
    const ready = d.api.texts().at(-1)!;
    expect(ready).toMatch(/^Strategy ready:/);
    expect(ready).toContain('Authorizations: at least 2 wallet confirmations in FloFi — one per step, each after a fresh simulation.');
    expect(ready).toContain('Or, in groups of same-network steps: at least 1 wallet interaction in FloFi. Either way your own wallet pays every network fee; FloFi never pays gas.');
    // Never the retired executor-funded single authorization.
    expect(ready).not.toMatch(/ONCE in your wallet|one exact signature per network/);
  });
  it('authors steps in chat, hands ONE approval to the owner, follows each step to completion and never restarts a running workflow', async () => {
    const d = await deployment({ textOnly: true });
    await d.say(SWAP);
    const singleLink = d.api.lastLink()!;
    await d.say('add step');
    expect(d.api.texts().at(-1)).toMatch(/^Step 1 kept\. Describe step 2/);
    await d.say(BRIDGE);
    const ready = d.api.texts().at(-1)!, link = d.api.lastLink()!;
    expect(link).not.toBe(singleLink);
    expect(ready).toMatch(/^Strategy ready:/);
    expect(ready).toContain('Authorizations: at least 2 wallet confirmations in FloFi — one per step');
    expect(ready).toContain('One authorization is not one transaction');
    // The one-step link sent before ADD STEP no longer works: the first step can never run alone and then again in the workflow.
    const secretOf = (url: string) => decodeURIComponent(new URL(url).hash.slice(1));
    expect(await claimApproval(await d.surface(), secretOf(singleLink), [evm(OWNER)], true).then(() => 'CLAIMED', e => (e as Error).message)).toBe('HANDOFF_REVOKED');

    // The owner claims the workflow in FloFi (wallet proof) and signs step 1 in the signing surface.
    const secret = secretOf(link);
    const claimed = await claimApproval(await d.surface(), secret, [evm(OWNER)], true);
    expect(claimed.view.workflowRun).toMatchObject({ run: { state: 'RUNNING', mode: 'CONFIRM_EACH_STEP' }, step: { index: 0, count: 2 } });
    await applyApproval(await d.surface(), secret, [evm(OWNER)], claimed.workflow);
    d.flows.ownerExecutes('base-sepolia-swap', OWNER, claimed.workflow, 'RECONCILED');
    const run = (await d.store.byHandoff(claimed.view.approvalId))!;
    await d.worker(run.runId);
    await d.sweep();
    const notices = d.api.texts().slice(-3);
    expect(notices.some(text => /1\. Swap — reconciled ✅ · tx 0x[0-9a-f]{4}…[0-9a-f]{4}/.test(text))).toBe(true);
    expect(notices.some(text => text.startsWith(`Step 2 is ready for your signature in FloFi: http://127.0.0.1:3100/approve#${claimed.view.approvalId}`))).toBe(true);
    // LINK while the workflow runs never creates a second approval (it would restart from step 1).
    const handoffs = async () => (await t.db.query(`SELECT count(*)::int AS n FROM mcp_handoffs WHERE tenant_id = $1`, [d.tenantId])).rows[0]!.n as number;
    const before = await handoffs();
    await d.say('link');
    expect(d.api.texts().at(-1)).toMatch(/^This workflow is already running\. Continue it in FloFi/);
    expect(await handoffs()).toBe(before);
    await d.say('status');
    expect(d.api.texts().at(-1)).toMatch(/Workflow: running\n1\. Swap — reconciled ✅[\s\S]*\n2\. Bridge — waiting/);

    // Step 2, then the completion reaches the chat once.
    const second = await workflowRunContinue(await d.surface(), claimed.view.approvalId, [evm(OWNER)]);
    expect(second.command).toMatchObject({ type: 'ADD_ROUTER_BRIDGE' });
    d.flows.ownerExecutes('crosschain-router-testnet', OWNER, second.workflow, 'RECONCILED');
    await d.worker(run.runId);
    await d.sweep();
    await d.sweep();
    expect(d.api.texts().filter(text => text === 'Workflow completed: every step reconciled ✅')).toHaveLength(1);
    expect((await d.store.byId(run.runId))!.state).toBe('COMPLETED');
  });
});
