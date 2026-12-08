// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useMemo, useSyncExternalStore } from 'react';
import { JUPITER_SOLANA_MAINNET, ORCA_WHIRLPOOLS_DEVNET, orcaLiquidityProfile, resolveWorkflowCapability, type ExecutionEnvironment } from '@defi-workflow-engine/action-registry';
import { chainStatus } from '../domain/artifact-chain';
import { useWorkflow } from './workflow-store';
import { useModeA } from './mode-a-store';
import { useModeB } from './mode-b-store';
import { useComposition } from './composition-store';
import { useLiquidity } from './liquidity-store';
import { useBuild009Wallet } from './build009-wallet-store';
import { useCow } from './cow-store';
import { usePublicTestnet } from './public-testnet-store';
import { walletChainRef } from '../wallet/evm-networks';
import { classifyWalletEnvironment, walletExecutionEnvironment, type WalletEnvironment } from '../wallet/environment';
import { activeNetworkScope } from '../domain/network-scope';
import { operationWalletEcosystem } from '../domain/wallet-inventory';

import {isLendingComposition, isSolanaTransferNode} from '@defi-workflow-engine/workflow-contracts';
import {useLending} from './lending-store';
import { useSupply } from './supply-store';
import { useRobinhoodTransfer } from './robinhood-transfer-store';
import { useJupiter } from './jupiter-store';
import { useSolanaLiquidity } from './solana-liquidity-store';
import { useSolanaTransfer } from './solana-transfer-store';
import { useOptionalSolanaLending } from './solana-lending-store';
import { useOptionalJupiterPerps } from './jupiter-perps-store';
import { isJupiterPerpsNode } from '@defi-workflow-engine/workflow-contracts';
import { lendingProtocolOf } from '../domain/solana-lending-authoring';
import { currentSelectedWallet, subscribeSelectedWallet } from '../wallet/wallet-hint';
import { useProductBootstrap } from './product-bootstrap';
import { neutralWalletEcosystem, subscribeWalletLifecycle, walletLifecycle } from './account-wallet-lifecycle';

export function useExecutionEnvironment(operationChain?: string | null) {
  const wallet = useBuild009Wallet(), jupiter = useJupiter();
  const workflow = useWorkflow().state.workflow;
  const solanaWorkflow = workflow.nodes.some(node => node.chainId.startsWith('solana:')) ||
    Boolean(jupiter.recovered && jupiter.record && workflow.nodes.every(node => node.actionType.startsWith('mock-')));
  // BUILD-SOLANA-TRANSFER-UX-001: a Solana workflow is always reviewed against the Solana session (or none): a connected EVM wallet never
  // stands in for its signer. BUILD-FLOFI-UNIVERSAL-E2E-001: the same holds the other way: an EVM workflow is reviewed against the EVM
  // wallet (or none), never against a Solana session that happens to be the only connected wallet.
  const evmWorkflow = !solanaWorkflow && workflow.nodes.some(node => node.chainId.startsWith('eip155:'));
  // KAN-39: with no workflow network, the person's choice, sign-in wallet or account's own first wallet decides (neutralWalletEcosystem), never
  // "EVM whenever an EVM session exists": a Solana account's auto-provisioned embedded EVM wallet (on Base) no longer takes over.
  const bootstrap = useProductBootstrap();
  const selected = useSyncExternalStore(subscribeSelectedWallet, currentSelectedWallet, () => bootstrap.selectedWallet ?? null);
  const lifecycle = useSyncExternalStore(subscribeWalletLifecycle, walletLifecycle, walletLifecycle);
  const neutral = neutralWalletEcosystem({ selected, login: bootstrap.loginWallet?.ecosystem ?? null, lifecycle, evm: Boolean(wallet.account),
    solana: Boolean(jupiter.session) });
  const walletKind = operationWalletEcosystem(operationChain) ?? (solanaWorkflow ? 'solana' : evmWorkflow ? 'evm'
    : neutral ?? (jupiter.session && !wallet.account ? 'solana' : 'evm'));
  const walletChain = walletKind === 'solana'
    ? jupiter.session?.account.chains.includes(jupiter.session.chain) ? jupiter.session.chain : null
    : wallet.account ? wallet.chainId : null;
  const walletEnvironment = classifyWalletEnvironment(walletChain);
  const modeA = useModeA(), modeB = useModeB(), liquidity = useLiquidity(), composition = useComposition();
  const forkPrepared = Boolean(modeA.prepared || modeB.status?.prepared || liquidity.prepared || composition.status?.prepared);
  // Mock/fork execution modes stay internal; an unknown wallet never gets a public-network indicator.
  const environment: ExecutionEnvironment = walletExecutionEnvironment(walletEnvironment) ?? (forkPrepared ? 'LOCAL_FORK' : 'MOCK');
  return { environment, walletEnvironment, walletKind, walletChain };
}
/**
 * BUILD-FLOFI-MAINNET-PRODUCT-001: the environment FloFi authors in. The public product is Mainnet-only whatever network the wallet is on (a wallet
 * on a test network is offered an explicit switch to the workflow's mainnet, never the reverse); engineering certification keeps following the
 * wallet, as before.
 */
export function authoringEnvironment(walletEnvironment: WalletEnvironment): WalletEnvironment {
  return activeNetworkScope() === 'ENGINEERING' ? walletEnvironment : 'mainnet';
}
export function useWorkflowCapability() {
  const { state, chain } = useWorkflow();
  const { environment, walletEnvironment } = useExecutionEnvironment();
  const modeA = useModeA(), modeB = useModeB(), liquidity = useLiquidity(), composition = useComposition();
  const lending=useLending(),lendingPath=isLendingComposition(state.workflow);
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Aave path is Aave V3 nodes only; a Kamino Lend / Jupiter Lend node is a Solana path with its own record.
  const supply = useSupply(), supplyPath = state.workflow.nodes.some(n => ['supply','borrow','repay','withdraw'].includes(n.actionType) && lendingProtocolOf(n) === 'aave-v3');
  const solanaLending = useOptionalSolanaLending();
  const solanaLendingPath = state.workflow.nodes.some(n => { const protocol = lendingProtocolOf(n); return protocol === 'kamino-lend' || protocol === 'jupiter-lend'; });
  // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: a Jupiter Perps step is a Solana path with its own reviewed record (shared Solana session).
  const solanaPerps = useOptionalJupiterPerps(), solanaPerpsPath = state.workflow.nodes.some(isJupiterPerpsNode);
  // BUILD-SOLANA-TRANSFER-UX-001: a Solana transfer is a Solana path (shared Solana session, its own reviewed record), never the EVM transfer path.
  const solanaTransferPath = state.workflow.nodes.some(isSolanaTransferNode), solanaTransfer = useSolanaTransfer();
  const transfer = useRobinhoodTransfer(), transferPath = !solanaTransferPath && state.workflow.nodes.some(n => n.actionType === 'asset.transfer');
  const jupiter = useJupiter(), orca = useSolanaLiquidity();
  const positionPath = state.workflow.nodes.some(n => n.actionType === 'asset.liquidity.concentrated' && orcaLiquidityProfile(n.chainId) !== null);
  const solanaPath = solanaPerpsPath || solanaTransferPath || solanaLendingPath || positionPath || state.workflow.nodes.some(n => n.actionType === 'asset.swap.exact-input' && n.chainId.startsWith('solana:'));
  // The Solana liquidity flow has its own reviewed record; the wallet session is shared with the Solana swap.
  const solanaRecord = solanaPerpsPath ? solanaPerps?.record ?? null : solanaTransferPath ? solanaTransfer.record : solanaLendingPath ? solanaLending?.record ?? null : positionPath ? orca.record : jupiter.record;
  const solanaRetired = solanaPerpsPath ? solanaPerps?.retired ?? false : solanaTransferPath ? solanaTransfer.retired : solanaLendingPath ? solanaLending?.retired ?? false : positionPath ? orca.retired : jupiter.retired;
  const cow = useCow(), wallet = useBuild009Wallet(), publicTestnet = usePublicTestnet();
  const forkAvailable = Boolean(modeA.info?.available || modeB.info?.available || liquidity.info?.available || composition.info?.available);
  const forkEvidence = modeA.info?.available ? modeA.info.environment : liquidity.info?.available ? liquidity.info.environment :
    composition.info?.available ? composition.info.environment ?? 'MOCKED' : 'FORK_REPRODUCED';
  const selectedForkWallet = modeA.wallet ?? modeB.wallet ?? liquidity.wallet ?? composition.wallet;
  const walletConnected = solanaPath ? Boolean(jupiter.owner) : environment === 'LOCAL_FORK' ? Boolean(selectedForkWallet) :
    state.workflow.nodes.some(node => node.adapterConstraints.protocols.includes('cow-protocol')) ? Boolean(cow.wallet) : Boolean(wallet.account);
  const walletChainId = solanaPath ? jupiter.owner ? jupiter.network === 'Solana Devnet' ? ORCA_WHIRLPOOLS_DEVNET.chain : JUPITER_SOLANA_MAINNET.chain : null : environment === 'LOCAL_FORK' ? selectedForkWallet ? 'eip155:31337' : null :
    cow.wallet ? 'eip155:8453' : walletChainRef(wallet.chainId);
  const status = chainStatus(chain);
  const artifacts = transferPath ? transfer.retired ? 'STALE' : transfer.record ? 'CURRENT' : 'MISSING' : lendingPath ? lending.retired?'STALE':lending.record?'CURRENT':'MISSING' : solanaPath ? solanaRetired ? 'STALE' : solanaRecord ? 'CURRENT' : 'MISSING' : supplyPath ? supply.retired ? 'STALE' : supply.record ? 'CURRENT' : 'MISSING' : environment === 'PUBLIC_TESTNET' ? (publicTestnet.retired ? 'STALE' : publicTestnet.run ? 'CURRENT' : 'MISSING') :
    modeA.retired || liquidity.retired || modeB.retired || status === 'INVALIDATED' || status === 'EXPIRED'
    ? 'STALE' : modeA.prepared || liquidity.prepared || modeB.status?.prepared || status === 'CURRENT' ? 'CURRENT' : 'MISSING';
  const simulationReady = transferPath ? Boolean(transfer.record && !transfer.retired) : lendingPath ? Boolean(lending.record&&!lending.retired) : solanaPath ? Boolean(solanaRecord && !solanaRetired) : supplyPath ? Boolean(supply.record && !supply.retired) : environment === 'PUBLIC_TESTNET' ? Boolean(publicTestnet.run && !publicTestnet.retired) :
    Boolean(modeA.prepared || liquidity.prepared || modeB.status?.prepared || composition.status?.prepared || status === 'CURRENT');
  const authorizationReady = transferPath ? Boolean(transfer.record?.authorization && !transfer.retired) : lendingPath ? Boolean(lending.record?.authorization&&!lending.retired) : solanaPath ? Boolean(solanaRecord?.authorization && !solanaRetired) : supplyPath ? Boolean(supply.record?.authorization && !supply.retired) : environment === 'PUBLIC_TESTNET' ? Boolean(publicTestnet.run?.reviewedManifestHash) :
    Boolean(modeA.reviewAccepted || liquidity.reviewAccepted || modeB.reviewed);
  const result = useMemo(() => resolveWorkflowCapability(state.workflow, { environment, runtime: {
    lendingCompositionViable:lendingPath&&Boolean(lending.record&&!lending.retired&&!lending.error),forkAvailable, forkEvidence, ...(environment === 'PUBLIC_TESTNET' ? { quoteProviderAvailable: transferPath || supplyPath || solanaPath ? true : publicTestnet.available } : {}), walletConnected, walletChainId, artifacts, simulationReady, authorizationReady,
  } }), [state.workflow, environment, forkAvailable, forkEvidence, walletConnected, walletChainId, artifacts, simulationReady, authorizationReady, publicTestnet.available, supplyPath,transferPath,transfer.record,transfer.retired,lendingPath,lending.record,lending.retired,lending.error]);
  return { environment, walletEnvironment, result };
}
