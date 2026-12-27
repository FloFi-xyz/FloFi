// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { automationOverview, createAutomation } from '../app/automation-action';
import { useSlow, WaitingLine } from '../appv2/waiting';
import { movedBy, planBy, type AutomationInput } from '../automations/definition';
import { networkIdentity } from '../domain/network-registry';
import { EXECUTION_ROUTES, quoteOfNetwork } from '../automations/assets';
import { SUPPLY_PROTOCOL } from '../automations/supply';
import type { CapabilityView } from '../automations/views';
import { inTimeZone, saysHours, timeZoneOf } from '../domain/automation-zone';
import { accountProblem } from '../domain/account-action-text';
import { movedOf } from '../automations/plan';
import { PlanSummary } from './automation-plan';
import { amountAsset, AUTOMATION_RECALL, changeText, type AutomationReport } from '../domain/automation-changes';
import { alertOf } from '../domain/automation-rules';
import { automationCapabilityIssue, automationWalletKind } from '../domain/copilot-automation';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { useLocale } from '../i18n/locale';
import { priceDifferenceLabel } from '../domain/slippage-policy';
import { alertRequest } from '../domain/market-monitoring-chat';
import { ERROR_TEXT, expressionLine, RECURRING_DEPOSIT, RECURRING_PLAN, scheduleText } from '../automations/explain';
import { fieldsOfSchedule } from '../domain/schedule-fields';
import { ScheduleOutlook } from './schedule-fields';
import { predicatesOf } from '../automations/expression';
import { NO_LIMITS } from '../automations/limits';
import { sameToken } from '../domain/automation-token';
import { draftOf, expressionTokens, sourcesOf, type DraftPredicate } from '../domain/condition-draft';
import type { Predicate } from '../automations/expression';
import { useTokenRoute } from '../state/automation-tokens';
import { forgetPage } from '../state/page-memory';
import { TokenIdentity, TokenRouteNote } from './automation-token-picker';
import { ConditionPreview, sourceText } from './condition-report';
import styles from './copilot-automation-proposal.module.css';
import { useDelegation, useDelegationEnabled } from './delegated-automations';
import { AutomaticSetup, AutomaticSwapEstimate } from './automatic-setup';
import { automaticIssue, automaticText } from '../domain/automatic-mode';
import { WalletProof, type useWalletProof } from './wallet-proof';
import { ZoneChoice } from './zone-choice';

const OTHER_ACCOUNT = 'ACCOUNT_SESSION_CHANGED';
/**
 * A draft can call only the existing owner-scoped create operation, after an explicit click. BUILD-AUTOMATION-002: where this deployment
 * serves delegated execution, the OWNER may instead choose "Automatic within limits" for a draft that executes something. The draft itself
 * carries no mode, limit, expiry or Credential: the owner enters the limits, FloFi resolves every step's Credential, and nothing is created
 * before "Create and review authorization" or activated before the owner's passkey signs the one workflow authorization.
 */
export function CopilotAutomationProposal({ input, owner, proof, walletKind = null, dismiss, ask, onCreated, onZone, proposalId, createdRuleId, notes = [], onReport, onAlert, scope }: {
  input: AutomationInput; owner: WorkflowOwner | null; proof?: ReturnType<typeof useWalletProof>; dismiss(): void;
  /** Sends a message of this conversation: a token whose swap has no route can still be asked for as a price alert. */
  ask?: ((text: string) => void) | undefined;
  /** BUILD-FLOFI-UX-AUTOMATION-001: the kind of wallet this proposal's route needs; with no owner, the proposal names it. */
  walletKind?: 'solana' | 'eip155' | null;
  /** BUILD-FLOFI-UNIFIED-COPILOT-001: tells the conversation the owner created it (a later "muda para segunda" is then a confirmed replacement). */
  proposalId?: string | undefined;
  createdRuleId?: string | null | undefined;
  onCreated?: (ruleId: string) => void;
  /** What to look at before creating it: a number the person did not write in digits. */
  notes?: readonly string[] | undefined;
  /** What its button did, for a message of the conversation. */
  onReport?: ((report: AutomationReport) => void) | undefined;
  /** Puts the alert of a trade that cannot be prepared in its place, as it is and with no words to read again. */
  onAlert?: ((input: AutomationInput) => void) | undefined;
  /** The account the page was loaded for: with another one signed in, nothing is read or created. */
  scope?: string | undefined;
  /** Puts the hours of this proposal on another clock, in the conversation that made it. */
  onZone?: ((timezone: string) => void) | undefined;
}) {
  const { t, language } = useLocale(), words = language === 'PT' ? 'PT' as const : 'EN' as const, page = scope === undefined ? [] as const : [scope] as const;
  // The clock its hours are on is no other proposal: nothing is read again for it.
  const subject = useMemo(() => JSON.stringify(inTimeZone(input, 'UTC')), [input]);
  const [access, setAccess] = useState<{ owner: string; subject: string; capabilities: CapabilityView } | null>(null);
  const [verification, setVerification] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [receipt, setReceipt] = useState<{ proposalId?: string | undefined; owner: string; subject: string; ruleId: string; /** The clock the saved rule is on. */ timezone?: string } | null>(null), [error, setError] = useState<string | null>(null);
  /** Create was pressed and its answer was lost: the rule may be saved as it was sent, so nothing of it changes here any more. */
  const [sent, setSent] = useState(false), /** It is being looked for before it is dismissed. */ [looking, setLooking] = useState(false);
  const lock = useRef(false), generation = useRef(0), id = useId();
  const [mode, setMode] = useState<'CONFIRM' | 'DELEGATED'>('CONFIRM'), [activated, setActivated] = useState(false), [locked, setLocked] = useState(false), modeGroup = useId();
  const ownerKey = owner ? `${owner.namespace}:${owner.address}` : null;
  const created = createdRuleId || (receipt && (proposalId ? receipt.proposalId === proposalId : receipt.owner === ownerKey && receipt.subject === subject) ? receipt.ruleId : null);
  // A connected address is a selection only. The same owner-scoped server response used by manual creation grants management access.
  const capabilities = access?.owner === ownerKey && access.subject === subject ? access.capabilities : null;
  // What this deployment reads and trades is the same for every proposal of a wallet: what the card says from it stays while the same is asked again for a proposal that changed.
  const held = useRef<{ readonly owner: string; readonly capabilities: CapabilityView } | null>(null);
  if (capabilities && ownerKey) held.current = { owner: ownerKey, capabilities };
  const known = capabilities ?? (held.current?.owner === ownerKey ? held.current.capabilities : null);
  const proven = Boolean(owner && proof?.proven === owner.address);
  // The same availability the Automations workspace uses, for the proven owner only: a deployment without a delegated executor shows
  // "Automatic within limits" unavailable with its reason, never as a choice that would fail later.
  // The shell builds a new owner object on every render: key on the owner's identity, never on the object.
  const stableOwner = useMemo(() => owner ? { namespace: owner.namespace, address: owner.address } : null, [ownerKey]);
  const enabled = useDelegationEnabled(), delegation = useDelegation(enabled === true && proven ? stableOwner : null, proven);
  const delegationReady = delegation.overview?.availability.enabled === true;
  useEffect(() => {
    const current = ++generation.current;
    setAccess(null); setVerification(null); setError(null); setBusy(false); setSent(false); setMode('CONFIRM'); if (!created) setActivated(false);
    if (!created && owner && ownerKey) void automationOverview(owner, ...page).then(result => {
      if (current !== generation.current) return;
      if (result.ok) {
        const existing = proposalId ? result.value.rules.find(rule => rule.proposalId === proposalId) : null;
        if (existing) {
          setActivated(existing.executionMode === 'DELEGATED_WITH_LIMITS');
          setReceipt({ owner: ownerKey, subject, proposalId, ruleId: existing.ruleId, timezone: existing.timezone });
          onCreated?.(existing.ruleId);
        } else setAccess({ owner: ownerKey, subject, capabilities: result.value.capabilities });
      }
      else if (result.code === 'WALLET_SESSION_REQUIRED') setVerification(ownerKey);
      else setError(result.code === OTHER_ACCOUNT ? accountProblem(OTHER_ACCOUNT, words) : 'Automations are unavailable on this deployment right now.');
    }).catch(() => { if (current === generation.current) setError('Automations are unavailable on this deployment right now.'); });
    return () => { generation.current++; };
  }, [ownerKey, proof?.accountKey, proof?.proofRevision, proven, subject, proposalId, created]);
  const issue = known ? automationCapabilityIssue(input, known) : null;
  /** The server has not said yet whose session this is and what can be read and traded here: what is above the buttons may still change. */
  const reading = Boolean(!created && owner && !capabilities && !error && verification !== ownerKey), slow = useSlow(reading), drawn = useRef(false);
  // The rows of the proposal are there at once. What comes below them is drawn when it is known, and never later than a wait a person notices, so nothing pushes a button that was already on screen.
  if (!reading || slow) drawn.current = true;
  const action = 'action' in input ? input.action : null, tokenAction = action?.kind === 'ROUTE' && action.asset === 'TOKEN' ? action : null;
  // The swap of any token is offered only with a live route now, as on the Automations page and the Canvas card; an alert needs none.
  const live = useTokenRoute(known && !created && !issue ? tokenAction : null), routed = !tokenAction || live.status === 'ready';
  // A condition with several parts is shown whole, in the words FloFi evaluates, and created exactly as it is.
  const expression = input.kind === 'PRICE_TRIGGER' ? input.expression ?? null : null;
  // The chat's alert message can carry one price condition and no more: offered for an expression, it would quietly drop it.
  // Nor while the trade may be saved already: the alert would take the place of the only card that can say so.
  const alert = tokenAction && onAlert && !sent ? alertOf(input, words) : null, alertText = tokenAction && ask && !expression && !alert && !sent ? alertRequest(input, words) : null;
  const toAlert = alert ? () => onAlert!(alert) : alertText ? () => ask!(alertText) : undefined;
  async function confirm() {
    if (lock.current || !owner || !ownerKey || !capabilities || issue || !routed || created) return;
    lock.current = true; setBusy(true); setError(null);
    const current = generation.current, told = (code: string) => code === OTHER_ACCOUNT ? accountProblem(code, words)! : t(ERROR_TEXT[code] ?? 'FloFi could not complete this ({0}).', code);
    try {
      const confirmed = action?.kind === 'ROUTE' && action.asset === 'BTC' && action.side === 'SELL'
        ? { ...input, action: { ...action, bitcoinSource: route?.bitcoinSource } } : input;
      const result = await (proposalId || scope !== undefined ? createAutomation(owner, confirmed, proposalId, ...page) : createAutomation(owner, confirmed));
      if (result.ok && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('flofi:automation-created', { detail: ownerKey }));
      // What failed is said once, on this card while it is there; the transcript keeps its line.
      const why = result.ok ? null : onReport ? changeText('NOT_CREATED', words, told(result.code)) : told(result.code);
      onReport?.(result.ok ? { text: changeText('CREATED', words, input.name), recall: AUTOMATION_RECALL.CREATED } : { text: current === generation.current ? null : why, recall: AUTOMATION_RECALL.FAILED });
      if (current !== generation.current) return;
      if (result.ok) { setReceipt({ owner: ownerKey, subject, proposalId, ruleId: result.value.ruleId }); onCreated?.(result.value.ruleId); }
      else if (result.code === 'WALLET_SESSION_REQUIRED') { setAccess(null); setVerification(ownerKey); }
      else setError(why);
    } catch { const lost = onReport ? accountProblem('CHANGE_UNCONFIRMED', words)! : 'Automations are unavailable on this deployment right now.'; onReport?.({ text: current === generation.current ? null : lost, recall: AUTOMATION_RECALL.UNKNOWN }); if (current === generation.current) { setSent(true); setError(lost); } }
    // MASTER-003 P13: what the Automations page remembers is from before this one, whatever its answer.
    finally { forgetPage('automations'); lock.current = false; if (current === generation.current) setBusy(false); }
  }
  /** Closes the card. One whose Create answer was lost may be saved: it is looked for first, by its own id, and one that is there was created. */
  async function drop() {
    if (!sent || !owner || !ownerKey || !proposalId) { dismiss(); return; }
    if (lock.current) return;
    lock.current = true; setLooking(true); setError(null);
    const current = generation.current, result = await automationOverview(owner, ...page).catch(() => null), existing = result?.ok ? result.value.rules.find(rule => rule.proposalId === proposalId) : null;
    lock.current = false; setLooking(false);
    if (current !== generation.current) return;
    if (existing) { setReceipt({ owner: ownerKey, subject, proposalId, ruleId: existing.ruleId, timezone: existing.timezone }); onCreated?.(existing.ruleId); }
    else if (result?.ok) dismiss(); else setError(changeText('MAYBE_SAVED', words));
  }
  const notifyOnly = !action, saved = created && receipt?.ruleId === created && receipt.timezone ? inTimeZone(input, receipt.timezone) : input, zone = timeZoneOf(saved);
  /** The trade cannot be prepared and the condition alone could still be watched here, which the chat has no message for. */
  const watchable = Boolean(!toAlert && expression && tokenAction && known && (issue || live.status === 'unavailable')) && automationCapabilityIssue({ ...input, action: null } as AutomationInput, known!) === null;
  const route = action?.kind === 'ROUTE' ? known?.routes.find(r => r.network === action.network && r.asset === action.asset && (action.asset !== 'BTC' || r.quote === action.quote && r.side === action.side)) : null;
  const deposit = action?.kind === 'SUPPLY' ? action : null, moved = movedBy(input), plan = planBy(input), spent = plan ? movedOf(plan.strategy)?.asset : moved && amountAsset(moved);
  const kind = deposit ? RECURRING_DEPOSIT : plan && input.kind === 'SCHEDULED_DCA' ? RECURRING_PLAN : input.kind === 'SCHEDULED_DCA' ? action?.kind === 'ROUTE' && action.side === 'SELL' ? 'Recurring sale' : 'Recurring buy' : input.kind === 'PRICE_TRIGGER' ? expression ? 'Condition trigger' : 'Price trigger' : 'Daily watch';
  // ADR-0012: the same choice, reasons and setup as the Automations page. What only notifies has nothing to run by itself, and a condition with several parts is always asked about, so the choice is not shown for them.
  const automaticWhy = automaticIssue({ kind: input.kind, several: Boolean(expression), action }, owner?.namespace ?? '', delegation.overview?.availability.automationWallet), canDelegate = delegationReady && Boolean(action) && !expression, automaticChosen = mode === 'DELEGATED' && canDelegate && automaticWhy === null;
  const condition = input.kind === 'PRICE_TRIGGER' ? input.condition ?? null : null, every = condition?.checkEveryMinutes ?? expression?.checkEveryMinutes ?? null;
  // CG-008: a Solana token by exact mint reads as its display symbol and its full mint (never by symbol alone).
  const tokenText = (token: { readonly network: string; readonly mint: string; readonly symbol: string | null }) => `${token.symbol ?? t('Token')} · ${token.mint} · ${networkIdentity(token.network)?.name ?? token.network}`;
  const asset = input.kind === 'DAILY_WATCH' ? [...input.watch.assets, ...'tokens' in input.watch ? input.watch.tokens.map(tokenText) : []].join(', ')
    : action?.kind === 'ROUTE' ? action.asset === 'TOKEN' ? tokenText(action.token) : action.asset : deposit ? deposit.asset : condition ? condition.asset === 'TOKEN' ? tokenText(condition.token) : condition.asset : '';
  const market = condition?.asset === 'TOKEN' || (input.kind === 'DAILY_WATCH' && 'tokens' in input.watch)
    || Boolean(expression && predicatesOf(expression.root).some(p => 'asset' in p.subject && p.subject.asset === 'TOKEN' || 'right' in p && 'asset' in p.right && p.right.asset === 'TOKEN'));
  const sources = (predicate: Predicate): readonly string[] => known ? sourcesOf(draftOf(predicate) as DraftPredicate, known) : [];
  return <section className={`automation-card copilot-automation-proposal ${styles.card}`} data-reading={!drawn.current || undefined} id={id} aria-label={onReport ? `${t('Automation proposal')}: ${input.name}` : t('Automation proposal')}>
    <h3>{t(kind)}</h3>
    <dl className="simulation-summary-values">
      {asset && <div><dt>{t('Asset')}</dt><dd>{asset}</dd></div>}
      {'schedule' in input && <div><dt>{t('Schedule')}</dt><dd>{scheduleText({ schedule: input.schedule, timezone: zone }, language === 'PT' ? 'PT' : 'EN')}</dd></div>}
      {input.kind === 'PRICE_TRIGGER' && <><div><dt>{t('Condition')}</dt><dd>{expression ? expressionLine({ expression, timezone: zone }, language === 'PT' ? 'PT' : 'EN') : condition && 'percent' in condition
        ? t(condition.type === 'PERCENT_DROP' ? 'Price falls {0}% from ${1}' : 'Price rises {0}% from ${1}', condition.percent, condition.reference)
        : condition && <>{t(condition.type === 'PRICE_BELOW' ? 'Price falls below' : 'Price rises above')} ${condition.threshold}</>}</dd></div>
        {every !== null && <div><dt>{t('Check every')}</dt><dd>{t('{0} minutes', every)} · {zone}</dd></div>}
        {expression && (known || reading) && <div><dt>{t('Read from')}</dt><dd>{sourceText([...new Set(predicatesOf(expression.root).flatMap(sources))], t) || '\u00a0'}</dd></div>}</>}
      {action?.kind === 'ROUTE' && action.asset === 'BTC' && <div><dt>Relay</dt><dd>{action.side === 'BUY' ? `${action.quote} → Bitcoin` : `Bitcoin ${route?.bitcoinSource ?? ''} → ${action.quote}`} · {action.recipient}</dd></div>}
      {action?.kind === 'ROUTE' && <><div><dt>{t('Action')}</dt><dd>{t(action.side === 'BUY' ? 'Buy' : 'Sell')} · {action.amount} {action.side === 'BUY' ? route?.quote ?? (action.asset === 'TOKEN' ? quoteOfNetwork(action.network)
        : action.quote ?? EXECUTION_ROUTES[action.asset].find(r => r.network === action.network)?.quote ?? 'USDC') : action.asset === 'TOKEN' ? action.token.symbol ?? t('Token') : action.asset}</dd></div>
        <div><dt>{t('Network')}</dt><dd>{t(route?.networkLabel ?? networkIdentity(action.network)?.name ?? action.network)}</dd></div>
        <div><dt>{t('Max price difference')}</dt><dd>{priceDifferenceLabel(action.slippageBps)}</dd></div>
        {input.kind !== 'DAILY_WATCH' && input.limits.maxAmountPerExecution !== null && input.limits.maxAmountPerExecution !== action.amount && <div><dt>{t('Max per execution')}</dt><dd>{input.limits.maxAmountPerExecution} {amountAsset(action)}</dd></div>}</>}
      {deposit && <><div><dt>{t('Action')}</dt><dd>{t('Deposit {0}', `${deposit.amount} ${deposit.asset}`)}</dd></div>
        <div><dt>{t('Protocol')}</dt><dd>{SUPPLY_PROTOCOL}</dd></div>
        <div><dt>{t('Network')}</dt><dd>{t(networkIdentity(deposit.network)?.name ?? deposit.network)}</dd></div></>}
      {plan && <div><dt>{t('Action')}</dt><dd><PlanSummary plan={plan.strategy}/></dd></div>}
      {notifyOnly && <div><dt>{t('Action')}</dt><dd>{t('Notify me only')}</dd></div>}
      {input.kind !== 'DAILY_WATCH' && <>
        {input.limits.maxAmountPerPeriod && <div><dt>{t('Max amount per period')}</dt><dd>{input.limits.maxAmountPerPeriod.amount}{spent && ` ${spent}`} / {t(input.limits.maxAmountPerPeriod.period.toLowerCase())}</dd></div>}
        {input.limits.maxOccurrencesPerPeriod && <div><dt>{t('Max proposals per period')}</dt><dd>{input.limits.maxOccurrencesPerPeriod.count} / {t(input.limits.maxOccurrencesPerPeriod.period.toLowerCase())}</dd></div>}
        {input.limits.cooldownMinutes > 0 && <div><dt>{t('Cooldown (minutes)')}</dt><dd>{input.limits.cooldownMinutes}</dd></div>}
        {!notifyOnly && input.limits.maxSlippageBps !== null && <div><dt>{t('Max price difference limit')}</dt><dd>{priceDifferenceLabel(input.limits.maxSlippageBps)}</dd></div>}
      </>}
      {input.expiresAt && <div><dt>{t('Expires on')}</dt><dd><time dateTime={input.expiresAt}>{endText(input.expiresAt, zone, language)}</time></dd></div>}
      {/* BUILD-FLOFI-UX-AUTOMATION-001: the wallet that will own the rule (and approve its proposals) is named before Create. */}
      {!created && owner && <div><dt>{t(owner.namespace === 'solana' ? 'Solana wallet' : 'EVM wallet')}</dt><dd>{`${owner.address.slice(0, owner.namespace === 'solana' ? 4 : 6)}…${owner.address.slice(-4)}`}</dd></div>}
    </dl>
    {!created && 'schedule' in input && <ScheduleOutlook fields={fieldsOfSchedule(input.schedule)} timezone={zone}/>}
    {!created && onZone && saysHours(input) && <ZoneChoice value={zone} disabled={busy || sent || locked} onChange={onZone}/>}
    {/* The sentence shortens an address, and anyone can make a token with that symbol and those ends: each one is named whole before Create, as on the Automations page. */}
    {expression && expressionTokens(expression).filter(token => !sameToken(token, tokenAction?.token)).map(token => <TokenIdentity key={`${token.network}:${token.mint}`} token={token}/>)}
    {/* C04: every value now, from the engine's own reading for this owner. It saves nothing, and what it reads of their wallet stays on this card. */}
    {expression && input.kind === 'PRICE_TRIGGER' && !created && owner && (known ? !issue : reading) && <ConditionPreview owner={owner} expression={expression} timezone={input.timezone} enabled={known !== null} sources={sources} input={{ version: 1, kind: 'PRICE_TRIGGER', name: input.name, timezone: input.timezone, expression, action: null, limits: NO_LIMITS, expiresAt: null }}/>}
    {!created && notes.map(note => <p key={note}>{note}</p>)}
    {market && <p>{t('CoinGecko reference price, read at each check (not real-time)')}</p>}
    {(route?.fundsClass === 'REAL_FUNDS' || deposit || (action?.kind === 'ROUTE' && action.asset === 'TOKEN')) && <p role="alert">{t('REAL FUNDS')}</p>}
    {canDelegate && !created && !activated && <div className="delegation-mode" role="radiogroup" aria-label={t('Execution')}>
      <label><input type="radio" name={modeGroup} disabled={locked} checked={!automaticChosen} onChange={() => setMode('CONFIRM')}/> {t('Ask every time')}</label>
      <label><input type="radio" name={modeGroup} aria-describedby={automaticWhy ? `${modeGroup}-why` : undefined} checked={automaticChosen} disabled={locked || automaticWhy !== null} onChange={() => setMode('DELEGATED')}/> {t('Automatic within limits')}</label>
      {automaticWhy && <p className="muted" id={`${modeGroup}-why`} aria-live="polite">{automaticText(automaticWhy, words)}
        {owner && automaticWhy === 'AUTOMATION_WALLET_SWAPS_OFF' &&
          <AutomaticSwapEstimate key={JSON.stringify([owner, input])} owner={owner} automation={input}/>}</p>}
    </div>}
    {/* Owner decision of 2026-12-23: figures and short labels only. Only the mode that spends without asking again says what it does. */}
    {!created && automaticChosen && <p>{t('It runs without asking again, from its own wallet, inside limits you sign once.')} {t('Set every limit and the expiry yourself: the assistant never chooses them.')}</p>}
    {created ? null : !owner ? <p>{t(notifyOnly ? 'Connect a wallet in the wallet selector to use automations.'
      : action?.kind === 'ROUTE' && action.asset === 'BTC' ? 'Connect the wallet for the stablecoin network. BTC sales also require your verified Bitcoin wallet.'
      : deposit ? 'Connect your EVM wallet to create this automation: it makes and signs each deposit.'
      : walletKind === 'solana' ? 'Connect your Solana wallet to create this automation: each execution is a Solana swap that your Solana wallet signs.'
      : walletKind === 'eip155' ? 'Connect your EVM wallet to create this automation: each execution is a swap that your EVM wallet signs.'
      : 'Connect a wallet in the wallet selector to use automations.')}</p> : verification === ownerKey && proof
      ? <WalletProof namespace={owner.namespace} proof={proof} automationOwner={owner.address}/>
      : reading ? <WaitingLine>{t('Loading automations…')}</WaitingLine> : null}
    {(issue ?? error) && <p role="alert">{t(issue ?? error)}</p>}
    {!created && tokenAction && (!issue ? <TokenRouteNote route={live} onAlert={toAlert}/> : toAlert && <div className="automation-row-actions copilot-options">
      <button type="button" className="chat-action" data-variant="secondary" disabled={busy} onClick={toAlert}>{t('Create a price alert instead')}</button></div>)}
    {!created && watchable && <p>{t('You can still create it on the Automations page as an alert only.')}</p>}
    {!created && automaticChosen && owner ? <>
      <AutomaticSetup key={`${ownerKey}:${JSON.stringify(input)}`} proposalId={proposalId} onLock={setLocked} verify={owner.namespace === 'solana' ? proof?.proveSolana : proof?.proveEvm} owner={owner} automation={input} disabled={!capabilities || Boolean(issue) || busy} onAuthorized={ruleId => {
        if (!ownerKey) return;
        setReceipt({ owner: ownerKey, subject, proposalId, ruleId });
        setActivated(true); forgetPage('automations'); onCreated?.(ruleId);
        window.dispatchEvent(new CustomEvent('flofi:automation-created', { detail: ownerKey }));
      }} {...activated ? {} : { onAskInstead: () => setMode('CONFIRM') }}/>
      <div className="automation-row-actions copilot-options"><button type="button" className="chat-action" data-variant="secondary" disabled={looking || locked} onClick={() => activated ? dismiss() : void drop()}>{t(activated ? 'Close' : 'Dismiss proposal')}</button></div>
    </> : created ? <p role="status">{t('Automation created')}{activated && <>. {t('Open Automations to deposit funds and manage this wallet.')}</>}{walletKind && <>. {t(walletKind === 'solana'
      ? 'It is listed on the Automations page with your Solana wallet selected.' : 'It is listed on the Automations page with your EVM wallet selected.')}</>}</p> : <div className="automation-row-actions copilot-options">
      <button type="button" className="chat-action" data-variant="primary" aria-describedby={id} aria-busy={busy || undefined} disabled={busy || looking || !capabilities || Boolean(issue) || !routed} onClick={() => void confirm()}>{t(busy ? 'Creating automation…' : 'Create automation')}</button>
      <button type="button" className="chat-action" data-variant="secondary" aria-describedby={id} aria-busy={looking || undefined} disabled={busy || looking} onClick={() => void drop()}>{t('Dismiss proposal')}</button>
    </div>}
  </section>;
}
/** The end as it was said: the last minute of a day on the clock of the automation. One saved by an earlier form is midnight in UTC, and is shown as that. */
const endText = (iso: string, zone: string, language: string): string => iso.endsWith('T00:00:00Z') ? iso : `${new Intl.DateTimeFormat(language === 'PT' ? 'pt-BR' : 'en-GB', { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))} (${zone})`;
/** One proposal on screen. `proposalId`: its own, so creating one never answers for another (`createAutomation` is idempotent on it). */
export type AutomationProposalCard = { readonly proposalId: string; readonly input: AutomationInput; readonly ruleId?: string | undefined; readonly notes?: readonly string[] | undefined };
/** The proposals of one request, each with its own button and the wallet its trade needs: creating one, or failing to, leaves the others as they are. */
export function CopilotAutomationProposals({ cards, walletFor, dismiss, ask, onCreated, onZone, onReport, onAlert, scope }: { cards: readonly AutomationProposalCard[];
  /** The connected wallet of a kind (null: any), and how it proves itself. */ walletFor: (kind: 'solana' | 'eip155' | null) => { readonly owner: WorkflowOwner | null; readonly proof?: ReturnType<typeof useWalletProof> | undefined };
  dismiss: (proposalId: string) => void; ask?: ((text: string) => void) | undefined; onCreated: (proposalId: string, ruleId: string) => void; onZone?: ((proposalId: string, timezone: string) => void) | undefined;
  onReport?: ((proposalId: string, report: AutomationReport) => void) | undefined; onAlert?: ((proposalId: string, input: AutomationInput) => void) | undefined; /** The account the page was loaded for. */ scope?: string | undefined }) {
  return <>{cards.map(({ proposalId, input, ruleId, notes }) => { const kind = automationWalletKind(input), { owner, proof } = walletFor(kind);
    return <CopilotAutomationProposal key={proposalId} input={input} owner={owner} {...proof ? { proof } : {}} scope={scope} walletKind={kind} proposalId={proposalId} createdRuleId={ruleId} notes={notes} ask={ask} dismiss={() => dismiss(proposalId)} onCreated={id => onCreated(proposalId, id)}
      onZone={onZone && (timezone => onZone(proposalId, timezone))} onReport={onReport && (report => onReport(proposalId, report))} onAlert={onAlert && (alert => onAlert(proposalId, alert))}/>; })}</>;
}
