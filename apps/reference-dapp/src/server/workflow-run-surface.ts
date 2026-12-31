// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHAT-E2E-001: the workflow runs `/approve` serves on this deployment (FLOFI_WORKFLOW_RUNS=enabled; otherwise none and a multi-step
 * approval is refused). The run store lives with the approval handoffs; each step is re-gated with its requester kind's own handoff policy
 * (fail closed for a kind this surface does not serve). Delegated mode is offered only where this surface can perform it: delegation enabled
 * either on an embedded runtime (the owner's wallet review and signature are verified here) or, BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001,
 * on the remote runtime, where review, sign and revoke are forwarded to the API that holds the executor key (the worker executes). Elsewhere
 * the run offers confirm-each-step only, and says why.
 */
import { readAutomationConfig } from '../automations/config.ts';
import { automationHost } from '../automations/runtime.ts';
import { readDelegationConfig } from '../delegation/config.ts';
import { ownerDelegationService } from '../delegation/operations.ts';
import { createPgDelegationStore } from '../delegation/pg-store.ts';
import { DELEGATION_EXECUTE_RUN_KIND } from '../delegation/run-source.ts';
import type { ApprovalHost, ApprovalKindProfile, EngineRuntime, HandoffPolicy } from '../platform/index.ts';
import { typedId } from '../platform/ids.ts';
import type { ApprovalRequesterKind } from '../platform/handoff-store.ts';
import type { RunDelegationOps, WorkflowRunSurface } from '../platform/workflow-run-approvals.ts';
import { sequenceFacts } from '../workflow-runs/facts.ts';
import type { UserFundedFacts } from '../workflow-runs/execution-groups.ts';
import { createPgWorkflowRunStore } from '../workflow-runs/pg-store.ts';
import type { FundingBalanceReader, FundingFees } from '../workflow-runs/funding-reservation.ts';
import { workflowRunsEnabled } from '../workflow-runs/service.ts';
import { userFundedRuntime } from '../user-funded/runtime.ts';
import { collectionBlocker } from '../platform-fee/activation.ts';
import { createPgHandoffStore } from '../platform/handoff-store.ts';
import { bitcoinOriginReader } from '../workflow-runs/bitcoin-origin-step.ts';
import { flowRuntimeKind } from './flow-runtime.ts';
import { delegationOperation } from './delegation-operation.ts';
import type { FlowResult } from './cloud-api-client.ts';

type Env = Readonly<Record<string, string | undefined>>;
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01, P04): whether a step of a run, on any network, is charged FloFi's fee when it goes through its own flow here. It
 * is not on the embedded or the remote runtime: there a flow recognises an open run's step and never charges it alone (`backend/integrated-fee.ts`: its
 * workflow decides), so grouping it for FloFi Wallet loses no fee. The local services (development) know no runs and charge every swap and transfer
 * while collection is on: there the step stays in its own flow. From this server's configuration only, never from the page.
 */
export const runStepCollectsFee = (env: Env): boolean => flowRuntimeKind(env) === 'local' && collectionBlocker(env) === null;
/** The user-funded facts a run is planned with here, for its start and for the Editor's Review alike (both must read the same plan). */
export const runFacts = (env: Env, facts: UserFundedFacts): UserFundedFacts => runStepCollectsFee(env) ? { ...facts, stepFee: true } : facts;
const CLOSED: HandoffPolicy = { ok: false, code: 'MCP_HANDOFF_POLICY_INVALID' };

export async function workflowRunSurface(env: Env, host: ApprovalHost, runtime: EngineRuntime,
  profiles: Partial<Readonly<Record<ApprovalRequesterKind, ApprovalKindProfile>>>): Promise<WorkflowRunSurface | null> {
  if (!workflowRunsEnabled(env)) return null;
  const store = createPgWorkflowRunStore(host.db, host.tenantId);
  const delegation = await delegationParts(env, store, host);
  // BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: user-funded execution groups (no signer; the owner's wallets sign and pay).
  const userFunded = userFundedRuntime(env, fetch, host);
  return { store, runtime, delegation: delegation?.store ?? null, now: () => new Date(), log: () => undefined,
    userFundedFacts: runFacts(env, userFunded.facts), userFunded: userFunded.deps,
    // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin step's bound `btcx-` run, read through the signed-in FloFi account's own
    // bitcoin-transfer flow (`bitcoinBridgeStatus`: another account's run is not found). Without an account session the step simply waits.
    bitcoinOrigin: bitcoinOriginReader(createPgHandoffStore(host.db, host.tenantId), async runId => {
      const { bitcoinBridgeStatus } = await import('../app/bitcoin-transfer-action');
      const read = await bitcoinBridgeStatus(runId);
      return read.ok ? { ok: true, value: read.value } : { ok: false, code: read.code };
    }),
    policyFor: kind => profiles[kind]?.policy ?? CLOSED, delegationFacts: delegation ? sequenceFacts(env).delegation : null,
    ...delegation ? { grantsOf: (owner: Parameters<typeof delegation.store.grants>[0]) => delegation.store.grants(owner) } : {}, newId: typedId,
    delegationOps: delegation?.ops ?? null, fundingBalances: fundingBalances(env, host), fundingFees, kaminoAccounts: kaminoAccounts(env) };
}
/**
 * BUILD-FLOFI-UFA-004: what the wallets of a new run hold now. The balances alone, asked again whatever is kept, and FloFi's own records once before, which loads the token catalogs their check needs under the
 * lock. A network that did not answer in full is left out, so nothing on it passes for zero.
 */
const fundingBalances = (env: Env, host: ApprovalHost): FundingBalanceReader => async wallets => {
  const [{ readWalletPortfolio }, { walletHoldsOf }] = await Promise.all([import('./wallet-portfolio.ts'), import('./wallet-holds.ts')]), now = new Date();
  const [read] = await Promise.all([readWalletPortfolio({ evm: wallets.eip155 ?? null, solana: wallets.solana ?? null }, env, { settled: true }),
    ...(Object.entries(wallets) as ['eip155' | 'solana', string][]).map(([namespace, address]) => walletHoldsOf(host.db, host.tenantId, { namespace, address }, now))]);
  const networks = read.networks.filter(network => network.status === 'READ' && network.tokens === 'ALL' && network.observedAt !== null), known = new Set<string>(networks.map(network => network.id));
  const held = read.holdings.filter(item => known.has(item.networkId) && item.unavailableCode === null && /^\d{1,78}$/.test(item.units));
  return { networks: new Map(networks.map(network => [network.id, network.observedAt!])), units: new Map(held.map(item => [`${item.networkId}:${item.native ? 'native' : item.address!.startsWith('0x') ? item.address!.toLowerCase() : item.address!}`, BigInt(item.units) - BigInt(item.frozenUnits ?? '0')])) };
};
/** BUILD-FLOFI-PRODUCT-RELIABILITY-004 (P03): the accounts as the Dashboard reads them, through the same gate, budget and short cache. */
const kaminoAccounts = (env: Env) => async (owner: string) => { const [{ solanaLendingPositionsRead }, { kaminoAccountsRead }] = await Promise.all([import('./solana-lending-reads.ts'), import('../domain/kamino-account.ts')]);
  return kaminoAccountsRead(await solanaLendingPositionsRead(env, owner, ['kamino-lend'])); };
/** BUILD-FLOFI-UFA-006: how network fees can be paid here now, from what the chat already reads for its estimate. What did not answer is unknown, and a plan that depends on it has no run. */
const fundingFees = async (): Promise<FundingFees> => {
  const [{ networkFeeFacts }, { readDisplayPrices }] = await Promise.all([import('./network-fee-facts.ts'), import('./build-estimate.ts')]), [facts, prices] = await Promise.all([networkFeeFacts().catch(() => null), readDisplayPrices().catch(() => null)]);
  return { facts, prices: { ETH: prices?.ETH?.priceUsd, SOL: prices?.SOL?.priceUsd } };
};

/**
 * The owner's delegated run operations, or null where this surface cannot perform them. Embedded: in process. Remote (production):
 * BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001 — forwarded to the Railway API (`delegationOperation`, the request's proven wallets),
 * which holds the executor key and re-checks that the run is the owner's and its EVM wallet was proven. Reads use this database.
 */
async function delegationParts(env: Env, runs: ReturnType<typeof createPgWorkflowRunStore>, approvalHost: ApprovalHost) {
  if (flowRuntimeKind(env) === 'remote') {
    const config = readDelegationConfig(env);
    if (!config.enabled) return null;
    const unwrap = <T>(result: FlowResult<T>): T => { if (!result.ok) throw new Error(result.code); return result.value; };
    const ops: RunDelegationOps = {
      review: async (owner, run) => unwrap(await delegationOperation<Awaited<ReturnType<RunDelegationOps['review']>>>('workflowRunWalletReview', [run.runId], owner)),
      sign: async (owner, runId, revision, signatures) => unwrap(await delegationOperation<{ authorizationId: string }>('workflowRunWalletSign', [runId, revision, signatures], owner)),
      revoke: async (owner, runId) => { unwrap(await delegationOperation('workflowRunWalletRevoke', [runId], owner)); },
    };
    return { ops, store: createPgDelegationStore(approvalHost.db, approvalHost.tenantId) };
  }
  const config = readDelegationConfig(env), automations = readAutomationConfig(env);
  if (!config.enabled || !automations.enabled) return null;
  const host = await automationHost(env, automations);
  if ('code' in host) return null;
  const service = ownerDelegationService(config, automations, host, () => undefined, () => new Date());
  const ops: RunDelegationOps = {
    // BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: a run's delegated authorization is the wallet signature of its exact workflow grants.
    review: (owner, run) => service.workflowRunWalletReview(owner, run as Parameters<typeof service.workflowRunWalletReview>[1]),
    sign: (owner, runId, revision, signatures, retryOnly) => service.workflowRunWalletSign(owner, runId, revision, signatures,
      (tx, authorizationId) => runs.activateDelegatedWithin(tx, runId, authorizationId, DELEGATION_EXECUTE_RUN_KIND), retryOnly === true),
    revoke: (owner, runId) => service.workflowRunAuthorizationRevoke(owner, runId),
  };
  return { ops, store: createPgDelegationStore(host.db, host.tenantId) };
}
