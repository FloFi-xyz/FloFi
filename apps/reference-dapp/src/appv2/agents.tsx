// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useId, useState } from 'react';
import { useLocale } from '../i18n/locale';
import { assistantConnections, connectionsView, withdrawApproval, type AssistantConnections, type ConnectionsView } from '../app/connections-action';
import { ASSISTANT_PROVIDERS, ASSISTANT_SETUP, FLOFI_MCP_ENDPOINT, type AssistantProvider } from '../domain/assistant-connections';
import { shortAddress } from '../domain/wallet-portfolio';
import { Icon, paths } from './icons';
import page from './page.module.css';
import styles from './agents.module.css';

/**
 * APPV2 — Agents ("/app/agents + /connections · Agentes (MCP)" board).
 *
 * The page reads what the existing Agents and Connections pages read, with the same server actions, and draws the board: the MCP endpoint this
 * deployment serves and the assistants connected to this browser's FloFi connection account (`assistantConnections`), and that account's
 * wallet links and approval requests (`connectionsView`). It changes nothing of the MCP server, OAuth or a grant; the one action it offers
 * is the existing withdrawal of a request that is still open. Nothing here signs, approves or executes.
 *
 * Design gaps kept honest (owner decision 4):
 * - "Revisar": a request is reviewed from the link the assistant gives (it carries the request's secret); FloFi cannot rebuild that link
 *   here. The row offers the existing Withdraw instead.
 * - The request's operation ("Trocar 1 USDC por ETH na Base") is not in the list the server returns: the row says who asked, with what
 *   kind of funds and when.
 * - "Revogar" an agent: FloFi has no action that ends an assistant's connection from the app (it is ended in the assistant). What exists
 *   is removing a wallet link, which ends what the connected assistants can read: that, and linking a wallet, stay on the Connections
 *   page, which "Gerenciar" opens.
 * - "desde 28 de novembro": the date of a connection is not returned.
 */
const OPEN = new Set(['PENDING', 'CLAIMED']);
/**
 * The providers' own marks, as their official packages supply them (public/brand/providers/sources.md): Claude's spark in its own colour in
 * both themes; OpenAI's Blossom in the supplied black for light and the supplied white for dark. Never recoloured, cropped or redrawn. The
 * Blossom file carries clear space around its mark, so it is shown at twice the slot to give the same visible size as the spark.
 */
function Mark({ provider }: { provider: AssistantProvider }) {
  return <span className={styles.mark} aria-hidden="true">{provider === 'Claude' ? <img src="/brand/providers/claude-spark.svg" alt="" width={22} height={22}/>
    : <><img className={styles.blossomLight} src="/brand/providers/openai-blossom-black.svg" alt="" width={44} height={44}/>
      <img className={styles.blossomDark} src="/brand/providers/openai-blossom-white.svg" alt="" width={44} height={44}/></>}</span>;
}
const DESCRIPTION: Readonly<Record<AssistantProvider, string>> = { Claude: 'Add the FloFi connector to Claude.', ChatGPT: 'Add the FloFi app to ChatGPT.' };

export function AgentsPage({ label }: { label: string }) {
  const { t: tr, language } = useLocale();
  const [assistants, setAssistants] = useState<AssistantConnections | null>(null);
  const [connections, setConnections] = useState<{ readonly view: ConnectionsView | null; readonly code: string | null } | null>(null);
  const [open, setOpen] = useState<AssistantProvider | null>(null);
  const [copied, setCopied] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const connectId = useId(), requestsId = useId(), connectedId = useId(), stepsId = useId();
  useEffect(() => {
    let mounted = true;
    assistantConnections().then(result => { if (mounted && result.ok) setAssistants(result.value); }).catch(() => undefined);
    connectionsView().then(result => { if (mounted) setConnections(result.ok ? { view: result.value, code: null } : { view: null, code: result.code }); },
      () => { if (mounted) setConnections({ view: null, code: 'CONNECTIONS_UNAVAILABLE' }); });
    return () => { mounted = false; };
  }, []);
  const endpoint = assistants?.endpoint ?? FLOFI_MCP_ENDPOINT;
  async function copy() {
    // Cleared first, so a second copy is announced again.
    setCopied(null);
    try { await navigator.clipboard.writeText(endpoint); setCopied(tr('FloFi MCP server URL copied.')); } catch { setCopied(tr('Copy the URL above by hand.')); }
  }
  async function change(work: () => ReturnType<typeof withdrawApproval>) {
    if (busy) return;
    setBusy(true);
    try { const result = await work(); setConnections(current => result.ok ? { view: result.value, code: null } : { view: current?.view ?? null, code: result.code }); }
    catch { setConnections(current => ({ view: current?.view ?? null, code: 'CONNECTIONS_FAILED' })); } finally { setBusy(false); }
  }
  const view = connections?.view ?? null;
  const requests = view?.approvals.filter(approval => OPEN.has(approval.status)) ?? [];
  const connected = assistants?.connected ?? [];
  const date = (iso: string) => new Intl.DateTimeFormat(language === 'PT' ? 'pt-BR' : 'en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
  const reads = view?.links.length ? tr('Reads the balance of {0} and proposes operations', `${shortAddress(view.links[0]!.address)}${view.links.length > 1 ? ` +${view.links.length - 1}` : ''}`)
    : tr('Proposes operations, without reading a balance');

  return <main id="workspace" className={page.main} tabIndex={-1} aria-label={label}>
    <div className={`${page.column} ${styles.column}`}>
      <div>
        <h1 className={page.title}>{tr('Agents')}</h1>
        <p className={page.lede}>{tr('The same FloFi in the app, in the chat and in your AI. The AI suggests. You sign here.')}</p>
      </div>

      <section className={page.section} aria-labelledby={connectId}>
        <h2 id={connectId} className={page.panelTitle}>{tr('Connect an agent')}</h2>
        <div className={styles.providers}>
          {ASSISTANT_PROVIDERS.map(provider => <div key={provider} className={styles.provider}>
            <span className={styles.providerHead}><span className={styles.name}><Mark provider={provider}/><strong id={`${stepsId}-${provider}`}>{provider}</strong></span><span className={styles.testing}>{tr('In testing')}</span></span>
            <p>{tr(DESCRIPTION[provider])}</p>
            <button type="button" className={page.outline} aria-expanded={open === provider} aria-controls={stepsId} aria-describedby={`${stepsId}-${provider}`}
              onClick={() => { setOpen(current => current === provider ? null : provider); setCopied(null); }}>{tr(open === provider ? 'Hide the steps' : 'View step-by-step guide')}</button>
          </div>)}
          <div className={styles.provider}>
            <strong>{tr('Another agent')}</strong>
            <p>{tr('MCP server address:')}</p>
            <div className={styles.endpoint}><span title={endpoint}>{endpoint}</span>
              <button type="button" aria-label={tr('Copy FloFi MCP server URL')} onClick={() => void copy()}><Icon size={15}>{paths.copy}</Icon></button></div>
          </div>
        </div>
        {/* Mounted while closed (hidden), so each button's aria-controls always names it. */}
        <div id={stepsId} className={styles.steps} role="region" aria-label={open ? tr('Connect {0} to FloFi', open) : undefined} hidden={!open}>
          {open && <>
            <ol>{ASSISTANT_SETUP[open].steps.map(step => <li key={step}>{tr(step)}</li>)}</ol>
            <div className={styles.stepsActions}>
              <div className={styles.endpoint}><span title={endpoint}>{endpoint}</span>
                <button type="button" aria-label={tr('Copy FloFi MCP server URL')} onClick={() => void copy()}><Icon size={15}>{paths.copy}</Icon></button></div>
              <a className={page.outline} href={ASSISTANT_SETUP[open].open} target="_blank" rel="noopener noreferrer">{tr('Open {0}', open)}</a>
            </div>
            <p className={page.note}>{tr('Your assistant drafts and previews workflows and asks for your approval. Nothing runs until you review it in FloFi and sign with your own wallet.')}</p>
          </>}
        </div>
        <p className={page.srOnly} role="status">{copied ?? ''}</p>
      </section>

      <section className={page.section} aria-labelledby={requestsId}>
        <h2 id={requestsId} className={page.panelTitle}>{tr('Requests waiting for your signature')}</h2>
        {requests.length === 0 ? <p className={styles.request} role="status"><span className={styles.requestText}><span>{tr(connections === null ? 'Checking your assistant connection…' : 'No request is waiting.')}</span></span></p>
          : <><ul className={styles.rows}>{requests.map(request => <li key={request.approvalId} className={styles.request}>
          <span className={page.pill} data-tone="attention">{tr('Awaiting')}</span>
          <span className={styles.requestText}>{tr('Requested by {0}', request.client)} <span>· {tr(request.fundsClass === 'REAL_FUNDS' ? 'real funds' : 'test funds')} · <time dateTime={request.createdAt}>{date(request.createdAt)}</time></span></span>
          <button type="button" className={styles.rowAction} disabled={busy} onClick={() => void change(() => withdrawApproval(request.approvalId))}>{tr('Withdraw request')}</button>
        </li>)}</ul></>}
      </section>

      <section className={page.section} aria-labelledby={connectedId}>
        <h2 id={connectedId} className={page.panelTitle}>{tr('Connected agents')}</h2>
        {connected.length > 0 ? <ul className={`${page.panel} ${styles.list}`}>{connected.map(provider => <li key={provider} className={styles.connected}>
          <Mark provider={provider}/><span className={styles.connectedText}><strong>{provider}</strong><span>{reads}</span></span>
          <span className={page.pill} data-tone="success">{tr('Agent connected')}</span>
          {/* What an agent can read is managed on the existing Connections page (linking a wallet with a fresh proof, removing a link), unchanged. */}
          <a className={page.outline} href="/connections">{tr('Manage')}</a>
        </li>)}</ul>
          : <p className={`${page.panel} ${styles.empty}`} role="status">{tr(connections === null && assistants === null ? 'Checking your assistant connection…'
            : connections?.code === 'MCP_OAUTH_NOT_ENABLED' ? 'Agent connections are not enabled on this deployment.' : 'No agent connected yet. Connect one above, then return here in the same browser.')}</p>}
        {connections?.code && connections.code !== 'MCP_OAUTH_NOT_ENABLED' && <p className={page.note} role="alert">{tr('Connections are unavailable right now. Return to your assistant and try again later.')}</p>}
        <p className={page.note}>{tr('Nothing happens without your signature. Every transaction goes through your wallet.')}</p>
      </section>
    </div>
  </main>;
}
