// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useLocale } from '../i18n/locale';

/**
 * BUILD-MCP-002: wallet links and approval requests of the FloFi account in this browser. Linking needs this browser's account,
 * a wallet proven here and an explicit click; it only lets the account's MCP connections read that wallet's runs (status, evidence and
 * history), automation status and — BUILD-FLOFI-UNIVERSAL-CHANNELS-001, as the text below discloses — balances and DeFi positions (scope
 * flofi.runs). It is never ownership and never authorizes a transaction.
 */
import { useEffect, useState } from 'react';
import { connectionsView, disconnectApp, linkProvenWallet, revokeWalletLink, withdrawApproval, type ConnectionsView } from '../app/connections-action';
import { useWalletProof, WalletProof, walletProofMessage, type Namespace } from './wallet-proof';
import { useFloFiSignInOffered } from './flofi-wallet-continue';
import { McpRoutePage, McpRouteState } from './mcp-route-state';
import { WalletSelectorProvider } from './wallet-selector';

/** `/connections` renders outside the product shell, so it mounts its own instance of the canonical wallet selector. */
export function ConnectionsPanel() { return <WalletSelectorProvider><ConnectionsContent/></WalletSelectorProvider>; }

/** What each permission lets an app do, in a few words. None of them signs or moves anything. */
const SCOPE_WORDS: Readonly<Record<string, string>> = { 'flofi.strategy': 'plans and simulates', 'flofi.approval': 'asks for your approval', 'flofi.runs': 'reads linked wallets' };
function ConnectionsContent() {
  const { t: tr } = useLocale();
  const [view, setView] = useState<ConnectionsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [namespace, setNamespace] = useState<Namespace>('eip155');
  const proof = useWalletProof(namespace);
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P09): nobody is signed in to FloFi here (the server's answer), so the selector lists no FloFi wallet.
  const signInOffered = useFloFiSignInOffered();
  const apply = (result: { ok: true; value: ConnectionsView } | { ok: false; code: string }) => { if (result.ok) { setView(result.value); setError(null); } else setError(result.code); };
  useEffect(() => { void connectionsView().then(apply).catch(() => setError('CONNECTIONS_UNAVAILABLE')); }, [proof.proven]);
  if (!view && !error) return <McpRouteState label="Connections" title={tr("Opening Connections")} description="Checking your assistant connection…" loading/>;
  if (!view?.account) return <McpRouteState label="Connections" title={tr("Connect FloFi from your assistant")}
    description="Connections becomes available after you connect FloFi from Claude or ChatGPT. Return here in the same browser to manage your connected wallets."/>;
  const proven = view.proven.find(w => w.namespace === namespace);
  return <McpRoutePage label="Connections"><section className="panel approval-handoff" aria-label={tr("Connections")}>
    <p className="eyebrow">{tr("CONNECTIONS")}</p><h2>{tr("Your FloFi account")}</h2>
    <p>{tr("Account ")}<code>{view.account}</code>{tr(" (pseudonymous; no email, no wallet by default).")}</p>
    <h3>{tr("Connected apps")}</h3>
    {view.apps.length === 0 ? <p className="muted">{tr("No app is connected now.")}</p> : <ul className="approval-explanation">{view.apps.map(app => <li key={app.grantId}>
      <strong>{app.client}</strong>{' · '}{app.scopes.map(scope => tr(SCOPE_WORDS[scope] ?? scope)).join(', ')}{' · '}{tr('connected {0}', new Date(app.createdAt).toLocaleDateString())}{' '}
      <button type="button" className="quiet" aria-label={tr('Disconnect {0}', app.client)} onClick={() => void disconnectApp(app.grantId).then(apply)}>{tr("Disconnect")}</button></li>)}</ul>}
    <h3>{tr("Linked wallets")}</h3>
    <p className="muted">{tr("A linked wallet lets your connected assistants read that wallet's balances and DeFi positions, the history, status and evidence of its FloFi runs and the read-only status of its automations. It never lets anyone sign, move funds or change an automation. Links expire after ")}{tr(view.linkDays)}{tr(" days.")}</p>
    {view.links.length === 0 ? <p className="muted">{tr("No linked wallet.")}</p> : <ul className="approval-explanation">{view.links.map(link => <li key={link.linkId}>
      {tr(link.namespace === 'solana' ? 'Solana' : 'Ethereum')} <code>{link.address}</code>{tr(" · until ")}{tr(new Date(link.expiresAt).toLocaleDateString())}{tr(' ')}
      <button type="button" className="quiet" onClick={() => void revokeWalletLink(link.linkId).then(apply)}>{tr("Remove link")}</button></li>)}</ul>}
    <div className="approval-actions" role="group" aria-label={tr("Wallet type")}>
      <button type="button" className={namespace === 'eip155' ? 'primary' : 'quiet'} onClick={() => setNamespace('eip155')}>{tr("Ethereum wallet")}</button>
      <button type="button" className={namespace === 'solana' ? 'primary' : 'quiet'} onClick={() => setNamespace('solana')}>{tr("Solana wallet")}</button></div>
    <WalletProof namespace={namespace} proof={proof}/>
    {signInOffered && !proof.proven && <div className="approval-actions"><a className="secondary" href="/login?returnTo=%2Fconnections">{tr('Sign in to use your FloFi wallet')}</a></div>}
    {proven && <div className="approval-actions"><button type="button" className="primary" onClick={() => void linkProvenWallet(namespace).then(apply)}>{tr("Link ")}{proven.address.slice(0, 10)}{tr("… to my FloFi account")}</button></div>}
    <h3>{tr("Approval requests")}</h3>
    {view.approvals.length === 0 ? <p className="muted">{tr("None yet.")}</p> : <ul className="approval-explanation">{view.approvals.map(a => <li key={a.approvalId}>
      {tr(a.client)} · {tr(a.status)} · {tr(a.fundsClass === 'REAL_FUNDS' ? 'real funds' : 'test funds')} · {tr(new Date(a.createdAt).toLocaleString())}{tr(' ')}
      {(a.status === 'PENDING' || a.status === 'CLAIMED') && <button type="button" className="quiet" onClick={() => void withdrawApproval(a.approvalId).then(apply)}>{tr("Withdraw")}</button>}</li>)}</ul>}
    {(error ?? proof.error) && <p className="error-banner" role="alert">{tr(error === 'MCP_OAUTH_NOT_ENABLED' ? 'Connections are unavailable right now. Return to your assistant and try again later.' : error ?? walletProofMessage(proof.error!, namespace))}</p>}
  </section></McpRoutePage>;
}
