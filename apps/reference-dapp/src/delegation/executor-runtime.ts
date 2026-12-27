// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-002: the executor's wiring — the only place a signer provider's SIGNING half (`SignerUser`) is handed to code, together with
 * the executor transports (session-signed submission). Imported by the worker entry and the optional delegation drain; never by owner
 * operations, the API routes or the BFF (checked by `boundaries.test.ts`).
 */
import type { WorkHandler } from '@defi-workflow-engine/cloud-runtime';
import { createPgAutomationStore, DELEGATION_EXECUTE_KIND } from '../automations/pg-store.ts';
import { typedId } from '../platform/ids.ts';
import { createPgWorkflowRunStore } from '../workflow-runs/pg-store.ts';
import { executeOccurrence, executeWorkflowRun, type ExecutorDeps } from './executor.ts';
import { DELEGATION_EXECUTE_RUN_KIND, WORKFLOW_RUN_ID } from './run-source.ts';
import { DELEGATION_WORK_KINDS, jupiterOf, signerProvider, signerUser, transportFor, walletAdapterOf, type DelegationRuntime } from './runtime.ts';
import { privyConfig } from '../accounts/privy-server.ts';
import { deploymentPriceSource } from '../automations/config.ts';
import { marketSourcesOf, tokenObservationFresh } from '../automations/market-source.ts';
import { observationFresh } from '../automations/price-source.ts';
import { conditionMet, conditionScale, marketTokenKey } from '../automations/trigger.ts';
import { parseScaled } from '../automations/decimal.ts';
import { AUTOMATION_WALLET } from './automation-wallet.ts';
import { privyWalletSigner, type AutomationWalletSigner } from './privy-wallet-signer.ts';

/** FloFi's authorization key at Privy, behind the wallets' policies. Read here alone, from this process's environment, at each signature. */
function walletSignerOf(rt: DelegationRuntime): AutomationWalletSigner | null {
  if (!rt.config.wallets) return null;
  if (rt.seams.walletSigner) return rt.seams.walletSigner;
  const privy = privyConfig(process.env);
  return privy ? privyWalletSigner(privy, () => process.env.FLOFI_AUTOMATION_WALLET_KEY ?? '') : null;
}
const noSessionSigner = async (): Promise<never> => { throw new Error('DELEGATED_SIGNER_UNAVAILABLE'); };

/** The executor's dependencies (signing capability included): built only where delegated execution is enabled. */
export function executorDeps(rt: DelegationRuntime, log: ExecutorDeps['log']): ExecutorDeps | { readonly code: string } {
  if (!rt.config.executor) return { code: 'DELEGATED_EXECUTION_NOT_ENABLED_HERE' };
  const provider = signerProvider(rt.config, rt.seams);
  const walletSigner = walletSignerOf(rt), walletAdapter = walletAdapterOf(rt.config, rt.seams);
  if (!provider && !(walletSigner && walletAdapter)) return { code: 'DELEGATED_SIGNER_UNAVAILABLE' };
  const runs = createPgWorkflowRunStore(rt.host.db, rt.host.tenantId), jupiter = jupiterOf(rt.config, rt.seams);
  const market = marketSourcesOf(process.env, deploymentPriceSource(process.env));
  return { async priceHolds(condition) {
    const now = rt.now();
    const result = condition.asset === 'TOKEN' ? (await market.tokens?.observe([condition.token], now))?.get(marketTokenKey(condition.token))
      : await market.price?.observe(condition.asset, now);
    if (!result?.ok) return false;
    const o = result.observation, price = parseScaled(o.priceUsd, conditionScale(condition));
    return price !== null && price > 0n && conditionMet(condition, price) && (o.asset === 'TOKEN'
      ? condition.asset === 'TOKEN' && marketTokenKey(o.token) === marketTokenKey(condition.token) && tokenObservationFresh(o, rt.now(), market.tokens?.maxAgeMs ?? 0)
      : o.asset === condition.asset && observationFresh(o, rt.now(), market.price?.maxAgeMs ?? 0));
  }, store: rt.store, automations: createPgAutomationStore(rt.host.db, rt.host.tenantId), config: rt.config, signer: provider ? signerUser(provider) : { signEvmDigest: noSessionSigner, signSolanaMessage: noSessionSigner }, now: rt.now, walletSigner, walletAdapter, ...jupiter ? { jupiter } : {},
    transport: (chain, mechanism) => transportFor(rt.config, chain, mechanism === AUTOMATION_WALLET && walletSigner ? 'automation-wallet' : 'executor', rt.seams), newId: prefix => typedId(prefix), log, workflowRuns: { byId: runs.byId } };
}

const ID = /^occ_[a-z2-7]{26}$/, AUTH = /^dau_[a-z2-7]{26}$/;
/** The `delegation.execute` handler: drives one delegated occurrence; waits are retries of the same item (at-least-once, idempotent). */
export function delegationHandlers(deps: ExecutorDeps): Record<(typeof DELEGATION_WORK_KINDS)[number], WorkHandler> {
  return {
    [DELEGATION_EXECUTE_KIND]: async (item, settle) => {
      const occurrenceId = item.payload.occurrenceId, authorizationId = item.payload.authorizationId;
      if (typeof occurrenceId !== 'string' || !ID.test(occurrenceId) || typeof authorizationId !== 'string' || !AUTH.test(authorizationId)) {
        await settle({ outcome: 'DEAD', reason: 'WORK_PAYLOAD_INVALID' }); return;
      }
      const result = await executeOccurrence(deps, occurrenceId, authorizationId);
      deps.log('delegation.executed', { occurrence: occurrenceId, execution: result.executionId, state: result.state, code: result.code });
      await settle(result.retryMs === null ? { outcome: 'DONE' } : { outcome: 'RETRY', delayMs: result.retryMs, reason: 'DELEGATED_EXECUTION_WAITING' });
    },
    // BUILD-CHAT-E2E-001: the ONE delegated execution of a conversational workflow run.
    [DELEGATION_EXECUTE_RUN_KIND]: async (item, settle) => {
      const workflowRunId = item.payload.workflowRunId, authorizationId = item.payload.authorizationId;
      if (typeof workflowRunId !== 'string' || !WORKFLOW_RUN_ID.test(workflowRunId) || typeof authorizationId !== 'string' || !AUTH.test(authorizationId)) {
        await settle({ outcome: 'DEAD', reason: 'WORK_PAYLOAD_INVALID' }); return;
      }
      const result = await executeWorkflowRun(deps, workflowRunId, authorizationId);
      deps.log('delegation.executed', { workflowRun: workflowRunId, execution: result.executionId, state: result.state, code: result.code });
      await settle(result.retryMs === null ? { outcome: 'DONE' } : { outcome: 'RETRY', delayMs: result.retryMs, reason: 'DELEGATED_EXECUTION_WAITING' });
    },
  } as Record<(typeof DELEGATION_WORK_KINDS)[number], WorkHandler>;
}

/** Sweep: lapse expired authorizations and grants; re-arm executions a crashed worker left mid-way (never HALTED ones, which wait for the owner). */
export async function sweepDelegation(rt: DelegationRuntime): Promise<{ readonly expired: number; readonly rearmed: number }> {
  const now = rt.now(), expired = await rt.store.expireAuthorizations(now, 100);
  await rt.host.db.query(`UPDATE credential_grants SET state = 'EXPIRED', version = version + 1 WHERE tenant_id = $1 AND state = 'ACTIVE' AND expires_at <= $2`,
    [rt.host.tenantId, now]);
  let rearmed = 0;
  for (const e of await rt.store.openExecutions(new Date(now.getTime() - 120_000), 100)) {
    if (e.state === 'HALTED') continue;
    const { rowCount } = await rt.host.db.query(`INSERT INTO work_items (tenant_id, kind, dedupe_key, run_id, payload, state, available_at)
      VALUES ($1, $2, $3, NULL, $4::jsonb, 'READY', now()) ON CONFLICT (tenant_id, kind, dedupe_key) WHERE state IN ('READY', 'LEASED') DO NOTHING`,
    [rt.host.tenantId, e.workflowRunId ? DELEGATION_EXECUTE_RUN_KIND : DELEGATION_EXECUTE_KIND, e.workflowRunId ?? e.occurrenceId,
      JSON.stringify(e.workflowRunId ? { workflowRunId: e.workflowRunId, authorizationId: e.authorizationId } : { occurrenceId: e.occurrenceId, authorizationId: e.authorizationId })]);
    rearmed += rowCount;
  }
  return { expired, rearmed };
}
