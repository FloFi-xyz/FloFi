// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from 'react';
import { randomUUID } from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { connection } from 'next/server';
import { redirect } from 'next/navigation';
import { requireFlightProductAccess } from '../../../../server/flight-access';
import { currentAccountBootstrap } from '../../../../server/conversation-scope';
import { flightGateOutcome, flightGateResponse, flightRequestKind, type FlightGateOutcome } from '../../../../server/flight-gate';
import { FlightGateScreen } from '../../../../components/flight/flight-transition';
import { engineeringUiAllowed } from '../../../../server/engineering-ui';
import { networkScope } from '../../../../server/network-scope';
import { copilotConfiguredMode } from '../../../../server/copilot-providers';
import { LocaleProvider } from '../../../../i18n/locale';
import { requestLanguage } from '../../../../server/request-language';
import { parseSelectedWallet, parseWalletHint, SELECTED_WALLET_COOKIE, WALLET_HINT_COOKIE } from '../../../../wallet/wallet-hint';
import { parsePrivacyNotice, PRIVACY_NOTICE_COOKIE } from '../../../../domain/privacy-notice';
import { FloFiPrivyProvider } from '../../../../accounts/privy-client';
import { privyBrowserConfig } from '../../../../accounts/privy-server';
import { SessionGuard } from '../../../../components/account/session-guard';
import { learningConfig, sessionAdaptation } from '../../../../learning/config';
import { platformFeeActivation } from '../../../../platform-fee/activation';
import { AppV2Workspace } from '../../../../appv2/workspace';
import { AppV2Locale } from '../../../../appv2/locale';
// APPV2 phase 1: the pages inside the V2 frame are still the existing ones (their own components, unchanged), so their stylesheets are still
// needed here, in the product layout's order. Each one leaves this list in the phase that gives its pages the V2 presentation.
import '@xyflow/react/dist/style.css';
import '../../../globals.css';
import '../../../editor.css';
import '../../../approved-ux.css';
import '../../../approved-ux-editor.css';
import '../../../approved-ux-pages.css';
import '../../../editor-workspace.css';
import '../../../ux-refinement.css';
import '../../../editor-fidelity.css';
import '../../../ux-guidelines.css';
// The V2 Design System foundation, last: tokens (scoped to the V2 root) and the V2 type family.
import '../../../../appv2/tokens.css';

/**
 * APPV2 (owner decisions 1 and 2): the V2 presentation of the product workspace at /app/v2 and its deep links. The same access gate, bootstrap
 * and providers as the product layout (`(product)/layout.tsx`), in the same order, around the same single workspace; only its presentation
 * differs (`src/appv2`). Nothing here is read by /app, and /app renders nothing from here.
 */
export default async function AppV2Layout({ children }: { children: ReactNode }) {
  await connection();
  // The product layout's gate, unchanged: a refusal leaves for /board (an HTTP redirect for a document, else a full-page hand-off) and a failure
  // to check access shows "Try again". Either way nothing of the workspace renders and none of its data is read.
  let refused: FlightGateOutcome | null = null;
  try { await requireFlightProductAccess(); } catch (error) { refused = flightGateOutcome(error); }
  if (refused) {
    const response = flightGateResponse(refused, flightRequestKind(await headers()));
    if (response === 'REDIRECT') redirect('/board');
    return <FlightGateScreen response={response}/>;
  }
  const initialWorkflowId = `workflow-${randomUUID()}`;
  const jar = await cookies();
  const configured = copilotConfiguredMode(process.env);
  const account = await currentAccountBootstrap(process.env, true);
  const bootstrap = { walletHint: parseWalletHint(jar.get(WALLET_HINT_COOKIE)?.value), copilotMode: configured,
    loginWallet: account.loginWallet, selectedWallet: parseSelectedWallet(jar.get(SELECTED_WALLET_COOKIE)?.value),
    conversationScope: account.conversationScope, accountPresence: account.accountPresence, publishedIntegrations: account.publishedIntegrations,
    privacyNotice: parsePrivacyNotice(jar.get(PRIVACY_NOTICE_COOKIE)?.value) ?? 'UNANSWERED' as const,
    learningTier: learningConfig(process.env).enabled ? 'ENABLED' as const : sessionAdaptation(process.env) ? 'SESSION' as const : 'OFF' as const,
    platformFeeCollection: platformFeeActivation(process.env).collection.active };
  // V2 translates with its own catalog (the product's plus V2's labels, `appv2/locale.tsx`); other pages never see V2's labels.
  return <LocaleProvider initialLanguage={(await requestLanguage()).language}><AppV2Locale>
    <FloFiPrivyProvider config={privyBrowserConfig(process.env)} accounts={Boolean(process.env.DATABASE_URL)}><SessionGuard/>
      <AppV2Workspace initialWorkflowId={initialWorkflowId} engineeringEnabled={await engineeringUiAllowed()} networkScope={networkScope()} bootstrap={bootstrap}/>{children}
    </FloFiPrivyProvider>
  </AppV2Locale></LocaleProvider>;
}
