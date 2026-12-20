// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Panel, useReactFlow } from '@xyflow/react';
import { useLocale, type Language } from '../i18n/locale';
import { useJupiter } from '../state/jupiter-store';
import { usePrivateOperationRunning } from '../privacy/activity';
import { cloakAccountFor, lockCloak, refreshCloak, useCloak } from '../privacy/holder';
import type { CanvasExecution } from '../domain/canvas-execution';
import { samePrefix, type PrivateCanvasProjection, prefixSettled, publicPrefix, type PublicPrefix, privateActions, privateSteps, privateWorkflow, type PrivateAction, type PrivateStep } from '../domain/cloak-workflow';
import type { CloakSeed } from '../domain/cloak-intent';
import { BatchComposer, CloakAccessGuide, CloakFailure, OperationComposer, UnlockButton, useCloakAccess, useCloakEligibility } from '../appv2/private-balance';
import styles from '../appv2/page.module.css';
import entry from '../appv2/private-entry.module.css';
import { Icon, paths } from '../appv2/icons';
import { PRIVATE_WORKFLOW_REQUEST, takePrivateWorkflowRequest } from '../appv2/canvas-state';

const names = { EN: ['Deposit','Private transfer','Public withdrawal','Swap to public balance','Batch payments','Confidential payroll'],
  PT: ['Depósito','Transferência privada','Saque público','Troca para saldo público','Pagamentos em lote','Folha confidencial'] };

type Project = (graph: PrivateCanvasProjection | null) => void;

export function PrivateSteps({ seed, language, wallet, editable = false, prefix = null, execution = null, project, reveal }: {
  project?: Project; reveal?: (id: string) => void;
  prefix?: PublicPrefix | null; execution?: CanvasExecution | null; seed: CloakSeed; language: Language; wallet: string; editable?: boolean }) {
  const pt = language === 'PT', account = cloakAccountFor(wallet);
  const [steps,setSteps] = useState(() => privateSteps(seed)), [revision,setRevision] = useState(1);
  const [id,setId] = useState(() => crypto.randomUUID()), [cursor,setCursor] = useState(0), [message,setMessage] = useState('');
  const generation = useRef(0), locked = useRef(false);
  const [instance,setInstance] = useState(0), [held,setHeld] = useState(false);
  const [required,setRequired] = useState<PublicPrefix | null>(null);
  const view = useCloak(), running = usePrivateOperationRunning();
  const ready = cursor > 0 || !required || prefixSettled(required,prefix,execution);
  const canReview = ready && !!view.scan && view.status === 'ready';
  const reviewAllowed = useRef(false);
  useLayoutEffect(() => {
    reviewAllowed.current = canReview;
    return () => { reviewAllowed.current = false; };
  }, [canReview]);
  const slot = useId();
  const [hosts,setHosts] = useState<Record<number, HTMLDivElement | null>>({});
  const bound = required && samePrefix(required, prefix) ? required : null;
  useLayoutEffect(() => {
    if (!project) return;
    project({
      slots: Array.from({ length: steps.length }, (_,i) => ({
        id: slot + '-' + i,
        mount: host => setHosts(current => current[i] === host ? current : { ...current, [i]: host }),
      })),
      after: bound?.nodes ?? [],
    });
    return () => project(null);
  }, [slot, project, steps.length, bound]);
  const snapshot = useRef<string | null>(null);
  const [saving,setSaving] = useState(false), [claiming,setClaiming] = useState(false);
  const [library,setLibrary] = useState<{ key: string; snapshot: string; required?: PublicPrefix | null; steps: PrivateStep[]; id: typeof id; revision: number }[]>([]);
  const workflow = privateWorkflow(id, revision, steps);
  const label = (action: PrivateAction) => names[language][privateActions.indexOf(action)];
  function edit(next: PrivateStep[]) {
    if (locked.current || saving) return;
    generation.current++;
    if (next.length !== steps.length || next.some((step,i) => step.action !== steps[i]?.action)) setInstance(value => value + 1);
    setSteps(next); setRevision(value => value + 1); setMessage(''); }
  async function save() {
    if (!account || saving || locked.current) return;
    setSaving(true);
    try {
      const token = generation.current;
      const saved = await account.journal.saveDraft(id, JSON.stringify({ steps, id, revision, required }), snapshot.current, cursor);
      if (generation.current !== token) return;
      snapshot.current = saved;
      setMessage(pt ? 'Salvo com criptografia.' : 'Saved encrypted.');
    } catch { setMessage(pt ? 'Não foi possível salvar. Reabra a última versão.' : 'Could not save. Reopen the latest version.'); }
    finally { setSaving(false); }
  }
  async function list() {
    if (!account) return;
    try {
      const drafts = (await account.journal.drafts()).map(({ key, value, snapshot }) => {
        const draft = JSON.parse(value) as typeof library[number];
        privateWorkflow(draft.id,draft.revision,draft.steps);
        return { ...draft, key, snapshot };
      });
      setLibrary(drafts);
      setMessage(drafts.length ? '' : pt ? 'Nenhum fluxo salvo.' : 'No saved workflows.');
    } catch { setMessage(pt ? 'Não foi possível abrir os fluxos salvos.' : 'Could not open saved workflows.'); }
  }
  async function reopen(draft: typeof library[number]) {
    if (!account || locked.current) return;
    const token = ++generation.current;
    try {
      let at = 0, pending = false;
      for (; at < draft.steps.length; at++) {
        const status = await account.journal.stepStatus(draft.id, at);
        if (status !== 'settled') { pending = status === 'held'; break; }
      }
      if (!await account.journal.draftCurrent(draft.id,draft.snapshot)) throw new Error('CLOAK_REVIEW_CHANGED');
      if (token !== generation.current || locked.current) return;
      snapshot.current = draft.snapshot;
      setRequired(draft.required ?? null); setId(draft.id); setRevision(draft.revision); setSteps(draft.steps); setLibrary([]); setCursor(at);
      setInstance(value => value + 1);
      setHeld(pending); locked.current = pending;
      setMessage('');
    } catch { setMessage(pt ? 'Não foi possível abrir os fluxos salvos.' : 'Could not open saved workflows.'); }
  }
  async function checkStep() {
    if (!account || !held || claiming || running) return;
    const token = generation.current;
    try {
      await refreshCloak();
      await account.journal.stopUnstartedStep(id, cursor);
      const status = await account.journal.stepStatus(id, cursor);
      account.check();
      if (token !== generation.current || !locked.current) return;
      if (status === 'settled' || status === 'retry') {
        generation.current++;
        locked.current = false;
        setHeld(false);
        if (status === 'settled') setCursor(cursor + 1);
        setInstance(v => v + 1);
        setMessage(status === 'retry' ? pt ? 'A etapa não foi executada. Revise novamente.' : 'The step did not execute. Review it again.' : '');
      } else setMessage(pt ? 'A confirmação ainda não chegou.' : 'Still waiting for confirmation.');
    } catch { setMessage(pt ? 'Não foi possível verificar.' : 'Could not verify the outcome.'); }
  }
  const last = cursor >= steps.length;
  return <div>
    {project && <>
      {view.status === 'ready' && !view.scan && <CloakFailure code={view.code} language={language}/>}
      {view.linkedReads && <p className={styles.note}>{pt ? 'As leituras da Solana usam a sua sessão até você bloquear a conta privada.' : 'Solana reads use your session until you lock the private account.'}</p>}
      <button type="button" className={styles.link} disabled={held || saving || running || view.status === 'refreshing'} onClick={() => void refreshCloak()}>{pt ? 'Atualizar' : 'Refresh'}</button>{' '}
      <button type="button" className={styles.link} disabled={running || claiming || saving} onClick={lockCloak}>{pt ? 'Bloquear' : 'Lock'}</button>
    </>}
    {prefix && cursor === 0 && !held && !required && steps[0]?.action === 'deposit' &&
      <button type="button" className={styles.outline} disabled={saving} onClick={() => { if (!locked.current) { generation.current++; setRequired(prefix); setRevision(v => v + 1); setInstance(v => v + 1); } }}>
        {pt ? 'Depositar após finalizar as etapas públicas deste Canvas' : 'Deposit after this Canvas finishes its public steps'}</button>}
    {required && !cursor && <p role="status" className={styles.note}>{ready ? pt ? 'Etapas públicas concluídas. Revise o depósito.' : 'Public steps complete. Review the deposit.'
      : pt ? 'Aguardando a execução pública deste fluxo no Canvas.' : 'Waiting for this workflow’s public execution on Canvas.'}</p>}
    {project && <p className={styles.note}>{pt ? 'As setas indicam ordem. Salve aqui e autorize cada cartão privado separadamente.' : 'Arrows show order. Save here and authorize each private card separately.'}</p>}
    <ol className={styles.note}>{workflow.nodes.map((node,i) => <li key={node.nodeId} aria-current={i === cursor ? 'step' : undefined}>
      {reveal ? <button type="button" className={styles.link} onClick={() => reveal(slot + '-' + i)}>{label(steps[i]!.action)}</button>
        : label(steps[i]!.action)} {i < cursor ? '✓' : ''}
      {editable && !cursor && !held && !saving && steps.length > 1 && (!required || i > 0) && <button type="button" className={styles.link} aria-label={`${pt ? 'Remover etapa' : 'Remove step'} ${i + 1}: ${label(steps[i]!.action)}`}
        onClick={() => edit(steps.filter((_,index) => index !== i))}>×</button>}
    </li>)}</ol>
    {editable && !cursor && !held && <div className={styles.headActions}>
      <select disabled={saving || steps.length >= 1024} className={styles.select} aria-label={pt ? 'Adicionar etapa' : 'Add step'} value="" onChange={event => {
        const action = event.target.value as PrivateAction;
        if (privateActions.includes(action)) edit([...steps, { action, fields: { kind: action === 'payroll' ? 'batch' : action } }]);
      }}><option value="">{pt ? 'Adicionar etapa' : 'Add step'}</option>
        {privateActions.map(action => <option value={action} key={action}>{label(action)}</option>)}</select>
      <button type="button" className={styles.outline} disabled={saving} onClick={() => void save()}>{pt ? 'Salvar' : 'Save'}</button>
      <button type="button" className={styles.outline} onClick={() => void list()}>{pt ? 'Abrir' : 'Open'}</button>
      {library.map(draft => <button key={draft.key} type="button" className={styles.link} disabled={saving} onClick={() => void reopen(draft)}>{draft.steps.map(step => label(step.action)).join(' → ')} · {draft.id.slice(0,6)}</button>)}
    </div>}
    {message && <p role="status" className={styles.note}>{message}</p>}
    {held && <div>
      <p role="status" className={styles.note}>{pt ? 'Etapa reservada. Se o lote parou, revise apenas os pagamentos restantes no histórico privado e verifique aqui.' : 'Step reserved. If a batch stopped, review only the remaining payments in private history and check here.'}</p>
      <button type="button" className={styles.outline} disabled={running || claiming || view.status === 'refreshing'} onClick={() => void checkStep()}>{pt ? 'Verificar resultado' : 'Check outcome'}</button>
    </div>}
    {editable && (held || last || required || cursor > 0) && <button disabled={running || claiming || saving} type="button" className={styles.outline} onClick={() => {
      generation.current++; snapshot.current = null; locked.current = false; setHeld(false); setCursor(0); setId(crypto.randomUUID());
      setInstance(v => v + 1); setRevision(1); setSteps(privateSteps(seed)); setRequired(null); setLibrary([]); setMessage('');
    }}>{pt ? 'Novo fluxo' : 'New workflow'}</button>}
    {last && <p role="status" className={styles.note}>{pt ? 'Etapas finalizadas.' : 'Steps finalized.'}</p>}
    {steps.map(({ fields,action }, i) => {
      if (!project && (i < cursor || (!editable && i !== cursor))) return null;
      const active = canReview && cursor === i && workflow.nodes[i]!.dependencies.every(dep => workflow.nodes.slice(0,cursor).some(n => n.nodeId === dep));
      const update = (value: CloakSeed) => edit(steps.map((step,j) => i === j ? { action, fields: value } : step));
      const token = generation.current;
      const claim = async (ids: string[]) => {
        if (!account || locked.current || !active || !reviewAllowed.current || token !== generation.current) throw new Error('CLOAK_REVIEW_CHANGED');
        locked.current = true; setHeld(true);
        setClaiming(true);
        try {
          if (editable) {
            snapshot.current = await account.journal.saveDraft(id, JSON.stringify({ steps, id, revision, required }), snapshot.current, i);
          }
          if (!reviewAllowed.current || generation.current !== token) throw new Error('CLOAK_REVIEW_CHANGED');
          await account.journal.claimStep(id, i, ids, fields.kind !== 'batch');
          if (editable && (!snapshot.current || !await account.journal.draftCurrent(id,snapshot.current))) throw new Error('CLOAK_REVIEW_CHANGED');
          if (!reviewAllowed.current || generation.current !== token) throw new Error('CLOAK_REVIEW_CHANGED');
          account.check();
        } catch (cause) {
          // No execution can start from this callback on refusal. A competing claim
          // remains exclusive and will be checked again when the draft is reopened.
          locked.current = false;
          setHeld(false);
          throw cause;
        } finally { setClaiming(false); }
      };
      const advance = () => {
        if (token !== generation.current) return;
        locked.current = false; setHeld(false);
        setCursor(c => c === i ? c + 1 : c);
      };
      const editor = <fieldset key={instance + ':' + id + ':' + i + action} disabled={held || saving} className={styles.panelBody}
        style={{ minWidth: 0, border: 0, padding: 0, margin: 0 }}>
        {!project && <legend>{i+1} · {label(action)}</legend>}
        {project && !cursor && (!required || i > 0) && <select className={styles.select}
          aria-label={(pt ? 'Alterar etapa ' : 'Change step ') + (i + 1)} value={action} onChange={event => {
            const next = event.target.value as PrivateAction;
            if (privateActions.includes(next)) edit(steps.map((step,j) => i !== j ? step : {
              action: next, fields: { kind: next === 'payroll' ? 'batch' : next },
            }));
          }}>{privateActions.map(kind => <option value={kind} key={kind}>{label(kind)}</option>)}</select>}
        {fields.kind === 'batch' ? <BatchComposer language={language} expanded initialAsset={fields.asset ?? 'USDC'} initialEqual={fields.amount ?? ''}
          initialLines={fields.lines ?? ''} onChangeSeed={update} beforeSign={claim} blocked={!active} onFinalized={advance}/>
          : fields.kind !== 'balance' && <OperationComposer fixedKind={!!project} language={language} wallet={wallet} initial={{ ...fields, kind: fields.kind }}
            onChangeSeed={update} beforeSign={claim} blocked={!active} onSettled={record => { if (record.state === 'FINALIZED') advance(); }}/>}
      </fieldset>;
      if (!project) return editor;
      const host = hosts[i];
      if (!host) return null;
      const visual = i < cursor ? 'done' : i > cursor ? 'waiting' : held ? running || claiming ? 'active' : 'attention' : active ? 'authorize' : 'waiting';
      const status = i < cursor ? pt ? 'Finalizada' : 'Finalized'
        : i > cursor ? pt ? 'Aguarda a etapa anterior' : 'Waiting for previous step'
        : held && (running || claiming) ? pt ? 'Em andamento' : 'In progress'
        : held ? pt ? 'Verifique o resultado' : 'Check outcome'
        : !ready ? pt ? 'Aguarda as etapas públicas' : 'Waiting for public steps'
        : !canReview ? pt ? 'Aguarda a leitura do saldo' : 'Waiting for balance'
        : pt ? 'Revisão necessária' : 'Review required';
      return createPortal(<article className="flow-card composer-card ph-no-capture" data-execution={visual}
        aria-current={i === cursor ? 'step' : undefined} style={{ width: 330, maxWidth: 'none' }}>
        <div className="composer-card-head">
          <strong className="composer-action-title"><span className="composer-step-number">{i+1}</span><span className="composer-action-name">{label(action)}</span></strong>
          <span className="composer-metadata"><span className="composer-chain">Cloak · Solana</span></span>
        </div>
        <span role="status" className={styles.note}>{status}</span>
        {i >= cursor && <div className="nodrag nowheel nopan" style={{ maxHeight: 'min(52vh, 360px)', overflow: 'auto', minWidth: 0 }}>{editor}</div>}
      </article>, host, slot + '-' + i);
    })}
  </div>;
}

export default function PrivateCanvasTools({ source, execution, project }: { project: Project; source: Parameters<typeof publicPrefix>[0]; execution: CanvasExecution | null }) {
  const { language } = useLocale(), pt = language === 'PT', { session } = useJupiter(), view = useCloak();
  const wallet = session?.account.address ?? null, eligible = useCloakEligibility(wallet), access = useCloakAccess(wallet);
  const [started, setStarted] = useState(false);
  const details = useRef<HTMLDetailsElement>(null), { fitView } = useReactFlow();
  function reveal(id: string) {
    if (details.current) details.current.open = false;
    void fitView({ nodes: [{ id }], padding: 0.18, minZoom: 0.35, maxZoom: 1.1 });
  }
  // BUILD-FLOFI-UX-POLISH-001 (P05): the home screen's privacy icon asks for this panel; it opens (nothing else: no unlock, signature or step).
  // BUILD-FLOFI-CLOAK-ACCESS-CHAT-001 (P02): the panel is always offered where Cloak is enabled; an ineligible wallet sees why, and its next step.
  useEffect(() => {
    const open = () => { if (takePrivateWorkflowRequest() && details.current && !details.current.open) details.current.open = true; };
    open();
    window.addEventListener(PRIVATE_WORKFLOW_REQUEST, open);
    return () => window.removeEventListener(PRIVATE_WORKFLOW_REQUEST, open);
  }, []);
  const label = pt ? 'Fluxo privado' : 'Private workflow';
  // P05: a compact privacy icon (its name for assistive technology and as its tooltip); open, the existing private workflow under it.
  return <Panel position="top-right" className="private-workflow-tools ph-no-capture nodrag nowheel nopan">
    <details ref={details} onToggle={event => { if (event.currentTarget.open) setStarted(true); }} className={entry.tools}>
      <summary className={entry.icon} data-tour="private" title={label}><Icon size={20}>{paths.ghost}</Icon><span className={entry.srOnly}>{label}</span></summary>
      <div className={entry.body}>
      <p className={entry.title} aria-hidden="true">{label}</p>
      {!eligible || !wallet ? <CloakAccessGuide state={access} language={language}/>
        : view.address === wallet ? started && <PrivateSteps project={project} reveal={reveal} prefix={publicPrefix(source)} execution={execution} key={wallet} editable language={language} wallet={wallet} seed={{ kind: 'deposit' }}/>
        : <>
          <p className={styles.note}>{pt ? 'Desbloqueie a conta privada: a carteira assina a mesma mensagem duas vezes. Nenhum fundo é movimentado.' : 'Unlock the private account: the wallet signs the same message twice. No funds move.'}</p>
          <UnlockButton language={language} unlock={eligible.unlock}/>
          {view.status === 'failed' && <CloakFailure code={view.code} language={language}/>}
        </>}
      </div>
    </details>
  </Panel>;
}
