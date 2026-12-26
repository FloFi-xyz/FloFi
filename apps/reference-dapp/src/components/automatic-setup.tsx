// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 (ADR-0012): turning on "Automatic within limits" for one automation, on the Automations page and on the chat's proposal card.
 *
 *   limits     the owner writes them all; none is filled in for them, and the price of a run now is shown beside the fee ceiling
 *   wallet     an automation wallet in their FloFi account: a free one or a new one. It signs a statement of what it allows, then the person adds FloFi's key under that policy (Privy's screens)
 *   passkey    the limits as the server holds them, reviewed and signed (`AuthorizationReview`). Nothing runs before this
 *   deposit    the wallet's address and what one run needs
 *
 * Nothing here signs for the person, and nothing is kept in the browser. An attempt that stops in the middle leaves a wallet with no funds and a permission no automation uses; the next one takes it off first.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { currentFloFiPrivy, useFloFiPrivy, type PrivyAutomationWallets, type PrivyTypedData } from '../accounts/privy-context';
import { authorizationReview, automationWalletComplete, automationWalletCreate, automationWalletFunds, automationWalletPrepare, automationWalletPreview, automationWalletReturnPrepare, automationWalletReturnSubmit, credentialRevocationComplete, credentialRevoke, delegationOverview,
  passkeyOptions, passkeyRegister } from '../app/delegation-action';
import type { AutomationInput } from '../automations/definition';
import { endOfDay, localDay } from '../automations/schedule';
import type { AutomationWalletFundsView, AutomationWalletPreviewView, DelegationOverviewView, GrantView, ReviewView } from '../delegation/views';
import { automaticText } from '../domain/automatic-mode';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { useLocale } from '../i18n/locale';
import { createPasskey, passkeysSupported } from './delegation-browser';
import { AuthorizationReview, useDelegationRunner } from './delegated-automations';
import { useWalletAuthorityEpoch } from './wallet-authority-epoch';
import { WalletAddress } from './wallet-address';
import styles from './automatic-setup.module.css';

const MECHANISM = 'EVM_PRIVY_AUTOMATION_WALLET_V1', PERIODS = ['DAY', 'WEEK', 'MONTH'] as const;
type Outcome = { readonly ok: boolean; readonly code?: string };
const codeOf = (cause: unknown) => cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'DELEGATION_UNAVAILABLE';
/** Two digits are enough to choose a ceiling from, rounded up. */
const about = (eth: string): string => { const [whole = '0', part = ''] = eth.split('.'), first = part.search(/[1-9]/); if (whole !== '0' || first < 0 || part.length <= first + 2) return eth;
  const digits = String(BigInt(part.slice(0, first + 2)) + 1n).padStart(first + 2, '0'); return digits.length > first + 2 ? `0.${'0'.repeat(Math.max(0, first - 1))}1` : `0.${digits}`; };
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const fail = (code: string): never => { throw new Error(code); };
/** Privy's automation wallets of the page as it is now: a sign-in or a new wallet during the setup is seen by the next step. */
const wallets = (): PrivyAutomationWallets => { const privy = currentFloFiPrivy(); return privy?.authenticated && privy.automation ? privy.automation : fail('AUTOMATION_WALLET_FLOFI_ACCOUNT_REQUIRED'); };
const terms = { version: 1 as const };
/** Asks again while the answer is one that a moment changes: Privy lists a new wallet or a new signer shortly after it was made. */
async function until<T extends { readonly ok: boolean; readonly code?: string }>(ask: () => Promise<T>, passing: string): Promise<T> {
  for (let left = 6; ; left--) { const result = await ask(); if (result.ok || result.code !== passing || left === 0) return result; await wait(1_500); }
}

/** Takes FloFi's key off an automation wallet: the server stops using it first, then the person removes it, then Privy is asked if it is gone. */
export async function releaseAutomationWallet(owner: WorkflowOwner, grant: Pick<GrantView, 'grantId' | 'walletAddress' | 'state'>): Promise<Outcome> {
  if (grant.state !== 'REVOCATION_REQUESTED' && grant.state !== 'REVOKED') { const stopped = await credentialRevoke(owner, grant.grantId); if (!stopped.ok) return stopped; }
  if (grant.state === 'REVOKED') return { ok: true };
  try { await wallets().removeSigners(grant.walletAddress); } catch { return { ok: false, code: 'AUTOMATION_SIGNER_NOT_REMOVED' }; }
  const checked = await credentialRevocationComplete(owner, grant.grantId, {});
  return !checked.ok ? checked : checked.value.state === 'REVOKED' ? { ok: true } : { ok: false, code: 'AUTOMATION_SIGNER_NOT_REMOVED' };
}

/** The wallets of this person that no automation uses. One an earlier attempt left with a permission is cleared before it is used again. */
async function freeWallets(owner: WorkflowOwner): Promise<readonly string[]> {
  const read = await delegationOverview(owner);
  if (!read.ok) return fail(read.code);
  const grants = read.value.credentials.flatMap(c => c.grants).filter(g => g.mechanism === MECHANISM), used = new Set(read.value.authorizations.flatMap(a => a.wallet ? [a.wallet.grantId] : [])), free: string[] = [];
  for (const address of wallets().wallets) {
    const own = grants.filter(g => g.walletAddress === address), live = own.filter(g => !['PENDING_SIGNATURE', 'REVOKED', 'FAILED'].includes(g.state));
    if (own.some(g => used.has(g.grantId))) continue;
    let cleared = true;
    for (const grant of live) cleared = cleared && (await releaseAutomationWallet(owner, grant)).ok;
    // Its statement may have been signed and the key added when the page was closed. This owner holds the wallet's one place, so no other automation loses anything.
    if (cleared && own.some(g => g.state === 'PENDING_SIGNATURE')) await wallets().removeSigners(address).catch(() => undefined);
    if (cleared) free.push(address);
  }
  return free;
}

type Terms = { amount: string; period: typeof PERIODS[number]; count: string; countPeriod: typeof PERIODS[number]; fee: string; lastDay: string };
const sourceOf = (automation: AutomationInput, timezone: string, t: Terms) => ({ ...terms, automation, terms: { budget: { amount: t.amount, period: t.period },
  maxExecutionsPerPeriod: t.count ? { count: Number(t.count), period: t.countPeriod } : null, maxNetworkFee: t.fee, expiresAt: automation.expiresAt && Date.parse(automation.expiresAt) < Date.parse(endOfDay(t.lastDay, timezone)) ? automation.expiresAt : endOfDay(t.lastDay, timezone) } });
/** What the wallet will be allowed to do, in one sentence: the exact amount, and where it goes. */
function allowed(a: NonNullable<AutomationWalletPreviewView['automation']>, tr: (key: string, ...values: string[]) => string): string {
  return a.credited ? tr('Deposit exactly {0} {1} in Aave V3 on {2}, credited to your wallet {3}.', a.amount, a.symbol, a.network, a.recipient) : tr('Send exactly {0} {1} on {2} to {3}.', a.amount, a.symbol, a.network, a.recipient);
}

export function AutomaticSetup({ owner, automation, proposalId, onLock, verify, onAuthorized, onAskInstead, disabled = false }: { owner: WorkflowOwner; /** Complete and valid, as the form would save it. */ automation: AutomationInput; proposalId?: string | undefined; onLock?: ((locked: boolean) => void) | undefined; verify?: (() => void) | undefined; onAuthorized?: ((ruleId: string) => void) | undefined;
  /** Back to "Ask every time", where this automation can always be created. */ onAskInstead?: (() => void) | undefined; disabled?: boolean }) {
  const { t, language } = useLocale(), { busy, run, messages } = useDelegationRunner(), privy = useFloFiPrivy(), authority = useWalletAuthorityEpoch();
  const timezone = 'schedule' in automation ? automation.schedule.timezone : automation.timezone, words = language === 'PT' ? 'PT' as const : 'EN' as const;
  const [draft, setDraft] = useState<Terms>(() => ({ amount: '', period: 'MONTH', count: '', countPeriod: 'MONTH', fee: '', lastDay: automation.expiresAt ? localDay(Date.parse(automation.expiresAt), timezone) : '' }));
  const [probe, setProbe] = useState<AutomationWalletPreviewView | null>(null), [passkeys, setPasskeys] = useState<DelegationOverviewView['passkeys'] | null>(null), [passkeyId, setPasskeyId] = useState('');
  const [doing, setDoing] = useState(''), [review, setReview] = useState<ReviewView | null>(null), [done, setDone] = useState<{ grantId: string; ruleId: string } | null>(null);
  const [fresh, setFresh] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { onLock?.(busy || !!review); return () => onLock?.(false); }, [busy, review, onLock]);
  const subject = JSON.stringify(automation), ownerKey = `${owner.namespace}:${owner.address}`;
  // Whether it can be automatic at all, and what a run costs now, before a single field is filled in. These terms are only for asking and are never sent again.
  useEffect(() => {
    let live = true;
    setProbe(null);
    void automationWalletPreview(owner, sourceOf(automation, timezone, { amount: '99999999999', period: 'MONTH', count: '', countPeriod: 'MONTH', fee: '1', lastDay: localDay(Date.now() + 365 * 86_400_000, timezone) }))
      .then(r => { if (live) setProbe(r.ok ? r.value : { ok: false, problem: r.code, automation: null }); }, () => { if (live) setProbe({ ok: false, problem: 'DELEGATION_UNAVAILABLE', automation: null }); });
    return () => { live = false; };
  }, [ownerKey, subject]);
  const [readFailed, setReadFailed] = useState(false);
  const readPasskeys = useCallback(async () => { const r = await delegationOverview(owner).catch(() => null); setReadFailed(!r?.ok); if (r?.ok) { const active = r.value.passkeys.filter(p => !p.revoked); setPasskeys(active); setPasskeyId(current => active.some(p => p.passkeyId === current) ? current : active[0]?.passkeyId ?? ''); } }, [ownerKey]);
  useEffect(() => { void readPasskeys(); }, [readPasskeys]);

  const field = (label: string, control: ReactNode) => <label className="automation-field"><span>{label}</span>{control}</label>;
  const period = (value: string, label: string, onChange: (next: typeof PERIODS[number]) => void) => <select aria-label={label} value={value} disabled={busy} onChange={e => onChange(e.currentTarget.value as typeof PERIODS[number])}>
    {PERIODS.map(p => <option key={p} value={p}>{t(p === 'DAY' ? 'per day' : p === 'WEEK' ? 'per week' : 'per month')}</option>)}</select>;
  const set = (patch: Partial<Terms>) => setDraft(current => ({ ...current, ...patch }));
  const instead = onAskInstead && <button type="button" className="workspace-action" disabled={busy} onClick={onAskInstead}>{t('Ask every time instead')}</button>;
  const addPasskey = () => run(async () => {
    const options = await passkeyOptions(owner);
    setFresh(!options.ok && options.code === 'PASSKEY_FRESH_SIGN_IN_REQUIRED');
    if (!options.ok) return options;
    try { const added = await passkeyRegister(owner, await createPasskey(options.value, t('This device'))); await readPasskeys(); return added; } catch (cause) { return { ok: false, code: cause instanceof Error && cause.name === 'NotAllowedError' ? 'PASSKEY_CANCELLED' : codeOf(cause) }; }
  }, 'Passkey added.');
  const createMain = () => run(async () => { try { await (currentFloFiPrivy() ?? fail('AUTOMATION_WALLET_FLOFI_ACCOUNT_REQUIRED')).createWallet('evm'); return { ok: true }; } catch (cause) { return { ok: false, code: codeOf(cause) }; } }, 'FloFi Wallet created.');

  async function setup() {
    await run(async () => {
      const opened = authority.read(), same = () => { if (!mounted.current || authority.read() !== opened) fail('WALLET_AUTHORITY_CHANGED'); };
      try {
        const source = sourceOf(automation, timezone, draft), checked = await automationWalletPreview(owner, source);
        if (!checked.ok) return checked;
        if (checked.value.problem) return { ok: false, code: checked.value.problem };
        setDoing('Preparing your automation wallet…');
        let grant: GrantView | null = null;
        for (const address of [...await freeWallets(owner), null]) {
          const walletAddress = address ?? (await wallets().create()).address;
          same();
          const accessToken = await currentFloFiPrivy()?.getAccessToken();
          const prepared = await until(() => automationWalletPrepare(owner, { accessToken, source, walletAddress, passkeyId }), 'AUTOMATION_WALLET_NOT_FOUND');
          // Another owner of the same person may be using it. A new one always can be made.
          if (!prepared.ok && ['AUTOMATION_WALLET_IN_USE', 'AUTOMATION_WALLET_NONCE_PENDING'].includes(prepared.code) && address) continue;
          if (!prepared.ok) return prepared;
          grant = prepared.value; break;
        }
        const { typedData, policyId, signerId } = grant!.enrollment as { typedData: PrivyTypedData; policyId: string; signerId: string }, address = grant!.walletAddress, scope = checked.value.automation!;
        setDoing('Confirm in the FloFi Wallet window…');
        const signature = await wallets().signTypedData(address, typedData, { title: t('Automation wallet'), action: t('Allow one automation'), description: allowed(scope, t) });
        same();
        setDoing('Adding the permission…');
        await wallets().addSigner(address, { signerId, policyId });
        const enrolled = await until(() => automationWalletComplete(owner, grant!.grantId, { signature }), 'AUTOMATION_SIGNER_NOT_ADDED');
        if (!enrolled.ok) return enrolled;
        const created = await automationWalletCreate(owner, { source, ...proposalId ? { proposalId } : {}, grantId: grant!.grantId });
        if (!created.ok) return created;
        const opens = await authorizationReview(owner, created.value.authorizationId);
        if (opens.ok) { setDone({ grantId: grant!.grantId, ruleId: created.value.ruleId }); setReview(opens.value); }
        return opens;
      } catch (cause) { return { ok: false, code: codeOf(cause) }; } finally { setDoing(''); }
    });
  }

  if (review) return <div className="delegation-flow">{messages}<AuthorizationReview key={review.challenge} review={review} owner={owner} busy={busy} run={run} onDone={signed => { setReview(null); if (!signed) setDone(null); else if (done && mounted.current) onAuthorized?.(done.ruleId); }}/></div>;
  if (done) return <section className="delegation-flow" aria-label={t('Automation wallet')}>{messages}
    <p tabIndex={-1} ref={node => { node?.focus(); }} className="delegation-promise">{t('Now deposit in the automation wallet. From then on it runs by itself.')}</p><AutomationWalletFunds owner={owner} grantId={done.grantId}/></section>;
  if (!probe) return <p className="muted" role="status">{t('Checking if it can be automatic…')}</p>;
  if (!probe.automation) return <div className="delegation-flow"><p role="alert">{automaticText(probe.problem, words) ?? t('FloFi could not complete this ({0}).', probe.problem ?? '')} {t('Nothing was created.')}</p><div className="automation-row-actions">{instead}</div></div>;
  const a = probe.automation, account = privy?.authenticated === true && Boolean(privy.automation), main = account && privy!.embedded.some(w => w.ecosystem === 'evm' && !w.imported);
  const complete = Boolean(draft.amount && draft.fee && draft.lastDay && passkeyId && main);
  return <div className="delegation-flow automatic-setup">
    <p className="delegation-promise">{t('FloFi will be able to do only this, without asking again:')} <strong>{allowed(a, t)}</strong></p>
    <div className={styles.limits}>
      {field(t('Budget ({0})', a.symbol), <span className={styles.amount}><input inputMode="decimal" autoComplete="off" aria-label={t('Budget ({0})', a.symbol)} value={draft.amount} disabled={busy} onChange={e => set({ amount: e.currentTarget.value.trim() })}/>{period(draft.period, t('Budget period'), p => set({ period: p }))}</span>)}
      {field(t('Most runs (optional)'), <span className={styles.amount}><input inputMode="numeric" autoComplete="off" aria-label={t('Most runs (optional)')} value={draft.count} disabled={busy} onChange={e => set({ count: e.currentTarget.value.replace(/\D/g, '').slice(0, 4) })}/>{period(draft.countPeriod, t('Runs period'), p => set({ countPeriod: p }))}</span>)}
      {field(t('Highest network fee per run (ETH)'), <><input inputMode="decimal" autoComplete="off" aria-label={t('Highest network fee per run (ETH)')} value={draft.fee} disabled={busy} onChange={e => set({ fee: e.currentTarget.value.trim() })}/>
        {probe.networkFeeNow && <small className="muted">{t('A run sets aside about {0} ETH now, and usually spends less. Above your limit it does not run.', about(probe.networkFeeNow))}</small>}</>)}
      {field(t('Last day'), <><input type="date" aria-label={t('Last day')} value={draft.lastDay} disabled={busy} onChange={e => set({ lastDay: e.currentTarget.value })}/><small className="muted">{t('That day included, at most one year away.')}</small></>)}
    </div>
    <p className="muted">{t('It runs from an automation wallet: a second wallet of yours that holds only what you deposit for this automation, and pays its own network fees. That balance is the most that can ever be spent.')}</p>
    {readFailed && <p role="alert">{t('Unable to load automation wallets.')} <button type="button" onClick={() => void readPasskeys()}>{t('Try again')}</button></p>}
    {fresh && verify && <button type="button" className="workspace-action" disabled={busy} onClick={verify}>{t('Verify wallet')}</button>}
    {passkeys && passkeys.length > 1 && field(t('Passkey'), <select aria-label={t('Passkey')} value={passkeyId} disabled={busy} onChange={e => setPasskeyId(e.currentTarget.value)}>{passkeys.map(p => <option key={p.passkeyId} value={p.passkeyId}>{p.label}</option>)}</select>)}
    {!account ? <p role="status">{automaticText('AUTOMATION_WALLET_FLOFI_ACCOUNT_REQUIRED', words)}</p> : !main ? <p role="status">{automaticText('AUTOMATION_WALLET_FLOFI_WALLET_REQUIRED', words)}</p>
      : passkeys?.length === 0 && <p role="status">{t(passkeysSupported() ? 'You sign the limits with a passkey. Add one on this device first.' : 'This browser cannot use passkeys.')}</p>}
    {messages}{doing && <p className="muted" role="status">{t(doing)}</p>}
    <div className="automation-row-actions">{instead}
      {account && !main ? <button type="button" className="workspace-action primary-action" disabled={busy || disabled} onClick={() => void createMain()}>{t('Create FloFi Wallet')}</button>
        : account && passkeys?.length === 0 && passkeysSupported() ? <button type="button" className="workspace-action primary-action" disabled={busy || disabled} onClick={() => void addPasskey()}>{t('Add a passkey')}</button>
          : <button type="button" className="workspace-action primary-action" disabled={busy || disabled || !complete} onClick={() => void setup()}>{t(busy ? 'Setting up…' : 'Set up and review')}</button>}</div>
  </div>;
}

/** What an automation wallet holds, where to deposit, and the way back. `settled`: read again when a run ends. */
export function AutomationWalletFunds({ owner, grantId, settled = '', live = true }: { owner: WorkflowOwner; grantId: string; settled?: string; live?: boolean }) {
  const { t } = useLocale(), { busy, run, messages } = useDelegationRunner(), [funds, setFunds] = useState<AutomationWalletFundsView | null>(null), [failed, setFailed] = useState(false);
  const ownerKey = `${owner.namespace}:${owner.address}`;
  const read = useCallback(async () => { const r = await automationWalletFunds(owner, grantId).catch(() => null); setFunds(r?.ok ? r.value : null); setFailed(!r?.ok); }, [ownerKey, grantId]);
  useEffect(() => { void read(); }, [read, settled]);
  /** The person signs in Privy's screen. The server accepts only a transaction to their own wallet. */
  const back = (asset: 'TOKEN' | 'NATIVE') => run(async () => {
    try {
      const p = await automationWalletReturnPrepare(owner, grantId, asset);
      if (!p.ok) return p;
      const u = p.value, raw = await wallets().signTransaction(u.wallet, { to: u.to, data: u.data, value: u.value, chainId: u.chainId, nonce: u.nonce, gas: u.gas, maxFeePerGas: u.maxFeePerGas, maxPriorityFeePerGas: u.maxPriorityFeePerGas },
        { title: t('Return funds'), action: t('{0} {1} to your wallet', u.amount, u.symbol), description: t('From the automation wallet to {0}.', u.recipient) });
      const sent = await automationWalletReturnSubmit(owner, grantId, raw);
      if (sent.ok) setTimeout(() => void read(), 6_000);
      return sent;
    } catch (cause) { return { ok: false, code: codeOf(cause) }; }
  }, 'Sent to your wallet. The balance changes when the network confirms it.');
  if (!funds) return failed ? <p className="muted" role="status">{t('The balance of the automation wallet could not be read now.')} <button type="button" className="ux-link" onClick={() => void read()}>{t('Try again')}</button></p> : <p className="muted" role="status">{t('Reading the balance…')}</p>;
  const token = Number(funds.token) > 0, eth = Number(funds.native) > 0;
  return <div className={styles.funds}>
    <p>{t('Automation wallet')} <WalletAddress address={funds.wallet} ecosystem="evm" network={funds.network}/></p>
    <dl className="automation-facts"><div><dt>{t('Balance')}</dt><dd>{funds.token} {funds.symbol} · {funds.native} ETH</dd></div>
      <div><dt>{t('Enough for')}</dt><dd>{funds.executionsFunded === 0 ? t('No run yet: one needs {0} {1}', funds.perExecution, funds.symbol) : !funds.feeFunded ? t('No run yet: keep at least {0} ETH for fees', funds.maxNetworkFee) : funds.executionsFunded === 1 ? t('1 run') : t('{0} runs', String(funds.executionsFunded))}</dd></div></dl>
    {live && <p className="muted">{t('Send {0} and ETH for fees to this address, on {1} only.', funds.symbol, funds.network)}</p>}
    {token && <p className="muted">{t('Return {0} first: it needs this ETH for its fee.', funds.symbol)}</p>}
    {messages}
    <div className="automation-row-actions"><button type="button" className="workspace-action" disabled={busy} onClick={() => void read()}>{t('Refresh balance')}</button>
      {token && <button type="button" className="workspace-action" disabled={busy} onClick={() => void back('TOKEN')}>{t('Return {0}', funds.symbol)}</button>}
      {eth && <button type="button" className="workspace-action" disabled={busy || token} title={token ? t('Return {0} first: it needs this ETH for its fee.', funds.symbol) : undefined} onClick={() => void back('NATIVE')}>{t('Return {0}', 'ETH')}</button>}</div>
  </div>;
}
