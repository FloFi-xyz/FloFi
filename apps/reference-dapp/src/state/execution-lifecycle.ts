// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { projectExecutionRecovery, type ExecutionRecovery } from '../domain/execution-recovery';
import type { ReviewWallet } from '../domain/review-presentation';
import type { SimulationSource } from '../domain/simulation-presentation';
import { projectExecutionLifecycle, type ExecutionLifecycleSource } from '../domain/execution-lifecycle';
import { projectExecutionStepEvidence } from '../domain/execution-step-evidence';
import { projectExecutionEvidence } from '../domain/execution-evidence';
import { useWorkflow } from './workflow-store';
import { useModeA } from './mode-a-store';
import { useModeB } from './mode-b-store';
import { useComposition } from './composition-store';
import { useLiquidity } from './liquidity-store';
import { useSupply } from './supply-store';
import { useLending } from './lending-store';
import { useRouter } from './router-store';
import { useUniversalRouter } from './universal-router-store';
import { usePublicTestnet } from './public-testnet-store';
import { useJupiter } from './jupiter-store';
import { useSolanaLiquidity } from './solana-liquidity-store';
import { useSolanaComposition } from './solana-composition-store';
import { useUniswapLiquidity } from './uniswap-liquidity-store';
import { useRobinhoodTransfer } from './robinhood-transfer-store';
import { useSolanaTransfer } from './solana-transfer-store';
import { useOptionalSolanaLending } from './solana-lending-store';
import { useOptionalJupiterPerps } from './jupiter-perps-store';
import { useCow } from './cow-store';
/** Subscribes to existing durable records. No effect, polling loop or execution callback. */
export function useExecutionLifecycle(kind: SimulationSource['kind'], wallet: ReviewWallet) {
  // BUILD-FLOFI-CHAT-E2E-FIX-002: the run of the runtime workflow (a sequence's current step, else the canonical workflow).
  const { runtimeWorkflow, context, newWorkflow } = useWorkflow();
  const modeA = useModeA(), modeB = useModeB(), composition = useComposition(), liquidity = useLiquidity();
  const supply = useSupply(), lending = useLending(), router = useRouter(), universal = useUniversalRouter(), publicSwap = usePublicTestnet();
  const solanaComposition = useSolanaComposition();
  const jupiter = useJupiter(), solanaPool = useSolanaLiquidity(), uniswapPool = useUniswapLiquidity(), transfer = useRobinhoodTransfer(), cow = useCow(), solanaTransfer = useSolanaTransfer();
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Kamino Lend / Jupiter Lend store (absent only in harnesses that do not mount it).
  const solanaLending = useOptionalSolanaLending();
  // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the Jupiter Perps store (absent only in harnesses that do not mount it).
  const solanaPerps = useOptionalJupiterPerps();
  const source: ExecutionLifecycleSource = kind === 'supply' ? { kind, state: supply }
    : kind === 'lending' ? { kind, state: lending } : kind === 'router' ? { kind, state: router } : kind === 'universal' ? { kind, state: universal }
    : kind === 'public' ? { kind, state: publicSwap } : kind === 'solana-swap' ? { kind, state: jupiter }
    : kind === 'solana-pool' ? { kind, state: solanaPool } : kind === 'solana-composition' ? { kind, state: solanaComposition } : kind === 'uniswap-pool' ? { kind, state: uniswapPool }
    : kind === 'transfer' ? { kind, state: transfer } : kind === 'solana-transfer' ? { kind, state: solanaTransfer }
    : kind === 'solana-lending' && solanaLending ? { kind, state: solanaLending } : kind === 'solana-perps' && solanaPerps ? { kind, state: solanaPerps } : kind === 'fork-swap' ? { kind, state: modeA }
    : kind === 'fork-pool' ? { kind, state: liquidity } : kind === 'delegated-swap' ? { kind, state: modeB }
    : kind === 'composition' ? { kind, state: composition }
    : runtimeWorkflow.nodes.some(node => node.adapterConstraints.protocols.includes('cow-protocol')) || cow.recoveryOnly ? { kind: 'cow', state: cow }
    : { kind: 'unavailable', state: { busy: false, error: null } };
  const progress = projectExecutionLifecycle(runtimeWorkflow, context, source, { freshWorkflow: newWorkflow });
  const view = projectExecutionRecovery(source, progress, wallet);
  // Each callback is an existing observation-only path. No start, request, worker or retry callback is used.
  const check = view.action === null ? null
    : source.kind === 'supply' ? supply.observe : source.kind === 'lending' ? lending.observe
    : source.kind === 'router' ? router.observe : source.kind === 'universal' ? universal.observe : source.kind === 'public' ? publicSwap.observe
    : source.kind === 'solana-swap' ? jupiter.observe : source.kind === 'solana-pool' ? solanaPool.observe : source.kind === 'solana-composition' ? solanaComposition.observe
    : source.kind === 'uniswap-pool' ? uniswapPool.observe : source.kind === 'transfer' ? transfer.observe : source.kind === 'solana-transfer' ? solanaTransfer.observe
    : source.kind === 'solana-lending' ? solanaLending!.observe : source.kind === 'solana-perps' ? solanaPerps!.observe
    : source.kind === 'fork-swap' ? view.action === 'reconcile' ? modeA.reconcile : () => modeA.observe(view.operationId as 'step-approve' | 'step-swap')
    : source.kind === 'fork-pool' ? view.action === 'recover-unknown' ? liquidity.recoverUnknown : liquidity.observe
    : source.kind === 'delegated-swap' ? view.action === 'reconcile' ? modeB.reconcile : modeB.refresh
    : source.kind === 'composition' ? view.action === 'recover-known' ? composition.recoverKnown : composition.refresh
    : source.kind === 'cow' ? view.action === 'reconcile' ? cow.reconcile : cow.track : null;
  const recovery: ExecutionRecovery = { ...view, check };
  return { ...progress, stepEvidence: projectExecutionStepEvidence(source, progress), evidence: projectExecutionEvidence(source, progress), recovery };
}
