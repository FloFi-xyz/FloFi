// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useRef, useState } from 'react';
import { Panel } from '@xyflow/react';
import { useLocale, type Language } from '../i18n/locale';
import { useJupiter } from '../state/jupiter-store';
import { cloakAccountFor, useCloak } from '../privacy/holder';
import type { CanvasExecution } from '../domain/canvas-execution';
import { prefixSettled, publicPrefix, type PublicPrefix, privateActions, privateSteps, privateWorkflow, type PrivateAction, type PrivateStep } from '../domain/cloak-workflow';
import type { CloakSeed } from '../domain/cloak-intent';
import { BatchComposer, CloakFailure, OperationComposer, UnlockButton, useCloakEligibility } from '../appv2/private-balance';
import styles from '../appv2/page.module.css';

const names = { EN: ['Deposit','Private transfer','Public withdrawal','Swap to public balance','Batch payments','Confidential payroll'],
  PT: ['Depósito','Transferência privada','Saque público','Troca para saldo público','Pagamentos em lote','Folha confidencial'] };

export function PrivateSteps({ seed, language, wallet, editable = false, prefix = null, execution = null }: {
  prefix?: PublicPrefix | null; execution?: CanvasExecution | null; seed: CloakSeed; language: Language; wallet: string; editable?: boolean }) {
  const pt = language === 'PT', account = cloakAccountFor(wallet);
  const [steps,setSteps] = useState(() => privateSteps(seed)), [revision,setRevision] = useState(1);
  const [id,setId] = useState(() => crypto.randomUUID()), [cursor,setCursor] = useState(0), [message,setMessage] = useState('');
  const generation = useRef(0), locked = useRef(false);
  const [instance,setInstance] = useState(0), [held,setHeld] = useState(false);
  const [required,setRequired] = useState<PublicPrefix | null>(null);
  const ready = !required || prefixSettled(required,prefix,execution);
  const [library,setLibrary] = useState<{ key: string; required?: PublicPrefix | null; steps: PrivateStep[]; id: typeof id; revision: number }[]>([]);
  const workflow = privateWorkflow(id, revision, steps);
  const label = (action: PrivateAction) => names[language][privateActions.indexOf(action)];
  function edit(next: PrivateStep[]) {
    if (locked.current) return;
    generation.current++;
    if (next.length !== steps.length) setInstance(value => value + 1);
    setSteps(next); setRevision(value => value + 1); setMessage(''); }
  async function save() {
    if (!account) return;
    try {
      await account.journal.saveDraft(id, JSON.stringify({ steps, id, revision, required }));
      setMessage(pt ? 'Salvo com criptografia.' : 'Saved encrypted.');
    } catch { setMessage(pt ? 'Não foi possível salvar.' : 'Could not save.'); }
  }
  async function list() {
    if (!account) return;
    try {
      const drafts = (await account.journal.drafts()).map(({ key, value }) => {
        const draft = JSON.parse(value) as typeof library[number];
        privateWorkflow(draft.id,draft.revision,draft.steps);
        return { ...draft, key };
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
      if (token !== generation.current || locked.current) return;
      setRequired(draft.required ?? null); setId(draft.id); setRevision(draft.revision); setSteps(draft.steps); setLibrary([]); setCursor(at);
      setInstance(value => value + 1);
      setHeld(pending); locked.current = pending;
      setMessage('');
    } catch { setMessage(pt ? 'Não foi possível abrir os fluxos salvos.' : 'Could not open saved workflows.'); }
  }
  const last = cursor >= steps.length;
  return <div>
    {prefix && cursor === 0 && !held && !required && steps[0]?.action === 'deposit' &&
      <button type="button" className={styles.outline} onClick={() => { setRequired(prefix); setInstance(v => v + 1); }}>
        {pt ? 'Depositar após finalizar as etapas públicas deste Canvas' : 'Deposit after this Canvas finishes its public steps'}</button>}
    {required && <p role="status" className={styles.note}>{ready ? pt ? 'Etapas públicas concluídas. Revise o depósito.' : 'Public steps complete. Review the deposit.'
      : pt ? 'Aguardando a execução pública deste fluxo no Canvas.' : 'Waiting for this workflow’s public execution on Canvas.'}</p>}
    <ol className={styles.note}>{workflow.nodes.map((node,i) => <li key={node.nodeId} aria-current={i === cursor ? 'step' : undefined}>
      {label(steps[i]!.action)} {i < cursor ? '✓' : ''}
      {editable && !cursor && !held && steps.length > 1 && <button type="button" className={styles.link} aria-label={`${pt ? 'Remover etapa' : 'Remove step'} ${i + 1}: ${label(steps[i]!.action)}`}
        onClick={() => edit(steps.filter((_,index) => index !== i))}>×</button>}
    </li>)}</ol>
    {editable && !cursor && !held && <div className={styles.headActions}>
      <select className={styles.select} aria-label={pt ? 'Adicionar etapa' : 'Add step'} value="" onChange={event => {
        const action = event.target.value as PrivateAction;
        if (privateActions.includes(action)) edit([...steps, { action, fields: { kind: action === 'payroll' ? 'batch' : action } }]);
      }}><option value="">{pt ? 'Adicionar etapa' : 'Add step'}</option>
        {privateActions.map(action => <option value={action} key={action}>{label(action)}</option>)}</select>
      <button type="button" className={styles.outline} onClick={() => void save()}>{pt ? 'Salvar' : 'Save'}</button>
      <button type="button" className={styles.outline} onClick={() => void list()}>{pt ? 'Abrir' : 'Open'}</button>
      {library.map(draft => <button key={draft.key} type="button" className={styles.link} onClick={() => void reopen(draft)}>{draft.steps.map(step => label(step.action)).join(' → ')} · {draft.id.slice(0,6)}</button>)}
      <p role="status" className={styles.note}>{message}</p>
    </div>}
    {held && <p role="status" className={styles.note}>{pt ? 'Esta etapa já está em andamento. Confira o histórico privado antes de continuar.' : 'This step is already in progress. Check your private history before continuing.'}</p>}
    {editable && (held || last) && <button type="button" className={styles.outline} onClick={() => {
      generation.current++; locked.current = false; setHeld(false); setCursor(0); setId(crypto.randomUUID());
      setInstance(v => v + 1); setRevision(1); setSteps(privateSteps(seed)); setRequired(null); setLibrary([]); setMessage('');
    }}>{pt ? 'Novo fluxo' : 'New workflow'}</button>}
    {last && <p role="status" className={styles.note}>{pt ? 'Etapas finalizadas.' : 'Steps finalized.'}</p>}
    {steps.map(({ fields,action }, i) => {
      if (i < cursor || (!editable && i !== cursor)) return null;
      const active = ready && cursor === i && workflow.nodes[i]!.dependencies.every(dep => workflow.nodes.slice(0,cursor).some(n => n.nodeId === dep));
      const update = (value: CloakSeed) => edit(steps.map((step,j) => i === j ? { action, fields: value } : step));
      const token = generation.current;
      const claim = async (ids: string[]) => {
        if (!account || locked.current || !active || token !== generation.current) throw new Error('CLOAK_REVIEW_CHANGED');
        locked.current = true; setHeld(true);
        if (editable) {
          try { await account.journal.saveDraft(id, JSON.stringify({ steps, id, revision, required })); }
          catch (cause) { locked.current = false; setHeld(false); throw cause; }
        }
        await account.journal.claimStep(id, i, ids);
        account.check();
      };
      const advance = () => {
        if (token !== generation.current) return;
        locked.current = false; setHeld(false);
        setCursor(c => c === i ? c + 1 : c);
      };
      return <fieldset key={instance + ':' + id + ':' + i + action} disabled={held || !ready} className={styles.panelBody}>
        <legend>{i+1} · {label(action)}</legend>
        {fields.kind === 'batch' ? <BatchComposer language={language} expanded initialAsset={fields.asset ?? 'USDC'} initialEqual={fields.amount ?? ''}
          initialLines={fields.lines ?? ''} onChangeSeed={update} beforeSign={claim} blocked={!active} onFinalized={advance}/>
          : fields.kind !== 'balance' && <OperationComposer language={language} wallet={wallet} initial={{ ...fields, kind: fields.kind }}
            onChangeSeed={update} beforeSign={claim} blocked={!active} onSettled={record => { if (record.state === 'FINALIZED') advance(); }}/>}
      </fieldset>;
    })}
  </div>;
}

export default function PrivateCanvasPanel({ source, execution }: { source: Parameters<typeof publicPrefix>[0]; execution: CanvasExecution | null }) {
  const { language } = useLocale(), pt = language === 'PT', { session } = useJupiter(), view = useCloak();
  const wallet = session?.account.address ?? null, eligible = useCloakEligibility(wallet);
  if (!eligible || !wallet) return null;
  return <Panel position="top-right" className="nodrag nowheel nopan">
    <details className={styles.panelBody} style={{ maxWidth: 'min(28rem,80vw)', maxHeight: '65vh', overflow: 'auto', background: 'var(--v2-paper, Canvas)', color: 'var(--v2-ink, CanvasText)', border: '1px solid var(--v2-line, GrayText)', borderRadius: 'var(--v2-radius-lg, 12px)' }}>
      <summary className={styles.panelTitle} style={{ cursor: 'pointer' }}>{pt ? 'Fluxo privado' : 'Private workflow'}</summary>
      {view.address === wallet ? <PrivateSteps prefix={publicPrefix(source)} execution={execution} key={wallet} editable language={language} wallet={wallet} seed={{ kind: 'deposit' }}/>
        : <>
          <p className={styles.note}>{pt ? 'Desbloqueie a conta privada: a carteira assina a mesma mensagem duas vezes. Nenhum fundo é movimentado.' : 'Unlock the private account: the wallet signs the same message twice. No funds move.'}</p>
          <UnlockButton language={language} unlock={eligible.unlock}/>
          {view.status === 'failed' && <CloakFailure code={view.code} language={language}/>}
        </>}
    </details>
  </Panel>;
}
