// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTH-WALLETS-001: server-only glue between FloFi Wallet's signing binding (`server/managed-signing.ts`) and the flows' own
 * services. Not a server action module: nothing here is callable from a browser.
 *
 * - Runs are read through each flow's existing `status` action, i.e. the same cloud flow (hosted) or local service (development) the
 *   product uses, so FloFi Wallet sees exactly the durable attempt the owner's store prepared, never a copy.
 * - EVM reads and broadcasts go through the `managed-wallet-evm` cloud flow on hosted deployments and the in-process module locally.
 * - `signingGate` is what `floFiSigningGate` (src/app/flofi-wallet-action.ts) uses before Privy is asked to sign: it resolves the binding for
 *   the Privy wallets saved to the account and claims the attempt, so each reviewed attempt is signed at most once (BUILD-FLOFI-PRIVY-UX-001).
 */
import { createHash } from 'node:crypto';
import { canonicalAddress, isPrivyWallet, type AccountWallet } from '../accounts/account-model';
import type { AccountStore } from '../accounts/account-store';
import { cloudFlow, flowRuntimeKind } from '../server/flow-runtime';
import { localCatalogNetworkMode } from '../server/catalog-networks';
import { createManagedWalletEvm, type ManagedEvmBroadcast, type ManagedEvmExpected, type ManagedEvmFees, type ManagedWalletEvm } from '../server/managed-wallet-evm';
import { resolveManagedSigning, type CircleSigningRun, type ManagedSigningDeps, type ManagedSigningRequest, type ManagedSigningResult } from '../server/managed-signing';
import { platformStateHost } from '../server/platform-state-host';
import { strategyCatalogPreparer } from '../server/authoring-catalogs';
import { createPgWorkflowRunStore } from '../workflow-runs/pg-store';
import { externalStepWorkflow, externalWalletRequestRefusal, loadedOwnerStepDeliveryRefusal } from '../workflow-runs/external-step';
import { preparedGroupDeliveryRefusal } from '../workflow-runs/user-funded-pass';
import { backendFlowOf, requiresDeliveryRow, type SigningContext, type SigningFlow } from '../wallet/flofi-signing';
import type { RouterNetwork } from '../domain/router-authoring';
import { jupiterStatus } from './jupiter-action';
import { solanaTransferStatus } from './solana-transfer-action';
import { transferStatus } from './robinhood-transfer-action';
import { publicStatus } from './public-testnet-action';

const CLAIM_TTL_MS = 24 * 60 * 60 * 1000;
type Result<T> = { ok: true; value: T } | { ok: false; code: string };
const unwrap = <T,>(result: Result<T>): T => { if (!result.ok) throw new Error(result.code); return result.value; };

/** One run of a supported flow, as that flow's own `status` returns it. Throws the flow's code when it cannot be read. */
export async function loadSigningRun(flow: SigningFlow, runId: string): Promise<unknown> {
  switch (flow) {
    case 'jupiter-swap': return unwrap(await jupiterStatus(runId));
    case 'solana-transfer': return unwrap(await solanaTransferStatus('mainnet', runId));
    case 'robinhood-mainnet-transfer': case 'base-mainnet-transfer': case 'arbitrum-mainnet-transfer': case 'ethereum-mainnet-transfer':
      return unwrap(await transferStatus(runId));
    case 'robinhood-swap': case 'base-swap': case 'arbitrum-swap': case 'ethereum-swap': return unwrap(await publicStatus(runId));
    // BUILD-FLOFI-MULTICHAIN-COVERAGE-001 (P03): the universal router's Solana-source run, through its own status (Solana session = its owner).
    // Loaded on use: its session check reads the request headers (next/headers), which only a Next.js request provides.
    case 'universal-solana-bridge': {
      const { universalStatus } = await import('./universal-router-action');
      return unwrap(await universalStatus('SOLANA', runId));
    }
    // P05: each flow's own status, loaded on use. The wallet-owned ones read their session from the request, as the universal router does above.
    case 'universal-evm-bridge': {
      const { universalStatus } = await import('./universal-router-action');
      return unwrap(await universalStatus('EVM', runId));
    }
    case 'crosschain-router': case 'crosschain-router-base-to-robinhood': case 'crosschain-router-robinhood-to-base': case 'crosschain-router-arbitrum-to-robinhood':
    case 'crosschain-router-robinhood-to-arbitrum': case 'crosschain-router-arbitrum-to-base': case 'crosschain-router-ethereum-to-base':
    case 'crosschain-router-base-to-ethereum': case 'crosschain-router-ethereum-to-arbitrum': case 'crosschain-router-arbitrum-to-ethereum':
    case 'crosschain-router-ethereum-to-robinhood': case 'crosschain-router-robinhood-to-ethereum': {
      const { routerStatus } = await import('./router-action');
      return unwrap(await routerStatus(ROUTER_NETWORK[flow], runId));
    }
    case 'base-aave': case 'arbitrum-aave': case 'ethereum-aave': {
      const { supplyStatus } = await import('./supply-action');
      return unwrap(await supplyStatus(runId));
    }
    case 'robinhood-liquidity': case 'base-liquidity': case 'arbitrum-liquidity': case 'ethereum-liquidity': {
      const { uniswapLiquidityStatus } = await import('./uniswap-liquidity-action');
      return unwrap(await uniswapLiquidityStatus(runId));
    }
    case 'robinhood-liquidity-position': case 'base-liquidity-position': case 'arbitrum-liquidity-position': case 'ethereum-liquidity-position': {
      const { uniswapPositionStatus } = await import('./uniswap-liquidity-action');
      return unwrap(await uniswapPositionStatus(runId));
    }
    case 'kamino-lending': case 'jupiter-lend': {
      const { solanaLendingCall } = await import('./solana-lending-action');
      return unwrap(await solanaLendingCall(flow === 'kamino-lending' ? 'kamino-lend' : 'jupiter-lend', 'status', [runId]) as Result<unknown>);
    }
    // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P02): the durable Perps run, with the transaction it prepared after the owner accepted the Review.
    case 'jupiter-perps': {
      const { jupiterPerpsCall } = await import('./jupiter-perps-action');
      return unwrap(await jupiterPerpsCall('status', [runId]) as Result<unknown>);
    }
    case 'orca-liquidity-mainnet': {
      const { solanaMainnetLiquidityStatus } = await import('./solana-mainnet-liquidity-action');
      return unwrap(await solanaMainnetLiquidityStatus(runId));
    }
    // Owner requirement (FloFi Wallet + Circle): the user-funded workflow run and its groups, exactly as the run store holds them.
    // MASTER-002 (P02): and for its due first use paid in ETH, the same operation strategy.
    case 'base-circle-gas': case 'arbitrum-circle-gas': case 'ethereum-circle-gas':
    case 'base-first-use': case 'arbitrum-first-use': case 'ethereum-first-use': case 'robinhood-first-use': return loadCircleSigningRun(runId);
    // MASTER-002 (P01): the same run and groups, for its due FloFi Wallet batch (with the same delivery re-check: an EVM group may spend what a bridge delivered).
    case 'base-wallet-batch': case 'arbitrum-wallet-batch': case 'ethereum-wallet-batch': case 'robinhood-wallet-batch': return loadCircleSigningRun(runId, 'EVM_WALLET_BATCH');
    // P05: the same run and groups, for its due Solana Batch Payment or the cancellation of an operation it can no longer relay. Neither needs the
    // delivery re-check of a Circle-paid group: only an EVM token received from a universal route carries a delivery proof (`proofRequired`), a Solana
    // preparation read its deliveries when it was made and lives only as long as its blockhash, and a cancellation moves nothing.
    // MASTER-002 (P04): nor does its due Solana step, for the same reason.
    case 'solana-batch-payment': case 'solana-workflow-step': case 'base-operation-revoke': case 'arbitrum-operation-revoke': case 'ethereum-operation-revoke':
    case 'robinhood-operation-revoke':
      return (await loadGroupRun(runId)).loaded;
  }
}
/** P05: the Router network whose own service holds each certified mainnet route's runs (`app/router-action.ts`); the testnet route has no flow here. */
const ROUTER_NETWORK: Readonly<Record<Extract<SigningFlow, `crosschain-router${string}`>, RouterNetwork>> = {
  'crosschain-router': 'mainnet', 'crosschain-router-base-to-robinhood': 'base-to-robinhood', 'crosschain-router-robinhood-to-base': 'robinhood-to-base',
  'crosschain-router-arbitrum-to-robinhood': 'arbitrum-to-robinhood', 'crosschain-router-robinhood-to-arbitrum': 'robinhood-to-arbitrum',
  'crosschain-router-arbitrum-to-base': 'arbitrum-to-base', 'crosschain-router-ethereum-to-base': 'ethereum-to-base',
  'crosschain-router-base-to-ethereum': 'base-to-ethereum', 'crosschain-router-ethereum-to-arbitrum': 'ethereum-to-arbitrum',
  'crosschain-router-arbitrum-to-ethereum': 'arbitrum-to-ethereum', 'crosschain-router-ethereum-to-robinhood': 'ethereum-to-robinhood',
  'crosschain-router-robinhood-to-ethereum': 'robinhood-to-ethereum' };
async function loadGroupRun(runId: string) {
  const host = await platformStateHost(process.env), store = createPgWorkflowRunStore(host.db, host.tenantId);
  const run = await store.byId(runId);
  if (!run) throw new Error('WORKFLOW_RUN_NOT_FOUND');
  return { store, loaded: { run, groups: await store.groups(runId) } satisfies CircleSigningRun };
}
async function loadCircleSigningRun(runId: string, strategy: 'EVM_USER_OPERATION' | 'EVM_WALLET_BATCH' = 'EVM_USER_OPERATION'): Promise<CircleSigningRun> {
  const { store, loaded: { run, groups } } = await loadGroupRun(runId);
  const group = groups.find(g => g.state === 'PREPARED' && g.strategy === strategy && g.stepFrom <= run.currentStep && run.currentStep <= g.stepTo);
  const refusal = group ? await preparedGroupDeliveryRefusal(run, group, await store.steps(runId), strategyCatalogPreparer(process.env), new Date()) : null;
  if (refusal) throw new Error(refusal);
  return { run, groups };
}

/**
 * An already handed-out managed-wallet request still passes FloFi before signing or broadcast. The run's durable row is found under its backend flow
 * (`backendFlowOf`: a signing flow's name may differ). P05: for a flow that requires the row (`requiresDeliveryRow`), a Solana owner included, no
 * matching row is a refusal; the earlier flows keep their rule (EVM owners, the check applies whenever the row exists).
 */
export async function managedOwnerDeliveryRefusal(context: SigningContext, owner: string, record: unknown): Promise<string | null> {
  const required = requiresDeliveryRow(context.flow), flow = backendFlowOf(context.flow);
  if (flowRuntimeKind(process.env) === 'local' || !required && !owner.startsWith('0x')) return null;
  const host = await platformStateHost(process.env);
  const { rows: [run] } = await host.db.query<{ workflow_id: string; created_at: Date }>(`SELECT workflow_id, created_at FROM execution_runs
    WHERE tenant_id = $1 AND run_id = $2 AND flow = $3 AND owner_account = $4`, [host.tenantId, context.runId, flow, owner]);
  if (!run) return required ? 'EXECUTION_RUN_NOT_FOUND' : null;
  return loadedOwnerStepDeliveryRefusal(host.db, { tenantId: host.tenantId, flow, owner,
    workflowId: run.workflow_id, createdAt: run.created_at, load: async () => record });
}

/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01): the read-only transport a workflow run's EVM groups are prepared with on this deployment, or null where that chain is not
 * enabled for them. FloFi Wallet's batch capability, its gate and its receipts read the chain through it, so they exist exactly where a batch can.
 */
export async function groupTransport(chainId: number) {
  const { userFundedRuntime } = await import('../user-funded/runtime.ts');
  return userFundedRuntime(process.env).deps?.evm(`eip155:${chainId}`) ?? null;
}
export async function managedEvmAccountCode(chainId: number, address: string): Promise<string> {
  const code = await (await groupTransport(chainId))?.rpc('eth_getCode', [address.toLowerCase(), 'latest']);
  if (typeof code !== 'string' || !/^0x[0-9a-fA-F]*$/.test(code)) throw new Error('FLOFI_WALLET_NETWORK_READ_FAILED');
  return code.toLowerCase();
}
/** MASTER-002 (P01): FloFi's record of a batch in its run, before it is sent, and only while its FloFi fee leg (if any) is still one FloFi collects. */
export async function recordManagedBatch(runId: string, batch: { readonly groupIndex: number; readonly preparationId: string }, hash: string): Promise<boolean> {
  const [{ store, loaded }, { userFundedRuntime }, { preparedPlatformFee }, { recordOwnBatch }] = await Promise.all([loadGroupRun(runId), import('../user-funded/runtime.ts'),
    import('../user-funded/groups.ts'), import('../workflow-runs/own-batch-record.ts')]);
  const fee = preparedPlatformFee(loaded.groups.find(g => g.groupIndex === batch.groupIndex)?.prepared);
  if (fee && !await (userFundedRuntime(process.env).deps?.platformFeeStillCollectable?.(fee) ?? false)) return false;
  return recordOwnBatch(store, runId, { ...batch, hash }, new Date());
}

let local: ManagedWalletEvm | null = null;
/** Local development and the MOCKED harness only (`localCatalogNetworkMode` never allows live reads on a deployed server). */
const localEvm = () => local ??= createManagedWalletEvm({ env: process.env, mode: network => localCatalogNetworkMode(network, process.env) });
async function evm<T>(method: 'pendingNonce' | 'fees' | 'broadcastReady' | 'broadcast', args: readonly unknown[], run: (s: ManagedWalletEvm) => Promise<T>): Promise<T> {
  const cloud = await cloudFlow<T>('managed-wallet-evm', method, args);
  if (cloud) return unwrap(cloud);
  return run(localEvm());
}
const chainHex = (chainId: number) => `0x${chainId.toString(16)}`;
export const managedEvmPendingNonce = (chainId: number, address: string) =>
  evm<string>('pendingNonce', [chainHex(chainId), address.toLowerCase()], s => s.pendingNonce(chainHex(chainId), address));
export const managedEvmFees = (chainId: number) => evm<ManagedEvmFees>('fees', [chainHex(chainId)], s => s.fees(chainHex(chainId)));
export const managedEvmBroadcast = (chainId: number, raw: string, expected: ManagedEvmExpected) =>
  evm<ManagedEvmBroadcast>('broadcast', [chainHex(chainId), raw, expected], s => s.broadcast(chainHex(chainId), raw, expected));
/** The answers that say FloFi does not send on this network now (`createManagedWalletEvm().broadcastReady`), as a store reads them. */
const BROADCAST_CLOSED = /^(?:OWNER_EXECUTION_NOT_ENABLED|EXECUTION_[A-Z_]+|[A-Z]+_MAINNET_NOT_ENABLED|FLOFI_WALLET_NETWORK_UNSUPPORTED)$/;
/**
 * Asked before the owner signs, so a closed network costs no signature. Only a definite answer refuses: when the question itself fails (no answer,
 * an API that does not know it yet), signing goes on as before and `broadcast` still refuses a closed network by its own check.
 */
export const managedEvmBroadcastRefusal = async (chainId: number): Promise<string | null> => {
  try { await evm<true>('broadcastReady', [chainHex(chainId)], s => s.broadcastReady(chainHex(chainId))); return null; }
  catch (cause) { return cause instanceof Error && BROADCAST_CLOSED.test(cause.message) ? 'FLOFI_WALLET_EXECUTION_NOT_ENABLED' : null; }
};

/**
 * The managed wallets FloFi signs with among an account's saved wallets: its Privy wallets (BUILD-FLOFI-PRIVY-UX-001). Legacy FloFi Wallet
 * (Turnkey) wallets are export-only and never resolve a signing request.
 */
export const managedWallets = (wallets: readonly AccountWallet[]) => wallets.filter(isPrivyWallet);
/** The resolver's dependencies for one account's managed wallets. */
export function signingDeps(wallets: readonly AccountWallet[]): ManagedSigningDeps {
  const managed = managedWallets(wallets);
  return {
    load: loadSigningRun,
    managed: (ecosystem, address) => managed.some(wallet => wallet.ecosystem === ecosystem && wallet.address === canonicalAddress(ecosystem, address)),
    pendingNonce: async (chainId, address) => BigInt(await managedEvmPendingNonce(chainId, address)),
    fees: async chainId => { const fees = await managedEvmFees(chainId); return { maxFeePerGas: BigInt(fees.maxFeePerGas), maxPriorityFeePerGas: BigInt(fees.maxPriorityFeePerGas) }; },
    broadcastRefusal: managedEvmBroadcastRefusal, accountCode: managedEvmAccountCode,
  };
}
export const claimDigest = (purpose: 'signature' | 'broadcast', attempt: string) => createHash('sha256').update(`flofi-wallet-${purpose}:${attempt}`).digest('hex');
/** Claims `purpose` for a resolved attempt once (the account store's single-use proof table). */
export async function claimAttempt(store: Pick<AccountStore, 'consumeProof'>, purpose: 'signature' | 'broadcast', attempt: string, expiresAtMs: number, now = new Date()): Promise<boolean> {
  return store.consumeProof(claimDigest(purpose, attempt), new Date(Math.max(expiresAtMs, now.getTime()) + CLAIM_TTL_MS), now);
}

/**
 * Gives an attempt's signature claim back, only when the provider refused the signing request without creating any activity (it
 * answered 400, 401 or 403 to the submit): nothing was signed, so the person may sign that reviewed attempt again. An unclear outcome
 * (no answer, 5xx, success) never releases it.
 */
export const RELEASABLE_PROVIDER_STATUSES: ReadonlySet<number> = new Set([400, 401, 403]);
export async function releaseAttempt(store: Pick<AccountStore, 'releaseProof'>, attempt: string): Promise<void> {
  await store.releaseProof(claimDigest('signature', attempt));
}
/**
 * The reviewed-attempt gate for one account's Privy wallets. `claim: false` only resolves and summarizes; `claim: true` (`floFiSigningGate`,
 * right before Privy is asked) also consumes the attempt's single signature, so a second signature for the same reviewed attempt is refused
 * (`FLOFI_WALLET_ALREADY_SIGNED`) whoever asks for it. A cancel in Privy never gives the claim back: only the browser says it happened, so the
 * person simulates again (a fresh attempt) instead.
 */
/**
 * The least Review lifetime an EVM attempt must still have when its signature is claimed for Privy: the person confirms in Privy after the
 * claim, and FloFi refuses to broadcast a transaction signed after its Review expired (`floFiEvmBroadcast`), which would leave the attempt
 * UNKNOWN. Solana needs no margin: its flow's own submit turns a stale Review into a clean cancellation with nothing sent.
 */
export const PRIVY_EVM_SIGNING_WINDOW_MS = 20_000;
export function signingGate(store: Pick<AccountStore, 'consumeProof'>, wallets: readonly AccountWallet[], options: { readonly claim: boolean },
  deps: ManagedSigningDeps = signingDeps(wallets)) {
  return async (context: SigningContext, request: ManagedSigningRequest): Promise<ManagedSigningResult> => {
    let record: unknown;
    const resolved = await resolveManagedSigning(context, request, {
      ...deps, load: async (flow, runId) => { record = await deps.load(flow, runId); return record; },
    });
    if (!resolved.ok || !options.claim) return resolved;
    // BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: a typed-data signature must also reach FloFi's relay before its Review closes.
    // Owner requirement: so must a Circle upgrade's EIP-7702 authorization.
    if ((resolved.value.evm || resolved.value.typedData || resolved.value.authorization) && resolved.value.expiresAtMs - (deps.now ?? Date.now)() < PRIVY_EVM_SIGNING_WINDOW_MS) return { ok: false, code: 'FLOFI_WALLET_REVIEW_EXPIRING' };
    // P05 (flofi-bridge review): a flow's own gate can be open while its source network's owner execution is off. Never sign what FloFi won't send.
    // MASTER-003 (P02): nor an account upgrade whose own transaction FloFi would not send.
    const sends = resolved.value.evm?.chainId ?? resolved.value.authorization?.chainId, closed = sends !== undefined ? await deps.broadcastRefusal?.(sends) : null;
    if (closed) return { ok: false, code: closed };
    let claimed: boolean;
    try {
      const workflow = externalStepWorkflow(record);
      if (workflow) {
        // Loaded only for an external step: Next's request APIs are absent where this module is imported outside a request.
        const [{ readDeveloperConfig }, { currentSolanaSession, currentWalletSession }] = await Promise.all([
          import('../developer/config.ts'), import('../server/session-principal.ts')]);
        // A partner's step needs live mode; an automation's needs its own open occurrence instead. Both need the wallet's own session.
        const config = readDeveloperConfig(process.env);
        const session = await (request.ecosystem === 'solana' ? currentSolanaSession() : currentWalletSession()), proven = session?.account === resolved.value.owner ? session.account : null;
        const host = await platformStateHost(process.env);
        const code = await externalWalletRequestRefusal(host.db, { tenantId: host.tenantId, workflowId: workflow.workflowId,
          flow: backendFlowOf(context.flow), executionId: context.runId, principal: proven, live: config.enabled && config.live, record, sends: true }) ?? (proven ? null : 'WALLET_SESSION_REQUIRED');
        if (code) return { ok: false, code };
      }
      const deliveryRefusal = await managedOwnerDeliveryRefusal(context, resolved.value.owner, record);
      if (deliveryRefusal) return { ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' };
      claimed = await claimAttempt(store, 'signature', resolved.value.attempt, resolved.value.expiresAtMs);
    }
    catch { return { ok: false, code: 'FLOFI_WALLET_REVIEW_UNAVAILABLE' }; }
    return claimed ? resolved : { ok: false, code: 'FLOFI_WALLET_ALREADY_SIGNED' };
  };
}
