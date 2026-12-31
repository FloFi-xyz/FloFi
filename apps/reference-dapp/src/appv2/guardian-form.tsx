// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P10, P11): the one form of a Guardian, for a new one and for a saved one, on the Agents page and inside a position of the Portfolio. It starts filled in with
 * FloFi's starting point, every value of it can be changed, and beside them stand the condition in words and what the wallet's own figures say of it now.
 *
 * It names nothing by hand: a wallet, a position and a coin come from the server's own reads (`guardian-draft.ts`). It saves through `guardians.change`, wallet by wallet, and what a wallet
 * refused is said with that wallet's name while the form stays as it is. It signs, approves and sends nothing.
 */
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createGuardian, editGuardian } from '../app/guardian-action';
import { previewGuardianNow } from '../app/guardian-reads';
import type { ConditionPreviewResult } from '../app/api/automations/preview/route';
import { durationText, networkName } from '../automations/expression';
import { GUARDIAN_LIMITS, GUARDIAN_MODES, GUARDIAN_TARGET, guardianMetricText, guardianText, guardianTypeText, readGuardianExpression, type GuardianMetric, type GuardianRecipe } from '../automations/guardian';
import { changeProblems, guardianRefs, guardianSettings, refusalText, targetLine, valueLine, walletKey, type GuardianEntry, type GuardianSettings, type GuardianWallet } from '../domain/guardian-view';
import { COLLECT_BRIDGE_SIGNATURES } from '../domain/guardian-prepare-text';
import { shortAddress } from '../domain/wallet-portfolio';
import type { Language } from '../i18n/language';
import { useLocale } from '../i18n/locale';
import type { Guardians } from '../state/guardians';
import { addCondition, ANY_NETWORK, assetOptions, coinsFor, comparisonsOf, COOLDOWNS, ENTER_NUMBER, expressionOf, holdsFor, INTERVALS, marketChoice, metricsFor, newCondition, networksFor, newDraft, onAave, ownName, positionOf, readDraft, recipesFor, savedDraft,
  settled, snapshotOptions, typesFor, unitOf, withEvery, withType, type DraftComparison, type DraftCondition, type FormContext, type GuardianDraftForm, type WatchOption } from './guardian-draft';
import { GUARDIAN_MODE_LABELS, GUARDIAN_RECIPE_LABELS, guardianChanges, withLinkEdit, type GuardianLinkDraft, type GuardianLinkEdit } from '../domain/guardian-link';
import { editedDraft, linkedDraft, type LinkedDraft } from './guardian-link';
import type { PortfolioSnapshot } from '../domain/portfolio-snapshot';
import { Icon, paths } from './icons';
import { Dropdown, type DropdownOption } from './settings-select';
import { Waiting } from './waiting';
import page from './page.module.css';
import styles from './guardian-form.module.css';

const COMPARISON: Readonly<Record<DraftComparison, string>> = { LT: 'Below', LTE: 'At or below', GT: 'Above', GTE: 'At or above', RISE: 'Rises by more than', RISE_LEAST: 'Rises by at least', FALL: 'Falls by more than', FALL_LEAST: 'Falls by at least' };
const RANGES: Readonly<Partial<Record<DraftComparison, string>>> = { LT: 'Out of its price range', GTE: 'In its price range' };
const browserZone = (): string => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const problemText = (code: string, tr: (key: string) => string, language: Language) => code === ENTER_NUMBER ? tr('Enter a number.') : refusalText(code, language);

/** Typing settles for this long before the wallet is read again. */
export const PREVIEW_DEBOUNCE_MS = 700;
type Read = { readonly wallet: GuardianWallet; readonly result: ConditionPreviewResult };
/** What the condition finds in these wallets now. One wallet after the other: every read of a wallet shares the deployment's two places (`server/portfolio-admission.ts`). */
function useNow(settings: GuardianSettings | null, wallets: readonly GuardianWallet[]): { readonly asks: boolean; readonly reads: readonly Read[] | null } {
  // Only what changes the answer asks again: a name or an interval does not read the wallet.
  const key = settings && wallets.length ? JSON.stringify([settings.type, settings.scope, settings.expression.root, wallets.map(walletKey)]) : null, latest = useRef({ settings, wallets });
  latest.current = { settings, wallets };
  const [read, setRead] = useState<{ readonly key: string; readonly reads: readonly Read[] } | null>(null);
  useEffect(() => {
    if (!key) return;
    const stop = new AbortController(), timer = setTimeout(async () => {
      const { settings: asked, wallets: owners } = latest.current, reads: Read[] = [];
      for (const wallet of owners) {
        if (stop.signal.aborted) return;
        reads.push({ wallet, result: await previewGuardianNow(asked!, wallet, stop.signal).catch(() => ({ ok: false as const, code: 'AUTOMATION_UNAVAILABLE' })) });
      }
      if (!stop.signal.aborted) setRead({ key, reads });
    }, PREVIEW_DEBOUNCE_MS);
    return () => { stop.abort(); clearTimeout(timer); };
  }, [key]);
  return { asks: key !== null, reads: read?.key === key ? read.reads : null };
}
/** How many of the targets found now are listed: the rest are a number. */
const LISTED = 4;
/** What it finds now, as figures. A wallet that could not be read says why; nothing found is said as that. */
export function NowLine({ reads }: { reads: readonly Read[] }) {
  const { t: tr, language } = useLocale();
  const targets = reads.flatMap(({ result }) => result.ok ? result.value.guardian?.report?.targets ?? [] : []), refused = [...new Set(reads.flatMap(({ result }) => result.ok ? [] : [refusalText(result.code, language)]))];
  const left = reads.reduce((sum, { result }) => sum + (result.ok ? result.value.guardian?.report?.untracked ?? 0 : 0), 0) + Math.max(0, targets.length - LISTED);
  return <ul className={styles.now}>
    {targets.slice(0, LISTED).map(target => <li key={target.key}><span>{targetLine(target)}</span><strong>{valueLine(target, language)}</strong>{target.truth === 'TRUE' && <span className={page.pill} data-tone="attention">{tr('Met')}</span>}</li>)}
    {left > 0 && <li><span>{`+${left}`}</span></li>}
    {!targets.length && !refused.length && <li><span>{tr('Nothing found now')}</span></li>}
    {refused.map(text => <li key={text}><span>{text}</span></li>)}
  </ul>;
}

function Field({ label, children, problem, id, wide = false }: { label: string; children: ReactNode; problem?: string | null | undefined; id?: string | undefined; wide?: boolean }) {
  return <div className={styles.field} data-wide={wide || undefined}><span className={styles.label} aria-hidden="true">{label}</span>{children}{problem && <span id={id} className={styles.problem}>{problem}</span>}</div>;
}
/** Several of a few, or none of them for all. Native checkboxes: the keyboard and a screen reader find what they know. */
function Several({ label, all, options, chosen, onChange, disabled }: { label: string; /** What none chosen means. */ all: string | null; options: readonly { readonly key: string; readonly label: string; readonly title?: string }[]; chosen: readonly string[]; onChange(next: readonly string[]): void; disabled: boolean }) {
  return <fieldset className={styles.several} disabled={disabled}><legend className={styles.label}>{label}{all && !chosen.length && <> · {all}</>}</legend>
    <div className={styles.chips}>{options.map(option => <label key={option.key} className={styles.chip} title={option.title}>
      <input type="checkbox" checked={chosen.includes(option.key)} onChange={event => onChange(event.currentTarget.checked ? [...chosen, option.key] : chosen.filter(key => key !== option.key))}/><span>{option.label}</span></label>)}</div>
  </fieldset>;
}

export type GuardianFormProps = {
  readonly guardians: Pick<Guardians, 'view' | 'change' | 'busy'>;
  /** The saved Guardian being changed; absent: a new one. */ readonly entry?: GuardianEntry | undefined;
  /** The one position it is about, with what it can be watched for: nothing else is offered then. */ readonly position?: readonly WatchOption[] | undefined;
  /** The person's own snapshot, for a Guardian that is not about one position on screen. `failed`: it was read and did not answer. */ readonly snapshot?: PortfolioSnapshot | null | undefined; readonly failed?: boolean | undefined;
  /** The wallet on screen. */ readonly wallet?: GuardianWallet | null | undefined;
  /** What a link from Telegram or a connected app asked for (`guardian-link.ts`): a new Guardian, or what changes in the saved one. */ readonly link?: GuardianLinkDraft | GuardianLinkEdit | null | undefined;
  onClose(): void; onSaved(): void };
/** The start of a draft; null when a newer FloFi saved this Guardian. */
function startOf({ guardians, entry, position, snapshot = null, wallet = null, link = null }: GuardianFormProps): { readonly draft: GuardianDraftForm; readonly own: WatchOption | null; readonly open?: LinkedDraft['open'] } | null {
  const saved = entry ? savedDraft(entry) : null, settings = entry ? guardianSettings(entry) : null;
  if (entry) return saved && { draft: link && settings && !('scope' in link) ? editedDraft(saved.draft, settings, link) : saved.draft, own: saved.option };
  const context = contextOf(guardians, position, snapshot, null, entry);
  if (link && 'scope' in link) return { ...linkedDraft(newDraft(context, { type: link.type, wallet, timezone: browserZone() }), link, context), own: null };
  return { draft: newDraft(context, { position: position?.[0] ?? null, wallet, timezone: browserZone() }), own: null };
}
function contextOf(guardians: GuardianFormProps['guardians'], position: readonly WatchOption[] | undefined, snapshot: PortfolioSnapshot | null, own: WatchOption | null, entry: GuardianEntry | undefined): FormContext {
  const wallets: readonly GuardianWallet[] = entry ? entry.rules.map(rule => rule.owner) : position?.[0] ? [position[0].owner] : guardians.view?.wallets ?? [], listed = position ?? snapshotOptions(snapshot, wallets);
  return { metrics: guardians.view?.metrics ?? [], wallets, options: own && !listed.some(item => item.key === own.key) ? [own, ...listed] : listed };
}

export function GuardianForm(props: GuardianFormProps) {
  const { guardians, entry, position, snapshot = null, failed = false, onClose, onSaved } = props;
  const { t: tr, language } = useLocale(), id = useId();
  const [start] = useState(() => startOf(props)), [draft, setDraft] = useState<GuardianDraftForm | null>(start?.draft ?? null), [tried, setTried] = useState(false), [failure, setFailure] = useState<readonly string[]>([]);
  const form = useRef<HTMLFormElement>(null), here = useRef(true), proposal = useRef<{ readonly key: string; readonly id: string } | null>(null);
  // The rules as they were when the form opened: a change made elsewhere meanwhile is told first, and only an attempt after that takes the newer ones.
  const [opened] = useState(() => entry ? guardianRefs(entry, 'EDIT') : []), attempted = useRef(false);
  const context = useMemo(() => contextOf(guardians, position, snapshot, start?.own ?? null, entry), [guardians.view, position, snapshot, start, entry]);
  const read = draft ? readDraft(draft, context, language) : null, now = useNow(read?.ok ? read.settings : null, read?.ok ? read.wallets : []);
  useEffect(() => { here.current = true; form.current?.querySelector<HTMLElement>('h3')?.focus({ preventScroll: true }); return () => { here.current = false; }; }, []);
  if (!draft || !read) return <div className={styles.form}><p className={page.note} role="status">{refusalText('CONDITION_UNSUPPORTED', language)}</p>
    <div className={styles.actions}><button type="button" className={page.outline} onClick={onClose}>{tr('Close')}</button></div></div>;

  const change = (next: Partial<GuardianDraftForm>) => { setFailure([]); setDraft(value => value && settled({ ...value, ...next }, context)); };
  const condition = (at: string, next: Partial<DraftCondition>) => change({ conditions: draft.conditions.map(item => item.id === at ? { ...item, ...next } : item) });
  const recipe = (next: Partial<GuardianDraftForm['recipe']>) => change({ recipe: { ...draft.recipe, ...next } });
  const problem = (field: string) => tried && !read.ok && read.problems.has(field) ? problemText(read.problems.get(field)!, tr, language) : null;
  const { busy } = guardians, target = GUARDIAN_TARGET[draft.type], one = positionOf(draft, context), owners = context.wallets.filter(wallet => draft.wallets.includes(walletKey(wallet)));
  const kinds = typesFor(context, Boolean(position)), choices = target === 'ASSET' ? [] : context.options.filter(item => item.types.includes(draft.type)), networks = networksFor(draft.type, owners);
  const linked = owners.some(owner => guardians.view?.wallets.some(wallet => walletKey(wallet) === walletKey(owner) && wallet.telegram)), said = readGuardianExpression(expressionOf(draft), draft.type);
  const walletName = (wallet: GuardianWallet) => `${wallet.namespace === 'solana' ? 'Solana' : 'EVM'} · ${shortAddress(wallet.address)}`, everything = tr(target === 'ASSET' ? 'Whole wallet' : 'All positions');
  /** A list of times, and the saved one when it is another. */
  const times = (list: readonly number[], value: number, label: (item: number) => string = item => durationText(item, language)): DropdownOption[] => [...new Set([...list, value])].sort((a, b) => a - b).map(item => ({ value: String(item), label: label(item) }));
  const marks = (field: string) => problem(field) ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-${field}` } : {};
  const number = (field: string, name: string, value: string, set: (value: string) => void, unit: ReturnType<typeof unitOf> = 'NONE') => <span className={styles.number}>{unit === 'USD' && <span aria-hidden="true">$</span>}
    <input inputMode="decimal" autoComplete="off" maxLength={32} aria-label={name} value={value} disabled={busy} {...marks(field)} onChange={event => set(event.currentTarget.value)}/>
    {unit === 'PERCENT' ? <span aria-hidden="true">%</span> : unit === 'POINTS' ? <span>{tr('points')}</span> : null}</span>;
  // Opened by a link, it says what its button would change: whoever wrote the link may have told its owner of one setting and not of the others.
  const { link = null } = props, saved = entry && link && !('scope' in link) ? guardianSettings(entry) : null, changed = saved ? guardianChanges(saved, read.ok ? read.settings : withLinkEdit(saved, link as GuardianLinkEdit) ?? saved, language) : [];
  const metrics = metricsFor(draft, context), aave = onAave(draft, context), title = tr(entry ? 'Edit Guardian' : 'New Guardian');

  async function save(event: FormEvent) {
    event.preventDefault(); setTried(true);
    if (!draft || !read?.ok) { requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-problem] button, [data-problem] input')?.focus()); return; }
    if (busy) return;
    const { settings, wallets } = read, key = JSON.stringify(settings);
    // One act has one name: sent again after a failure it finds what was already made. Other settings are another Guardian.
    if (proposal.current?.key !== key) proposal.current = { key, id: crypto.randomUUID() };
    const { id: name } = proposal.current!, refs = attempted.current && entry ? guardianRefs(entry, 'EDIT') : opened;
    setFailure([]);
    const result = await guardians.change(() => entry ? editGuardian(refs, settings) : createGuardian(settings, wallets.map(({ namespace, address }) => ({ namespace, address })), name));
    if (!here.current) return;
    attempted.current = true;
    const problems = result.ok ? changeProblems(result.value, language) : [];
    if (result.ok && !problems.length) { onSaved(); return; }
    setFailure(result.ok ? problems.map(item => result.value.length > 1 ? `${item.wallet}: ${item.text}` : item.text) : [refusalText(result.code, language)]);
  }

  return <form ref={form} className={styles.form} aria-label={title} noValidate onSubmit={event => void save(event)}>
    <div className={styles.head}><h3 tabIndex={-1}>{title}</h3><button type="button" className={styles.close} aria-label={tr('Close')} onClick={onClose}><Icon size={16}>{paths.close}</Icon></button></div>
    {start?.open && <p className={page.note} role="status">{start.open === 'CONDITION_WALLET_NETWORK_MISMATCH' ? refusalText(start.open, language) : tr(start.open)}</p>}

    <div className={styles.grid}>
      <Field label={tr('Type')}>{entry || kinds.length < 2 ? <span className={styles.fixed}>{guardianTypeText(draft.type, language)}</span>
        : <Dropdown fill name={tr('Type')} disabled={busy} value={draft.type} options={kinds.map(kind => ({ value: kind, label: guardianTypeText(kind, language) }))}
          onChange={value => { setFailure([]); setDraft(current => current && withType(current, value as GuardianDraftForm['type'], context)); }}/>}</Field>
      <Field label={tr('What to watch')}>{position && choices.length === 1 && one ? <span className={styles.fixed}>{one.label}</span>
        : <span className={styles.with}><Dropdown fill name={tr('What to watch')} disabled={busy || target === 'ASSET'} value={draft.position ?? ''} onChange={value => change({ position: value || null })}
          options={[...position ? [] : [{ value: '', label: everything }], ...choices.map(item => ({ value: item.key, label: context.wallets.length > 1 ? `${item.label} · ${shortAddress(item.owner.address)}` : item.label }))]}/>
          {failed && !position && <span className={`${page.pill} ${styles.pill}`} title={tr('Your wallet could not be read now.')}>{tr('Partial')}</span>}</span>}</Field>
      <Field label={tr('Name')} problem={problem('name')} id={`${id}-name`} wide><input className={styles.text} aria-label={tr('Name')} maxLength={80} autoComplete="off" disabled={busy} value={draft.named ?? ownName(draft, context, language)} {...marks('name')}
        onChange={event => change({ named: event.currentTarget.value })}/></Field>
    </div>
    {!one && context.wallets.length > 1 && <div data-problem={problem('wallets') ? '' : undefined}><Several label={tr('Wallets')} all={null} disabled={busy || Boolean(entry)} chosen={draft.wallets} onChange={wallets => change({ wallets })}
      options={context.wallets.map(wallet => ({ key: walletKey(wallet), label: walletName(wallet), title: wallet.address }))}/>{problem('wallets') && <span className={styles.problem}>{problem('wallets')}</span>}</div>}
    {!one && networks.length > 1 && <Several label={tr('Networks')} all={tr('all')} disabled={busy} chosen={draft.networks} onChange={next => change({ networks: next })} options={networks.map(network => ({ key: network, label: networkName(network) }))}/>}
    {!one && (target !== 'POSITION' || draft.assets.length > 0) && (options => options.length > 0 && <Several label={tr('Assets')} all={tr('all')} disabled={busy} chosen={draft.assets} onChange={next => change({ assets: next })} options={options}/>)(assetOptions(draft.type, snapshot, owners, draft.assets))}

    <fieldset className={styles.part}><legend>{tr('Condition')}</legend>
      {draft.kept ? <div className={styles.kept}><button type="button" className={page.link} disabled={busy} onClick={() => setDraft(value => value && withType({ ...value, kept: null }, value.type, context))}>{tr('Start over')}</button></div>
        : <ul className={styles.conditions}>{draft.conditions.map((item, at) => { const name = tr('Condition {0}', at + 1), ranged = item.metric === 'IN_RANGE'; return <li key={item.id} role="group" aria-label={name}>
          <Dropdown fill name={tr('What to compare')} disabled={busy} value={item.metric} options={[...new Set<GuardianMetric>([...metrics, item.metric])].map(metric => ({ value: metric, label: capital(guardianMetricText(metric, language)) }))}
            onChange={value => change({ conditions: draft.conditions.map(other => other.id === item.id ? newCondition(item.id, value as GuardianMetric, aave, draft.type) : other) })}/>
          <Dropdown fill name={tr('Comparison')} disabled={busy} value={item.comparison} options={comparisonsOf(item).map(comparison => ({ value: comparison, label: tr(ranged ? RANGES[comparison]! : COMPARISON[comparison]) }))}
            onChange={value => condition(item.id, { comparison: value as DraftComparison })}/>
          {!ranged && number(item.id, `${name}: ${tr('Value')}`, item.value, value => condition(item.id, { value }), unitOf(item))}
          {draft.conditions.length > 1 && <button type="button" className={styles.close} aria-label={tr('Remove {0}', name)} disabled={busy} onClick={() => change({ conditions: draft.conditions.filter(other => other.id !== item.id) })}><Icon size={14}>{paths.close}</Icon></button>}
          {item.market && <span className={styles.markets}><Dropdown fill name={tr('Markets')} disabled={busy} value={marketChoice(item.market)} onChange={value => { if (value !== 'SOME') condition(item.id, { market: { ...item.market!, networks: value === 'ANY' ? ANY_NETWORK : [] } }); }}
            options={[{ value: 'HERE', label: tr('Same network') }, { value: 'ANY', label: tr('Any network') }, ...marketChoice(item.market) === 'SOME' ? [{ value: 'SOME', label: item.market.networks.map(networkName).join(', ') }] : []]}/>
            <span className={styles.label}>{tr('Minimum TVL (USD)')}</span>{number(item.id, tr('Minimum TVL (USD)'), item.market.minTvl, minTvl => condition(item.id, { market: { ...item.market!, minTvl } }), 'USD')}</span>}
          {problem(item.id) && <span id={`${id}-${item.id}`} className={styles.problem}>{problem(item.id)}</span>}
        </li>; })}</ul>}
      {!draft.kept && <div className={styles.row}>
        {draft.conditions.length > 1 && <Dropdown name={tr('How they combine')} disabled={busy} value={draft.any ? 'ANY' : 'ALL'} options={[{ value: 'ALL', label: tr('All of these') }, { value: 'ANY', label: tr('Any of these') }]} onChange={value => change({ any: value === 'ANY' })}/>}
        {draft.conditions.length < GUARDIAN_LIMITS.predicates && metrics.length > 1 && <button type="button" className={page.link} disabled={busy} onClick={() => setDraft(value => value && addCondition(value, context))}>{tr('Add a condition')}</button>}</div>}
      <div className={styles.grid}>
        {!draft.kept && <Field label={tr('For how long')}><Dropdown fill name={tr('For how long')} disabled={busy} value={String(draft.hold)} options={times(holdsFor(draft.every), draft.hold, item => item ? durationText(item, language) : tr('At once'))} onChange={value => change({ hold: Number(value) })}/></Field>}
        <Field label={tr('Check every')}><Dropdown fill name={tr('Check every')} disabled={busy} value={String(draft.every)} options={times(INTERVALS, draft.every)} onChange={value => { setFailure([]); setDraft(current => current && withEvery(current, Number(value))); }}/></Field>
      </div>
      {problem('condition') && <span className={styles.problem}>{problem('condition')}</span>}
      {/* The condition as the server will read it, and what it finds now. Its line is kept while a value is being typed, so nothing under it moves. */}
      <div className={styles.preview} role="group" aria-label={tr('Now')} aria-live="polite"><p>{said.ok ? `${capital(guardianText(said.expression, language, null, draft.timezone))}.` : '\u00a0'}</p>
        {now.reads ? <NowLine reads={now.reads}/> : <p className={styles.waiting}>{now.asks ? <Waiting>{tr('Reading the values now…')}</Waiting> : '\u00a0'}</p>}</div>
    </fieldset>

    <fieldset className={styles.part} data-problem={problem('recipe') ? '' : undefined}><legend>{tr('What it does')}</legend>
      <div className={styles.modes}>{GUARDIAN_MODES.filter(mode => mode !== 'PREPARE' || recipesFor(draft, context).length > 0).map(mode => <label key={mode} className={styles.chip}><input type="radio" name={`${id}-mode`} disabled={busy} checked={draft.mode === mode} onChange={() => change({ mode })}/><span>{tr(GUARDIAN_MODE_LABELS[mode])}</span></label>)}</div>
      {draft.mode === 'PREPARE' && <div className={styles.grid}>
        <Field label={tr('Workflow')} problem={problem('recipe')} id={`${id}-recipe`}><Dropdown fill name={tr('Workflow')} disabled={busy} value={draft.recipe.kind ?? ''} onChange={value => recipe({ kind: value as GuardianRecipe['kind'] || null })}
          options={[...draft.recipe.kind ? [] : [{ value: '', label: tr('Choose') }], ...recipesFor(draft, context).map(kind => ({ value: kind, label: tr(GUARDIAN_RECIPE_LABELS[kind]) }))]}/></Field>
        {(draft.recipe.kind === 'REPAY' || draft.recipe.kind === 'ADD_COLLATERAL') && <Field label={tr('Until')} problem={problem('goal')} id={`${id}-goal`}><span className={styles.with}>
          {aave ? <Dropdown fill name={tr('Until')} disabled={busy} value={draft.recipe.metric} options={(['HEALTH_FACTOR', 'LTV'] as const).map(metric => ({ value: metric, label: capital(guardianMetricText(metric, language)) }))} onChange={value => recipe({ metric: value as 'HEALTH_FACTOR' | 'LTV', goal: '' })}/>
            : <span className={styles.fixed}>{capital(guardianMetricText('LTV', language))}</span>}{number('goal', `${tr('Until')}: ${tr('Value')}`, draft.recipe.goal, goal => recipe({ goal }), draft.recipe.metric === 'LTV' ? 'PERCENT' : 'NONE')}</span></Field>}
        {draft.recipe.kind === 'REBALANCE' && <Field label={tr('New range')} problem={problem('width')} id={`${id}-width`}><span className={styles.with}>
          <Dropdown fill name={tr('New range')} disabled={busy} value={draft.recipe.wide ? 'PERCENT' : 'KEEP'} options={[{ value: 'KEEP', label: tr('Same width as now') }, { value: 'PERCENT', label: tr('Percent on each side') }]} onChange={value => recipe({ wide: value === 'PERCENT' })}/>
          {draft.recipe.wide && number('width', tr('Percent on each side'), draft.recipe.width, width => recipe({ width }), 'PERCENT')}</span></Field>}
        {draft.recipe.kind === 'CONVERT' && <Field label={tr('Into')}><Dropdown fill name={tr('Into')} disabled={busy} value={draft.recipe.coin} options={coinsFor(draft, context).map(coin => ({ value: coin, label: coin }))} onChange={coin => change({ to: null, recipe: { ...draft.recipe, coin: coin as 'USDC' | 'USDT' } })}/></Field>}
        {draft.recipe.kind === 'SUPPLY' && <Field label={tr('Keep in the wallet')} problem={problem('keep')} id={`${id}-keep`}>{number('keep', tr('Keep in the wallet'), draft.recipe.keep, keep => recipe({ keep }))}</Field>}
        {(draft.recipe.kind === 'REBALANCE' || draft.recipe.kind === 'CONVERT') && <Field label={tr('Max price difference')} problem={problem('slippage')} id={`${id}-slippage`}>{number('slippage', tr('Max price difference'), draft.recipe.slippage, slippage => recipe({ slippage }), 'PERCENT')}</Field>}
      </div>}
      {draft.mode === 'PREPARE' && draft.recipe.kind === 'COLLECT_BRIDGE' && <p className={styles.said}>{tr(COLLECT_BRIDGE_SIGNATURES)}</p>}
      {draft.mode !== 'MONITOR' && <div className={styles.grid}>
        <Field label={tr('Notify again after')}><Dropdown fill name={tr('Notify again after')} disabled={busy} value={String(draft.cooldown)} options={times(COOLDOWNS, draft.cooldown, item => item ? durationText(item, language) : tr('At once'))} onChange={value => change({ cooldown: Number(value) })}/></Field>
        <div className={styles.checks}><label><input type="checkbox" checked={draft.recovery} disabled={busy} onChange={event => change({ recovery: event.currentTarget.checked })}/> {tr('Tell me when it is over')}</label>
          {linked && <label><input type="checkbox" checked={draft.telegram} disabled={busy} onChange={event => change({ telegram: event.currentTarget.checked })}/> {tr('Also on Telegram')}</label>}</div>
      </div>}
    </fieldset>

    {changed.length > 0 && <ul className={styles.changes} aria-label={tr('Changes')}>{changed.map(({ label, was, now: next }) => <li key={label}><span>{label}: </span><span>{was} → <strong>{next}</strong></span></li>)}</ul>}
    {failure.length > 0 && <div role="alert" className={styles.failure}>{failure.map(text => <p key={text}>{text}</p>)}</div>}
    <div className={styles.actions}><button type="submit" className={page.primary} disabled={busy}>{tr(entry ? 'Save changes' : 'Create Guardian')}</button><button type="button" className={page.outline} disabled={busy} onClick={onClose}>{tr('Cancel')}</button></div>
  </form>;
}
