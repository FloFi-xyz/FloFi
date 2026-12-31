// SPDX-License-Identifier: AGPL-3.0-only
'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { BatchCheckPanel } from '../../admin/support/wallet-batch-investigation';
import type { WalletBatchFinding } from '../../user-funded/wallet-batch-investigation';
import { adminPost } from './admin-client';

const OUTCOME: Record<WalletBatchFinding['outcome'], string> = {
  PROVEN_NON_EXECUTION: 'Proven non-execution',
  UNRESOLVED: 'Outcome unresolved',
};
const CANDIDATE: Record<NonNullable<WalletBatchFinding['candidate']>, string> = {
  CONFIRMED_EXECUTION: 'Reviewed calls executed in the candidate transaction. Its link to the Wallet Batch is unverified.',
  CONFIRMED_FAILURE: 'Reviewed calls reverted in the candidate transaction. Its link to the Wallet Batch is unverified.',
};
const DIAGNOSTIC: Record<string, string> = {
  WALLET_BATCH_OWNER_NONCE_ADVANCED: 'The owner nonce advanced. Obtain the original wallet batch status to identify which transaction belongs to this batch.',
  WALLET_BATCH_WINDOW_PROVEN: 'Every transaction of the account inside the batch\'s validity was read: none of them is this batch, and its on-chain deadline has passed in a finalized block.',
  WALLET_BATCH_NOT_EXECUTED: 'Every transaction of the account inside the batch\'s validity was read: this batch never ran and no longer can.',
  WALLET_BATCH_ANSWER_RECOVERED: 'The batch ran. Its transaction was found on chain without the wallet\'s answer.',
  WALLET_BATCH_ANSWER_NOT_RECORDED: 'A transaction with these calls was found, and FloFi did not count it for this request. Run the check to see why.',
  WALLET_BATCH_REVERTED: 'The batch was sent and reverted. Only the network fee was spent.',
  WALLET_BATCH_WINDOW_UNDECIDED: 'FloFi read the account\'s history and it settled nothing. Run the check to see why.',
  WALLET_BATCH_EFFECT_OUTSIDE_REQUEST: 'This request never ran as one batch, and the account made one of its exact calls with a separate transaction inside its validity. Whether that was meant instead, or the wallet sent the batch in pieces, cannot be proven: ask the owner.',
  BATCH_WINDOW_RPC_UNAVAILABLE: 'No configured provider answered for the account\'s history, or for its logs, in the batch\'s validity. The outcome stays unknown. FloFi reads it again by itself.',
  BATCH_WINDOW_OPEN: 'The batch\'s on-chain deadline has not passed in a finalized block yet. FloFi reads it again by itself.',
  BATCH_WINDOW_ACCOUNT_OPERATION_FOUND: 'Another contract acted for this account inside the batch\'s validity (a user operation or a redeemed delegation). FloFi cannot tell from the chain whether it carried this batch: ask the owner.',
  BATCH_WINDOW_ACCOUNT_CODE_UNKNOWN: 'The account runs code FloFi does not recognize, so its activity cannot prove what happened to the batch.',
  BATCH_WINDOW_ACCOUNT_CALL_UNKNOWN: 'The account called itself, or a contract that acts for it, in a way FloFi cannot read inside the batch\'s validity: ask the owner.',
  BATCH_WINDOW_NONCE_UNEXPLAINED: 'One of the account\'s transactions inside the batch\'s validity could not be found, so nothing is proven.',
  BATCH_WINDOW_ACCOUNT_TOO_ACTIVE: 'The account made too many transactions inside the batch\'s validity to read each of them.',
  BATCH_WINDOW_EXECUTED_TWICE: 'Two transactions carry this batch. Compare both with the workflow before deciding the outcome.',
  BATCH_WINDOW_PREPARED_TOO_OFTEN: 'More versions of this request were handed out than FloFi kept, so an unlisted one may have run.',
  WALLET_BATCH_ORIGINAL_STATUS_NEEDED: 'Obtain the original wallet batch status. The nonce cannot establish whether a smart account or relayer sent the calls.',
  WALLET_BATCH_PREPARATION_UNBOUND: 'The saved preparation cannot be tied to one reviewed batch. Preserve the incident for investigation.',
  WALLET_BATCH_READ_RPC_UNAVAILABLE: 'The User-Funded read transport for this network is unavailable.',
  WALLET_BATCH_HISTORICAL_STATE_UNAVAILABLE: 'The required historical or finalized state could not be read. Check the configured archive provider.',
  WALLET_BATCH_TRACE_UNAVAILABLE: 'The finalized transaction trace is unavailable. Use a configured provider with historical call tracing.',
  WALLET_BATCH_RECEIPT_NOT_FINAL: 'Check again after the reported transaction is finalized.',
  WALLET_BATCH_STATUS_ID_MISMATCH: 'Retrieve the response for this batch id from the original wallet.',
  WALLET_BATCH_EVIDENCE_ALREADY_ASSOCIATED: 'The candidate overlaps evidence for another execution. Investigate both records before attributing it.',
  WALLET_BATCH_LATE_ANSWER_UNVERIFIED: 'Late wallet answers cannot be read with this deployment\'s database access. Apply the reviewed privilege policy before relying on a decline proof.',
  WALLET_BATCH_LATE_ANSWER_REPORTED: 'The wallet reported a batch ID or transaction after the workflow stopped. Obtain the original wallet status before deciding the outcome.',
  DECLINE_PROOF_NATIVE_VALUE: 'Native value leaves no ERC-20 transfer log, and this preparation has no usable record of the account\'s balance and code. A decline cannot be proven from missing logs and nonce alone.',
};

export function WalletBatchCheck({ csrf, runId, groups, history, automatic, canCheck }: BatchCheckPanel & {
  readonly csrf: string; readonly runId: string; readonly canCheck: boolean;
}) {
  const router = useRouter();
  const [index, setIndex] = useState(groups[0]?.index ?? 0);
  const [batchId, setBatchId] = useState('');
  const [requestId, setRequestId] = useState('');
  const [hash, setHash] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [finding, setFinding] = useState<WalletBatchFinding | null>(null);
  const group = groups.find(g => g.index === index);
  const alternateId = Boolean(batchId.trim() && batchId.trim().toLowerCase() !== group?.batchId);
  if (!groups.length && !history.length && !automatic.length) return null;
  async function check() {
    if (busy) return;
    setBusy(true);
    setError('');
    setFinding(null);
    const result = await adminPost<{ finding: WalletBatchFinding }>('/admin/api/support', {
      action: 'wallet-batch-check', runId, groupIndex: index, batchId: batchId.trim(), hash: hash.trim(),
      ...(alternateId ? { requestId: requestId.trim() } : {}),
    }, csrf);
    setBusy(false);
    if (!result.ok) { setError(result.code); return; }
    setFinding(result.finding);
    router.refresh();
  }
  return <section className="admin-scope" aria-labelledby="wallet-batch-check-heading">
    <h3 id="wallet-batch-check-heading">Wallet Batch evidence</h3>
    <p>Checks are read-only on chain and recorded in the support audit. The original workflow status stays in the timeline.</p>
    {automatic.length ? <ul className="admin-note-list" aria-label="Automatic wallet batch checks">{automatic.map((a, i) => <li key={i}>
      <strong>Group {a.index + 1} · Read by FloFi</strong> · <code>{a.code}</code>{a.block ? ` · block ${a.block}` : ''}
      {DIAGNOSTIC[a.code] ? <div className="admin-diff">{DIAGNOSTIC[a.code]}</div> : null}
      {a.checkedAt ? <div className="admin-diff"><time dateTime={a.checkedAt}>{a.checkedAt.replace('T', ' ').slice(0, 19)} UTC</time></div> : null}
    {a.contradicted ? <div className="admin-diff">{DIAGNOSTIC.WALLET_BATCH_LATE_ANSWER_REPORTED}</div> : null}</li>)}</ul> : null}
    {canCheck && group ? <form className="admin-form" onSubmit={event => { event.preventDefault(); void check(); }}>
      <label>Batch group <select disabled={busy} value={index} onChange={event => { setIndex(Number(event.target.value)); setBatchId(''); setHash(''); setRequestId(''); setFinding(null); setError(''); }}>
        {groups.map(g => <option key={g.index} value={g.index}>Group {g.index + 1} · {g.chain}</option>)}
      </select></label>
      <p>FloFi request <code>{group.batchId}</code>. Use the original wallet’s <code>wallet_getCallsStatus</code> response for this request.
        Enter its batch id and transaction hash together, or leave both blank: FloFi then reads everything the account did while the request was valid, and can prove that it never ran.</p>
      <label>Returned batch id <input disabled={busy} autoComplete="off" maxLength={256} value={batchId} onChange={event => setBatchId(event.target.value)} /></label>
      <label>Returned transaction hash <input disabled={busy} autoComplete="off" maxLength={66} value={hash} onChange={event => setHash(event.target.value)} /></label>
      {alternateId ?
        <label>Original request ID from the wallet record <input disabled={busy} required autoComplete="off" maxLength={66} value={requestId} onChange={event => setRequestId(event.target.value)} /></label> : null}
      <button className="admin-button" disabled={busy || Boolean(hash.trim()) !== Boolean(batchId.trim())} type="submit">{busy ? 'Checking…' : 'Check batch evidence'}</button>
    </form> : null}
    {error ? <p className="admin-alert" role="alert">Check unavailable. <code>{error}</code></p> : null}
    {finding ? <p role="status"><strong>Group {index + 1} · {OUTCOME[finding.outcome]}</strong> · <code>{finding.code}</code>
      {finding.block ? ` · block ${finding.block}` : ''}{finding.transactionHash ? <> · transaction <code>{finding.transactionHash}</code></> : null}{finding.candidate ? <><br/>{CANDIDATE[finding.candidate]}</> : null}
      {DIAGNOSTIC[finding.code] ? <><br/>{DIAGNOSTIC[finding.code]}</> : null}</p> : null}
    {history.length ? <ul className="admin-note-list" aria-label="Recorded wallet batch checks">{history.map(h => <li key={h.eventId}>
      <strong>Group {h.index + 1} · {h.contradicted ? `${OUTCOME.UNRESOLVED} (earlier proof superseded)` : OUTCOME[h.outcome]}</strong> · <code>{h.code}</code>{h.block ? ` · block ${h.block}` : ''}
      {h.candidate ? <div className="admin-diff">{CANDIDATE[h.candidate]}</div> : null}
      {h.contradicted ? <div className="admin-diff">Recorded as {OUTCOME[h.outcome]}. {DIAGNOSTIC.WALLET_BATCH_LATE_ANSWER_REPORTED}</div> : null}
      <div className="admin-diff"><time dateTime={h.at}>{h.at.replace('T', ' ').slice(0, 19)} UTC</time> · <code>{h.actor}</code></div>
    </li>)}</ul> : null}
  </section>;
}
