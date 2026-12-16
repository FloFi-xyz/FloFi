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
import { createPgWorkflowRunStore } from '../workflow-runs/pg-store';
import { externalStepWorkflow, externalWalletRequestRefusal, loadedOwnerStepDeliveryRefusal } from '../workflow-runs/external-step';
import { preparedGroupDeliveryRefusal } from '../workflow-runs/user-funded-pass';
import type { SigningContext, SigningFlow } from '../wallet/flofi-signing';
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
    // Owner requirement (FloFi Wallet + Circle): the user-funded workflow run and its groups, exactly as the run store holds them.
    case 'base-circle-gas': case 'arbitrum-circle-gas': case 'ethereum-circle-gas': return loadCircleSigningRun(runId);
  }
}
async function loadCircleSigningRun(runId: string): Promise<CircleSigningRun> {
  const host = await platformStateHost(process.env), store = createPgWorkflowRunStore(host.db, host.tenantId);
  const run = await store.byId(runId);
  if (!run) throw new Error('WORKFLOW_RUN_NOT_FOUND');
  const groups = await store.groups(runId);
  const group = groups.find(g => g.state === 'PREPARED' && g.strategy === 'EVM_USER_OPERATION' && g.stepFrom <= run.currentStep && run.currentStep <= g.stepTo);
  const refusal = group ? preparedGroupDeliveryRefusal(run, group, await store.steps(runId)) : null;
  if (refusal) throw new Error(refusal);
  return { run, groups };
}

/** An already handed-out managed-wallet request still passes FloFi before signing or broadcast. */
export async function managedOwnerDeliveryRefusal(context: SigningContext, owner: string, record: unknown): Promise<string | null> {
  if (!owner.startsWith('0x') || flowRuntimeKind(process.env) === 'local') return null;
  const host = await platformStateHost(process.env);
  const { rows: [run] } = await host.db.query<{ workflow_id: string; created_at: Date }>(`SELECT workflow_id, created_at FROM execution_runs
    WHERE tenant_id = $1 AND run_id = $2 AND flow = $3 AND owner_account = $4`, [host.tenantId, context.runId, context.flow, owner]);
  return run ? loadedOwnerStepDeliveryRefusal(host.db, { tenantId: host.tenantId, flow: context.flow, owner,
    workflowId: run.workflow_id, createdAt: run.created_at, load: async () => record }) : null;
}

let local: ManagedWalletEvm | null = null;
/** Local development and the MOCKED harness only (`localCatalogNetworkMode` never allows live reads on a deployed server). */
const localEvm = () => local ??= createManagedWalletEvm({ env: process.env, mode: network => localCatalogNetworkMode(network, process.env) });
async function evm<T>(method: 'pendingNonce' | 'fees' | 'broadcast', args: readonly unknown[], run: (s: ManagedWalletEvm) => Promise<T>): Promise<T> {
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
    let claimed: boolean;
    try {
      const workflow = externalStepWorkflow(record);
      if (workflow) {
        // Loaded only for an external step: Next's request APIs are absent where this module is imported outside a request.
        const [{ readDeveloperConfig }, { currentSolanaSession, currentWalletSession }] = await Promise.all([
          import('../developer/config.ts'), import('../server/session-principal.ts')]);
        const config = readDeveloperConfig(process.env);
        if (!config.enabled || !config.live) return { ok: false, code: 'LIVE_MODE_DISABLED' };
        const session = await (request.ecosystem === 'solana' ? currentSolanaSession() : currentWalletSession());
        if (session?.account !== resolved.value.owner) return { ok: false, code: 'WALLET_SESSION_REQUIRED' };
        const host = await platformStateHost(process.env);
        const code = await externalWalletRequestRefusal(host.db, { tenantId: host.tenantId, workflowId: workflow.workflowId,
          flow: context.flow, executionId: context.runId, principal: session.account, live: true, record });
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
