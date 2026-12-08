// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/** V2-MCP-APPROVAL-UX-003: the approval card preview's client part (see page.tsx). Isolated fixtures only; nothing can sign or send. */
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocale } from '../../../i18n/locale';
import { SigningSurface } from '../../../components/signing-surface';
import { useExecutionControls, type ExecutionControlsState } from '../../../state/execution-controls';
import { projectExecutionLifecycle, type ExecutionLifecycleSource } from '../../../domain/execution-lifecycle';
import { projectExecutionStepEvidence } from '../../../domain/execution-step-evidence';
import { LocaleProvider, type Language } from '../../../i18n/locale';
import { FloFiLogo } from '../../../components/flofi-logo';
import { reviewFixture, reviewNow } from '../../../test-utils/review-fixture';

// The fixture's Review is signed for 2026-10-06 (two minutes of validity): this isolated preview page runs its clock from that moment, as the
// browser acceptance suites do, so the Review stays authorizable (and its countdown runs) without altering the fixture.
if (typeof window !== 'undefined') { const started = performance.now(); Date.now = () => reviewNow + 15_000 + Math.round(performance.now() - started); }

const STATES = ['connect', 'simulate', 'ready', 'pending', 'completed', 'partial', 'rejected', 'failed'] as const;
type State = (typeof STATES)[number];
const TX = (n: string) => '0x' + n.repeat(64);
const ATTEMPTS: Readonly<Partial<Record<State, readonly { step: string; state: string; txHash: string | null }[]>>> = {
  pending: [{ step: 'swap', state: 'PENDING', txHash: TX('a') }],
  completed: [{ step: 'swap', state: 'CONFIRMED', txHash: TX('b') }],
  partial: [{ step: 'approval', state: 'CONFIRMED', txHash: TX('c') }, { step: 'swap', state: 'REVERTED', txHash: TX('d') }],
  rejected: [{ step: 'swap', state: 'REJECTED', txHash: null }],
  failed: [{ step: 'swap', state: 'REVERTED', txHash: TX('e') }],
};
function stateData(state: State): ExecutionControlsState & { gated: boolean } {
  const fixture = reviewFixture();
  const base = { ...fixture, execution: { ready: true, started: false, start: null, prompt: null, expiresAt: null } } as unknown as ExecutionControlsState;
  if (state === 'connect') return { ...base, gated: true, wallet: { ...fixture.wallet, account: null } } as ExecutionControlsState & { gated: boolean };
  if (state === 'simulate') return { ...base, gated: false, authorization: { ...fixture.authorization, key: null } } as unknown as ExecutionControlsState & { gated: boolean };
  const attempts = ATTEMPTS[state];
  if (!attempts) return { ...base, gated: false };
  const source = { ...fixture.source, state: { ...fixture.source.state, run: { ...('run' in fixture.source.state ? fixture.source.state.run : {}), attempts } } } as unknown as ExecutionLifecycleSource;
  const progress = projectExecutionLifecycle(fixture.workflow, fixture.context, source);
  progress.stepEvidence = projectExecutionStepEvidence(source, progress);
  return { ...base, gated: false, source: source as unknown as ExecutionControlsState['source'], progress, execution: { ...base.execution, started: true } };
}
/** The request's origin as approval-handoff.tsx draws it in the slot (that component needs a live link, so the preview draws its first row). */
function Origin({ slot }: { slot: HTMLDivElement }) {
  const { t: tr } = useLocale();
  return createPortal(<section className="approval-notice approval-compact" aria-label={tr('Proposal from {0}', 'Claude')}><div className="approval-notice-row">
    <p className="approval-notice-source"><svg className="approval-notice-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01"/></svg>
      <span className="eyebrow">{tr('Request sent by {0}', 'Claude')}</span></p></div></section>, slot);
}
// As /approve: Reject request only while the request is unused and unclaimed (before the wallet proof); sent by an AI client (Claude).
function Surface({ state }: { state: State }) {
  const data = useMemo(() => stateData(state), [state]);
  const controls = useExecutionControls(data);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  return <><SigningSurface {...data} controls={controls} workflowName="Requested operation" gated={data.gated} simulationDisabled={false} simulate={() => {}}
    onViewInFloFi={() => {}} startNewWorkflow={() => {}} approvalSlot={setSlot} connectWallet={data.gated ? undefined : () => {}}
    request={{ declinable: state === 'connect', agentRequest: true }}/>{slot && <Origin slot={slot}/>}</>;
}
export function ApprovalPreview() {
  const [state, setState] = useState<State>('ready'), [language, setLanguage] = useState<Language>('EN'), [theme, setTheme] = useState<'light' | 'dark'>('light');
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const asked = query.get('state'); if (STATES.includes(asked as State)) setState(asked as State);
    if (query.get('lang') === 'PT') setLanguage('PT');
    if (query.get('theme') === 'dark') setTheme('dark');
  }, []);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  // Drawn in the browser only: the preview's clock (above) is the browser's, so a server-rendered card would disagree with it.
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  if (!mounted) return null;
  return <LocaleProvider key={language} initialLanguage={language}>
    <div className="app-shell signing-shell">
      <header className="top-bar top-bar-compact"><div className="brand"><FloFiLogo/></div>
        <div className="top-meta"><div className="header-wallet"><span className="build009-wallet-info wallet-connection">0x1111…1111 · Base Sepolia</span></div></div></header>
      <nav aria-label="Preview controls" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'center', padding: '12px 16px 0', fontSize: 12 }}>
        {STATES.map(value => <button key={value} type="button" aria-pressed={state === value} onClick={() => setState(value)}>{value}</button>)}
        <button type="button" onClick={() => setLanguage(language === 'EN' ? 'PT' : 'EN')}>{language === 'EN' ? 'PT' : 'EN'}</button>
        <button type="button" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>{theme === 'light' ? 'dark' : 'light'}</button>
      </nav>
      <Surface key={state} state={state}/>
    </div>
  </LocaleProvider>;
}
