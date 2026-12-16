// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useState } from 'react';
import { cloakAccountFor, useCloak } from '../privacy/holder';
import { journalRemote } from '../privacy/journal-sync';
import type { PrivateSchedule, PrivateRow, PrivateCommand } from '../automations/private-schedules';
import type { CloakSeed } from '../domain/cloak-intent';
import { OperationComposer, BatchComposer } from './private-balance';
import styles from './page.module.css';

type Language = 'EN' | 'PT';
type Item = { row: PrivateRow; seed: CloakSeed };
const name = (id: string) => 'private-schedule-v1:' + id;
const newId = () => 'pvs_' + Array.from(crypto.getRandomValues(new Uint8Array(26)), n => 'abcdefghijklmnopqrstuvwxyz234567'[n % 32]).join('');

export function ScheduleButton({ seed, language, expanded = false }: { expanded?: boolean; seed: CloakSeed; language: Language }) {
  const view = useCloak(), pt = language === 'PT';
  const [frequency, setFrequency] = useState<PrivateSchedule['frequency']>('MONTHLY'), [time, setTime] = useState('09:00'), [day, setDay] = useState(1);
  const [status, setStatus] = useState(''), [busy,setBusy] = useState(false);
  const [minimum, setMinimum] = useState('');
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (view.journalMode !== 'account' || seed.kind === 'deposit' || seed.kind === 'balance') return null;
  async function create() {
    setBusy(true);
    try {
      const account = cloakAccountFor(view.address!), id = newId();
      if (!account) throw new Error();
      const sealed = await account.sealing.seal(name(id), JSON.stringify(seed.kind === 'swap' && minimum ? { ...seed, minimum } : seed));
      account.check();
      await journalRemote(account.accountId)({ op: 'schedule', command: { op: 'create', id, sealed, cadence: { frequency, timezone, local_time: time,
        weekday: frequency === 'WEEKLY' ? day : null, monthday: frequency === 'MONTHLY' ? day : null } } });
      setStatus(pt ? 'Agendamento salvo.' : 'Schedule saved.');
      window.dispatchEvent(new Event('private-schedules'));
    } catch { setStatus(pt ? 'Não foi possível agendar.' : 'Could not save schedule.'); }
    finally { setBusy(false); }
  }
  return <details open={expanded}><summary>{pt ? 'Agendar para aprovação' : 'Schedule for approval'}</summary>
    <p>{pt ? 'Cada execução requer nova revisão e assinatura. O pedido expira em 6 horas.' : 'Each run requires a fresh review and signature. Requests expire in 6 hours.'}</p>
    {seed.kind === 'swap' && <label>{pt ? 'Recebimento mínimo na revisão (opcional)' : 'Minimum received at review (optional)'} {seed.output}
      <input inputMode="decimal" value={minimum} onChange={e => setMinimum(e.target.value)}/></label>}
    <select aria-label={pt ? 'Frequência' : 'Frequency'} value={frequency} onChange={e => { setFrequency(e.target.value as typeof frequency); setDay(1); }}>
      <option value="DAILY">{pt ? 'Diário' : 'Daily'}</option><option value="WEEKLY">{pt ? 'Semanal' : 'Weekly'}</option><option value="MONTHLY">{pt ? 'Mensal' : 'Monthly'}</option>
    </select>
    {frequency !== 'DAILY' && <label>{frequency === 'MONTHLY' ? pt ? 'Dia (1–28)' : 'Day (1–28)' : pt ? 'Dia (segunda = 1)' : 'Day (Monday = 1)'}
      <input type="number" min={1} max={frequency === 'MONTHLY' ? 28 : 7} value={day} onChange={e => setDay(e.target.valueAsNumber)}/></label>}
    <label>{timezone}<input type="time" value={time} onChange={e => setTime(e.target.value)}/></label>
    <button className={styles.outline} type="button" disabled={busy || (seed.kind === 'swap' && !!minimum && !/^\d+(\.\d{1,6})?$/.test(minimum)) || !(seed.kind === 'batch' ? seed.lines : seed.amount) || ((seed.kind === 'transfer' || seed.kind === 'withdraw') && !seed.recipient)} onClick={() => void create()}>{pt ? 'Agendar' : 'Schedule'}</button>
    <span role="status">{status}</span>
  </details>;
}

export function PrivateSchedules({ language }: { language: Language }) {
  const view = useCloak(), pt = language === 'PT', account = view.address && cloakAccountFor(view.address);
  const [items,setItems] = useState<Item[]>([]), [selected,setSelected] = useState<Item | null>(null), [failed,setFailed] = useState(false);
  useEffect(() => {
    if (!account || account.journalMode !== 'account') return;
    let live = true;
    async function load() {
      if (!account) return;
      try {
        const rows = await journalRemote(account.accountId)<PrivateRow[]>({ op: 'schedule', command: { op: 'list' } });
        const next: Item[] = [];
        for (const row of rows) {
          try { next.push({ row, seed: JSON.parse(await account.sealing.open(name(row.schedule_id), row.sealed)) as CloakSeed }); }
          catch { /* Other wallet. */ }
        }
        if (live) setItems(next);
      } catch { if (live) setFailed(true); }
    }
    void load();
    const timer = setInterval(load, 60000);
    window.addEventListener('private-schedules',load);
    return () => { live = false; clearInterval(timer); window.removeEventListener('private-schedules',load); };
  },[account]);
  if (!account || account.journalMode !== 'account') return null;
  async function apply(command: PrivateCommand) {
    if (!account) throw new Error();
    account.check();
    const ok = await journalRemote(account.accountId)<boolean>({ op: 'schedule', command });
    if (!ok) throw new Error('CLOAK_REVIEW_EXPIRED');
    if (command.op !== 'authorize') setSelected(null);
    window.dispatchEvent(new Event('private-schedules'));
  }
  const authorize = async () => {
    if (!selected) throw new Error('CLOAK_REVIEW_EXPIRED');
    await apply({ op: 'authorize', id: selected.row.schedule_id, due: selected.row.due_at!.toISOString() });
  };
  const labels: Record<string, string> = pt ? {
    transfer: 'Transferência', withdraw: 'Saque', swap: 'Troca', batch: 'Lote', DAILY: 'Diário', WEEKLY: 'Semanal', MONTHLY: 'Mensal',
    ACTIVE: 'Ativa', PAUSED: 'Em pausa', CANCELLED: 'Cancelada', EXPIRED: 'Expirada', DISMISSED: 'Dispensada', PENDING: 'Aguardando assinatura',
  } : { transfer: 'Transfer', withdraw: 'Withdrawal', swap: 'Swap', batch: 'Batch', DAILY: 'Daily', WEEKLY: 'Weekly', MONTHLY: 'Monthly',
    ACTIVE: 'Active', PAUSED: 'Paused', CANCELLED: 'Cancelled', EXPIRED: 'Expired', DISMISSED: 'Dismissed', PENDING: 'Awaiting signature' };
  labels.AUTHORIZED = pt ? 'Revisão utilizada' : 'Review consumed';
  const date = (value: Date) => value.toLocaleString(pt ? 'pt-PT' : 'en-GB');
  return <section className={styles.panelBody}>
    <h3>{pt ? 'Automações privadas' : 'Private automations'}</h3>
    {failed && <p role="alert">{pt ? 'Atualize para confirmar o estado.' : 'Refresh to confirm status.'}</p>}
    {items.map(item => {
      const { row,seed } = item, id = row.schedule_id;
      return <div key={id} className={styles.headActions}>
        <span>{labels[seed.kind]} · {seed.asset} · {labels[row.frequency]} {row.monthday ?? row.weekday} · {row.local_time} {row.timezone} · {labels[row.state]} · {row.occurrence === 'AUTHORIZED' ? pt ? 'Revisão utilizada. Consulte o histórico.' : 'Review consumed. Check history.' : row.occurrence && labels[row.occurrence]}</span>
        {row.next_due_at && <span>{pt ? 'Próxima' : 'Next'} · {date(row.next_due_at)}</span>}
        {row.due_at && row.occurrence === 'PENDING' && <span>{pt ? 'Expira' : 'Expires'} · {date(new Date(row.due_at.getTime()+21600000))}</span>}
        <details><summary>{pt ? 'Detalhes' : 'Details'}</summary><pre>{seed.amount} {seed.asset} {seed.recipient} {seed.lines}</pre>
          <ul>{row.history.map(run => <li key={run.due}>{date(new Date(run.due))} · {labels[run.state]}</li>)}</ul>
        </details>
        {row.state === 'CANCELLED' && <button type="button" onClick={() => void apply({ op: 'delete', id }).catch(() => setFailed(true))}>
          {pt ? 'Excluir agendamento e histórico' : 'Delete schedule and history'}</button>}
        {row.occurrence === 'PENDING' && <><button type="button" className={styles.primary} onClick={() => setSelected(item)}>{pt ? 'Revisar' : 'Review'}</button>
          <button type="button" onClick={() => void apply({ op: 'dismiss', id, due: row.due_at!.toISOString() }).catch(() => setFailed(true))}>{pt ? 'Dispensar' : 'Dismiss'}</button></>}
        {['ACTIVE','PAUSED'].includes(row.state) && <>
          <button type="button" onClick={() => void apply({ op: row.state === 'ACTIVE' ? 'pause' : 'resume', id }).catch(() => setFailed(true))}>
            {row.state === 'ACTIVE' ? pt ? 'Pausar' : 'Pause' : pt ? 'Retomar' : 'Resume'}</button>
          <button type="button" onClick={() => void apply({ op: 'cancel', id }).catch(() => setFailed(true))}>{pt ? 'Cancelar' : 'Cancel'}</button></>}
      </div>;
    })}
    {selected && <div key={selected.row.schedule_id + selected.row.due_at}>
      {selected.seed.kind === 'batch' ? <BatchComposer language={language} expanded initialEqual={selected.seed.amount ?? ''} initialLines={selected.seed.lines ?? ''} initialAsset={selected.seed.asset ?? 'USDC'} beforeSign={authorize}/>
        : selected.seed.kind !== 'balance' && <OperationComposer language={language} wallet={account.address} initial={{ ...selected.seed, kind: selected.seed.kind }} beforeSign={authorize}/>}
    </div>}
  </section>;
}
