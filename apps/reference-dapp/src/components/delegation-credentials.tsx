// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-AUTOMATION-002: Passkeys and execution Credentials. A passkey is the owner's chain-neutral key for authorizing whole workflows. An
 * execution Credential is a proven wallet enrolled for delegated execution on one chain: the wallet signs ONE bounded grant (an ERC-7710
 * delegation for EVM, an SPL token delegation for Solana) to a session signer dedicated to that grant. Enrollment and revocation signatures
 * belong to the Credential lifecycle — never to a workflow or an execution.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { credentialReverify, credentialRevocationComplete, credentialRevoke, delegationEnabled, delegationOverview, passkeyOptions,
  passkeyRegister, passkeyRevoke } from '../app/delegation-action';
import type { DelegationOverviewView, GrantView, PasskeyView } from '../delegation/views';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { useLocale } from '../i18n/locale';
import { createPasskey, passkeysSupported, sendRevocation, signSolanaWith } from './delegation-browser';
import { DELEGATION_ERROR_TEXT } from './delegated-automations';
import { releaseAutomationWallet } from './automatic-setup';
import { automaticText } from '../domain/automatic-mode';
import { useBuild009Wallet } from '../state/build009-wallet-store';
import { useJupiter } from '../state/jupiter-store';
import { WalletProof, sameWallet, useWalletProof } from './wallet-proof';

export type DelegationAccess = { readonly owner: WorkflowOwner | null; readonly proof: ReturnType<typeof useWalletProof> };
/**
 * Whether the shell's proof is the server-verified, unexpired session of exactly this owner's connected wallet (EVM addresses case-insensitive,
 * Solana exact). A connection alone never is. The server re-verifies the session (and the signed-in account) on every delegation action.
 */
const provenOwner = (access: DelegationAccess) => Boolean(access.owner && sameWallet(access.owner.namespace, access.proof.proven, access.owner.address));
const ERROR_TEXT: Readonly<Record<string, string>> = { ...DELEGATION_ERROR_TEXT, EVM_ACCOUNT_NOT_UPGRADED: 'This account is not a MetaMask smart account yet. Switch it to a smart account in MetaMask, then verify again.',
  ENROLLMENT_SIGNER_MISMATCH: 'The signature came from another account.', ENROLLMENT_SIGNATURE_INVALID: 'The wallet signature is invalid.',
  SOLANA_DELEGATION_NOT_CONFIRMED: 'The delegation is not visible on-chain yet. Verify again in a moment.', WALLET_SESSION_REQUIRED: 'Prove ownership of this wallet first.',
  CREDENTIAL_SCOPE_INVALID: 'Check the tokens and amounts.', WALLET_ACCOUNT_MISMATCH: 'Switch your wallet to the account of this Credential, then try again.',
  SOLANA_WALLET_SESSION_REQUIRED: 'Connect the Solana wallet of this Credential (the one you proved), then try again.', CREDENTIAL_EXPIRY_INVALID: 'Choose an expiry in the future, at most one year away.' };
const STATE: Readonly<Record<string, string>> = { PENDING_SIGNATURE: 'Waiting for your wallet', ACTIVE: 'Active', REVOCATION_REQUESTED: 'Revocation requested', REVOKED: 'Revoked',
  EXPIRED: 'Expired', UNCERTAIN: 'Unverified', FAILED: 'Failed' };
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const codeOf = (cause: unknown) => cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'WALLET_REQUEST_FAILED';
/** Whether this deployment serves delegated execution (null while unknown). */
function useEnabled(): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => { void delegationEnabled().then(r => setEnabled(r.enabled)).catch(() => setEnabled(false)); }, []);
  return enabled;
}
/** An owner's wallet as one key: an EVM address in lowercase (its checksummed form is the same wallet), a Solana address exactly. */
const walletKey = (namespace: WorkflowOwner['namespace'], address: string) => `${namespace}:${namespace === 'eip155' ? address.toLowerCase() : address}`;
type OverviewAnswer = { readonly key: string; readonly overview: DelegationOverviewView | null; readonly code: string | null };
/**
 * The proven owner's passkeys and Credentials. `loading` until the read for exactly this wallet answers: nothing is claimed empty (and no passkey
 * can be added) before it does. A failed read is `code`, shown with "Try again" (`retry` reads again), never an empty list. An answer for an
 * earlier wallet, or an earlier read of this one, never applies. When the server no longer holds the wallet session (`WALLET_SESSION_REQUIRED`),
 * `sessionLost` (the proof's own session read) runs, so the explicit proof returns. Nothing here registers or revokes anything.
 */
function useOverview(owner: WorkflowOwner | null, proven: boolean, sessionLost: () => Promise<unknown>) {
  // Keyed on the owner's identity (the shell builds a new owner object every render) and the proof: an answer for an earlier wallet never applies.
  const key = owner && proven ? walletKey(owner.namespace, owner.address) : null;
  const [answer, setAnswer] = useState<OverviewAnswer | null>(null);
  const latest = useRef(key), epoch = useRef(0), ownerRef = useRef(owner), lost = useRef(sessionLost);
  latest.current = key; ownerRef.current = owner; lost.current = sessionLost;
  const refresh = useCallback(async () => {
    const current = ownerRef.current;
    if (!key || !current) return;
    const read = ++epoch.current;
    // The server matches the wallet session on the canonical address (EVM lowercase), exactly as the key above does.
    const address = current.namespace === 'eip155' ? current.address.toLowerCase() : current.address;
    const r = await delegationOverview({ namespace: current.namespace, address }).catch(() => ({ ok: false as const, code: 'DELEGATION_UNAVAILABLE' }));
    if (latest.current !== key || epoch.current !== read) return;
    setAnswer(r.ok ? { key, overview: r.value, code: null } : { key, overview: null, code: r.code });
    if (!r.ok && r.code === 'WALLET_SESSION_REQUIRED') void lost.current().catch(() => undefined);
  }, [key]);
  const retry = useCallback(() => { setAnswer(null); void refresh(); }, [refresh]);
  useEffect(() => { setAnswer(null); void refresh(); }, [refresh]);
  const current = answer?.key === key ? answer : null;
  return { overview: current?.overview ?? null, code: current?.code ?? null, loading: key !== null && current === null, refresh, retry };
}
/**
 * A failed overview read: what failed, in words where FloFi has them, and an explicit re-read. When the server no longer holds the wallet
 * session, the explicit proof is offered as well (a click, never a silent signature), so a client that still believes the old session can
 * never dead-end on "Try again".
 */
const overviewProblem = (t: ReturnType<typeof useLocale>['t'], code: string, retry: () => void, prove: ReactNode = null) => <div className="ux-panel ux-list-empty">
  <p className="error-banner" role="alert">{ERROR_TEXT[code] ? t(ERROR_TEXT[code]) : t('FloFi could not load your passkeys and Credentials ({0}). Nothing was changed.', code)}</p>
  {code === 'WALLET_SESSION_REQUIRED' && prove}
  <button type="button" className="workspace-action" onClick={retry}>{t('Try again')}</button></div>;
function useRunner(refresh: () => Promise<void>) {
  const { t, language } = useLocale();
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [error, setError] = useState<string | null>(null);
  // A ref lock, not only the rendered `busy`: two clicks in the same frame never start two registrations or revocations.
  const lock = useRef(false);
  const run = useCallback(async (work: () => Promise<{ ok: boolean; code?: string }>, done?: string) => {
    if (lock.current) return false;
    lock.current = true; setBusy(true); setNotice(''); setError(null);
    try { const r = await work(); if (!r.ok) { setError(r.code ?? 'DELEGATION_UNAVAILABLE'); await refresh(); return false; } if (done) setNotice(done); await refresh(); return true; }
    catch (cause) { setError(codeOf(cause)); return false; } finally { lock.current = false; setBusy(false); }
  }, [refresh]);
  const messages: ReactNode = <>{notice && <p className="workspace-notice" role="status">{t(notice)}</p>}
    {error && <p className="error-banner" role="alert">{ERROR_TEXT[error] ? t(ERROR_TEXT[error]) : automaticText(error, language === 'PT' ? 'PT' : 'EN') ?? t('FloFi could not complete this ({0}).', error)}</p>}</>;
  return { busy, run, messages };
}

/** The Passkeys workspace: the placeholder of main until delegated execution is enabled and the owner proved a wallet. */
export function PasskeysPanel({ access, placeholder }: { access: DelegationAccess | undefined; placeholder: ReactNode }) {
  return access ? <PasskeysManager access={access} placeholder={placeholder}/> : <>{placeholder}</>;
}
function PasskeysManager({ access, placeholder }: { access: DelegationAccess; placeholder: ReactNode }) {
  const { t } = useLocale(), owner = access.owner, proven = provenOwner(access);
  const { overview, code, loading, refresh, retry } = useOverview(owner, proven, access.proof.refresh), { busy, run, messages } = useRunner(refresh);
  const [label, setLabel] = useState('This device');
  const enabled = useEnabled();
  // The shell is still reading back a remembered wallet: it may be the owner, so no "Coming soon" yet.
  const evm = useBuild009Wallet(), solana = useJupiter(), restoring = !owner && Boolean(evm.restoring || solana.restoring);
  const checking = <div className="ux-page passkeys"><header className="ux-page-head"><div><h1>{t('Passkeys')}</h1></div></header>
    <p className="muted" role="status">{t('Checking passkeys…')}</p></div>;
  // P0 approved UX (board 15): while availability is still being read, no "Coming soon" is claimed for a deployment that may serve passkeys.
  if (enabled === null && (owner || restoring) || enabled && restoring) return checking;
  // Without delegated execution on this deployment (or without a connected wallet) the workspace shows the placeholder (board 15: "Coming soon").
  if (!enabled || !owner || code === 'DELEGATION_NOT_ENABLED') return <>{placeholder}</>;
  // The connected wallet's server-verified session is still being read: neither the manager nor the proof button (a click there would ask the
  // wallet to sign again although a valid session may exist). A session read for another wallet or account never answers for this one.
  if (!proven && access.proof.checking) return checking;
  if (!proven) return <div className="ux-page passkeys"><header className="ux-page-head"><div><h1>{t('Passkeys')}</h1><p>{t('A passkey is how you authorize automatic workflows: once per workflow, on this device.')}</p></div></header>
    <div className="ux-panel ux-list-empty"><p>{t('Verify wallet ownership to manage passkeys.')}</p><WalletProof namespace={owner.namespace} proof={{ ...access.proof, proven: null }}/></div></div>;
  async function add(event: FormEvent) {
    event.preventDefault();
    if (!overview) return;
    await run(async () => {
      const options = await passkeyOptions(owner!);
      if (!options.ok) return options;
      try { return await passkeyRegister(owner!, await createPasskey(options.value, label.trim() || 'Passkey')); }
      catch (cause) { return { ok: false, code: codeOf(cause) }; }
    }, 'Passkey added.');
  }
  const passkeys: readonly PasskeyView[] = overview?.passkeys ?? [];
  return <section className="ux-page delegation-passkeys" aria-label={t('Passkeys')}>
    <header className="ux-page-head"><div><h1>{t('Passkeys')}</h1><p>{t('A passkey is how you authorize automatic workflows: once per workflow, with this device. It is never a wallet key and never moves funds by itself.')}</p></div></header>
    {messages}
    <form className="automation-inline-form" aria-label={t('Add a passkey')} onSubmit={event => void add(event)}>
      <label>{t('Name')}<input aria-label={t('Passkey name')} value={label} maxLength={40} onChange={e => setLabel(e.currentTarget.value)}/></label>
      {/* Only once this wallet's passkeys are known: an owner who already has passkeys is never offered a blind duplicate. */}
      <button type="submit" className="workspace-action primary-action" disabled={busy || !overview || !passkeysSupported()}>{t('Add a passkey')}</button>
    </form>
    {loading ? <p className="muted" role="status">{t('Checking passkeys…')}</p> : code ? overviewProblem(t, code, retry, <WalletProof namespace={owner.namespace} proof={{ ...access.proof, proven: null }}/>)
      : passkeys.length ? <ul className="delegation-passkey-list">{passkeys.map(p => <li key={p.passkeyId} aria-label={t('Passkey {0}', p.label)}>
      <strong>{p.label}</strong> · {t(p.revoked ? 'Revoked' : 'Active')} · {t('added {0}', new Date(p.createdAt).toLocaleDateString())}
      {!p.revoked && <button type="button" className="workspace-action" disabled={busy} onClick={() => void run(() => passkeyRevoke(owner, p.passkeyId), 'Passkey revoked.')}>{t('Revoke')}</button>}
    </li>)}</ul> : <div className="ux-panel ux-list-empty"><p>{t('No passkeys yet. Add one to get started.')}</p></div>}
    {overview && <section className="ux-panel delegation-credentials" aria-labelledby="grant-revocation">
      <div className="ux-panel-head"><h2 id="grant-revocation">{t('Credentials')}</h2>
        <span className="ux-count">{overview.credentials.reduce((n, c) => n + c.grants.filter(g => g.state === 'ACTIVE').length, 0)}</span></div>
      <p className="muted">{t('Enrollment is retired: FloFi no longer executes from its own account and never pays your network fees. Existing Credentials can still be revoked.')}</p>
      <ul className="automation-list">{overview.credentials.flatMap(c => c.grants).map(g => <GrantCard key={g.grantId} g={g} owner={owner} busy={busy} run={run}/>)}</ul>
    </section>}
  </section>;
}

function GrantCard({ g, owner, busy, run }: { g: GrantView; owner: WorkflowOwner; busy: boolean; run: (work: () => Promise<{ ok: boolean; code?: string }>, done?: string) => Promise<boolean> }) {
  const { t } = useLocale(), evm = useBuild009Wallet(), solana = useJupiter();
  async function finishRevocation() {
    await run(async () => {
      // ADR-0012: the permission of an automation wallet is a key on it, which its owner takes off in their FloFi account.
      if (g.scope.kind === 'AUTOMATION_WALLET') return releaseAutomationWallet(owner, g);
      const payload = g.revocation as Record<string, unknown> | null;
      if (!payload) return { ok: false, code: 'CREDENTIAL_REVOCATION_NOT_REQUESTED' };
      if (g.walletNamespace === 'eip155') {
        // Only the grant's own wallet can disable its delegation; ask nothing of any other account.
        if (evm.account !== g.walletAddress) return { ok: false, code: 'WALLET_ACCOUNT_MISMATCH' };
        await sendRevocation({ from: String(payload.from), to: String(payload.to), data: String(payload.data), chainId: Number(payload.chainId) });
        // Once sent, completion only observes the chain (never a second transaction), whatever the wallet does next.
        return credentialRevocationComplete(owner, g.grantId, {});
      }
      return credentialRevocationComplete(owner, g.grantId, { signedTransaction: await signSolanaWith(g.walletAddress, String(payload.transaction), solana.session) });
    }, g.interrupted || g.state === 'PENDING_SIGNATURE' ? 'Privy confirmed the permission is absent.' : g.scope.kind === 'AUTOMATION_WALLET' ? 'Revoked. FloFi can no longer sign with this wallet.' : 'Revocation submitted by your wallet and checked on-chain.');
  }
  return <li className="automation-card delegation-grant" aria-label={t('Credential {0} on {1}', short(g.walletAddress), g.network)} data-state={g.state}>
    <header className="automation-card-head"><div><h3>{g.network} · {short(g.walletAddress)}</h3><p>{t(g.mechanism === 'EVM_ERC7710_METAMASK_V1_3' ? 'MetaMask delegation (ERC-7710)' : g.scope.kind === 'AUTOMATION_WALLET' ? 'Automation wallet' : 'SPL token delegation')}</p></div>
      <span className="automation-badge" data-state={g.state}>{t(g.interrupted ? 'Setup closed' : STATE[g.state] ?? g.state)}</span></header>
    {g.scope.kind === 'EVM' && g.scope.aave && <p>{t('Aave V3 for this wallet only: supply {0}; variable-rate borrow {1} (on-chain ceiling per call: {2})',
      g.scope.aave.supply.map(x => `${x.asset} ≤ ${x.perCallCap}`).join(', ') || '—', g.scope.aave.borrow.map(x => `${x.asset} ≤ ${x.perCallCap}`).join(', ') || '—',
      g.scope.aave.borrow.map(x => `< ${x.onChainCeiling} ${x.asset}`).join(', ') || '—')}</p>}
    <p>{g.scope.kind === 'EVM' ? t('Uniswap v3 swaps {0}; at most {1} calls ({2} used); recipient: this wallet only', g.scope.pairs.map(p => `${p.input} → ${p.output} ≤ ${p.perCallCap}`).join(', '),
      String(g.scope.maxCalls), String(g.callsUsed))
      : g.scope.kind === 'EVM_WORKFLOW' ? t('Workflow authorization: exactly {0} calls of one workflow run (steps {1}), each usable once; nothing else', String(g.scope.calls),
        g.scope.steps.map(x => String(x + 1)).join(', '))
      : g.scope.kind === 'AUTOMATION_WALLET' ? g.scope.bought ? t('Swap exactly {0} {1} for at least {2} {3}, into {4}', g.scope.amount, g.scope.symbol, g.scope.bought.minimum, g.scope.bought.symbol, g.scope.recipient) : t(g.scope.action === 'DEPOSIT' ? 'Deposit exactly {0} {1} in Aave V3, credited to {2}' : 'Send exactly {0} {1} to {2}', g.scope.amount, g.scope.symbol, g.scope.recipient)
      : t('Spend up to {0} from this wallet’s token account; recipient and program are checked by FloFi, not on-chain', g.scope.tokens.map(x => `${x.amount} ${x.symbol}`).join(', '))}</p>
    <p className="muted">{t('Expires {0}', new Date(g.expiresAt).toLocaleDateString())}{g.verifiedAt ? ` · ${t('verified {0}', new Date(g.verifiedAt).toLocaleString())}` : ''}</p>
    <div className="automation-row-actions">
      {(g.state === 'ACTIVE' || g.state === 'UNCERTAIN') && <button type="button" className="workspace-action" disabled={busy} onClick={() => void run(() => credentialReverify(owner, g.grantId), g.scope.kind === 'AUTOMATION_WALLET' ? 'Checked with Privy.' : 'Verified on-chain.')}>{t('Verify again')}</button>}
      {['ACTIVE', 'UNCERTAIN', 'EXPIRED'].includes(g.state) && <button type="button" className="workspace-action workspace-action-danger" disabled={busy} onClick={() => void run(() => credentialRevoke(owner, g.grantId),
        g.scope.kind === 'AUTOMATION_WALLET' ? 'FloFi stopped using this wallet. Now take its permission off.' : 'FloFi stopped using this Credential. Now confirm the on-chain revocation in your wallet.')}>{t('Revoke credential')}</button>}
      {(g.state === 'REVOCATION_REQUESTED' || g.interrupted || g.state === 'PENDING_SIGNATURE' && g.scope.kind === 'AUTOMATION_WALLET') && <button type="button" className={`workspace-action${g.absent ? '' : ' primary-action'}`} disabled={busy} onClick={() => void finishRevocation()}>{t(g.absent ? 'Verify again' : g.scope.kind === 'AUTOMATION_WALLET' ? 'Finish revoking' : 'Revoke on-chain with your wallet')}</button>}
    </div>
  </li>;
}
