// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { useLocale } from '../i18n/locale';
import { useFloFiPrivy } from '../accounts/privy-context';
import { forgetPage, keepPage, recallPage } from '../state/page-memory';
import { earlyOr, readEarly, sessionIdentity } from '../state/early-reads';
import { useProductBootstrap } from '../state/product-bootstrap';
import { assistantConnections, connectionsView, withdrawApproval, type AssistantConnections, type ConnectionsView } from '../app/connections-action';
import { pageRead } from '../app/page-reads';
import { ASSISTANT_PROVIDERS, ASSISTANT_SETUP, FLOFI_MCP_ENDPOINT, type AssistantProvider } from '../domain/assistant-connections';
import { shortAddress } from '../domain/wallet-portfolio';
import { Icon, paths } from './icons';
import { Waiting } from './waiting';
import { GuardiansFirst, type GuardiansContext } from './guardians';
import { StrategiesFirst } from './strategies';
import { useStrategies } from '../state/strategies';
import page from './page.module.css';
import styles from './agents.module.css';

/**
 * APPV2 — Agents ("/app/agents + /connections · Agentes (MCP)" board).
 *
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P10): the person's Guardians come first (`guardians.tsx`), with their own reads and state. What follows is about the assistants outside FloFi.
 *
 * BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001 (P02): then how the person's strategies did (`strategies.tsx`), with a read of its own.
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
const OPEN = new Set(['PENDING', 'CLAIMED']), NO_WALLETS = { evm: null, solana: null } as const;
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
type Connections = { readonly view: ConnectionsView | null; readonly code: string | null };
type KeptAgents = { readonly assistants: AssistantConnections | null; readonly connections: Connections | null };
/** The page's two reads. A read that failed or was refused shows and keeps nothing of the last one. */
const readAssistants = () => pageRead('assistants', assistantConnections).then(result => result.ok ? result.value : null, () => null);
const readConnections = () => pageRead('connections', connectionsView).then((result): Connections => result.ok ? { view: result.value, code: null } : { view: null, code: result.code }, () => ({ view: null, code: 'CONNECTIONS_UNAVAILABLE' }));
/** A definite answer: a deployment without agent connections is one; a failed read is asked again from its loading state. */
const definite = (connections: Connections | null) => connections?.code === null || connections?.code === 'MCP_OAUTH_NOT_ENABLED' ? connections : null;
/** The same two reads before the page is opened (`early-reads.ts`): the page's first read, and what it draws if it is opened later. */
export function readAgentsEarly(identity: string): void {
  // One that failed is no answer to hand over: the page then asks for itself.
  const answered = <T,>(value: T | null): T => { if (value === null) throw new Error('AGENTS_READ_FAILED'); return value; };
  void Promise.all([readEarly(`agents:assistants:${identity}`, () => readAssistants().then(answered)), readEarly(`agents:connections:${identity}`, () => readConnections().then(definite).then(answered))]).then(([assistants, connections]) => {
    if (assistants || connections) keepPage<KeptAgents>('agents', identity, { assistants, connections });
  });
}
const DESCRIPTION: Readonly<Record<AssistantProvider, string>> = { Claude: 'Add the FloFi connector to Claude.', ChatGPT: 'Add the FloFi app to ChatGPT.' };

/** What the shell does not serve Guardians to (a test, another surface) is the page as it was. */
const WithGuardians = ({ context, children }: { context: GuardiansContext | undefined; children: ReactNode }) => context ? <GuardiansFirst context={context}>{children}</GuardiansFirst> : <>{children}</>;

export function AgentsPage({ label, guardians }: { label: string; guardians?: GuardiansContext | undefined }) {
  const { t: tr, language } = useLocale();
  // MASTER-003 P13: a later visit of the same session draws what this page last read while both reads run again. Nothing is kept while Privy still restores.
  const { conversationScope = null } = useProductBootstrap(), privy = useFloFiPrivy();
  const identity = sessionIdentity(conversationScope, privy);
  const [remembered] = useState(() => recallPage<KeptAgents>('agents', identity));
  const [assistants, setAssistants] = useState<AssistantConnections | null>(remembered?.assistants ?? null);
  const [connections, setConnections] = useState<Connections | null>(remembered?.connections ?? null);
  // As in Credentials: what is remembered only shapes the page. A request is withdrawn, and "none" is said, once this visit read them for the session the cookie holds now.
  const [read, setRead] = useState({ assistants: false, connections: false });
  // Another account in this page (it signed in from another tab): nothing read for the previous one is drawn or kept, and both are read again.
  const [session, setSession] = useState({ identity, reads: 0 });
  if (identity !== null && identity !== session.identity) {
    const changed = session.identity !== null;
    setSession({ identity, reads: session.reads + (changed ? 1 : 0) });
    if (changed) { setAssistants(null); setConnections(null); setRead({ assistants: false, connections: false }); }
  }
  const [open, setOpen] = useState<AssistantProvider | null>(null);
  const [copied, setCopied] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const strategies = useStrategies(guardians?.wallets ?? NO_WALLETS, !guardians?.restoring);
  const connectId = useId(), requestsId = useId(), connectedId = useId(), stepsId = useId();
  useEffect(() => {
    let mounted = true;
    if (session.reads) forgetPage('agents');
    // The first read of a visit may already be on its way for this same person.
    const early = (part: string) => session.reads || identity === null ? null : `agents:${part}:${identity}`;
    void earlyOr(early('assistants'), readAssistants)
      .then(value => { if (mounted) { setAssistants(value); setRead(done => ({ ...done, assistants: true })); } });
    void earlyOr(early('connections'), readConnections)
      .then(value => { if (mounted) { setConnections(value); setRead(done => ({ ...done, connections: true })); } });
    return () => { mounted = false; };
  }, [session.reads]);
  useEffect(() => {
    // Only what this visit read (drawing the last read again never renews its age), and a definite answer only.
    const drawn = session.reads ? null : remembered, last = { assistants: drawn?.assistants ?? null, connections: drawn?.connections ?? null };
    if (assistants === last.assistants && connections === last.connections) return;
    const own = { assistants: assistants === last.assistants ? null : assistants,
      connections: connections !== last.connections ? definite(connections) : null };
    keepPage('agents', identity, own.assistants || own.connections ? own : null);
  }, [identity, assistants, connections, remembered, session.reads]);
  const endpoint = assistants?.endpoint ?? FLOFI_MCP_ENDPOINT;
  async function copy() {
    // Cleared first, so a second copy is announced again.
    setCopied(null);
    try { await navigator.clipboard.writeText(endpoint); setCopied(tr('FloFi MCP server URL copied.')); } catch { setCopied(tr('Copy the URL above by hand.')); }
  }
  async function change(work: () => ReturnType<typeof withdrawApproval>) {
    if (busy) return;
    // What was read before a change is not remembered: its answer is, when this page is still here to see it.
    setBusy(true); forgetPage('agents');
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
        {/* What it found last is on screen while it is read again: said beside the page's one short title, where it moves nothing on a phone either. */}
        <div className={page.sectionHead}><h1 className={page.title}>{tr('Agents')}</h1>
          {(requests.length > 0 && !read.connections || connected.length > 0 && !read.assistants) && <span className={page.note}><Waiting>{tr('Refreshing…')}</Waiting></span>}</div>
      </div>

      <WithGuardians context={guardians}>
      <StrategiesFirst strategies={strategies} connected={Boolean(guardians?.wallets.evm || guardians?.wallets.solana)}>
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
            <p className={page.note}>{tr('Your assistant proposes a plan. Review it in FloFi and sign with your wallet to proceed.')}</p>
          </>}
        </div>
        <p className={page.srOnly} role="status">{copied ?? ''}</p>
      </section>

      <section className={page.section} aria-labelledby={requestsId}>
        <h2 id={requestsId} className={page.panelTitle}>{tr('Requests waiting for your signature')}</h2>
        {requests.length === 0 ? <p className={styles.request} role="status"><span className={styles.requestText}>{connections === null || connections.view && !read.connections ? <span><Waiting>{tr('Checking your assistant connection…')}</Waiting></span>
            : <span key="none" className={page.arrives}>{tr('No request is waiting.')}</span>}</span></p>
          : <><ul className={styles.rows}>{requests.map(request => <li key={request.approvalId} className={styles.request}>
          <span className={page.pill} data-tone="attention">{tr('Awaiting')}</span>
          <span className={styles.requestText}>{tr('Requested by {0}', request.client)} <span>· {tr(request.fundsClass === 'REAL_FUNDS' ? 'real funds' : 'test funds')} · <time dateTime={request.createdAt}>{date(request.createdAt)}</time></span></span>
          <button type="button" className={styles.rowAction} disabled={busy || !read.connections} onClick={() => void change(() => withdrawApproval(request.approvalId))}>{tr('Withdraw request')}</button>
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
          : <p className={`${page.panel} ${styles.empty}`} role="status">{connections?.code !== 'MCP_OAUTH_NOT_ENABLED' && (!read.assistants || connections === null && assistants === null) ? <Waiting>{tr('Checking your assistant connection…')}</Waiting>
            : <span key="none" className={page.arrives}>{tr(connections?.code === 'MCP_OAUTH_NOT_ENABLED' ? 'Agent connections are unavailable here.' : 'No agent connected yet. Connect one above, then return here in this browser.')}</span>}</p>}
        {connections?.code && connections.code !== 'MCP_OAUTH_NOT_ENABLED' && <p className={page.note} role="alert">{tr('Connection unavailable. Try again later from your assistant.')}</p>}
        {!open && <p className={page.note}>{tr('Every transaction requires your wallet signature.')}</p>}
      </section>
      </StrategiesFirst>
      </WithGuardians>
    </div>
  </main>;
}
