// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useState } from 'react';
import { cloakAccountFor, refreshCloak, useCloak } from '../privacy/holder';
import { journalRemote } from '../privacy/journal-sync';
import type { PrivateSchedule, PrivateRow, PrivateCommand } from '../automations/private-schedules';
import type { CloakSeed } from '../domain/cloak-intent';
import { useJupiter } from '../state/jupiter-store';
import { OperationComposer, BatchComposer, UnlockButton, useCloakEligibility, CloakFailure, notEligible } from './private-balance';
import styles from './page.module.css';

type Language = 'EN' | 'PT';
type Item = { row: PrivateRow; seed: CloakSeed };
const name = (id: string) => 'private-schedule-v1:' + id;
const WEEKDAYS = { EN: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'], PT: ['segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado', 'domingo'] } as const;
const newId = () => 'pvs_' + Array.from(crypto.getRandomValues(new Uint8Array(26)), n => 'abcdefghijklmnopqrstuvwxyz234567'[n % 32]).join('');

export function ScheduleButton({ seed, language, expanded = false, edit }: { edit?: PrivateRow; expanded?: boolean; seed: CloakSeed; language: Language }) {
  const view = useCloak(), pt = language === 'PT';
  const [frequency, setFrequency] = useState<PrivateSchedule['frequency']>(edit?.frequency ?? seed.frequency ?? 'MONTHLY'), [time, setTime] = useState(edit?.local_time ?? '09:00'), [day, setDay] = useState(edit?.monthday ?? edit?.weekday ?? 1);
  const [status, setStatus] = useState(''), [busy,setBusy] = useState(false);
  const [minimum, setMinimum] = useState('');
  const timezone = edit?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (view.journalMode !== 'account' || seed.kind === 'deposit' || seed.kind === 'balance') return null;
  async function create() {
    setBusy(true);
    try {
      const account = cloakAccountFor(view.address!), id = newId();
      if (!account) throw new Error();
      const cadence = { frequency, timezone, local_time: time,
        weekday: frequency === 'WEEKLY' ? day : null, monthday: frequency === 'MONTHLY' ? day : null };
      const command: PrivateCommand = edit ? { op: 'reschedule', id: edit.schedule_id, cadence } :
        { op: 'create', id, cadence, sealed: await account.sealing.seal(name(id), JSON.stringify(seed.kind === 'swap' && minimum ? { ...seed, minimum } : seed)) };
      account.check();
      if (!await journalRemote(account.accountId)<boolean>({ op: 'schedule', command })) throw new Error();
      setStatus(pt ? 'Agendamento salvo.' : 'Schedule saved.');
      window.dispatchEvent(new Event('private-schedules'));
    } catch { setStatus(pt ? 'Não foi possível salvar o agendamento.' : 'Could not save the schedule.'); }
    finally { setBusy(false); }
  }
  const validDay = frequency === 'DAILY' || Number.isInteger(day) && day >= 1 && day <= (frequency === 'MONTHLY' ? 28 : 7);
  const unchanged = !!edit && frequency === edit.frequency && time === edit.local_time && (frequency === 'DAILY' || day === (edit.monthday ?? edit.weekday));
  return <details className={styles.privateFields} open={expanded}><summary className={styles.link}>{edit ? pt ? 'Editar agendamento' : 'Edit schedule' : pt ? 'Agendar para aprovação' : 'Schedule for approval'}</summary>
    <p className={styles.note}>{pt ? 'Cada pagamento precisa da sua revisão e assinatura na data marcada. Você tem 6 horas antes de o lembrete expirar.' : 'Each payment needs your review and signature when it is due. You have 6 hours before that reminder expires.'}</p>
    {edit && <p className={styles.note}>{pt ? 'Salvar dispensa a revisão pendente. Os valores e destinatários permanecem iguais.' : 'Saving dismisses any pending review. Amounts and recipients stay the same.'}</p>}
    <div className={styles.headActions}>
    {!edit && seed.kind === 'swap' && <label>{pt ? 'Recebimento mínimo na revisão (opcional)' : 'Minimum received at review (optional)'} {seed.output}
      <input className={styles.select} inputMode="decimal" value={minimum} onChange={e => setMinimum(e.target.value)}/></label>}
    <select className={styles.select} aria-label={pt ? 'Frequência' : 'Frequency'} value={frequency} onChange={e => { setFrequency(e.target.value as typeof frequency); setDay(1); }}>
      <option value="DAILY">{pt ? 'Diário' : 'Daily'}</option><option value="WEEKLY">{pt ? 'Semanal' : 'Weekly'}</option><option value="MONTHLY">{pt ? 'Mensal' : 'Monthly'}</option>
    </select>
    {frequency === 'MONTHLY' && <label>{pt ? 'Dia do mês (1–28)' : 'Day of month (1–28)'}{' '}
      <input className={styles.select} type="number" min={1} max={28} value={Number.isNaN(day) ? '' : day} onChange={e => setDay(e.target.valueAsNumber)}/></label>}
    {frequency === 'WEEKLY' && <select className={styles.select} aria-label={pt ? 'Dia da semana' : 'Day of week'} value={day} onChange={e => setDay(Number(e.target.value))}>
      {WEEKDAYS[pt ? 'PT' : 'EN'].map((name, index) => <option key={name} value={index + 1}>{name}</option>)}</select>}
    <label>{pt ? 'Horário' : 'Time'} ({timezone}){' '}<input className={styles.select} type="time" value={time} onChange={e => setTime(e.target.value)}/></label>
    <button className={styles.outline} type="button" disabled={busy || !time || !validDay || unchanged || !edit && ((seed.kind === 'swap' && !!minimum && !/^\d+(\.\d{1,6})?$/.test(minimum)) || !(seed.kind === 'batch' ? seed.lines : seed.amount) || ((seed.kind === 'transfer' || seed.kind === 'withdraw') && !seed.recipient))} onClick={() => void create()}>{edit ? pt ? 'Salvar' : 'Save' : pt ? 'Agendar' : 'Schedule'}</button>
    <span role="status" className={styles.note}>{status}</span>
    </div>
  </details>;
}

export function PrivateSchedules({ language }: { language: Language }) {
  const view = useCloak(), pt = language === 'PT', account = view.address && cloakAccountFor(view.address);
  const [items,setItems] = useState<Item[]>([]), [selected,setSelected] = useState<Item | null>(null), [failed,setFailed] = useState(false);
  useEffect(() => {
    if (!account || account.journalMode !== 'account') return;
    let live = true;
    async function load(returning = false) {
      if (!account) return;
      try {
        const rows = await journalRemote(account.accountId)<PrivateRow[]>({ op: 'schedule', command: { op: 'list' } });
        const next: Item[] = [];
        for (const row of rows) {
          try { next.push({ row, seed: JSON.parse(await account.sealing.open(name(row.schedule_id), row.sealed)) as CloakSeed }); }
          catch { /* Other wallet. */ }
        }
        if (live) {
          setItems(next); setFailed(false);
          // A review stays open while its run is still pending (or was just authorized by this review). A run that was dismissed,
          // expired or replaced by a new schedule closes it: authorizing it could only fail.
          setSelected(open => {
            const row = open && next.find(item => item.row.schedule_id === open.row.schedule_id)?.row;
            return open && row && ['PENDING', 'AUTHORIZED'].includes(row.occurrence ?? '') && row.due_at?.getTime() === open.row.due_at?.getTime() ? open : null;
          });
        }
      // The read of a return may come before the network does: what is shown stays, and the next minute's read tells.
      } catch { if (live && !returning) setFailed(true); }
    }
    void load();
    // BUILD-FLOFI-INFRA-HARDENING-001 (P06): a hidden page reads and unseals nothing; it reads at once when it is seen again.
    const visible = () => document.visibilityState === 'visible', seen = () => { if (visible()) void load(true); }, saved = () => { void load(); };
    const timer = setInterval(() => { if (visible()) void load(); }, 60000);
    document.addEventListener('visibilitychange', seen);
    window.addEventListener('private-schedules',saved);
    return () => { live = false; clearInterval(timer); document.removeEventListener('visibilitychange', seen); window.removeEventListener('private-schedules',saved); };
  },[account]);
  if (!account || account.journalMode !== 'account') return null;
  async function apply(command: PrivateCommand) {
    if (!account) throw new Error();
    account.check();
    const ok = await journalRemote(account.accountId)<boolean | string>({ op: 'schedule', command });
    if (!ok) throw new Error(command.op === 'authorize' ? 'CLOAK_SCHEDULED_RUN_CLOSED' : 'CLOAK_REVIEW_EXPIRED');
    if (command.op !== 'authorize') setSelected(null);
    window.dispatchEvent(new Event('private-schedules'));
    return ok;
  }
  // The run is authorized before the payment is recorded. If that payment then provably sent nothing ("Not executed"), the run is
  // offered again within its window (the returned function): a declined wallet prompt does not use the period up.
  const authorize = async () => {
    if (!selected) throw new Error('CLOAK_SCHEDULED_RUN_CLOSED');
    const run = { id: selected.row.schedule_id, due: selected.row.due_at!.toISOString() };
    const attempt = await apply({ op: 'authorize', ...run });
    if (typeof attempt !== 'string') throw new Error('CLOAK_SCHEDULED_RUN_CLOSED');
    return async () => { if (await journalRemote(account.accountId)<boolean>({ op: 'schedule', command: { op: 'release', attempt, ...run } })) window.dispatchEvent(new Event('private-schedules')); };
  };
  const labels: Record<string, string> = pt ? {
    transfer: 'Transferência', withdraw: 'Saque', swap: 'Troca', batch: 'Lote', DAILY: 'Diário', WEEKLY: 'Semanal', MONTHLY: 'Mensal',
    ACTIVE: 'Ativo', PAUSED: 'Pausado', CANCELLED: 'Cancelado', EXPIRED: 'Expirado', DISMISSED: 'Dispensado', PENDING: 'Aguardando sua revisão',
  } : { transfer: 'Transfer', withdraw: 'Withdrawal', swap: 'Swap', batch: 'Batch', DAILY: 'Daily', WEEKLY: 'Weekly', MONTHLY: 'Monthly',
    ACTIVE: 'Active', PAUSED: 'Paused', CANCELLED: 'Cancelled', EXPIRED: 'Expired', DISMISSED: 'Dismissed', PENDING: 'Awaiting your review' };
  labels.AUTHORIZED = pt ? 'Autorizado' : 'Authorized';
  const date = (value: Date) => value.toLocaleString(pt ? 'pt-BR' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' });
  const when = (row: PrivateRow) => row.frequency === 'WEEKLY' && row.weekday ? ' · ' + WEEKDAYS[pt ? 'PT' : 'EN'][row.weekday - 1]
    : row.frequency === 'MONTHLY' && row.monthday ? ' · ' + (pt ? 'dia ' : 'day ') + row.monthday : '';
  return <section className={styles.panelBody}>
    <h3 className={styles.panelTitle}>{pt ? 'Pagamentos agendados' : 'Scheduled payments'}</h3>
    {failed && <p role="alert" className={styles.note}>{pt ? 'Não foi possível atualizar os agendamentos.' : 'Could not update your schedules.'}{' '}
      <button type="button" className={styles.link} onClick={() => window.dispatchEvent(new Event('private-schedules'))}>{pt ? 'Tentar de novo' : 'Try again'}</button></p>}
    {!failed && !items.length && <p className={styles.note}>{pt ? 'Nenhum pagamento privado agendado.' : 'No scheduled private payments.'}</p>}
    {items.map(item => {
      const { row,seed } = item, id = row.schedule_id;
      return <div key={id} className={styles.privateRow}>
        <span>{labels[seed.kind]} · {seed.kind === 'batch' ? '' : `${seed.amount ?? ''} `}{seed.asset} · {labels[row.frequency]}{when(row)} · {row.local_time} ({row.timezone}) · {labels[row.state]}
          {row.occurrence && <> · {row.occurrence === 'AUTHORIZED' ? pt ? 'Autorizado. Veja o resultado no histórico privado.' : 'Authorized. See the result in private history.' : labels[row.occurrence]}</>}</span>
        {row.next_due_at && <span className={styles.note}>{pt ? 'Próximo lembrete' : 'Next reminder'} · {date(row.next_due_at)}</span>}
        {row.due_at && row.occurrence === 'PENDING' && <span className={styles.note}>{pt ? 'Expira' : 'Expires'} · {date(new Date(row.due_at.getTime()+21600000))}</span>}
        <details className={styles.privateFields}><summary className={styles.link}>{pt ? 'Detalhes' : 'Details'}</summary><pre className={styles.monoLine}>{seed.amount} {seed.asset} {seed.recipient} {seed.lines}</pre>
          <ul className={styles.note}>{row.history.map(run => <li key={run.due}>{date(new Date(run.due))} · {labels[run.state]}</li>)}</ul>
        </details>
        <div className={styles.headActions}>
        {row.state === 'CANCELLED' && <button type="button" className={styles.outline} onClick={() => void apply({ op: 'delete', id }).catch(() => setFailed(true))}>
          {pt ? 'Excluir agendamento e histórico' : 'Delete schedule and history'}</button>}
        {row.occurrence === 'PENDING' && <><button type="button" className={styles.primary} onClick={() => setSelected(item)}>{pt ? 'Revisar' : 'Review'}</button>
          <button type="button" className={styles.outline} onClick={() => void apply({ op: 'dismiss', id, due: row.due_at!.toISOString() }).catch(() => setFailed(true))}>{pt ? 'Dispensar' : 'Dismiss'}</button></>}
        {['ACTIVE','PAUSED'].includes(row.state) && <>
          <button type="button" className={styles.outline} onClick={() => void apply({ op: row.state === 'ACTIVE' ? 'pause' : 'resume', id }).catch(() => setFailed(true))}>
            {row.state === 'ACTIVE' ? pt ? 'Pausar' : 'Pause' : pt ? 'Retomar' : 'Resume'}</button>
          <button type="button" className={styles.outline} onClick={() => void apply({ op: 'cancel', id }).catch(() => setFailed(true))}>{pt ? 'Cancelar agendamento' : 'Cancel schedule'}</button></>}
        </div>
        {['ACTIVE','PAUSED'].includes(row.state) && <ScheduleButton seed={seed} language={language} edit={row}/>}
      </div>;
    })}
    {selected && <div key={selected.row.schedule_id + selected.row.due_at}>
      {selected.seed.kind === 'batch' ? <BatchComposer language={language} expanded initialEqual={selected.seed.amount ?? ''} initialLines={selected.seed.lines ?? ''} initialAsset={selected.seed.asset ?? 'USDC'} beforeSign={authorize}/>
        : selected.seed.kind !== 'balance' && <OperationComposer language={language} wallet={account.address} initial={{ ...selected.seed, scheduled: false, kind: selected.seed.kind }} beforeSign={authorize}/>}
    </div>}
  </section>;
}

export default function PrivateAutomationPanel({ language }: { language: Language }) {
  const { session } = useJupiter(), view = useCloak(), pt = language === 'PT';
  const address = session?.account.address ?? null, eligible = useCloakEligibility(address);
  if (!eligible || !address) return <p className={styles.note}>{notEligible(pt)}</p>;
  return <section className={styles.panel} key={address + eligible.scope}>
    <div className={styles.panelBody}>
      <p className={styles.note}>{pt ? 'Um agendamento é um lembrete: quando o pagamento vence, ele aparece aqui por seis horas para você revisar e assinar na carteira. Nada é enviado sem isso. Com o Telegram vinculado à sua conta FloFi, você também recebe um aviso; o Telegram vê que há uma revisão pendente, não os detalhes. O FloFi guarda a frequência, o dia, o horário e o fuso; valores e destinatários ficam criptografados.'
        : 'A schedule is a reminder: when a payment is due it appears here for six hours for you to review and sign in your wallet. Nothing is sent without that. With Telegram linked to your FloFi account you also get a notice; Telegram sees that a review is pending, not its details. FloFi keeps the frequency, day, time and time zone; amounts and recipients stay encrypted.'}</p>
      {view.code && <CloakFailure code={view.code} language={language}/>}
      {view.address !== address && <UnlockButton language={language} unlock={eligible.unlock}/>}
      {view.address === address && view.code && <button type="button" className={styles.outline} disabled={view.status === 'refreshing'} onClick={() => void refreshCloak()}>{pt ? 'Atualizar' : 'Refresh'}</button>}
      {view.address === address && view.journalMode !== 'account' && <p className={styles.note}>{pt ? 'Agendamentos precisam do histórico privado salvo na sua conta FloFi, indisponível agora.' : 'Schedules need your private history saved to your FloFi account, which is unavailable right now.'}</p>}
    </div>
    {view.address !== address || view.journalMode !== 'account' ? null : <>
        <PrivateSchedules language={language}/>
        <details className={styles.panelBody}><summary className={styles.link}>{pt ? 'Novo pagamento agendado' : 'New scheduled payment'}</summary>
          <OperationComposer language={language} wallet={address} initial={{ kind: 'transfer', scheduled: true }}/>
          <BatchComposer language={language} scheduleOnly/>
        </details>
      </>}
  </section>;
}
