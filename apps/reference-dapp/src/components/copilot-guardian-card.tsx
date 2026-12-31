// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): the Guardian cards of the chat. What a message asked for is here with its values, and the button is the only thing that does it: the server verifies each
 * wallet, each version and each value again then (`app/guardian-action.ts`). A Guardian over several wallets can change in some and not in others, and each wallet says so.
 *
 * What is on screen is the owner's own and stays in the page. The list behind it is the one copy of the page (`state/guardians.ts`), so the Agents page and the Portfolio follow each change.
 */
import { useId, useRef, useState, type ReactNode } from 'react';
import { changeGuardian, createGuardian, editGuardian } from '../app/guardian-action';
import { targetAssetKey } from '../automations/allocation';
import { scheduleText } from '../automations/explain';
import { leavesOf } from '../automations/expression';
import { allocationWords, GUARDIAN_LIMITS, guardianText, type GuardianRecipe } from '../automations/guardian';
import type { GuardianChangeView } from '../automations/views';
import { draftWallets, guardianFields, inPortfolio, ontoSaved, recipesOffered, samePlace, symbolCounted, watchesPositions, withGuardianField, withGuardianMode, withPlace, withWallets, withWeights, type GuardianCard, type GuardianCardRecord, type GuardianChangeCard, type GuardianDraftCard,
  type GuardianEditCard, type GuardianField, type GuardianPickCard, type GuardianThen, type PortfolioScope } from '../domain/guardian-card';
import { guardianModeText } from '../domain/guardian-chat';
import { guardianChanges, guardianMarkets } from '../domain/guardian-link';
import { changeProblems, groupGuardians, guardianRefs, guardianSettings, refusalText, statusLabel, walletKey, type GuardianEntry, type GuardianSettings, type GuardianWallet } from '../domain/guardian-view';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { shortAddress } from '../domain/wallet-portfolio';
import { useLocale } from '../i18n/locale';
import { COLLECT_BRIDGE_SIGNATURES } from '../domain/guardian-prepare-text';
import { useGuardians, type GuardianChangeResult, type Guardians } from '../state/guardians';
import styles from './copilot-guardian-card.module.css';
import { WalletProof, type useWalletProof } from './wallet-proof';

/** A card its owner changed (`card`), or finished (`null`), with the Guardians its button changed and what is said of it. */
export type GuardianCardChanged = (proposalId: string, card: GuardianCard | null, saved?: { readonly ids: readonly string[]; readonly text: string }) => void;
type Shared = { readonly record: GuardianCardRecord; readonly guardians: Guardians; readonly disabled: boolean; readonly onChange: GuardianCardChanged; /** The account of the page, for the server to compare with the one signed in. */ readonly account: readonly [scope?: string] };
type Tr = ReturnType<typeof useLocale>['t'];
type Problems = readonly { readonly wallet: string | null; readonly text: string }[];
const STEP: Readonly<Record<GuardianRecipe['kind'], string>> = { REPAY: 'repay part of the debt', ADD_COLLATERAL: 'add collateral', WITHDRAW: 'withdraw the deposit', COLLECT: 'collect the fees', COLLECT_BRIDGE: 'collect the fees and send them to Arbitrum as ETH', EXIT: 'close the position',
  MIGRATE: 'move the deposit to another market', REBALANCE: 'rebalance the position', CONVERT: 'convert the stablecoin', SUPPLY: 'supply the available balance', ALLOCATE: 'rebalance the portfolio' };
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export function GuardianCards({ records, owner, proof, disabled, onChange, onChoose, scope }: { readonly records: readonly GuardianCardRecord[]; readonly owner: WorkflowOwner | null; readonly proof?: ReturnType<typeof useWalletProof> | undefined; readonly disabled: boolean;
  readonly onChange: GuardianCardChanged; readonly onChoose: (then: GuardianThen) => void; /** The account the page was loaded for: with another one signed in, no button changes anything. */ readonly scope?: string | undefined }) {
  const guardians = useGuardians({ enabled: true, wallet: owner }), account = scope === undefined ? [] as const : [scope] as const;
  return <>{records.map(record => { const { card } = record, shared = { record, guardians, disabled, onChange, account };
    return card.kind === 'PICK' ? <PickCard key={record.proposalId} card={card} disabled={disabled} onChoose={onChoose}/> : card.kind === 'CHANGE' ? <ChangeCard key={record.proposalId} {...shared} card={card}/>
      : card.kind === 'EDIT' ? <EditCard key={record.proposalId} {...shared} card={card}/> : card.settings.scope.kind === 'PORTFOLIO' ? <PortfolioDraftCard key={record.proposalId} {...shared} card={card} scope={card.settings.scope} owner={owner} proof={proof}/> : <DraftCard key={record.proposalId} {...shared} card={card} owner={owner} proof={proof}/>; })}</>;
}
const Frame = ({ title, children }: { readonly title: string; readonly children: ReactNode }) => { const id = useId(); return <section className={`automation-card copilot-automation-proposal ${styles.card}`} aria-labelledby={id}><h3 id={id}>{title}</h3>{children}</section>; };
const Row = ({ label, children }: { readonly label: string; readonly children: ReactNode }) => <div className={styles.row}><dt>{label}</dt><dd>{children}</dd></div>;
function Actions({ label, busy, disabled, danger = false, onPress, onClose, t }: { readonly label: string; readonly busy: boolean; readonly disabled: boolean; readonly danger?: boolean; readonly onPress: () => void; readonly onClose: () => void; readonly t: Tr }) {
  return <div className="automation-row-actions copilot-options">
    <button type="button" className="chat-action" data-variant={danger ? 'destructive' : 'primary'} aria-busy={busy || undefined} disabled={disabled || busy} onClick={onPress}>{label}</button>
    <button type="button" className="chat-action" data-variant="secondary" disabled={busy} onClick={onClose}>{t('Close')}</button></div>;
}
const ProblemList = ({ problems }: { readonly problems: Problems }) => problems.length ? <ul className={styles.problems} role="alert">{problems.map((item, at) => <li key={at}>{item.wallet && <code>{item.wallet}</code>} {item.text}</li>)}</ul> : null;
/** What did not happen, wallet by wallet, or for all of it. */
const problemsOf = (result: GuardianChangeResult, language: 'EN' | 'PT'): Problems => result.ok ? changeProblems(result.value, language) : [{ wallet: null, text: refusalText(result.code, language) }];
const doneOf = (result: GuardianChangeResult): GuardianChangeView => result.ok ? result.value.filter(item => item.ok) : [];

/** The weights of a target. The card can be used only while they add up to exactly 100%. */
function Weights({ settings, scope, locked, onSettings, onValid }: { readonly settings: GuardianSettings; readonly scope: PortfolioScope; readonly locked: boolean; readonly onSettings: (settings: GuardianSettings) => void; readonly onValid: (valid: boolean) => void }) {
  const { t, language: shown } = useLocale(), language = shown === 'PT' ? 'PT' : 'EN', written = (bps: number) => { const text = String(bps / 100); return language === 'PT' ? text.replace('.', ',') : text; };
  // The assets shown are the ones it started with: one set to zero leaves the target and not the card, so it can come back.
  const [items] = useState(scope.target), [texts, setTexts] = useState<Readonly<Record<string, string>>>(() => Object.fromEntries(items.map(item => [targetAssetKey(item), written(item.bps)]))), { totalBps } = withWeights(settings, scope, items, texts), whole = totalBps === 10_000;
  const typed = (key: string, text: string) => { const values = { ...texts, [key]: text }, next = withWeights(settings, scope, items, values).settings; setTexts(values); if (next) onSettings(next); onValid(next !== null); };
  return <fieldset className={styles.target} disabled={locked}><legend>{t('Target allocation')}</legend><div className={styles.fields}>{items.map(item => { const key = targetAssetKey(item), name = allocationWords([item], language).replace(/^\S+ /, ''); return <label key={key} className={styles.field}><span>{name}</span>
    <span className={styles.value} data-invalid={!whole || undefined}><input inputMode="decimal" autoComplete="off" maxLength={6} value={texts[key]} aria-invalid={!whole || undefined} onChange={event => typed(key, event.target.value)}/><i>%</i></span></label>; })}</div>
    {!whole && <p role="alert">{totalBps === null ? t('Enter a percentage for each asset.') : t('The total is {0}%. It has to be 100%.', written(totalBps))}</p>}</fieldset>;
}
/** The wallets a target is compared with. `home`: the one a saved Guardian lives in, which stays. */
function PortfolioWallets({ settings, scope, wallets, home = null, locked, onSettings }: { readonly settings: GuardianSettings; readonly scope: PortfolioScope; readonly wallets: readonly GuardianWallet[]; readonly home?: GuardianWallet | null; readonly locked: boolean; readonly onSettings: (settings: GuardianSettings) => void }) {
  const { t } = useLocale(), mark = (wallet: GuardianWallet, on: boolean) => { const next = withWallets(settings, scope, wallets.filter(item => walletKey(item) === walletKey(wallet) ? on : inPortfolio(scope, item))); if (next) onSettings(next); };
  return wallets.length ? <fieldset className={styles.checks} disabled={locked}><legend>{t('Wallets')}</legend>{wallets.map(wallet => <label key={walletKey(wallet)}><input type="checkbox" checked={inPortfolio(scope, wallet)} disabled={home !== null && walletKey(home) === walletKey(wallet) || !inPortfolio(scope, wallet) && scope.wallets.length >= GUARDIAN_LIMITS.wallets}
    onChange={event => mark(wallet, event.target.checked)}/> <code>{shortAddress(wallet.address)}</code></label>)}</fieldset> : null;
}
/** The values of a Guardian as inputs. What is typed stays as typed while it is no value, and the button waits. */
function Settings({ settings, starts, locked, telegram, kinds, onSettings, onValid }: { readonly settings: GuardianSettings; /** The kinds of wallet it is for, when they are known. */ readonly kinds?: readonly GuardianWallet['namespace'][] | undefined; readonly starts: GuardianDraftCard['starts']; readonly locked: boolean; readonly telegram: boolean;
  readonly onSettings: (settings: GuardianSettings) => void; readonly onValid: (valid: boolean) => void }) {
  const { t, language: shown } = useLocale(), language = shown === 'PT' ? 'PT' : 'EN', [texts, setTexts] = useState<Readonly<Record<string, string>>>({}), first = useRef(new Map<string, GuardianField>());
  // A time keeps the unit it was first shown in, so "24 h" does not turn into "1 day" under the person's hands.
  const fields = guardianFields(settings, language).map(field => { const known = first.current.get(field.id); if (!known) first.current.set(field.id, field); return { ...field, ...known ? { scale: known.scale, after: known.after } : {}, value: texts[field.id] ?? (known ? known.value : field.value) } as GuardianField; });
  const invalid = (values: Readonly<Record<string, string>>) => Object.entries(values).filter(([id, text]) => { const field = fields.find(item => item.id === id); return field && withGuardianField(settings, field, text) === null; }).map(([id]) => id), wrong = invalid(texts);
  const typed = (field: GuardianField, text: string) => {
    const values = { ...texts, [field.id]: text }, next = withGuardianField(settings, field, text);
    setTexts(values);
    if (next) onSettings(next);
    onValid(invalid(values).length === 0 && weighed);
  };
  const markets = guardianMarkets(settings.expression, language), elsewhere = leavesOf(settings.expression.root).some(leaf => leaf.market?.networks.length);
  const { schedule, scope } = settings, portfolio = scope.kind === 'PORTFOLIO' ? scope : null, [weighed, setWeighed] = useState(true);
  const recipes = recipesOffered(settings, kinds), mode = (value: string) => { const [kind = 'NOTIFY', recipe] = value.split(':') as [GuardianSettings['mode'], GuardianRecipe['kind']?]; onSettings(withGuardianMode(settings, kind, recipe)); };
  return <>
    {portfolio && <Weights settings={settings} scope={portfolio} locked={locked} onSettings={onSettings} onValid={valid => { setWeighed(valid); onValid(valid && wrong.length === 0); }}/>}
    <dl className={styles.rows}>{portfolio?.only && <Row label={t('Compared with')}>{t('Only these assets')}</Row>}{schedule && <Row label={t('When')}>{scheduleText({ schedule, timezone: settings.timezone }, language)}</Row>}{!portfolio && <Row label={t('Condition')}>{capital(guardianText(settings.expression, language, symbolCounted(settings), settings.timezone))}</Row>}
      {/* The other markets a condition compares with are not in its sentence, and nobody can agree to what is not on the card. */ markets && (elsewhere || markets.minTvl) && <>
        <Row label={t('Markets')}>{markets.networks}</Row>{markets.minTvl && <Row label={t('Minimum TVL (USD)')}>{markets.minTvl}{starts.includes('tvl') && <em className={styles.start}>{t('Starting point')}</em>}</Row>}</>}</dl>
    <div className={styles.fields}>{fields.map(field => <label key={field.id} className={styles.field}><span>{field.label}{(starts === 'ALL' || starts.includes(field.id)) && texts[field.id] === undefined ? <em className={styles.start}>{t('Starting point')}</em> : null}</span>
      <span className={styles.value} data-invalid={wrong.includes(field.id) || undefined}>{field.before && <i>{field.before}</i>}<input inputMode="decimal" autoComplete="off" maxLength={26} value={field.value} placeholder={field.empty} disabled={locked} aria-invalid={wrong.includes(field.id) || undefined}
        onChange={event => typed(field, event.target.value)}/>{field.after && <i>{field.after}</i>}</span></label>)}
      <label className={`${styles.field} ${styles.wide}`}><span>{t('When it happens')}</span><select value={settings.mode === 'PREPARE' ? `PREPARE:${settings.recipe?.kind}` : settings.mode} disabled={locked} onChange={event => mode(event.target.value)}>
        {(['MONITOR', 'NOTIFY'] as const).map(item => <option key={item} value={item}>{guardianModeText(item, language)}</option>)}
        {recipes.map(({ kind }) => <option key={kind} value={`PREPARE:${kind}`}>{t('Notify me and prepare: {0}', t(STEP[kind]))}</option>)}</select></label></div>
    {settings.mode === 'PREPARE' && settings.recipe?.kind === 'COLLECT_BRIDGE' && <p className={styles.said}>{t(COLLECT_BRIDGE_SIGNATURES)}</p>}
    {settings.mode !== 'MONITOR' && (!schedule || telegram) && <div className={styles.checks}>
      {!schedule && <label><input type="checkbox" checked={settings.recovery} disabled={locked} onChange={event => onSettings({ ...settings, recovery: event.target.checked })}/> {t('Tell me when it is over')}</label>}
      {telegram && <label><input type="checkbox" checked={settings.telegram} disabled={locked} onChange={event => onSettings({ ...settings, telegram: event.target.checked })}/> Telegram</label>}</div>}
  </>;
}

function DraftCard({ record: { proposalId }, card, guardians, disabled, onChange, account, owner, proof }: Shared & { readonly card: GuardianDraftCard; readonly owner: WorkflowOwner | null; readonly proof?: ReturnType<typeof useWalletProof> | undefined }) {
  const { t, language: shown } = useLocale(), language = shown === 'PT' ? 'PT' : 'EN', { settings, places } = card, { view } = guardians;
  const [valid, setValid] = useState(true), [saving, setSaving] = useState(false), [problems, setProblems] = useState<Problems>([]), [made, setMade] = useState<readonly string[]>([]);
  const wallets: readonly GuardianWallet[] = view?.wallets.map(({ namespace, address }) => ({ namespace, address })) ?? [], offered = view ? draftWallets(card, wallets) : card.wallets;
  // A wallet verified after the card was drawn, when it is the only one, is the one it is for.
  const chosen = card.wallets.length ? card.wallets.filter(wallet => offered.some(item => walletKey(item) === walletKey(wallet))) : offered.length === 1 && !card.choose ? offered : [], marked = (wallet: GuardianWallet) => chosen.some(item => walletKey(item) === walletKey(wallet));
  const locked = saving || made.length > 0, at = places.findIndex(place => samePlace(place.scope, settings.scope));
  const mark = (wallet: GuardianWallet, on: boolean) => onChange(proposalId, { ...card, wallets: offered.filter(item => walletKey(item) === walletKey(wallet) ? on : marked(item)) });
  async function create() {
    setSaving(true); setProblems([]);
    const result = await guardians.change(() => createGuardian(settings, chosen, proposalId, ...account)), done = doneOf(result), rule = done.find(item => item.ruleId)?.ruleId;
    setSaving(false);
    // Two made from one message can have the same name: what each watches is what tells them apart.
    const saved = { ids: rule ? [rule] : [], text: done.length === chosen.length ? `${t('Guardian created: {0}.', settings.name)} ${capital(guardianText(settings.expression, language, symbolCounted(settings), settings.timezone))}.` : `${settings.name}: ${t('Created in {0} of {1} wallets.', done.length, chosen.length)}` };
    if (done.length === chosen.length) { onChange(proposalId, null, { ...saved, text: [saved.text, ...problemsOf(result, language).map(item => item.text)].join(' ') }); return; }
    setProblems(problemsOf(result, language)); if (done.length) setMade(done.map(walletKey));
    // The same request again makes only what is missing, so the card stays as it is and nothing of it can change.
    if (done.length && done.length !== made.length) onChange(proposalId, { ...card, wallets: chosen }, saved);
  }
  return <Frame title={settings.name}>
    <dl className={styles.rows}><Row label={t('Where')}>{watchesPositions(settings.type) && places.length > 0 ? <select aria-label={t('Where')} value={card.choose ? '' : String(at)} disabled={locked} onChange={event => { const next = Number(event.target.value); onChange(proposalId, withPlace(card, places[next] ?? null, wallets)); }}>
        {card.choose && <option value="" disabled>{t('Choose')}</option>}<option value="-1">{card.wholeName}</option>{places.map((place, index) => <option key={index} value={index}>{place.label}{wallets.length > 1 ? ` · ${shortAddress(place.wallet.address)}` : ''}</option>)}</select> : card.wholeName}</Row></dl>
    <Settings settings={settings} starts={card.starts} locked={locked} kinds={offered.length ? offered.map(wallet => wallet.namespace) : undefined} telegram={guardians.view?.telegramLinked === true} onSettings={next => onChange(proposalId, { ...card, settings: next })} onValid={setValid}/>
    {offered.length > 0 && <fieldset className={styles.checks} disabled={locked}><legend>{t('Wallets')}</legend>{offered.map(wallet => <label key={walletKey(wallet)}><input type="checkbox" checked={marked(wallet)} onChange={event => mark(wallet, event.target.checked)}/> <code>{shortAddress(wallet.address)}</code>
      {made.includes(walletKey(wallet)) && <em className={styles.start}>{t('Created')}</em>}</label>)}</fieldset>}
    {guardians.read && !wallets.length && owner && proof && <WalletProof namespace={owner.namespace} proof={proof}/>}
    <ProblemList problems={problems}/>
    {guardians.off ? <p role="alert">{refusalText(guardians.code!, language)}</p> : <Actions t={t} label={t(made.length ? 'Try again' : 'Create')} busy={saving} disabled={disabled || !valid || !chosen.length || Boolean(card.choose) || guardians.busy} onPress={() => void create()} onClose={() => onChange(proposalId, null)}/>}
  </Frame>;
}

/** Whether saving would turn its Telegram messages on or off, which no other line of a card says. */
const telegramChange = (saved: GuardianSettings, next: GuardianSettings, t: ReturnType<typeof useLocale>['t']) => saved.telegram === next.telegram ? [] : [{ label: t('Also on Telegram'), was: t(saved.telegram ? 'yes' : 'no'), now: t(next.telegram ? 'yes' : 'no') }];
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002: a Guardian of an allocation. One rule watches all the wallets marked, from the first of them. Where the person already has one, the card says which and what it would change, and they
 * can make another instead.
 */
function PortfolioDraftCard({ record: { proposalId }, card, scope, guardians, disabled, onChange, account, owner, proof }: Shared & { readonly card: GuardianDraftCard; readonly scope: PortfolioScope; readonly owner: WorkflowOwner | null; readonly proof?: ReturnType<typeof useWalletProof> | undefined }) {
  const { t, language: shown } = useLocale(), language = shown === 'PT' ? 'PT' : 'EN', { settings } = card, { view } = guardians, wallets: readonly GuardianWallet[] = view?.wallets.map(({ namespace, address }) => ({ namespace, address })) ?? [];
  const [valid, setValid] = useState(true), [saving, setSaving] = useState(false), [problems, setProblems] = useState<Problems>([]), [picked, setPicked] = useState<string | undefined>(undefined);
  // Only the wallets this visit read as the person's own are sent, whatever the card was drawn with.
  const chosen = wallets.filter(wallet => inPortfolio(scope, wallet)), sent = withWallets(settings, scope, chosen);
  const saved = view ? groupGuardians(view).filter(entry => entry.guardian?.scope.kind === 'PORTFOLIO' && guardianRefs(entry, 'EDIT').length === 1 && chosen.some(wallet => walletKey(wallet) === walletKey(entry.rules[0]!.owner))) : [];
  // A paused one looks at nothing after it is saved too: it is offered, and said to be paused, never chosen for them.
  const running = saved.filter(entry => entry.state === 'ACTIVE'), over = saved.find(entry => entry.id === (picked ?? (running.length === 1 ? running[0]!.id : ''))) ?? null, before = over && guardianSettings(over), next = sent && before ? ontoSaved(sent, before) : sent;
  const changes = before && next ? [...guardianChanges(before, next, language), ...telegramChange(before, next, t)] : [];
  async function save() {
    setSaving(true); setProblems([]);
    const result = await guardians.change(() => over ? editGuardian(guardianRefs(over, 'EDIT'), next!, ...account) : createGuardian(next!, chosen.slice(0, 1), proposalId, ...account)), [done] = doneOf(result), rule = over?.id ?? done?.ruleId;
    setSaving(false);
    if (done) onChange(proposalId, null, { ids: rule ? [rule] : [], text: [over ? t('Saved.') : t('Guardian created: {0}.', next!.name), ...problemsOf(result, language).map(item => item.text)].join(' ') }); else setProblems(problemsOf(result, language));
  }
  return <Frame title={next?.name ?? settings.name}>
    {saved.length > 0 && <label className={`${styles.field} ${styles.wide}`}><span>{t('Save as')}</span><select value={over?.id ?? ''} disabled={saving} onChange={event => setPicked(event.target.value)}>{saved.map(entry => <option key={entry.id} value={entry.id}>{t('Change: {0}', entry.name)}{entry.state === 'ACTIVE' ? '' : ` · ${statusLabel(entry, language)}`}</option>)}<option value="">{t('New Guardian')}</option></select></label>}
    {changes.length > 0 && <dl className={styles.rows}>{changes.map(({ label, was, now }) => <Row key={label} label={label}>{`${was} → ${now}`}</Row>)}</dl>}
    <Settings settings={settings} starts={card.starts} locked={saving} telegram={view?.telegramLinked === true} onSettings={value => onChange(proposalId, { ...card, settings: value })} onValid={setValid}/>
    <PortfolioWallets settings={settings} scope={scope} wallets={wallets} home={over?.rules[0]!.owner ?? null} locked={saving} onSettings={value => onChange(proposalId, { ...card, settings: value })}/>
    {guardians.read && !wallets.length && owner && proof && <WalletProof namespace={owner.namespace} proof={proof}/>}
    <ProblemList problems={problems}/>
    {guardians.off ? <p role="alert">{refusalText(guardians.code!, language)}</p> : <Actions t={t} label={t(over ? 'Save' : 'Create')} busy={saving} disabled={disabled || !valid || !next || guardians.busy} onPress={() => void save()} onClose={() => onChange(proposalId, null)}/>}
  </Frame>;
}

const entryOf = (guardians: Guardians, id: string): GuardianEntry | null => guardians.view ? groupGuardians(guardians.view).find(entry => entry.id === id || entry.rules.some(rule => rule.ruleId === id)) ?? null : null;
function EditCard({ record: { proposalId }, card, guardians, disabled, onChange, account }: Shared & { readonly card: GuardianEditCard }) {
  const { t, language: shown } = useLocale(), language = shown === 'PT' ? 'PT' : 'EN', { settings } = card, entry = entryOf(guardians, card.id), refs = entry ? guardianRefs(entry, 'EDIT') : [];
  const [valid, setValid] = useState(true), [saving, setSaving] = useState(false), [problems, setProblems] = useState<Problems>([]), now = entry?.guardian?.text[language], next = guardianText(settings.expression, language, symbolCounted(settings), settings.timezone);
  // The rest of what saving would change, against the Guardian as it is now: a card asked for to change a number says so when it would also make it notify, prepare or write to Telegram, and one drawn
  // before its owner changed it elsewhere says what it would put back.
  const saved = entry ? guardianSettings(entry) : null, changes = !saved ? [] : [...guardianChanges(saved, settings, language).filter(({ label }) => label !== t('Condition')),
    ...telegramChange(saved, settings, t)];
  async function save() {
    setSaving(true); setProblems([]);
    const result = await guardians.change(() => editGuardian(refs, settings, ...account)), done = doneOf(result);
    setSaving(false);
    if (done.length === refs.length) onChange(proposalId, null, { ids: [card.id], text: t('Saved.') });
    else { setProblems(problemsOf(result, language)); if (done.length) onChange(proposalId, card, { ids: [card.id], text: t('Saved in {0} of {1} wallets.', done.length, refs.length) }); }
  }
  return <Frame title={settings.name}>
    {(now && now !== next || changes.length > 0) && <dl className={styles.rows}>{now && now !== next && <Row label={t('Now')}>{capital(now)}</Row>}{changes.map(({ label, was, now: then }) => <Row key={label} label={label}>{`${was} → ${then}`}</Row>)}</dl>}
    <Settings settings={settings} starts={card.starts ?? []} locked={saving} telegram={guardians.view?.telegramLinked === true} onSettings={value => onChange(proposalId, { ...card, settings: value })} onValid={setValid}/>
    {settings.scope.kind === 'PORTFOLIO' && entry && <PortfolioWallets settings={settings} scope={settings.scope} wallets={guardians.view?.wallets.map(({ namespace, address }) => ({ namespace, address })) ?? []} home={entry.rules[0]!.owner} locked={saving} onSettings={value => onChange(proposalId, { ...card, settings: value })}/>}
    {guardians.read && !refs.length && <p role="alert">{entry ? t('This Guardian cannot be edited here. Create a new one instead.') : t('This Guardian no longer exists.')}</p>}
    <ProblemList problems={problems}/>
    <Actions t={t} label={t('Save')} busy={saving} disabled={disabled || !valid || !refs.length || guardians.busy} onPress={() => void save()} onClose={() => onChange(proposalId, null)}/>
  </Frame>;
}

/** The same card where Guardians are listed: one of an allocation is changed on it, there as in the chat. */
export function GuardianEdit({ entry, guardians, onClose }: { readonly entry: GuardianEntry; readonly guardians: Guardians; readonly onClose: () => void }) {
  const [settings, setSettings] = useState(() => guardianSettings(entry));
  return settings && <EditCard record={{ proposalId: entry.id, key: entry.id, card: { kind: 'EDIT', id: entry.id, settings } }} card={{ kind: 'EDIT', id: entry.id, settings }} guardians={guardians} disabled={false} account={[]} onChange={(_id, card) => { if (card?.kind === 'EDIT') setSettings(card.settings); else onClose(); }}/>;
}

const VERB = { PAUSE: ['Pause', 'Paused.', 'Paused in {0} of {1}.'], RESUME: ['Resume', 'Resumed.', 'Resumed in {0} of {1}.'], DELETE: ['Delete', 'Deleted.', 'Deleted in {0} of {1}.'] } as const;
function ChangeCard({ record: { proposalId }, card, guardians, disabled, onChange, account }: Shared & { readonly card: GuardianChangeCard }) {
  const { t, language: shown } = useLocale(), language = shown === 'PT' ? 'PT' : 'EN', { change, items, chosen } = card, [verb, all, some] = VERB[change], [saving, setSaving] = useState(false), [problems, setProblems] = useState<Problems>([]);
  // The versions sent are the ones on screen now: a Guardian that changed in the meantime is refused by the server and not overwritten.
  const refs = chosen.flatMap(id => { const entry = entryOf(guardians, id); return entry ? guardianRefs(entry, change) : []; });
  async function apply() {
    setSaving(true); setProblems([]);
    const result = await guardians.change(() => changeGuardian(refs, change, ...account)), done = doneOf(result), left = change === 'DELETE' ? [] : chosen;
    setSaving(false);
    if (done.length === refs.length) onChange(proposalId, null, { ids: left, text: t(all) });
    else { setProblems(problemsOf(result, language)); if (done.length) onChange(proposalId, card, { ids: left, text: t(some, done.length, refs.length) }); }
  }
  return <Frame title={t(change === 'PAUSE' ? 'Pause monitoring' : change === 'RESUME' ? 'Resume monitoring' : 'Delete Guardian')}>
    <ul className={styles.items}>{items.map(({ id, name, detail }) => <li key={id}>{items.length > 1 ? <label><input type="checkbox" checked={chosen.includes(id)} disabled={saving} onChange={event => onChange(proposalId, { ...card, chosen: items.map(item => item.id).filter(item => item === id ? event.target.checked : chosen.includes(item)) })}/> <b>{name}</b></label> : <b>{name}</b>}
      {detail && <small>{detail}</small>}</li>)}</ul>
    <ProblemList problems={problems}/>
    {guardians.read && chosen.length > 0 && !refs.length && !problems.length && <p role="alert">{t('Nothing here can be changed any more.')}</p>}
    <Actions t={t} label={t(verb)} danger={change === 'DELETE'} busy={saving} disabled={disabled || !refs.length || guardians.busy} onPress={() => void apply()} onClose={() => onChange(proposalId, null)}/>
  </Frame>;
}

function PickCard({ card, disabled, onChoose }: { readonly card: GuardianPickCard; readonly disabled: boolean; readonly onChoose: (then: GuardianThen) => void }) {
  const { t } = useLocale();
  return <div className={`copilot-options ${styles.pick}`} role="group" aria-label={t('Choose')}>{card.items.map(({ label, detail, then }, at) => <button key={at} type="button" className="chat-action" data-variant="secondary" disabled={disabled} onClick={() => onChoose(then)}><b>{label}</b>{detail && <small>{detail}</small>}</button>)}</div>;
}
