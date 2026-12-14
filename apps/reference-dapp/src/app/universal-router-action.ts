// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { cloudPreview } from '../server/flow-runtime';
import { previewStorage } from '../../backend/preview';
import { createRouterService } from '../server/router-service';
import { routerNetworkMode, routerNetworkRuntime } from '../server/router-runtime';
import { routerInfo, routerSimulate } from './router-action';
import { routerNetworkOf } from '../domain/router-authoring';
import { bestPreparedBridge, certifiedBridgeCandidates } from '../server/universal-router/requests';
import type { RouterRecord } from '../server/router-service';
import type { WalletSession } from '../server/wallet-session';
import { withFlightOwner } from '../server/flight-access';
import { reportUniversalFailure } from '../server/universal-router/failure';
import { readdir, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createBaseSepoliaReviewContext, validateAuthoringWorkflow } from '@defi-workflow-engine/reference-linter';
import { isUniversalQuoteSubject, validateUniversalBridgeWorkflow, UNIVERSAL_NETWORKS, type SemanticWorkflow, type UniversalNetworkKey } from '@defi-workflow-engine/workflow-contracts';
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { createUniversalRouterService, UNIVERSAL_RUN_ID, type UniversalRecord, type UniversalRouterService, type UniversalWalletDiagnostic } from '../server/universal-router/service';
import { readKoraGasConfig } from '../gas-abstraction/config';
import { createRelayProvider } from '../server/universal-router/relay-provider';
import type { DiscoveryResult } from '../server/universal-router/discovery';
import { readBridgeDiscovery } from '../server/bridge-discovery';
import { universalRouterMode, universalRouterRuntime, type UniversalRouterMode } from '../server/universal-router/runtime';
import { evmTokenDecimals } from '../server/universal-router/evm-chain';
import { solanaMintFacts } from '../server/universal-router/solana-chain';
import { cloudFlow, cloudFlowMode, cloudRuns, withFlightFlowAccess } from './cloud-flow';
import { assertRunOwnership, UNIVERSAL_OWNERSHIP } from '../server/run-ownership';
import { currentSolanaSession, currentWalletSession } from '../server/session-principal';

/**
 * BUILD-CROSSCHAIN-UNIVERSAL-001: the universal Cross-chain Router's server actions. Discovery, quotes, simulation and Review are
 * read-only; every wallet request needs the owner's Review, Execute click and wallet signature. FloFi never signs; on Solana it
 * broadcasts only owner-signed bytes it verified against the Review. Deployed: forwards the identical contract to the FloFi API
 * (PostgreSQL, workers). Local: the same service on files. A run belongs to the wallet that simulated it: an EVM session
 * (Sign-In With Ethereum) for EVM sources, a Solana session (Sign-In With Solana) for Solana sources — `ecosystem` names which.
 */
type Result<T> = { ok: true; value: T } | { ok: false; code: string; correlationId?: string };
export type UniversalEcosystem = 'EVM' | 'SOLANA';
export type UniversalRunSummary = { runId: string; status: string; hasEvidence: boolean; updatedAt: string };
const FLOW = 'crosschain-universal' as const;
let service: UniversalRouterService | null = null;
function journalDir(): string {
  const dir = process.env.GRYLOO_UNIVERSAL_ROUTER_JOURNAL;
  if (!dir || !isAbsolute(dir)) throw new Error('UNIVERSAL_STORAGE_NOT_CONFIGURED');
  return dir;
}
function current(preview = false): UniversalRouterService {
  const mode = universalRouterMode(process.env);
  if (mode === 'off') throw new Error('UNIVERSAL_ROUTER_NOT_ENABLED');
  if (!service || preview) {
    const runtime = universalRouterRuntime(mode, process.env);
    const instance = createUniversalRouterService({ storage: preview ? previewStorage() : createFileExecutionStorage(journalDir(), 'UNIVERSAL_BUSY'), evmRpcs: runtime.evmRpcs, solanaRpc: runtime.solanaRpc, ...runtime.bitcoin ? { bitcoin: runtime.bitcoin } : {},
      providers: { relay: createRelayProvider({ http: runtime.http, ...runtime.apis.relay ? { api: runtime.apis.relay } : {}, ...runtime.keys.relay ? { apiKey: runtime.keys.relay } : {} }) },
      provenance: runtime.provenance, executionEnabled: runtime.executionEnabled, ...runtime.mockedDeployment ? { mockedDeployment: runtime.mockedDeployment } : {},
      // ADR-0010 §4: a Relay Solana deposit is refused explicitly (KORA_OPERATION_UNSUPPORTED) when Kora is offered and the owner's SOL cannot pay.
      koraEnabled: readKoraGasConfig(process.env).enabled });
    if (preview) return instance;
    service = instance;
  }
  return service;
}
const ecosystemOfAddress = (address: unknown): UniversalEcosystem => typeof address === 'string' && /^0x/i.test(address) ? 'EVM' : 'SOLANA';
async function principalFor(ecosystem: UniversalEcosystem): Promise<string | null> {
  return ecosystem === 'EVM' ? (await currentWalletSession())?.account ?? null : (await currentSolanaSession())?.account ?? null;
}
async function run<T>(ecosystem: UniversalEcosystem, method: string, args: readonly unknown[], action: (s: UniversalRouterService) => Promise<T>): Promise<Result<T>> {
  if (ecosystem !== 'EVM' && ecosystem !== 'SOLANA') return { ok: false, code: 'UNIVERSAL_ECOSYSTEM_INVALID' };
  let principal: string | null;
  try { principal = UNIVERSAL_OWNERSHIP.open.includes(method) ? null : await principalFor(ecosystem); } catch (cause) { return reportUniversalFailure(cause, method); }
  // Cloud deployment (remote API or embedded PostgreSQL runtime): the same backend enforces ownership against the durable run.
  try {
    const cloud = await cloudFlow<T>(FLOW, method, args, { principal });
    if (cloud) return cloud.ok || cloud.correlationId ? cloud : reportUniversalFailure(new Error(cloud.code), method);
    const s = current();
    await assertRunOwnership(UNIVERSAL_OWNERSHIP, method, args, principal, async id => (await s.load(id)).owner);
    return { ok: true, value: await action(s) };
  } catch (cause) { return reportUniversalFailure(cause, method); }
}
export async function universalRouterAvailability(): Promise<UniversalRouterMode> {
  return withFlightFlowAccess(async () => {
  return await cloudFlowMode(FLOW) ?? universalRouterMode(process.env);

  });
}
export async function universalInfo() {
  return withFlightFlowAccess(async () => { return run('EVM', 'info', [], async s => ({ executionEnabled: s.executionEnabled }));
  });
}
/** Read-only route discovery for a pair (every provider, every answer classified). Persists nothing; binds no owner. */
export async function universalDiscover(request: unknown): Promise<Result<DiscoveryResult>> {
  return withFlightFlowAccess(async () => {
  try {
    return await readBridgeDiscovery(request);
  } catch (cause) { return reportUniversalFailure(cause, 'request'); }

  });
}
/** Read-only token facts for an explicit contract or mint (decimals and, on EVM, the token's own symbol), so a custom asset can be authored. */
export async function universalTokenFacts(network: UniversalNetworkKey, address: string): Promise<Result<{ decimals: number; symbol: string | null }>> {
  return withFlightFlowAccess(async () => {
  try {
    const mode = universalRouterMode(process.env);
    if (mode === 'off') throw new Error('UNIVERSAL_ROUTER_NOT_ENABLED');
    const n = UNIVERSAL_NETWORKS[network] ?? (() => { throw new Error('UNIVERSAL_REQUEST_NETWORK_INVALID'); })();
    const runtime = universalRouterRuntime(mode, process.env);
    if (n.ecosystem === 'SOLANA') return { ok: true, value: { decimals: (await solanaMintFacts(runtime.solanaRpc, address)).decimals, symbol: null } };
    const rpc = runtime.evmRpcs[n.chain]!, token = address.toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(token)) throw new Error('UNIVERSAL_ASSET_ADDRESS_INVALID');
    const decimals = await evmTokenDecimals(rpc, token);
    let symbol: string | null = null;
    try {
      const raw = await rpc('eth_call', [{ to: token, data: '0x95d89b41' }, 'latest']);
      if (typeof raw === 'string' && raw.length >= 194) {
        const length = Number(BigInt('0x' + raw.slice(66, 130))), text = Buffer.from(raw.slice(130, 130 + length * 2), 'hex').toString('utf8');
        symbol = /^[A-Za-z0-9.$+_-]{1,24}$/.test(text) ? text : null;
      }
    } catch { symbol = null; }
    return { ok: true, value: { decimals, symbol } };
  } catch (cause) { return reportUniversalFailure(cause, 'request'); }

  });
}
export async function universalSimulate(workflow: SemanticWorkflow, owner: string, destinationWallet?: string) {
  return withFlightFlowAccess(async () => {
  const args = destinationWallet === undefined ? [workflow, owner] : [workflow, owner, destinationWallet];
  return run(ecosystemOfAddress(owner), 'simulate', args, s => s.simulate(workflow, owner, destinationWallet));

  });
}
// Interactive preparation only. Approval links, refreshes, handoffs and observation always stay
// on their original flow. Each service retains its own ownership, deployment and execution gates.
export async function prepareEvmBridge(workflow: SemanticWorkflow, owner: string): Promise<Result<{
  record: UniversalRecord | RouterRecord; session: WalletSession;
}>> {
  return withFlightFlowAccess(async () => {
    try {
      const session = await currentWalletSession();
      if (!session || session.account !== owner) throw new Error('UNIVERSAL_WRONG_OWNER');
      validateAuthoringWorkflow(workflow, createBaseSepoliaReviewContext());
      const fields = validateUniversalBridgeWorkflow(workflow);
      const candidates = certifiedBridgeCandidates(workflow);
      const network = candidates[0] && routerNetworkOf(candidates[0].workflow);
      if (isUniversalQuoteSubject(owner)) throw new Error('UNIVERSAL_OWNER_INVALID');
      const info = await universalInfo();
      if (!info.ok) return info;
      if (!info.value.executionEnabled || !network) {
        const result = await universalSimulate(workflow, owner);
        return result.ok ? { ok: true as const, value: { record: result.value, session } } : result;
      }
      const enabled = routerInfo(network).then(status => status.ok && status.value.executionEnabled).catch(() => false);
      const routes = [...fields.providers.includes('relay') ? [{ provider: 'relay' as const, workflow }] : [], ...candidates];
      const preview = async (candidate: typeof routes[number]): Promise<Result<UniversalRecord | RouterRecord>> => {
        const { provider, workflow: projection } = candidate;
        try {
          if (provider !== 'relay' && !await enabled) throw new Error('UNIVERSAL_NO_EXECUTABLE_ROUTE');
          const flow = provider === 'relay' ? FLOW : network === 'mainnet' ? 'crosschain-router' as const : `crosschain-router-${network}` as const;
          const result = await cloudPreview<UniversalRecord | RouterRecord>(flow, [projection, owner], { timeoutMs: 25_000, maxAttempts: 1 });
          if (result) {
            if (!result.ok) throw new Error(result.code === 'CLOUD_PREVIEW_TIMEOUT' ? 'UNIVERSAL_PROVIDER_TIMEOUT' : result.code);
            return result;
          }
          if (provider === 'relay') return { ok: true, value: await current(true).simulate(projection, owner) };
          const mode = routerNetworkMode(network, process.env);
          if (mode === 'off') throw new Error('UNIVERSAL_NO_EXECUTABLE_ROUTE');
          const adapter = createRouterService({ storage: previewStorage(), ...routerNetworkRuntime(network, mode, process.env) });
          return { ok: true, value: await adapter.simulate(projection, owner) };
        } catch (cause) {
          const error = cause instanceof Error ? cause : new Error('UNIVERSAL_SERVICE_UNAVAILABLE');
          return reportUniversalFailure(Object.assign(error, { provider }), 'simulate');
        }
      };
      // Temporary previews do not create owner runs. Re-simulate the leading route before Review.
      const results = routes.length > 1 ? await Promise.all(routes.map(preview)) : [];
      const prepared = results.flatMap(result => result.ok && result.value.owner === owner && result.value.phase === 'PREPARED' &&
        !result.value.authorization && result.value.attempts.length === 0 ? [result.value] : []);
      let failure = results.find(result => !result.ok);
      const refreshed: (RouterRecord | UniversalRecord)[] = [];
      for (let remaining = routes.length; remaining > 0; remaining--) {
        const winner = bestPreparedBridge(workflow, prepared, Date.now());
        const candidate = routes.length === 1 ? routes[0] : routes.find(route => route.provider === winner?.review.selection.selected);
        if (!candidate) break;
        if (winner) prepared.splice(prepared.indexOf(winner), 1);
        if (candidate.provider !== 'relay' && !await enabled) break;
        const result = candidate.provider === 'relay' ? await universalSimulate(workflow, owner) : await routerSimulate(network, candidate.workflow, owner);
        if (!result.ok) {
          failure = 'correlationId' in result && typeof result.correlationId === 'string'
            ? { ok: false, code: result.code, correlationId: result.correlationId }
            : reportUniversalFailure(Object.assign(new Error(result.code), { provider: candidate.provider }), 'simulate');
          continue;
        }
        const run = result.value;
        if (run.owner !== owner || run.phase !== 'PREPARED' || run.attempts.length || run.authorization ||
            run.review.selection.selected !== candidate.provider || JSON.stringify(run.workflow) !== JSON.stringify(candidate.workflow))
          throw new Error('UNIVERSAL_REVIEW_CHANGED');
        refreshed.push(run);
        // If a fresh minimum has fallen behind another unexpired simulation, refresh that challenger too.
        const best = bestPreparedBridge(workflow, [...refreshed, ...prepared], Date.now());
        if (best && refreshed.includes(best)) return { ok: true as const, value: { record: best, session } };
      }
      const fallback = bestPreparedBridge(workflow, refreshed, Date.now());
      if (fallback) return { ok: true as const, value: { record: fallback, session } };
      return failure ?? reportUniversalFailure(new Error('UNIVERSAL_NO_EXECUTABLE_ROUTE'), 'simulate');
    } catch (cause) { return reportUniversalFailure(cause, 'simulate'); }
  });
}
export async function universalRefresh(ecosystem: UniversalEcosystem, id: string, destinationWallet?: string) {
  return withFlightFlowAccess(async () => {
  return run(ecosystem, 'refresh', destinationWallet === undefined ? [id] : [id, destinationWallet], s => s.refresh(id, destinationWallet));

  });
}
export async function universalReview(ecosystem: UniversalEcosystem, id: string, commitment: string, workflow: SemanticWorkflow) {
  return withFlightFlowAccess(async () => {
  return run(ecosystem, 'review', [id, commitment, workflow], s => s.review(id, commitment, workflow));

  });
}
export async function universalInvalidate(ecosystem: UniversalEcosystem, id: string, reason: 'SEMANTIC_EDIT' | 'WALLET_CHANGED' = 'SEMANTIC_EDIT',
  commitment?: string) {
  return withFlightOwner(async () => {
  return run(ecosystem, 'invalidate', commitment ? [id, reason, commitment] : reason === 'SEMANTIC_EDIT' ? [id] : [id, reason],
    s => s.invalidate(id, reason, commitment));

  });
}
export async function universalBegin(ecosystem: UniversalEcosystem, id: string, owner: string, workflow: SemanticWorkflow, commitment: string) {
  return withFlightFlowAccess(async () => {
  return run(ecosystem, 'begin', [id, owner, workflow, commitment], s => s.begin(id, owner, workflow, commitment));

  });
}
export async function universalHandoff(id: string, attemptId: string) {
  return withFlightFlowAccess(async () => { return run('EVM', 'handoff', [id, attemptId], s => s.handoff(id, attemptId));
  });
}
export async function universalReport(id: string, result: ({ kind: 'HASH'; hash: string } | { kind: 'UNKNOWN' | 'REJECTED'; code?: string }) & { attemptId?: string }) {
  return withFlightOwner(async () => {
  return run('EVM', 'report', [id, result], s => s.report(id, result));

  });
}
export async function universalSubmit(id: string, signedTransaction: string) {
  return withFlightFlowAccess(async () => { return run('SOLANA', 'submit', [id, signedTransaction], s => s.submit(id, signedTransaction));
  });
}
export async function universalWalletFailure(ecosystem: UniversalEcosystem, id: string, diagnostic: UniversalWalletDiagnostic) {
  return withFlightOwner(async () => {
  return run(ecosystem, 'walletFailure', [id, diagnostic], s => s.walletFailure(id, diagnostic));

  });
}
export async function universalObserve(ecosystem: UniversalEcosystem, id: string) {
  return withFlightOwner(async () => { return run(ecosystem, 'observe', [id], s => s.observe(id));
  });
}
export async function universalStatus(ecosystem: UniversalEcosystem, id: string): Promise<Result<UniversalRecord>> {
  return withFlightOwner(async () => { return run(ecosystem, 'status', [id], s => s.load(id));
  });
}
/** The signed-in wallet's universal runs, newest first, so a run can be recovered from any browser. */
export async function universalRuns(ecosystem: UniversalEcosystem): Promise<Result<UniversalRunSummary[]>> {
  return withFlightFlowAccess(async () => {
  let principal: string | null;
  try { principal = await principalFor(ecosystem); } catch (cause) { return reportUniversalFailure(cause, 'request'); }
  if (!principal) return { ok: false, code: 'WALLET_SESSION_REQUIRED' };
  const listed = await cloudRuns(FLOW, principal);
  if (listed) return listed.ok ? { ok: true, value: listed.value.map(r => ({ runId: r.runId, status: r.status, hasEvidence: r.hasEvidence, updatedAt: r.updatedAt })) } : listed;
  try {
    const s = current(), dir = journalDir();
    const names = (await readdir(dir).catch(() => [] as string[])).filter(name => name.endsWith('.jsonl') && UNIVERSAL_RUN_ID.test(name.slice(0, -6)));
    const dated = await Promise.all(names.map(async name => ({ id: name.slice(0, -6), at: (await stat(join(dir, name))).mtime })));
    const runs: UniversalRunSummary[] = [];
    for (const { id, at } of dated.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 50)) {
      const record = await s.load(id).catch(() => null);
      if (record?.owner !== principal) continue;
      runs.push({ runId: id, status: record.verdict !== 'PENDING' ? record.verdict : record.attempts.find(a => ['PREPARED', 'SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN',
        'PENDING'].includes(a.state))?.state ?? record.phase, hasEvidence: record.evidence !== null, updatedAt: at.toISOString() });
      if (runs.length >= 25) break;
    }
    return { ok: true, value: runs };
  } catch (cause) { return reportUniversalFailure(cause, 'request'); }

  });
}
