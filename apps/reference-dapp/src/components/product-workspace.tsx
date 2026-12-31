// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { baseAssetRegistry, referenceRegistry } from '@defi-workflow-engine/action-registry';
import { AppV2Locale } from '../appv2/locale';
import { AppV2Shell } from '../appv2/shell';
import { AppShell } from './app-shell';
import type { ApprovalExecutionPhase, ShellPresentation } from './app-shell';
import { ApprovalHandoff } from './approval-handoff';
import { AutomationOriginContext } from '../appv2/automation-reference';
import type { ApprovalOrigin } from '../platform/approve';
import type { SigningCardRequest } from './signing-surface';
import { ChannelProgressPing } from './channel-progress-ping';
import { EmbeddedApproval } from './embedded-approval';
import { WorkflowProvider } from '../state/workflow-store';
import { BridgeProvider } from '../state/bridge-store';
import { Build009WalletProvider } from '../state/build009-wallet-store';
import { AccountWalletAutoConnect } from '../state/account-wallet-autoconnect';
import { AccountWalletProvisioner } from '../state/account-wallet-provisioner';
import { WalletSelectorProvider } from './wallet-selector';
import { PublicTestnetProvider } from '../state/public-testnet-store';
import { SupplyProvider } from '../state/supply-store';
import { LendingProvider } from '../state/lending-store';
import { RobinhoodTransferProvider } from '../state/robinhood-transfer-store';
import { JupiterProvider } from '../state/jupiter-store';
import { SolanaTransferProvider } from '../state/solana-transfer-store';
import { SolanaLendingProvider } from '../state/solana-lending-store';
import { JupiterPerpsProvider } from '../state/jupiter-perps-store';
import { AcrossProvider } from '../state/across-store';
import { BridgeSwapProvider } from '../state/bridge-swap-store';
import { ModeAProvider } from '../state/mode-a-store';
import { CowProvider } from '../state/cow-store';
import { LiquidityProvider } from '../state/liquidity-store';
import { SolanaLiquidityProvider } from '../state/solana-liquidity-store';
import { SolanaCompositionProvider } from '../state/solana-composition-store';
import { UniswapLiquidityProvider } from '../state/uniswap-liquidity-store';
import { EngineeringProbe } from '../test-utils/engineering-probe';
import { RouterProvider } from '../state/router-store';
import { UniversalRouterProvider } from '../state/universal-router-store';
import { setActiveNetworkScope, type NetworkScope } from '../domain/network-scope';
import { ProductBootstrapProvider, type ProductBootstrap } from '../state/product-bootstrap';
import { PrivacyNotice } from './privacy-notice';
import { privacyNoticeRoute } from '../domain/privacy-notice';
import { editorPersistencePath } from '../domain/editor-persistence';
import { accountScopeOf } from '../domain/last-workflow';

const initialContext = { registryId: referenceRegistry.registryId, capabilityId: referenceRegistry.capabilities[0]!.id,
  actionId: referenceRegistry.actions[0]!.id, assets: baseAssetRegistry };
/**
 * APPV2 (owner decision 1, Option A): an optional presentation of the workspace, served on its own route. `shellPath` names the product page a
 * route of that presentation stands for (the same path since V2 is served at /app itself), `routePath` is its inverse for navigation, and `render` is the
 * shell's presentation (`ShellPresentation`). Absent, this workspace is exactly as before: the same providers, pages and paths.
 */
export type WorkspacePresentation = { shellPath(pathname: string): string; routePath(path: string): string; render: ShellPresentation };
/** The existing provider hierarchy is shared by all product routes, keeping current runs mounted. */
const renderAutomation: ShellPresentation = view => <AppV2Shell view={view}/>;
const NO_BOOTSTRAP: ProductBootstrap = { walletHint: [], copilotMode: null };
export function ProductWorkspace({ initialWorkflowId, engineeringEnabled = false, networkScope = 'PUBLIC_MAINNET', bootstrap = NO_BOOTSTRAP, presentation }: { initialWorkflowId: string; engineeringEnabled?: boolean;
  /** BUILD-FLOFI-MAINNET-PRODUCT-001: the server's network scope, set before any store or card renders (never a user choice). */
  networkScope?: NetworkScope;
  /** BUILD-FLOFI-PRODUCT-UX-001: what the server rendered with (wallet restoration hint, Copilot mode), so hydration changes nothing. */
  bootstrap?: ProductBootstrap; presentation?: WorkspacePresentation }) {
  setActiveNetworkScope(networkScope);
  const routePathname = usePathname(), router = useRouter();
  const pathname = presentation ? presentation.shellPath(routePathname) : routePathname;
  const [approvalAvailable, setApprovalAvailable] = useState(false);
  const [approvalGate, setApprovalGate] = useState(false);
  // V2-MCP-APPROVAL-UX-003: what the handoff says about the request on the signing card (Reject request, the AI note).
  const [approvalCard, setApprovalCard] = useState<SigningCardRequest | undefined>(undefined);
  const [approvalSlot, setApprovalSlot] = useState<HTMLDivElement | null>(null);
  // MCP account management owns its page; approval exposes the existing product
  // only after the server resolves a usable handoff. Product routes keep AppShell unchanged.
  // BUILD-FLOFI-UX-UI-002: on /approve the proposal's notice renders inside the workspace (no separate panel), and Simulate/Execute stay
  // closed until the proposal is loaded for the proven wallet.
  const embedded = pathname === '/mcp/approve';
  const approving = pathname === '/approve' || embedded;
  const [automationId, setAutomationId] = useState<string | null>(null);
  const [automation, setAutomation] = useState(false);
  const [automationOrigin, setAutomationOrigin] = useState<ApprovalOrigin | null>(null);
  const chatApproval = approving && !embedded && automation;
  const showWorkspace = pathname !== '/connections' && (!approving || approvalAvailable);
  // BUILD-SOLANA-TRANSFER-UX-001: a proposal opens on the minimal signing surface ("Authorize"); `?view=canvas` or "View on Canvas" shows it on
  // the Canvas instead. Both are the same stores and orchestration; only the presentation differs.
  const [surface, setSurface] = useState<'signing' | 'canvas'>('signing');
  const [approvalWallet, setApprovalWallet] = useState<string | null>(null);
  const [approvalDestination, setApprovalDestination] = useState<{ workflowId: string; address: string } | null>(null);
  const [approvalExecution, setApprovalExecution] = useState<ApprovalExecutionPhase | null>(null);
  useEffect(() => { if (approving) setSurface(!embedded && new URLSearchParams(window.location.search).get('view') === 'canvas' ? 'canvas' : 'signing'); }, [approving, embedded]);
  const accountScope = accountScopeOf(bootstrap);
  return <ProductBootstrapProvider value={bootstrap}><WalletSelectorProvider embedded={embedded}><WorkflowProvider key={accountScope} accountScope={accountScope} initialContext={initialContext} initialWorkflowId={initialWorkflowId} persistCanvas={editorPersistencePath(pathname)}><BridgeProvider><Build009WalletProvider><PublicTestnetProvider><SupplyProvider automationId={approving ? automationId : null}><LendingProvider><RobinhoodTransferProvider><JupiterProvider automationId={approving ? automationId : null}><SolanaTransferProvider><SolanaLendingProvider><JupiterPerpsProvider><AcrossProvider><BridgeSwapProvider><ModeAProvider><CowProvider><LiquidityProvider><SolanaLiquidityProvider><SolanaCompositionProvider><UniswapLiquidityProvider><RouterProvider approving={approving}><UniversalRouterProvider approving={approving} automationId={approving ? automationId : null} approvalDestination={approving ? approvalDestination : null}>{engineeringEnabled && <EngineeringProbe/>}<AccountWalletProvisioner disabled={embedded || approving}/><AccountWalletAutoConnect disabled={embedded} restoreOnly={approving}/>{bootstrap.privacyNotice && !embedded && !approving && privacyNoticeRoute(pathname) && <PrivacyNotice initial={bootstrap.privacyNotice}/>}{embedded && <EmbeddedApproval/>}{approving && <><ApprovalHandoff onAutomationId={setAutomationId} onAutomationOrigin={setAutomationOrigin} onAutomationChange={!embedded ? setAutomation : undefined} slot={approvalSlot} embedded={embedded} surface={embedded ? 'signing' : surface} onSurfaceChange={embedded ? undefined : setSurface} onAvailabilityChange={setApprovalAvailable} onGateChange={setApprovalGate} onSigningCardChange={setApprovalCard} onClaimedWallet={setApprovalWallet} onClaimedDestination={setApprovalDestination} execution={approvalExecution}/><ChannelProgressPing/></>}{showWorkspace && wrapShell(chatApproval, automationOrigin, <AppShell automationId={approving ? automationId : null} engineering={engineeringEnabled && pathname === '/__engineering'} pathname={pathname} navigate={path => router.push(presentation ? presentation.routePath(path) : path)} presentation={chatApproval ? renderAutomation : presentation?.render} approvalSlot={approving ? setApprovalSlot : undefined} approvalGate={approving && approvalGate} approvalCard={approving ? approvalCard : undefined}
  surface={embedded || approving && !chatApproval && surface === 'signing' ? 'signing' : 'workspace'} approvalWallet={approving ? approvalWallet : null} autoPrepare={approving} onViewInFloFi={approving && !embedded ? () => setSurface('canvas') : undefined} onExecutionPhase={approving ? setApprovalExecution : undefined}/>)}</UniversalRouterProvider></RouterProvider></UniswapLiquidityProvider></SolanaCompositionProvider></SolanaLiquidityProvider></LiquidityProvider></CowProvider></ModeAProvider></BridgeSwapProvider></AcrossProvider></JupiterPerpsProvider></SolanaLendingProvider></SolanaTransferProvider></JupiterProvider></RobinhoodTransferProvider></LendingProvider></SupplyProvider></PublicTestnetProvider></Build009WalletProvider></BridgeProvider></WorkflowProvider></WalletSelectorProvider></ProductBootstrapProvider>;
}

function wrapShell(automation: boolean, origin: ApprovalOrigin | null, shell: React.ReactElement) {
  return automation ? <AppV2Locale><AutomationOriginContext.Provider value={origin}>{shell}</AutomationOriginContext.Provider></AppV2Locale> : shell;
}
