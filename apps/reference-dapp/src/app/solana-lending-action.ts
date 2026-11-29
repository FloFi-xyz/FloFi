// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { solanaLendingProfile } from '@defi-workflow-engine/action-registry';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { isFlightRecoveryMethod, withFlightOwner } from '../server/flight-access';
import { cloudFlow, withFlightFlowAccess } from './cloud-flow';
import { createSolanaLendingService, SOLANA_LENDING_DEPLOYMENT, solanaLendingExecutionEnabled, solanaLendingMode, solanaLendingTransport,
  type SolanaLendingService, type SolanaLendingWalletDiagnostic } from '../server/solana-lending-service';
import { solanaLendingComparisonRead, solanaLendingMarketsRead, solanaLendingPositionsRead, type SolanaLendingComparisonRequest } from '../server/solana-lending-reads';
import { forgetSolanaLendingPositionsAfter } from '../server/defi-positions-solana-lending';

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the browser's only path to the Solana lending flows (`kamino-lending`: Kamino Lend; `jupiter-lend`:
 * Jupiter Lend Earn and Borrow vaults), mirroring `jupiter-action.ts` / `solana-transfer-action.ts`:
 *  - a cloud deployment runs the call in its flow runtime (remote API or embedded PostgreSQL backend), which applies the flow's own gates;
 *  - local development uses the same gates as the flow (`GRYLOO_KAMINO_LENDING=live` / `GRYLOO_JUPITER_LEND=live`, the MOCKED loopback harness
 *    `*_HARNESS=MOCKED_LOOPBACK_ONLY` winning and never on a hosted deployment) and its own journal (`GRYLOO_KAMINO_LENDING_JOURNAL` /
 *    `GRYLOO_JUPITER_LEND_JOURNAL`); everything is off by default.
 * Simulate, Review, markets and positions are read-only. Real-funds owner execution additionally needs the deployment's explicit owner approval
 * (`GRYLOO_KAMINO_OWNER_EXECUTION` / `GRYLOO_JUPITER_LEND_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`). FloFi never signs: `begin` returns the
 * reviewed unsigned bytes for the owner's wallet, `submit` verifies the owner's exact signed bytes and broadcasts them once.
 *
 * Every function answers `{ ok: true, value }` or `{ ok: false, code }` with a closed code, as the other flow actions do.
 */
type Protocol = 'kamino-lend' | 'jupiter-lend';
export type SolanaLendingActionResult<T = unknown> = { ok: true; value: T } | { ok: false; code: string };
/** The flow methods a browser may call through `solanaLendingCall` (the reads have their own actions below). */
const METHODS: ReadonlySet<string> = new Set(['info', 'simulate', 'review', 'invalidate', 'begin', 'walletFailure', 'submit', 'observe', 'status']);
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const closed = (cause: unknown, fallback: string) => cause instanceof Error && CODE.test(cause.message) ? cause.message : fallback;
const known = (value: unknown): value is Protocol => value === 'kamino-lend' || value === 'jupiter-lend';

const services: Partial<Record<Protocol, { readonly mode: 'live' | 'harness'; readonly service: SolanaLendingService }>> = {};
/** The local in-process service of one protocol, built from the same gates and transport as its backend flow. */
function current(protocol: Protocol): SolanaLendingService {
  const deployment = SOLANA_LENDING_DEPLOYMENT[protocol], profile = solanaLendingProfile(protocol);
  if (!profile) throw new Error('SOLANA_LENDING_PROTOCOL_UNSUPPORTED');
  const mode = solanaLendingMode(protocol, process.env);
  if (mode === 'off') throw new Error(deployment.disabledCode);
  const journalDir = process.env[deployment.journal];
  if (!journalDir) throw new Error(`${profile.codePrefix}_STORAGE_NOT_CONFIGURED`);
  const existing = services[protocol];
  if (existing?.mode === mode) return existing.service;
  const { rpc, ports } = solanaLendingTransport(protocol, mode, process.env);
  const service = createSolanaLendingService({ profile, rpc, ports, journalDir, provenance: mode === 'harness' ? 'MOCKED' : profile.provenance,
    // Real-funds owner execution is opt-in server configuration; Simulate and Review stay read-only without it.
    executionEnabled: solanaLendingExecutionEnabled(protocol, mode, process.env) });
  services[protocol] = { mode, service };
  return service;
}
function dispatch(service: SolanaLendingService, method: string, args: readonly unknown[]): Promise<unknown> {
  switch (method) {
    case 'info': return Promise.resolve({ executionEnabled: service.executionEnabled });
    case 'simulate': return service.simulate(args[0], args[1] as string);
    case 'review': return service.review(args[0] as string, args[1] as string, args[2] as SemanticWorkflow);
    case 'invalidate': return service.invalidate(args[0] as string);
    case 'begin': return service.begin(args[0] as string, args[1] as string, args[2] as SemanticWorkflow);
    case 'walletFailure': return service.walletFailure(args[0] as string, args[1] as SolanaLendingWalletDiagnostic);
    case 'submit': return service.submit(args[0] as string, args[1] as string);
    case 'observe': return service.observe(args[0] as string);
    case 'status': return service.load(args[0] as string);
    default: return Promise.reject(new Error('SOLANA_LENDING_METHOD_UNSUPPORTED'));
  }
}
async function run(protocol: Protocol, method: string, args: readonly unknown[]): Promise<SolanaLendingActionResult> {
  // Cloud deployment: the remote FloFi API (BUILD-CLOUD-001) or the embedded PostgreSQL runtime (BUILD-CLOUD-PARITY-001).
  const cloud = await cloudFlow<unknown>(SOLANA_LENDING_DEPLOYMENT[protocol].flow, method, args);
  if (cloud) return forgetSolanaLendingPositionsAfter(protocol, method, cloud);
  const prefix = solanaLendingProfile(protocol)?.codePrefix ?? 'SOLANA_LENDING';
  try { return forgetSolanaLendingPositionsAfter(protocol, method, { ok: true, value: await dispatch(current(protocol), method, args) }); }
  catch (cause) { return { ok: false, code: closed(cause, `${prefix}_SERVICE_UNAVAILABLE`) }; }
}


/**
 * One call of a Solana lending flow method (`info`, `simulate`, `review`, `invalidate`, `begin`, `walletFailure`, `submit`, `observe`, `status`).
 * Observation, status, a wallet's refusal and invalidation stay reachable to the run's owner after a grant ends (`withFlightOwner`); every other
 * method needs the product grant, as for the other flows.
 */
export async function solanaLendingCall(protocol: 'kamino-lend' | 'jupiter-lend', method: string, args: unknown[]): Promise<SolanaLendingActionResult> {
  if (!known(protocol)) return { ok: false, code: 'SOLANA_LENDING_PROTOCOL_UNSUPPORTED' };
  if (typeof method !== 'string' || !METHODS.has(method) || !Array.isArray(args) || args.length > 3) return { ok: false, code: 'SOLANA_LENDING_METHOD_UNSUPPORTED' };
  const boundary = isFlightRecoveryMethod(method) ? withFlightOwner : withFlightFlowAccess;
  return boundary(async () => run(protocol, method, args));
}
/** Read-only: every pinned market of the requested protocols (default both) as the chain shows it now; a disabled or unreadable protocol is `unavailable`. */
export async function readSolanaLendingMarketsAction(protocols?: readonly ('kamino-lend' | 'jupiter-lend')[]): Promise<SolanaLendingActionResult> {
  return withFlightFlowAccess(async () => {
    if (protocols !== undefined && (!Array.isArray(protocols) || protocols.length > 2 || !protocols.every(known))) return { ok: false, code: 'SOLANA_LENDING_PROTOCOL_UNSUPPORTED' };
    try { return { ok: true, value: await solanaLendingMarketsRead(process.env, protocols) }; }
    catch (cause) { return { ok: false, code: closed(cause, 'SOLANA_LENDING_READ_FAILED') }; }
  });
}
/** Read-only: the owner's lending positions in the pinned markets of each enabled protocol (`complete` is false whenever anything was skipped). */
export async function readSolanaLendingPositionsAction(owner: string): Promise<SolanaLendingActionResult> {
  return withFlightFlowAccess(async () => {
    try { return { ok: true, value: await solanaLendingPositionsRead(process.env, owner) }; }
    catch (cause) { return { ok: false, code: closed(cause, 'SOLANA_LENDING_READ_FAILED') }; }
  });
}
/** Read-only: the deterministic comparison of eligible markets for one operation and asset (`query.amount`: raw units as a decimal string). */
export async function compareSolanaLendingAction(query: SolanaLendingComparisonRequest): Promise<SolanaLendingActionResult> {
  return withFlightFlowAccess(async () => {
    try { return { ok: true, value: await solanaLendingComparisonRead(process.env, query) }; }
    catch (cause) { return { ok: false, code: closed(cause, 'SOLANA_LENDING_COMPARISON_FAILED') }; }
  });
}
