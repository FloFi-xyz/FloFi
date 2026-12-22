// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ProductWorkspace, type WorkspacePresentation } from '../components/product-workspace';
import type { ProductBootstrap } from '../state/product-bootstrap';
import type { NetworkScope } from '../domain/network-scope';
import { ConversationBindingContext, HYDRATING_CONVERSATION } from '../state/conversation-binding';
import { accountScopeOf } from '../domain/last-workflow';
import { APPV2_ROOT, routePath, shellPath } from './paths';
import { renewConversation, takeRestoredThread, useConversations } from './recents';
import { AppV2Shell } from './shell';
import { beginVisit, holdConversation, returningWorkflow } from './visit-recovery';

/**
 * APPV2 (owner decision 1, Option A): the one existing workspace — the same provider tower, conversation engine and run orchestration, a single
 * instance — with the V2 presentation. A stable object: the shell must never see a new presentation between renders.
 */
/**
 * An execution record opened from the history says so in its address (`#from-workflows`, the existing mark) and its Back returns "to Your
 * workflows". In V2 the history is a section of Minha conta, so that way back leads there (over the Portfolio) instead of to Saved plans.
 */
const backToHistory = (path: string) => path === '/app/workflows' && typeof window !== 'undefined' && window.location.hash === '#from-workflows'
  && window.location.pathname.startsWith(`${APPV2_ROOT}/dashboard/runs/`);
const PRESENTATION: WorkspacePresentation = { shellPath, routePath: path => backToHistory(path) ? `${APPV2_ROOT}/dashboard#history` : routePath(path),
  render: view => <AppV2Shell view={view}/> };

const hydrated = () => () => undefined;
/**
 * While the page hydrates, the chat is on a placeholder conversation (never a valid identity, so never listed or written, and never a workflow's
 * thread): the server render and the first client render match, and no workflow-keyed thread of the legacy Editor is opened in V2.
 */
const HYDRATING = { id: HYDRATING_CONVERSATION, renew: () => undefined };
/**
 * BUILD-FLOFI-CONVERSATION-HISTORY-001: the chat's conversation identity, from V2's conversation store (`recents.ts`): the conversation shown, the
 * one-time hand-over of a conversation read back from the account's history, and a new identity when the workspace starts a new workflow from
 * scratch. The browser's own identity once hydrated (`HYDRATING` before).
 * BUILD-FLOFI-PRODUCT-FIX-009 (P01): in a new visit that has a workflow to continue, also once it is known whether another tab shows it.
 */
function ConversationBinding({ children, scope }: { children: ReactNode; scope: string | null }) {
  const { current } = useConversations();
  const hydratedPage = useSyncExternalStore(hydrated, () => true, () => false);
  const [returning, settle] = useState(() => typeof window === 'undefined' ? null : returningWorkflow(scope));
  useEffect(() => {
    let live = true;
    void beginVisit(scope, returning).then(() => { if (live) settle(null); });
    return () => { live = false; };
  }, []);
  const client = hydratedPage && !returning;
  useEffect(() => client ? holdConversation(scope, current) : undefined, [client, scope, current]);
  const binding = useMemo(() => client ? { id: current, restore: takeRestoredThread, renew: renewConversation } : HYDRATING, [client, current]);
  return <ConversationBindingContext.Provider value={binding}>{children}</ConversationBindingContext.Provider>;
}

export function AppV2Workspace(props: { initialWorkflowId: string; engineeringEnabled: boolean; networkScope: NetworkScope; bootstrap: ProductBootstrap }) {
  return <ConversationBinding scope={accountScopeOf(props.bootstrap)}><ProductWorkspace {...props} presentation={PRESENTATION}/></ConversationBinding>;
}
