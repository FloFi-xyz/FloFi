// SPDX-License-Identifier: AGPL-3.0-only
// Read-only context for the isolated browser component suite. Aliased only by its Vite build.
import { createContext, useContext, type ReactNode } from 'react';
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import type { Workflow } from '../domain/initial-workflow';
const Context = createContext<{ state: { workflow: Workflow }; runtimeWorkflow: Workflow; sequence: null; context: ReviewContext; canvasLayout: Record<string, { x: number; y: number }>; reviewError: null } | null>(null);
export function ExecuteAcceptanceWorkflowProvider({ workflow, context, children }: { workflow: Workflow; context: ReviewContext; children: ReactNode }) {
  return <Context.Provider value={{ state: { workflow }, runtimeWorkflow: workflow, sequence: null, context, canvasLayout: {}, reviewError: null }}>{children}</Context.Provider>;
}
export function useWorkflow() { const value = useContext(Context); if (!value) throw Error('Acceptance context missing'); return value; }
// Inspection cards do not call authoring APIs. These aliases exclude Next server actions from Vite.
export function useExecutionEnvironment() { return { walletEnvironment: 'testnet' as const }; }
export function useUniswapLiquidity() { return {}; }
export function useSolanaLiquidity() { return {}; }
// BUILD-RH-002: the official Robinhood Chain catalog store (it calls a Next server action) stays idle in this suite.
export function useWorkflowNetworkCatalogs() { return ''; }
export function useNetworkCatalog() { return { status: 'idle' as const, code: null, version: 'idle:0', ensure: async () => undefined, retry: async () => undefined }; }
export async function ensureNetworkCatalog() { return undefined; }
// BUILD AAVE-V3-CARD-CATALOG-FIX-001: the lending card's shared live Aave market read (it calls a Next server action) stays unread in this suite.
export async function readAaveReserves() { return { catalog: null, failed: true, code: null }; }
export function forgetAaveReserves() { return undefined; }
export function useAaveReadGeneration() { return 0; }
// BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Solana lending cards' shared live market read (it calls a Next server action) stays unread too.
export async function readSolanaLendingMarkets() { return { markets: null, failed: true, code: null }; }
export function solanaLendingMarketsOf() { return { markets: null, failed: true, code: null }; }
export function forgetSolanaLendingMarkets() { return undefined; }
export function useSolanaLendingReadGeneration() { return 0; }
export function useSolanaLendingMarkets(protocol?: string | null) {
  return protocol === 'kamino-lend' || protocol === 'jupiter-lend' ? { markets: null, failed: true, code: null, loading: false, retry: () => undefined } : null;
}
// This standalone Vite bundle does not run Next's server-action transform or call live asset catalogs.
export async function loadSolanaAssetCatalog() { return { ok: false as const, code: 'SOLANA_TOKEN_CATALOG_UNAVAILABLE' }; }
/** The platform fee server actions in this acceptance: collection is off, so the fee line renders nothing. */
export async function platformFeeStatus() { return { ok: false as const, code: 'PLATFORM_FEE_COLLECTION_DISABLED' }; }
export async function platformFeeSettle() { return { ok: false as const, code: 'PLATFORM_FEE_COLLECTION_DISABLED' }; }
/** The fee settlement hook in this acceptance: no status (collection off), so the fee line renders nothing. */
export function usePlatformFeeSettlement() { return { status: null, busy: false, error: null, pay: async () => undefined }; }
