// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from 'react';
import type { Viewport } from 'next';
import { randomUUID } from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { connection } from 'next/server';
import { currentAccountBootstrap } from '../../server/conversation-scope';
import { engineeringUiAllowed } from '../../server/engineering-ui';
import { localRehearsals } from '../../server/deployment';
import { networkScope } from '../../server/network-scope';
import { copilotConfiguredMode } from '../../server/copilot-providers';
import { ProductWorkspace } from '../../components/product-workspace';
import { LocaleProvider } from '../../i18n/locale';
import { requestLanguage } from '../../server/request-language';
import { parseSelectedWallet, parseWalletHint, SELECTED_WALLET_COOKIE, WALLET_HINT_COOKIE } from '../../wallet/wallet-hint';
import { parsePrivacyNotice, PRIVACY_NOTICE_COOKIE } from '../../domain/privacy-notice';
import { FloFiPrivyProvider } from '../../accounts/privy-client';
import { privyBrowserConfig } from '../../accounts/privy-server';
import { SessionGuard } from '../../components/account/session-guard';
import { learningConfig, sessionAdaptation } from '../../learning/config';
import { AppV2Workspace } from '../../appv2/workspace';
import { AppV2Locale } from '../../appv2/locale';
import { AppSurface } from '../../appv2/surface';
import { legacyAppSurface } from '../../appv2/paths';
import '@xyflow/react/dist/style.css';
import '../globals.css';
// BUILD-FLOFI-BUILDER-UX-002: the Editor (stepper, workflow header, rail, cards, FloFi summary, footer), after the shared product styles.
import '../editor.css';
// P0 approved UX (boards 03–16): shell, lifecycle and Review styles, then the Editor and secondary-page workstreams.
import '../approved-ux.css';
import '../approved-ux-editor.css';
import '../approved-ux-pages.css';
// BUILD-FLOFI-UX-EDITOR-FINOPS-001: the global product areas, the Editor's own header (stage indicator), the Simulate panel and Execute review states.
import '../editor-workspace.css';
// BUILD-FLOFI-UX-REFINEMENT-HISTORY-001: the approved Criar / Simular / Executar refinement and the simplified execution receipt (last).
import '../ux-refinement.css';
import '../editor-fidelity.css';
// UX-01/02/03/05 (owner guidelines of 21-11-2026): loaded last so it refines the earlier Editor layers.
import { platformFeeActivation } from '../../platform-fee/activation';
import { enabledRamps, rampsConfigured } from '../../ramp/config';
import '../ux-guidelines.css';
// The V2 Design System foundation, last: tokens (scoped to the V2 root, so nothing of the previous presentation reads them) and the V2 type family.
import '../../appv2/tokens.css';

/**
 * V2 official release: FloFi V2 is the application. Every /app page is drawn by the V2 presentation of the one workspace (`src/appv2`: the
 * same provider tower, engine and orchestration, V2's own catalog around it); /approve, /connections and /mcp/approve keep the workspace they
 * always had. `AppSurface` picks by the browser's address. A deployment rolled back with `FLOFI_APP_SURFACE=legacy` renders the previous tree
 * alone, exactly as before the release (`docs/deploy/RELEASE-V2-OFFICIAL.md`).
 *
 * One persistent workspace for /app, its deep links, /approve and /connections.
 * BUILD-FLOFI-PRODUCT-UX-001: the server renders the screen the owner will keep seeing — their language, a neutral wallet slot while a remembered
 * session reconnects, and the Copilot mode this deployment is configured for (the live mode is still confirmed by the client) — so hydration
 * never swaps one interface for another.
 */
/**
 * BUILD-FLOFI-ONBOARDING-RESPONSIVE-001 (P02): on V2's /app documents, an on-screen keyboard resizes the page instead of covering it (browsers that
 * support it), so V2's frame — as tall as the viewport (`100dvh`) — keeps the conversation's composer above the keyboard. Every other page of
 * this segment (/approve, /connections, /mcp/approve) and the rollback presentation keep the default viewport. Zoom stays the person's.
 */
export async function generateViewport(): Promise<Viewport> {
  const pathname = (await headers()).get('x-flofi-pathname') ?? '';
  const v2 = !legacyAppSurface(process.env) && (pathname === '/app' || pathname.startsWith('/app/'));
  return { width: 'device-width', initialScale: 1, ...v2 ? { interactiveWidget: 'resizes-content' as const } : {} };
}

export default async function ProductLayout({ children }: { children: ReactNode }) {
  await connection();
  const initialWorkflowId = `workflow-${randomUUID()}`;
  const jar = await cookies();
  const configured = copilotConfiguredMode(process.env);
  const credentials = (await headers()).get('x-flofi-pathname') === '/app/credentials';
  const [account, engineeringEnabled, { language }] = await Promise.all([
    currentAccountBootstrap(process.env, true, credentials, true), engineeringUiAllowed(), requestLanguage(),
  ]);
  const bootstrap = { walletHint: parseWalletHint(jar.get(WALLET_HINT_COOKIE)?.value), copilotMode: configured,
    loginWallet: account.loginWallet, selectedWallet: parseSelectedWallet(jar.get(SELECTED_WALLET_COOKIE)?.value),
    // HOTFIX-P1-CHAT-RECOVERY: the signed-in account's opaque chat scope (null: memory only), so a reload keeps this account's conversation.
    conversationScope: account.conversationScope,
    // BUILD-FLOFI-ONBOARDING-RESPONSIVE-001 (P01): a new account may be offered the first-access tour (presentation only).
    productTour: account.productTour ?? null,
    // BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: the Settings menu's account presence from the same verified-session read (null: unknown).
    accountPresence: account.accountPresence, credentialsAccount: account.credentialsAccount,
    publishedIntegrations: account.publishedIntegrations,
    privacyNotice: parsePrivacyNotice(jar.get(PRIVACY_NOTICE_COOKIE)?.value) ?? 'UNANSWERED' as const,
    // BUILD-FLOFI-UX-FIX-003: what `learningAvailability()` returns, known with the page instead of asked when Settings first opens.
    learningTier: learningConfig(process.env).enabled ? 'ENABLED' as const : sessionAdaptation(process.env) ? 'SESSION' as const : 'OFF' as const,
    platformFeeCollection: platformFeeActivation(process.env).collection.active,
    addFunds: legacyAppSurface(process.env) ? undefined : enabledRamps(process.env).length ? 'OFFERED' as const : rampsConfigured(process.env) ? 'STOPPED' as const : undefined,
    localRehearsals: localRehearsals(process.env) };
  // BUILD-FLOFI-PRIVY-UX-001: the person's Privy wallets sign here (with Privy's own confirmation), and Disconnect logs out of Privy. The page
  // runs under the proxy's nonce policy (account-csp.ts productPagePolicy): Next.js puts the nonce on its own scripts.
  const workspace = { initialWorkflowId, engineeringEnabled, networkScope: networkScope(), bootstrap };
  const privy = privyBrowserConfig(process.env), accounts = Boolean(process.env.DATABASE_URL);
  const previous = <FloFiPrivyProvider config={privy} accounts={accounts}><SessionGuard/>
    <ProductWorkspace {...workspace}/>{children}
  </FloFiPrivyProvider>;
  if (legacyAppSurface(process.env)) return <LocaleProvider initialLanguage={language}>{previous}</LocaleProvider>;
  // V2 translates with its own catalog (the product's plus V2's labels, `appv2/locale.tsx`); the pages outside /app never see V2's labels.
  return <LocaleProvider initialLanguage={language}>
    <AppSurface other={previous} app={<AppV2Locale>
      <FloFiPrivyProvider config={privy} accounts={accounts}><SessionGuard/>
        <AppV2Workspace {...workspace}/>{children}
      </FloFiPrivyProvider>
    </AppV2Locale>}/>
  </LocaleProvider>;
}
