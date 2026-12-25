// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PrivateChatHost, useCanvasState } from '../appv2/canvas-state';
import { PrivateChat, type PrivateMessage, type PrivateReply } from '../appv2/private-entry';
import { depositQuestion } from '../state/flofi-conversation';
import { looksSecret } from '../domain/copilot-conversation';
import { ActionIcon } from './action-icon';
import { CanvasExecutionBadge } from './canvas-execution-badge';
import type { CanvasHeadAction } from './workflow-canvas';
import { useLocale, type Language } from '../i18n/locale';
import { useJupiter } from '../state/jupiter-store';
import { usePrivateOperationRunning } from '../privacy/activity';
import { cloakAccountFor, refreshCloak, useCloak } from '../privacy/holder';
import type { CanvasExecution, CanvasExecutionVisual } from '../domain/canvas-execution';
import { samePrefix, type PrivateCanvasProjection, prefixSettled, publicPrefix, type PublicPrefix, privateActions, privateSteps, privateWorkflow, type PrivateAction, type PrivateStep } from '../domain/cloak-workflow';
import { privateShareTurn, saysMoney, type CloakSeed, type SharePending } from '../domain/cloak-intent';
import { BatchComposer, CloakFailure, HIDDEN_REVIEW, OperationComposer, useCloakEligibility, type ReviewControl } from '../appv2/private-balance';
import styles from '../appv2/page.module.css';
import entry from '../appv2/private-entry.module.css';
import { Icon, paths } from '../appv2/icons';

const names = { EN: ['Deposit','Private transfer','Public withdrawal','Swap to public balance','Batch payments','Confidential payroll'],
  PT: ['Depósito','Transferência privada','Saque público','Troca para saldo público','Pagamentos em lote','Folha confidencial'] };

/** A private workflow command for the Canvas header's menu (Save, Open saved, Refresh): contextual there, never on the Chat's start screen. */
export type PrivateCommand = { readonly label: string; readonly disabled: boolean; run(): void };
/** P03: the current step's Review for the Canvas footer (it submits that step's own form); null when no step can be reviewed now. */
export type PrivateReview = ReviewControl & { readonly step: number };
export type PrivateGraph = PrivateCanvasProjection & {
  actions: CanvasHeadAction[];
  review: PrivateReview | null;
  commands: PrivateCommand[];
  labels: string[];
  status: string;
  select(index: number | null): void;
  removeSelected(index?: number): void;
};
type Project = (graph: PrivateGraph | null) => void;

export function PrivateSteps({ seed, language, wallet, editable = false, prefix = null, execution = null, project }: {
  project?: Project;
  prefix?: PublicPrefix | null; execution?: CanvasExecution | null; seed?: CloakSeed; language: Language; wallet: string; editable?: boolean }) {
  const pt = language === 'PT', account = cloakAccountFor(wallet);
  const [steps,setSteps] = useState(() => seed ? privateSteps(seed) : []), [revision,setRevision] = useState(1);
  const [id,setId] = useState(() => crypto.randomUUID()), [cursor,setCursor] = useState(0), [message,setMessage] = useState('');
  const generation = useRef(0), locked = useRef(false);
  const [phase,setPhase] = useState('');
  // P01: the running stage waits on the wallet (a message, the transaction or its lookup table): the card says so, as public cards do.
  const [walletAsked,setWalletAsked] = useState(false);
  const onPhase = useCallback((text: string, stage?: string) => { setPhase(text); setWalletAsked(stage === 'message' || stage === 'signing' || stage === 'table'); }, []);
  // P02: the step whose last operation ended FAILED (released for a new Review): its card shows the failure until it is reviewed again.
  const [failed,setFailed] = useState<number | null>(null);
  // P03: what "Check outcome" learned, said in the result panel beside it (authoring messages stay in `message`).
  const [checked,setChecked] = useState('');
  // P03: the step that finalized on this page. Once every step has, its Review (outcome, transaction link, stage timings) stays in the
  // result panel until the person closes it or starts over, instead of vanishing with the card's form.
  const [finished,setFinished] = useState<number | null>(null);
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
  const [selected, setSelected] = useState<number | null>(null);
  // The private conversation and a share request waiting for its one missing fact: this page's memory only, gone when the account locks.
  const [messages, setMessages] = useState<readonly PrivateMessage[]>([]);
  const pending = useRef<SharePending | null>(null), said = useRef(0);
  // P03: what the current step's card reports about its Review; the Canvas footer draws it (a card on the Canvas has no Review of its own).
  const [review, setReview] = useState<PrivateReview | null>(null);
  const reportReview = useCallback((step: number, control: ReviewControl | null) => setReview(previous => {
    if (!control) return previous?.step === step ? null : previous;
    return previous?.step === step && previous.form === control.form && previous.batch === control.batch && previous.disabled === control.disabled &&
      previous.busy === control.busy ? previous : { ...control, step };
  }), []);
  const slots = useMemo(() => Array.from({ length: steps.length }, (_,i) => ({
    id: slot + '-' + i,
    mount: (host: HTMLDivElement | null) => setHosts(current => current[i] === host ? current : { ...current, [i]: host }),
  })), [slot, steps.length]);
  const conversational = useRef(false);
  const snapshot = useRef<string | null>(null);
  const [saving,setSaving] = useState(false), [claiming,setClaiming] = useState(false);
  const [library,setLibrary] = useState<{ key: string; snapshot: string; required?: PublicPrefix | null; steps: PrivateStep[]; id: typeof id; revision: number }[]>([]);
  const nodes = steps.length ? privateWorkflow(id, revision, steps).nodes : [];
  const label = (action: PrivateAction) => names[language][privateActions.indexOf(action)]!;
  function edit(next: PrivateStep[]) {
    if (locked.current || saving) return;
    generation.current++;
    if (next.length !== steps.length || next.some((step,i) => step.action !== steps[i]?.action)) setInstance(value => value + 1);
    // An emptied draft starts over: whatever is built next is not a Chat draft.
    if (!next.length) conversational.current = false;
    setSteps(next); setRevision(value => value + 1); setMessage(''); setChecked(''); setFailed(null); setFinished(null); }
  const last = steps.length > 0 && cursor >= steps.length;
  const kept = last && finished === steps.length - 1 ? finished : null;
  const mutable = editable && !cursor && !held && !saving && !running && !claiming;
  const canAdd = mutable && steps.length < 1024;
  function insert(step: PrivateStep, index: number) {
    if (!canAdd || locked.current) return;
    edit([...steps.slice(0,index), step, ...steps.slice(index)]);
    setSelected(index);
  }
  function removeSelected(index = selected) {
    if (index === null || !mutable || locked.current || (required && !index)) return;
    // Remove only an in-memory draft slot. edit advances the revision and remounts all
    // composers, retiring reviews and rebuilding the remaining order from scratch.
    edit(steps.filter((_,i) => i !== index));
    setSelected(null);
    // The removed card held focus: keep the person in the same surface.
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      document.querySelector<HTMLElement>(open ? 'section.canvas' : '[data-private-chat]')?.focus({ preventScroll: true });
    });
  }
  const status = !steps.length ? pt ? 'Vazio' : 'Empty'
    : last ? pt ? 'Finalizado' : 'Finalized'
    : phase ? phase : held ? running || claiming ? pt ? 'Preparando operação' : 'Preparing operation' : pt ? 'Verifique o resultado' : 'Check outcome'
    : !ready ? pt ? 'Aguarda etapas públicas' : 'Waiting for public steps'
    : !canReview ? pt ? 'Aguarda saldo' : 'Waiting for balance'
    : pt ? 'Rascunho' : 'Draft';
  // The header's commands call this render's handlers (the projection itself changes only with what it shows).
  const handlers = useRef({ save, list, close: () => setLibrary([]) });
  handlers.current = { save, list, close: () => setLibrary([]) };
  const commands: PrivateCommand[] = [
    ...mutable ? [
      { label: pt ? 'Salvar fluxo privado' : 'Save private workflow', disabled: !steps.length, run: () => void handlers.current.save() },
      library.length ? { label: pt ? 'Fechar fluxos salvos' : 'Close saved workflows', disabled: false, run: () => handlers.current.close() }
        : { label: pt ? 'Abrir fluxo salvo' : 'Open saved workflow', disabled: false, run: () => void handlers.current.list() },
    ] : [],
    { label: pt ? 'Atualizar saldo privado' : 'Refresh private balance', disabled: held || saving || running || view.status === 'refreshing', run: () => void refreshCloak() },
  ];
  useLayoutEffect(() => {
    if (!project) return;
    project({
      slots, after: bound?.nodes ?? [], status, labels: steps.map(step => label(step.action)), select: setSelected, removeSelected, commands,
      review: review && review.step === cursor && cursor < steps.length ? review : null,
      actions: privateActions.map(action => ({
        action, label: label(action), disabled: !canAdd,
        add: () => insert({ action, fields: { kind: action === 'payroll' ? 'batch' : action } }, steps.length),
      })),
    });
    return () => project(null);
  }, [project, slots, bound, status, language, steps, selected, canAdd, mutable, required, saving, held, running, library.length, view.status, review, cursor]);
  async function save() {
    if (!account || !steps.length || saving || locked.current) return;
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
      snapshot.current = draft.snapshot; setSelected(null);
      setRequired(draft.required ?? null); setId(draft.id); setRevision(draft.revision); setSteps(draft.steps); setLibrary([]); setCursor(at);
      setInstance(value => value + 1);
      setHeld(pending); locked.current = pending;
      setMessage(''); setChecked(''); setFailed(null); setFinished(null);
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
        setChecked(status === 'retry' ? pt ? 'A etapa não foi executada. Revise novamente.' : 'The step did not execute. Review it again.' : '');
      } else setChecked(pt ? 'A confirmação ainda não chegou.' : 'Still waiting for confirmation.');
    } catch { setChecked(pt ? 'Não foi possível verificar.' : 'Could not verify the outcome.'); }
  }
  /**
   * BUILD-FLOFI-PRODUCT-POLISH-006 (P10): an operation that ended FAILED is final (refused before submission, or reconciled as failed). The step
   * it reserved is released by the same rule as "Check outcome": the journal's own `stepStatus` 'retry' (one non-batch record, FAILED or
   * CANCELLED), after the same balance refresh, so its draft can be reviewed again at once. An open outcome (AUTHORIZED, SUBMITTED, UNCERTAIN)
   * is never released here and stays with reconciliation. The outcome stays on screen until it is closed.
   */
  async function releaseUnsent(index: number) {
    if (!account || !locked.current) return;
    const token = generation.current;
    try {
      const status = await account.journal.stepStatus(id, index);
      account.check();
      if (token !== generation.current || !locked.current || status !== 'retry') return;
      generation.current++;
      locked.current = false;
      setHeld(false);
    } catch { /* "Check outcome" remains available. */ }
  }
  const context = useContext(PrivateChatHost), chat = context?.host, dock = context?.dock ?? null, { open } = useCanvasState();
  // A step being authorized, held or executed stays where its Review started (Chat or Canvas): moving it would remount the Review
  // while the operation goes on, and the person would lose its live stage and outcome.
  const busy = claiming || held || running, [placedOpen, setPlacedOpen] = useState(open);
  useEffect(() => { if (!busy) setPlacedOpen(open); }, [busy, open]);
  const inline = project && !(busy ? placedOpen : open);
  const landing = !open && !messages.length && !steps.length;
  const setLanding = context?.setLanding;
  useLayoutEffect(() => { setLanding?.(landing); }, [setLanding, landing]);
  // A share request waiting for its missing fact belongs to the step it was asked about: another selection or edit drops it.
  useEffect(() => { pending.current = null; }, [selected, steps]);
  function ask(text: string): PrivateReply {
    const at = selected ?? Math.max(0, steps.length - 1);
    const prior = steps[at];
    // P01: the four balance shortcuts in words ("metade do meu SOL", "use 25%") are read first; anything else is the ordinary private parser's.
    const share = privateShareTurn(text, prior?.fields, pending.current);
    pending.current = null;
    if (share === null) return { kind: 'unknown' };
    if (share && 'question' in share) { pending.current = share.pending ?? null; return { kind: 'question', question: share.question }; }
    const request = share ? share.seed : context?.interpret?.(text, prior?.fields);
    if (!request || request.scheduled) return { kind: 'unknown' };
    if (request.kind === 'balance') return { kind: 'balance' };
    // Another operation is a new step after the others; the same operation corrects the selected one. Nothing is replaced silently,
    // so a deposit bound to the public steps can only be corrected, never swapped for another kind.
    const append = !!prior && request.kind !== prior.fields.kind;
    if (!mutable || locked.current) return { kind: 'unknown' };
    const updates = privateSteps(request);
    if (prior?.action === 'payroll' && request.kind === 'batch') updates[0]!.action = 'payroll';
    const next = append ? [...steps, ...updates] : [...steps.slice(0,at), ...updates, ...steps.slice(at+1)];
    if (next.length > 1024) return { kind: 'unknown' };
    conversational.current = true;
    edit(next);
    setInstance(value => value + 1);
    const index = append ? steps.length : at;
    setSelected(index);
    const first = updates[0]!;
    return { kind: 'draft', step: index + 1, label: label(first.action), added: append || !prior,
      recipient: (first.fields.kind === 'transfer' || first.fields.kind === 'withdraw' && !first.fields.ownWallet) && !first.fields.recipient,
      // Money was said that is no quantity of the asset, or that could not be read: no amount is kept, and the person is told so.
      quantity: !first.fields.amount && !/\s/.test(first.fields.lines?.split('\n')[0] ?? '') && saysMoney(text) };
  }
  function send(text: string) {
    // A key or recovery phrase is never read as a request nor shown back: the log keeps only that something was withheld.
    if (looksSecret(text)) {
      setMessages(current => [...current, { id: ++said.current, withheld: true }, { id: ++said.current, reply: { kind: 'secret' as const } }].slice(-200));
      return;
    }
    const reply = ask(text);
    setMessages(current => [...current, { id: ++said.current, you: text }, { id: ++said.current, reply }].slice(-200));
  }
  const startOver = () => {
    generation.current++; conversational.current = false; snapshot.current = null; locked.current = false; setHeld(false); setCursor(0); setId(crypto.randomUUID());
    setInstance(v => v + 1); setRevision(1); setSteps(seed ? privateSteps(seed) : []); setSelected(null); setRequired(null); setLibrary([]); setMessage('');
    setChecked(''); setFailed(null); setFinished(null);
  };
  // Unchanged conditions: "Check outcome" while a reserved step waits for its outcome, "New workflow" once anything is bound or ran.
  const recovering = held && !running && !claiming && !phase, renew = editable && (held || last || !!required || cursor > 0);
  const docked = !!project && !inline && !!dock && (held || last || cursor > 0 || !!checked);
  const outcome = <>
    {checked && <p role="status" className={styles.note}>{checked}</p>}
    {recovering && <div>
      <p role="status" className={styles.note}>{steps[cursor]?.fields.kind === 'batch' ? pt ? 'Etapa reservada. Se o lote parou, revise apenas os pagamentos restantes no histórico privado e verifique aqui.' : 'Step reserved. If a batch stopped, review only the remaining payments in private history and check here.'
        : pt ? 'Etapa reservada até o resultado ser confirmado. Verifique antes de repetir.' : 'Step reserved until its outcome is confirmed. Check it before repeating it.'}</p>
      <button type="button" className={styles.outline} disabled={running || claiming || view.status === 'refreshing'} onClick={() => void checkStep()}>{pt ? 'Verificar resultado' : 'Check outcome'}</button>
    </div>}
    {renew && <button disabled={running || claiming || saving} type="button" className={styles.outline} onClick={startOver}>{pt ? 'Novo fluxo' : 'New workflow'}</button>}
    {last && <p role="status" className={styles.note}>{pt ? 'Etapas finalizadas.' : 'Steps finalized.'}</p>}
  </>;
  const controls = <div className={project ? `${entry.controls} private-workflow-tools ph-no-capture` : undefined}>
    {project && <>
      {view.status === 'ready' && !view.scan && <CloakFailure code={view.code} language={language}/>}
      {view.linkedReads && <p className={styles.note}>{pt ? 'As leituras da Solana usam a sua sessão até você bloquear a conta privada.' : 'Solana reads use your session until you lock the private account.'}</p>}
      {/* P06: Save, Open and Refresh are the Canvas header's menu; here Refresh is offered only where a balance read failed. */}
      {view.status === 'ready' && !view.scan && <button type="button" className={styles.link} disabled={held || saving || running} onClick={() => void refreshCloak()}>{pt ? 'Atualizar' : 'Refresh'}</button>}
    </>}
    {project && library.length > 0 && mutable && <div className={entry.library}>
      {library.map(draft => <button key={draft.key} type="button" className={styles.link} onClick={() => void reopen(draft)}>{draft.steps.map(step => label(step.action)).join(' → ')} · {draft.id.slice(0,6)}</button>)}
    </div>}
    {prefix && cursor === 0 && !held && !required && steps[0]?.action === 'deposit' &&
      <button type="button" className={styles.outline} disabled={saving} onClick={() => { if (!locked.current) { generation.current++; setRequired(prefix); setRevision(v => v + 1); setInstance(v => v + 1); } }}>
        {pt ? 'Depositar após finalizar as etapas públicas deste Canvas' : 'Deposit after this Canvas finishes its public steps'}</button>}
    {required && !cursor && <p role="status" className={styles.note}>{ready ? pt ? 'Etapas públicas concluídas. Revise o depósito.' : 'Public steps complete. Review the deposit.'
      : pt ? 'Salve, execute as etapas no modo público e reabra este fluxo privado.' : 'Save, run the steps in public mode, then reopen this private workflow.'}</p>}
    {!project && <ol className={styles.note}>{nodes.map((node,i) => <li key={node.nodeId} aria-current={i === cursor ? 'step' : undefined}>
      {label(steps[i]!.action)} {i < cursor ? '✓' : ''}
      {editable && !cursor && !held && !saving && steps.length > 1 && (!required || i > 0) && <button type="button" className={styles.link} aria-label={`${pt ? 'Remover etapa' : 'Remove step'} ${i + 1}: ${label(steps[i]!.action)}`}
        onClick={() => edit(steps.filter((_,index) => index !== i))}>×</button>}
    </li>)}</ol>}
    {!project && editable && !cursor && !held && <div className={styles.headActions}>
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
    {/* P03: on the Canvas, once a step was authorized, its outcome and its actions are the result panel's (the floating dock), never a bar above
        the Canvas. Before that ("New workflow" for a deposit bound to the public steps) and in Chat they stay here. Each is drawn in one place. */}
    {docked ? createPortal(<section className={`ph-no-capture ${entry.outcome}`} data-private-outcome="" aria-label={pt ? 'Resultado' : 'Result'}>{outcome}</section>, dock) : outcome}
    {steps.map(({ fields,action }, i) => {
      if (!project && (i < cursor || (!editable && i !== cursor))) return null;
      const active = canReview && cursor === i && nodes[i]!.dependencies.every(dep => nodes.slice(0,cursor).some(n => n.nodeId === dep));
      const update = (value: CloakSeed) => edit(steps.map((step,j) => i === j ? { action, fields: value } : step));
      const token = generation.current;
      const claim = async (ids: string[]) => {
        if (!account || locked.current || !active || !reviewAllowed.current || token !== generation.current) throw new Error('CLOAK_REVIEW_CHANGED');
        locked.current = true; setHeld(true); setFailed(null); setChecked('');
        setClaiming(true);
        try {
          // Unsaved Chat drafts stay local, as in the original conversational composer.
          // An explicit Save/Open binds subsequent claims to that encrypted revision.
          const persist = editable && (!conversational.current || snapshot.current !== null);
          if (persist) {
            snapshot.current = await account.journal.saveDraft(id, JSON.stringify({ steps, id, revision, required }), snapshot.current, i);
          }
          if (!reviewAllowed.current || generation.current !== token) throw new Error('CLOAK_REVIEW_CHANGED');
          await account.journal.claimStep(id, i, ids, fields.kind !== 'batch');
          if (persist && (!snapshot.current || !await account.journal.draftCurrent(id,snapshot.current))) throw new Error('CLOAK_REVIEW_CHANGED');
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
        setCursor(c => c === i ? c + 1 : c); setFinished(i);
      };
      // P03: on the Canvas the current step's Review is the footer's one action; in Chat each card keeps its own. The footer sits outside this
      // step's fieldset, so a held, saving or claiming step is blocked explicitly (the fieldset alone would not stop a form-attribute submit).
      // Every Canvas card hides its own Review; only the current step's card reports to the footer.
      const reviewIn = !project || inline ? undefined : i === cursor ? (control: ReviewControl | null) => reportReview(i, control) : HIDDEN_REVIEW;
      // P09: on the Canvas the current step's Review, figures and authorization are drawn in the dock under the Canvas, never inside the card.
      // P03: the last step's Review stays in the dock after it finalized (same host: a new host would remount it and lose its outcome).
      const reviewHost = !project || inline || (i !== cursor && i !== kept) ? undefined : dock;
      const editor = <fieldset key={instance + ':' + id + ':' + i + action} disabled={held || saving} className={styles.panelBody}
        style={{ minWidth: 0, border: 0, padding: 0, margin: 0 }}>
        {!project && <legend>{i+1} · {label(action)}</legend>}
        {fields.kind === 'batch' ? <BatchComposer language={language} expanded initialAsset={fields.asset ?? 'USDC'} initialEqual={fields.amount ?? ''}
          initialLines={fields.lines ?? ''} onChangeSeed={update} beforeSign={claim} blocked={!active || held || saving || claiming} onFinalized={advance} reviewIn={reviewIn} reviewHost={reviewHost}/>
          : fields.kind !== 'balance' && <OperationComposer fixedKind={!!project} language={language} wallet={wallet} initial={{ ...fields, kind: fields.kind }}
            onChangeSeed={update} beforeSign={claim} onPhase={onPhase} blocked={!active || held || saving || claiming} onSettled={record => { if (record.state === 'FINALIZED') advance(); else if (record.state === 'FAILED') { setFailed(i); void releaseUnsent(i); } }} reviewIn={reviewIn} reviewHost={reviewHost}/>}
      </fieldset>;
      if (!project) return editor;
      if (inline) return <section key={i} className={entry.chatCard} data-selected={selected === i || undefined}
        onFocusCapture={() => setSelected(i)} onPointerDownCapture={() => setSelected(i)}>
        {mutable && (!required || i > 0) && <button type="button" className={styles.link} aria-label={`${pt ? 'Excluir etapa' : 'Delete step'} ${i + 1}: ${label(action)}`} onClick={() => removeSelected(i)}>{pt ? 'Excluir' : 'Delete'}</button>}
        <strong>{i+1} · {label(action)} {i < cursor && '✓'}</strong>
        {/* An amount said in dollars is asked about on the card itself, once. */}
        {fields.kind === 'deposit' && !(fields.usd && !fields.amount) && <p>{depositQuestion(fields, language)}</p>}
        {i >= cursor && editor}
      </section>;
      const host = hosts[i];
      if (!host) return null;
      // P01/P02: the public Canvas's states and their words (CanvasExecutionBadge): executing, the wallet asked, an outcome still to be
      // confirmed (amber), confirmed (green) and failed (red), drawn on the private card's own dark surface.
      const visual: CanvasExecutionVisual = i < cursor ? 'done' : i > cursor ? 'waiting' : phase ? walletAsked ? 'wallet' : 'active'
        : held ? running || claiming ? 'active' : 'attention' : failed === i ? 'failed' : active ? 'authorize' : 'waiting';
      const executing = held || !!phase || i < cursor || failed === i;
      const status = i < cursor && action === 'deposit' ? pt ? 'Depósito confirmado' : 'Deposit confirmed'
        : i < cursor ? pt ? 'Finalizada' : 'Finalized'
        : i > cursor ? pt ? 'Aguarda a etapa anterior' : 'Waiting for previous step'
        : phase ? phase : held && (running || claiming) ? pt ? 'Preparando operação' : 'Preparing operation'
        : held ? pt ? 'Verifique o resultado' : 'Check outcome'
        : failed === i ? pt ? 'Não executada' : 'Not executed'
        : !ready ? pt ? 'Aguarda as etapas públicas' : 'Waiting for public steps'
        : !canReview ? pt ? 'Aguarda a leitura do saldo' : 'Waiting for balance'
        : pt ? 'Revisão necessária' : 'Review required';
      const chosen = selected === i;
      const duplicate = pt ? 'Duplicar seleção' : 'Duplicate selection', remove = pt ? 'Excluir' : 'Delete';
      return createPortal(<article className={`flow-card composer-card ph-no-capture ${entry.card}${chosen ? ' active' : ''}`}
        data-execution={executing ? visual : undefined} aria-current={i === cursor ? 'step' : undefined}
        onFocusCapture={() => setSelected(i)} onPointerDownCapture={() => setSelected(i)}>
        {/* The badge repeats the status line below for the eyes; that line is what assistive technology reads. */}
        {executing && <span className={entry.badge} aria-hidden="true"><CanvasExecutionBadge execution={{ visual, phase: null, text: { key: status, args: [] } }}/></span>}
        <div className="composer-card-head">
          <strong className="composer-action-title"><span className="composer-step-number">{i+1}</span><span className="composer-step-dot">. </span>
            <span className="composer-action-name">{label(action)}</span><ActionIcon action={action === 'deposit' ? 'supply' : action === 'payroll' ? 'batch' : action}/></strong>
          <span className="composer-metadata"><span className="composer-chain">Cloak · Solana</span></span>
          {chosen && mutable && <div className="composer-head-tools nodrag nopan" onClick={event => event.stopPropagation()}>
            <div className="canvas-utility-tools" role="toolbar" aria-label={pt ? 'Ações da etapa selecionada' : 'Selected step actions'}>
              <button type="button" aria-label={duplicate} title={duplicate} disabled={!canAdd}
                onClick={() => insert({ action, fields: { ...fields } }, i+1)}><Icon>{paths.copy}</Icon></button>
              <button type="button" className="canvas-selection-delete" aria-label={remove} title={remove} disabled={!!required && !i}
                onClick={() => removeSelected(i)}><Icon>{paths.trash}</Icon></button>
            </div>
          </div>}
        </div>
        <span role="status" className={styles.note}>{status}</span>
        {i < cursor && fields.amount && <strong>{fields.amount} {fields.asset}</strong>}
        {(i >= cursor || i === kept) && <div className={`nodrag nopan ${entry.fields}`} hidden={i < cursor || undefined}>{editor}</div>}
      </article>, host, slot + '-' + i);
    })}
  </div>;
  if (!project || !chat) return controls;
  // P07, P08: the start screen only before anything was asked or drafted and while the Canvas is closed; then the conversation layout.
  return <>
    {!inline && controls}
    {createPortal(<PrivateChat messages={messages} send={send} disabled={claiming || saving} landing={landing}>
      {inline && steps.length > 0 ? <div className={`copilot-after ${entry.drafts}`} aria-live="off">{controls}</div> : inline ? controls : null}
    </PrivateChat>, chat)}
  </>;
}

export default function PrivateCanvasTools({ source, execution, project }: { project: Project; source: Parameters<typeof publicPrefix>[0]; execution: CanvasExecution | null }) {
  const { language } = useLocale(), { session } = useJupiter(), view = useCloak();
  const wallet = session?.account.address ?? null, eligible = useCloakEligibility(wallet);
  if (!eligible || !wallet || view.address !== wallet) return null;
  return <PrivateSteps project={project} prefix={publicPrefix(source)} execution={execution}
    key={eligible.scope + ':' + wallet} editable language={language} wallet={wallet}/>;
}
