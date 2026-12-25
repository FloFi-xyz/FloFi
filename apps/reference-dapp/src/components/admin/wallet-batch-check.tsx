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
  WALLET_BATCH_EFFECT_OUTSIDE_REQUEST: 'This request never ran as one batch, and the account made one of its exact calls with a separate transaction inside its validity. Whether that was meant instead, or the wallet sent the batch in pieces, cannot be proven: ask the owner.',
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

export function WalletBatchCheck({ csrf, runId, groups, history, canCheck }: BatchCheckPanel & {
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
  if (!groups.length && !history.length) return null;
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
