// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { isFlightRecoveryMethod, withFlightOwner } from '../server/flight-access';
import { cloudFlow, withFlightFlowAccess } from './cloud-flow';
import { createJupiterPerpsService, JUPITER_PERPS_DEPLOYMENT, jupiterPerpsExecutionEnabled, jupiterPerpsMode, jupiterPerpsTransport, type JupiterPerpsService,
  type JupiterPerpsWalletDiagnostic } from '../server/jupiter-perps-service';

/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the browser's only path to the `jupiter-perps` flow (Jupiter Perps on Solana mainnet-beta), mirroring
 * `solana-lending-action.ts`:
 *  - a cloud deployment runs the call in its flow runtime, which applies the flow's own gates;
 *  - local development uses the same gates (`GRYLOO_JUPITER_PERPS=live`) and its own journal (`GRYLOO_JUPITER_PERPS_JOURNAL`); off by default.
 * Positions, Simulate and Review are read-only. Real-funds owner execution additionally needs the deployment's explicit owner approval
 * (`GRYLOO_JUPITER_PERPS_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`). FloFi never signs: `begin` returns the freshly prepared unsigned transaction for
 * the owner's wallet, `submit` verifies the owner's exact signed bytes and hands them once to Jupiter's execute endpoint.
 *
 * Every function answers `{ ok: true, value }` or `{ ok: false, code }` with a closed code, as the other flow actions do.
 */
export type JupiterPerpsActionResult<T = unknown> = { ok: true; value: T } | { ok: false; code: string };
const METHODS: ReadonlySet<string> = new Set(['info', 'simulate', 'review', 'invalidate', 'begin', 'walletFailure', 'submit', 'observe', 'status']);
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const closed = (cause: unknown, fallback: string) => cause instanceof Error && CODE.test(cause.message) ? cause.message : fallback;

let service: JupiterPerpsService | null = null;
/** The local in-process service, built from the same gates and transport as the backend flow. */
function current(): JupiterPerpsService {
  if (jupiterPerpsMode(process.env) === 'off') throw new Error(JUPITER_PERPS_DEPLOYMENT.disabledCode);
  const journalDir = process.env[JUPITER_PERPS_DEPLOYMENT.journal];
  if (!journalDir) throw new Error('JUPITER_PERPS_STORAGE_NOT_CONFIGURED');
  // Real-funds owner execution is opt-in server configuration; positions, Simulate and Review stay read-only without it.
  service ??= createJupiterPerpsService({ ...jupiterPerpsTransport(process.env), journalDir, provenance: 'PUBLIC_MAINNET',
    executionEnabled: jupiterPerpsExecutionEnabled(process.env) });
  return service;
}
function dispatch(s: JupiterPerpsService, method: string, args: readonly unknown[]): Promise<unknown> {
  switch (method) {
    case 'info': return Promise.resolve({ executionEnabled: s.executionEnabled });
    case 'positions': return s.positions(args[0] as string);
    case 'simulate': return s.simulate(args[0], args[1] as string);
    case 'review': return s.review(args[0] as string, args[1] as string, args[2] as SemanticWorkflow);
    case 'invalidate': return s.invalidate(args[0] as string);
    case 'begin': return s.begin(args[0] as string, args[1] as string, args[2] as SemanticWorkflow);
    case 'walletFailure': return s.walletFailure(args[0] as string, args[1] as JupiterPerpsWalletDiagnostic);
    case 'submit': return s.submit(args[0] as string, args[1] as string);
    case 'observe': return s.observe(args[0] as string);
    case 'status': return s.load(args[0] as string);
    default: return Promise.reject(new Error('JUPITER_PERPS_METHOD_UNSUPPORTED'));
  }
}
async function run(method: string, args: readonly unknown[]): Promise<JupiterPerpsActionResult> {
  const cloud = await cloudFlow<unknown>(JUPITER_PERPS_DEPLOYMENT.flow, method, args);
  if (cloud) return cloud;
  try { return { ok: true, value: await dispatch(current(), method, args) }; }
  catch (cause) { return { ok: false, code: closed(cause, 'JUPITER_PERPS_SERVICE_UNAVAILABLE') }; }
}

/**
 * One call of a flow method. Observation, status, a wallet's refusal and invalidation stay reachable to the run's owner after a grant ends
 * (`withFlightOwner`); every other method needs the product grant, as for the other flows.
 */
export async function jupiterPerpsCall(method: string, args: unknown[]): Promise<JupiterPerpsActionResult> {
  if (typeof method !== 'string' || !METHODS.has(method) || !Array.isArray(args) || args.length > 3) return { ok: false, code: 'JUPITER_PERPS_METHOD_UNSUPPORTED' };
  const boundary = isFlightRecoveryMethod(method) ? withFlightOwner : withFlightFlowAccess;
  return boundary(async () => run(method, args));
}
/** Read-only: the owner's open Jupiter Perps positions as the protocol reports them now. */
export async function readJupiterPerpsPositionsAction(owner: string): Promise<JupiterPerpsActionResult> {
  return withFlightFlowAccess(async () => run('positions', [owner]));
}
