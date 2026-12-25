// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-003: the coordinator of one owner-signed native BTC transfer on Bitcoin Mainnet (`bitcoin-transfer`, `btctx-` runs).
 * FloFi never holds a key, never signs and broadcasts only the owner's exact reviewed bytes:
 *
 *   simulate (Prepare + Validate: verified, classified, unreserved plain-BTC outpoints; live fee rate; coin selection; unsigned PSBT)
 *   → review (the owner accepts the exact commitment) → begin (Authorize: fresh outpoint verification, durable outpoint reservations, durable
 *   PREPARED before the wallet is asked) → submit (Sign result: the wallet's PSBT or raw transaction is verified against the reviewed plan, the
 *   signed bytes and txid are durable before ONE broadcast) → observe (mempool, block, depth, reorganization, conflicting spend) → reconcile
 *   (final at the deployment's confirmation depth, independent evidence).
 *
 * Bitcoin has no smart-contract simulation: "simulate" here is Bitcoin-native validation (every input independently verified and unspent at a
 * corroborated tip, protected outputs excluded, standardness, dust and fee arithmetic). It never claims more.
 *
 * Durable state lives only in the execution storage port (append-only run logs and fenced leases; PostgreSQL in the cloud, the file store
 * locally). An outpoint belongs to at most one run at a time through an exclusive claim log; a claim is released only when FloFi provably never
 * accepted signed bytes for its holder (cancelled, declined, a signature that did not match the Review, or its Review expired before submission).
 * Bytes FloFi refused are never broadcast by FloFi; should the owner publish them elsewhere, the next run's observation sees the conflicting spend. A submitted transaction keeps its
 * outpoints for good: once broadcast is attempted, only the chain can decide, and a lost broadcast response never frees an input.
 *
 * BUILD-BITCOIN-WALLET-005: a source may be P2WPKH, P2SH-P2WPKH or P2TR (`owner-script.ts`), signed in any wallet FloFi connects; a Review may pay
 * several recipients; the owner chooses the fee rate. A pending transfer may be helped by ONE further run at a time, with its own Review and signature:
 *   RBF   the same inputs and the same payments with a higher fee taken from the change: the two can never both confirm;
 *   CPFP  a child spending the transfer's own change, which FloFi knows is plain BTC because it verified every input it came from.
 * Both need evidence read from the chain at Review, again before the wallet is asked, and again before the broadcast. A Relay deposit is never helped:
 * its order is bound to one transaction.
 */
import { createHash, randomBytes } from 'node:crypto';
import { BATCH_PAYMENT_MAX_RECIPIENTS, BATCH_PAYMENT_MIN_RECIPIENTS, parseBitcoinAddress, BITCOIN_MAINNET, hashJournalBytes, RELAY_BITCOIN_DEPOSITORY, relayBitcoinOrderMemo, type ExecutionJournal } from '@defi-workflow-engine/workflow-contracts';
import { appendJournalState, createJournal, logMissing, utf8, type ExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { BITCOIN_TXID } from '@defi-workflow-engine/reference-compiler';
import { isBitcoinTransferAmount, MAX_BITCOIN_SATS, percentOfSats, type BitcoinTransferAmount } from '../../domain/bitcoin-amount.ts';
import type { BitcoinReader } from '../universal-router/bitcoin-chain.ts';
import { readSpendableBitcoinOutputs, type ClassifyBitcoinUtxos } from './spendable.ts';
import { bitcoinFeeAt, planBitcoinTransfer, type BitcoinPayment, type BitcoinTransferPlan, type BitcoinTransferPlanInput, type BitcoinTransferUtxo } from './transfer-plan.ts';
import { bitcoinOwnerScript, type BitcoinOwnerScript } from './owner-script.ts';
import { verifySignedBitcoinTransfer } from './signed-transfer.ts';
import { bitcoinFeeRates, bitcoinMempoolBytes, bitcoinOutputsSpent, observeBitcoinTransfer, type BitcoinBroadcaster, type BitcoinTransferObservation } from './network.ts';
import { bitcoinFeeTarget, bitcoinRateOf, isBitcoinFeeChoice, MAX_BITCOIN_FEE_RATE, STANDARD_FEE, type BitcoinFeeChoice, type BitcoinFeeRates } from '../../domain/bitcoin-fee.ts';
import { mayHavePaid } from '../../domain/bitcoin-transfer-status.ts';
import { assertExecutionEnabled } from '../execution-guard.ts';

const X = 'BITCOIN_TRANSFER';
export const BITCOIN_TRANSFER_FLOW = 'bitcoin-transfer';
export const BITCOIN_TRANSFER_ID = /^btctx-[a-f0-9]{32}$/;
const ACCOUNT = /^acct_[0-9a-f]{32}$/;
/** How long an accepted Review may be handed to the wallet; after it, the reserved outpoints are released only if nothing was signed. */
export const BITCOIN_REVIEW_TTL_MS = 10 * 60_000;
const MAX_RECORD_BYTES = 16_777_216;
const MAX_ACCOUNT_INDEX_ENTRIES = 5_000;

/** The wallets that sign a reviewed PSBT, and the embedded one, which cannot. */
export const BITCOIN_SIGNING_WALLETS = ['UNISAT', 'XVERSE', 'LEATHER'] as const;
export type BitcoinSigningWallet = typeof BITCOIN_SIGNING_WALLETS[number];
export type BitcoinTransferWallet = BitcoinSigningWallet | 'FLOFI_EMBEDDED';
/** P06: the pending transfer this run helps, and what it adds. */
export type BitcoinRecovery = {
  readonly kind: 'RBF' | 'CPFP';
  /** The helped run and its transaction. */ readonly of: string; readonly txid: string;
  /** What that transaction already pays, and what this one adds to what leaves the wallet. */ readonly originalFeeSats: string; readonly additionalFeeSats: string;
  /** The rate the two are worth together to a miner (CPFP), or this transaction's own (RBF). */ readonly effectiveFeeRate: number;
};
export type BitcoinTransferProvenance = 'PUBLIC_MAINNET' | 'MOCKED';
/** The journal's attempt states. A transfer that provably can never land ends EXPIRED (it was seen pending) or NOT_FOUND (it never was). */
export type BitcoinAttemptState = 'PREPARED' | 'CANCELLED' | 'SUBMITTING' | 'SUBMISSION_RESULT_UNKNOWN' | 'PENDING' | 'CONFIRMED' | 'NOT_FOUND' | 'EXPIRED';
export type BitcoinTransferVerdict = 'PENDING' | 'RECONCILED' | 'NOT_EXECUTED';

export type BitcoinTransferReview = {
  readonly format: 'flofi.bitcoin-transfer-review.v1';
  readonly handoffId?: string;
  readonly network: string;
  readonly wallet: BitcoinTransferWallet;
  readonly owner: string;
  readonly recipient: string;
  readonly recipientType: string;
  readonly requested: BitcoinTransferAmount;
  /** The corroborated chain point the spendable set was read at. */
  readonly tip: { readonly height: number; readonly blockHash: string };
  /** Verified plain-BTC outpoints at that point, before and after excluding other runs' reservations. */
  readonly spendableSats: string;
  readonly reservedSats: string;
  readonly feeRateSatPerVbyte: number;
  readonly amountSats: string;
  readonly feeSats: string;
  readonly changeSats: string;
  /** amount + network fee: what leaves the wallet. */
  readonly debitSats: string;
  /** Spendable plain BTC left after this transfer (the change returns to the owner). */
  readonly remainingSpendableSats: string;
  /** FloFi's platform fee on this transfer: never collected on Bitcoin by this build (no on-chain collection path); stated, never hidden. */
  readonly platformFee: { readonly status: 'NOT_COLLECTED'; readonly code: 'PLATFORM_FEE_NETWORK_NOT_COLLECTABLE' };
  readonly plan: BitcoinTransferPlan;
  readonly expiresAt: string;
  /**
   * BUILD-BITCOIN-CROSSCHAIN-004: present when this transfer is the native BTC deposit of a cross-chain order (a Bitcoin-origin bridge): the order it
   * funds (Relay: the pinned depository is the recipient and the plan's OP_RETURN carries `0x<orderId>`), the reviewed route's commitment and the
   * quote's expiry (the Review never outlives it). Absent on an ordinary transfer, whose Review is unchanged.
   */
  readonly bridge?: BitcoinBridgeBinding;
  /** BUILD-BITCOIN-WALLET-005 (P04): every payment of a batch, in the reviewed order. `recipient` is the first and `amountSats` the total. */
  readonly payments?: readonly BitcoinPayment[];
  /** P05: the owner's choice, the live rates it was made against and the blocks they expected (null: under the slowest of them). */
  readonly fee?: { readonly choice: BitcoinFeeChoice; readonly rates: BitcoinFeeRates; readonly targetBlocks: number | null };
  /** P06: present when this run helps a pending transfer. */
  readonly recovery?: BitcoinRecovery;
  readonly commitment: string;
};
export type BitcoinBridgeBinding = { readonly provider: 'relay'; readonly orderId: string; readonly memo: string; readonly routeCommitment: string;
  readonly quoteExpiresAt: string; readonly bridgeRunId: string;
  /** BUILD-FLOFI-FINANCIAL-RELIABILITY-001 (P01): the approval this deposit pays. The run stays the bridge's: only `handoffId` makes a transfer an approval's own. */ readonly approvalId?: string };
export type BitcoinTransferAttempt = {
  readonly state: BitcoinAttemptState;
  readonly preparedAt: string;
  /** The verified signed transaction (raw hex) and its id, durable before the broadcast. */
  readonly rawHex: string | null;
  readonly txid: string | null;
  readonly broadcasts: number;
  readonly reconciled: boolean;
};
export type BitcoinTransferProgress = {
  readonly status: BitcoinTransferObservation['status'];
  readonly at: string;
  readonly tipHeight: number;
  readonly confirmations: number;
  readonly blockHeight: number | null;
  readonly blockHash: string | null;
  readonly conflictingTxid: string | null;
  /** The block FloFi saw earlier is no longer the one holding this transaction (or it left the chain): a reorganization was observed. */
  readonly reorganized: boolean;
  /** BUILD-BITCOIN-WALLET-005 (P06): the conflicting transaction is this payment's own other version (a replacement, or what it replaced). */
  readonly conflictingRunId?: string;
};
export type BitcoinTransferEvidence = { readonly bundleHash: string; readonly bundle: {
  /** The evidence class (the `evidence_objects` domain): never stronger than the run's provenance. */
  readonly environment: 'MAINNET_EXECUTED' | 'MOCKED'; readonly outcome: 'RECONCILED'; readonly network: string; readonly txid: string;
  readonly recipient: string; readonly amountSats: string; readonly feeSats: string; readonly blockHeight: number; readonly blockHash: string;
  readonly confirmations: number; readonly contentHash: string; readonly observedAt: string;
  readonly payments?: readonly BitcoinPayment[]; readonly recovery?: Pick<BitcoinRecovery, 'kind' | 'of' | 'txid'> } };
export type BitcoinTransferRecord = {
  readonly format: 'flofi.bitcoin-transfer-run.v1';
  readonly id: string;
  readonly account: string;
  readonly provenance: BitcoinTransferProvenance;
  readonly createdAt: string;
  readonly review: BitcoinTransferReview;
  readonly authorization: string | null;
  readonly attempt: BitcoinTransferAttempt | null;
  readonly progress: BitcoinTransferProgress | null;
  readonly journal: ExecutionJournal;
  readonly verdict: BitcoinTransferVerdict;
  readonly evidence: BitcoinTransferEvidence | null;
  readonly error: string | null;
  /** Why the wallet returned nothing usable (closed code), when that is how the attempt ended. */
  readonly walletFailure?: string;
};
export type BitcoinTransferBegin = { readonly record: BitcoinTransferRecord; readonly psbtHex: string;
  readonly toSignInputs: readonly { readonly index: number; readonly address: string }[] };
/** Whether a pending transfer can be helped, and from which rate. `code` says why not. */
export type BitcoinFeeBump = { readonly eligible: true; readonly minimumFeeRate: number } | { readonly eligible: false; readonly code: string };
export type BitcoinFeeOptions = { readonly id: string; readonly currentFeeRate: number; readonly rates: BitcoinFeeRates; readonly rbf: BitcoinFeeBump; readonly cpfp: BitcoinFeeBump };
export type BitcoinSpendable = { readonly feeRates?: BitcoinFeeRates; readonly owner: string; readonly tip: { readonly height: number; readonly blockHash: string }; readonly spendableSats: string;
  readonly reservedSats: string; readonly outputs: number; readonly feeRateSatPerVbyte: number; readonly maxSendableSats: string | null;
  readonly maxFeeSats: string | null; readonly finalConfirmations: number };

const fail = (code: string): never => { throw new Error(code); };
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const iso = (ms: number) => new Date(ms).toISOString();
const outpointName = (utxo: { readonly txid: string; readonly vout: number }) => `${utxo.txid}.${utxo.vout}.btc-outpoint`;
/** Whether a transaction pays everyone this Review does, each their exact amount: the same payment, sent by the owner's wallet at another fee. */
function paysAll(review: BitcoinTransferReview, outputs: readonly { readonly scriptPubKey: string; readonly valueSats: string }[]): boolean {
  const left = outputs.map(output => `${output.scriptPubKey}:${output.valueSats}`);
  return (review.payments ?? [{ recipient: review.recipient, amountSats: review.amountSats }]).every(payment => {
    const at = left.indexOf(`${parseBitcoinAddress(payment.recipient)?.scriptPubKey}:${payment.amountSats}`);
    return at >= 0 && left.splice(at, 1).length === 1;
  });
}
/**
 * Whether it pays anyone this Review pays, any amount: a payment was made, only not the reviewed one, so nothing may say that no bitcoin left. Not asked of a child (it pays the owner). A Relay deposit
 * pays the address every order pays, so it is known by its own order's marker: a wallet that replaced it for a higher fee funded the same order with less.
 */
const paysAny = (review: BitcoinTransferReview, outputs: readonly { readonly scriptPubKey: string }[]): boolean => review.recovery?.kind !== 'CPFP' && (review.bridge
  ? review.plan.outputs.some(own => own.scriptPubKey.startsWith('6a') && outputs.some(output => output.scriptPubKey === own.scriptPubKey))
  : (review.payments ?? [{ recipient: review.recipient }]).some(({ recipient }) => { const script = parseBitcoinAddress(recipient)?.scriptPubKey; return outputs.some(output => output.scriptPubKey === script); }));
/** The one run that may help this one (`claim`): a second replacement or child is refused while it may still land. */
const successorName = (id: string) => `${id}.btc-successor`;
const APPROVAL_ID = /^apr_[a-z2-7]{26}$/;
/** The approval a run pays, by itself or as the deposit of a bridge. */
const approvalOf = (review: Pick<BitcoinTransferReview, 'handoffId' | 'bridge'>): string | undefined => review.handoffId ?? review.bridge?.approvalId;
/** The one run that pays an approval: the same approval is never paid by two transactions (`claim`). */
const approvalName = (handoffId: string) => `${handoffId}.btc-approval`;
/** Bitcoin Core's incremental relay fee: a replacement pays for its own size on top of everything it replaces. */
const INCREMENTAL_RELAY_RATE = 1;
const indexName = (account: string) => `${account}.btc-transfers`;
const errorCode = (cause: unknown, fallback: string) => cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : fallback;
const TERMINAL_ATTEMPTS: readonly BitcoinAttemptState[] = ['CANCELLED', 'CONFIRMED', 'NOT_FOUND', 'EXPIRED'];

function reviewCommitment(review: Omit<BitcoinTransferReview, 'commitment'>): string {
  return sha256('flofi/bitcoin-transfer-review/v1\n' + JSON.stringify(review));
}
function journalStep(id: string) { return { segment: 'btctx-segment', step: 'btctx-transfer', attempt: `${id}.transfer` }; }
function transition(record: BitcoinTransferRecord, state: BitcoinAttemptState, patch: Partial<BitcoinTransferAttempt>, at: string): BitcoinTransferRecord {
  const attempt = record.attempt ?? fail(`${X}_ATTEMPT_MISSING`);
  if (attempt.txid && patch.txid && patch.txid !== attempt.txid) fail(`${X}_TXID_DIVERGENT`);
  if (attempt.state === state) return { ...record, attempt: { ...attempt, ...patch } };
  const names = journalStep(record.id);
  const journal = appendJournalState(record.journal, { level: 'attempt', entityId: names.attempt, segmentId: names.segment, stepId: names.step,
    executionAttemptId: names.attempt, toState: state, recordedAt: at }).journal;
  return { ...record, journal, attempt: { ...attempt, ...patch, state } };
}

/**
 * BUILD-BITCOIN-CROSSCHAIN-004: a deposit binding is exact: Relay's pinned Bitcoin depository is the recipient, the memo is the order id's ASCII text, the
 * route commitment and quote expiry are well formed, and the bridge run is a `btcx-` run.
 */
export function bitcoinBridgeBinding(value: BitcoinBridgeBinding, recipient: string): BitcoinBridgeBinding {
  const invalid = () => fail('BITCOIN_BRIDGE_BINDING_INVALID');
  if (!value || value.provider !== 'relay' || recipient !== RELAY_BITCOIN_DEPOSITORY || typeof value.orderId !== 'string' || !/^0x[0-9a-f]{64}$/.test(value.orderId)
      || value.memo !== relayBitcoinOrderMemo(value.orderId) || typeof value.routeCommitment !== 'string' || !/^0x[0-9a-f]{64}$/.test(value.routeCommitment)
      || typeof value.quoteExpiresAt !== 'string' || !Number.isFinite(Date.parse(value.quoteExpiresAt)) || typeof value.bridgeRunId !== 'string'
      || !/^btcx-[a-f0-9]{32}$/.test(value.bridgeRunId) || value.approvalId !== undefined && !APPROVAL_ID.test(value.approvalId)) return invalid();
  return { provider: 'relay', orderId: value.orderId, memo: value.memo, routeCommitment: value.routeCommitment, quoteExpiresAt: value.quoteExpiresAt, bridgeRunId: value.bridgeRunId,
    ...value.approvalId !== undefined ? { approvalId: value.approvalId } : {} };
}
/** Structural checks of every stored line; history must only ever be extended, never rewritten. */
export function validateBitcoinTransferRecord(record: BitcoinTransferRecord, provenance?: BitcoinTransferProvenance): void {
  const corrupt = () => fail(`${X}_STORE_CORRUPT`);
  if (record?.format !== 'flofi.bitcoin-transfer-run.v1' || !BITCOIN_TRANSFER_ID.test(record.id) || !ACCOUNT.test(record.account) ||
      !['PUBLIC_MAINNET', 'MOCKED'].includes(record.provenance) || (provenance && record.provenance !== provenance)) return corrupt();
  const { commitment, ...rest } = record.review;
  if (reviewCommitment(rest) !== commitment || record.review.network !== BITCOIN_MAINNET || record.journal.journalId !== record.id ||
      (record.authorization !== null && record.authorization !== commitment) || !['PENDING', 'RECONCILED', 'NOT_EXECUTED'].includes(record.verdict)) return corrupt();
  hashJournalBytes(new TextEncoder().encode(JSON.stringify(record.journal)));
  if (record.review.bridge !== undefined) {
    const binding = record.review.bridge;
    try { bitcoinBridgeBinding(binding, record.review.recipient); } catch { corrupt(); }
    if (record.review.plan.memo !== binding.memo || record.review.requested.kind !== 'SATS' || record.review.plan.amountSats !== record.review.requested.sats) corrupt();
  } else if (record.review.plan.memo !== undefined) corrupt();
  // BUILD-BITCOIN-WALLET-005: what the Review says is what its plan builds.
  const { plan, recovery } = record.review;
  if (JSON.stringify(record.review.payments) !== JSON.stringify(plan.payments) || record.review.amountSats !== plan.amountSats || record.review.feeSats !== plan.feeSats || record.review.owner !== plan.owner ||
      (recovery?.kind === 'RBF') !== (plan.everyInput === true) || (recovery?.kind === 'CPFP') !== (plan.childOfPending === true) ||
      recovery && (!BITCOIN_TRANSFER_ID.test(recovery.of) || recovery.of === record.id || !BITCOIN_TXID.test(recovery.txid) || record.review.bridge !== undefined) ||
      recovery?.kind === 'CPFP' && (plan.inputs.length !== 1 || plan.inputs[0]!.txid !== recovery.txid || plan.recipient !== plan.owner)) corrupt();
  const attempt = record.attempt;
  if (!attempt) { if (record.verdict !== 'PENDING' || record.evidence) corrupt(); return; }
  const entry = [...record.journal.entries].reverse().find(e => e.entityId === `${record.id}.transfer`);
  if (entry?.toState !== attempt.state || attempt.reconciled !== (attempt.state === 'CONFIRMED') || (record.verdict === 'RECONCILED') !== attempt.reconciled ||
      (record.evidence !== null) !== (record.verdict === 'RECONCILED') || (attempt.txid !== null && attempt.txid !== record.review.plan.txid) ||
      (attempt.rawHex === null) !== (attempt.txid === null) || (['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING', 'CONFIRMED'].includes(attempt.state) && !attempt.rawHex))
    corrupt();
}

export type BitcoinTransferServiceInput = {
  readonly storage: ExecutionStorage;
  readonly reader: BitcoinReader;
  readonly broadcaster: BitcoinBroadcaster | null;
  /** The asset-bearing outpoint classifier for an owner address; null: no provider configured, nothing is spendable. */
  readonly classifier: ((owner: string) => ClassifyBitcoinUtxos) | null;
  readonly provenance: BitcoinTransferProvenance;
  /** Owner execution (begin/submit) is an explicit deployment opt-in; spendable reads, Simulate and Review stay read-only without it. */
  readonly executionEnabled: boolean;
  readonly now?: () => number;
};

export function createBitcoinTransferService(input: BitcoinTransferServiceInput) {
  const { storage, reader } = input, { log, leases } = storage;
  const now = input.now ?? Date.now;
  if (input.provenance === 'PUBLIC_MAINNET' && reader.proofOfWork !== 'MAINNET') fail(`${X}_PROVENANCE_INVALID`);
  const idCheck = (id: unknown): string => typeof id === 'string' && BITCOIN_TRANSFER_ID.test(id) ? id : fail(`${X}_ID_INVALID`);
  const accountCheck = (account: unknown): string => typeof account === 'string' && ACCOUNT.test(account) ? account : fail('ACCOUNT_SESSION_REQUIRED');
  const path = (id: string) => idCheck(id) + '.jsonl';

  const validate = (bytes: Uint8Array) => {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!text.endsWith('\n') || bytes.length > MAX_RECORD_BYTES) fail(`${X}_STORE_CORRUPT`);
    let prior: BitcoinTransferRecord | null = null;
    for (const line of text.trimEnd().split('\n')) {
      const record = JSON.parse(line) as BitcoinTransferRecord;
      validateBitcoinTransferRecord(record, input.provenance);
      if (prior) {
        const prefix = (a: unknown[], b: unknown[]) => b.length >= a.length && JSON.stringify(b.slice(0, a.length)) === JSON.stringify(a);
        if (record.id !== prior.id || record.account !== prior.account || record.review.commitment !== prior.review.commitment ||
            !prefix(prior.journal.entries, record.journal.entries) || (prior.attempt && !record.attempt) ||
            (prior.verdict !== 'PENDING' && record.verdict !== prior.verdict) ||
            (prior.attempt?.rawHex && prior.attempt.rawHex !== record.attempt?.rawHex) ||
            (prior.evidence && JSON.stringify(prior.evidence) !== JSON.stringify(record.evidence))) fail(`${X}_STORE_CORRUPT`);
      }
      prior = record;
    }
  };
  const load = async (id: string): Promise<BitcoinTransferRecord> => {
    const bytes = await log.read(path(id));
    if (!bytes) throw logMissing(path(id));
    validate(bytes);
    return JSON.parse(utf8(bytes).trimEnd().split('\n').at(-1)!) as BitcoinTransferRecord;
  };
  const save = async (record: BitcoinTransferRecord): Promise<BitcoinTransferRecord> => {
    const prior = await log.read(path(record.id));
    const next = new TextEncoder().encode((prior ? utf8(prior) : '') + JSON.stringify(record) + '\n');
    if (prior) await log.extend(path(record.id), next, validate);
    else { validate(next); if (!await log.create(path(record.id), next)) fail(`${X}_ID_COLLISION`); }
    return record;
  };
  const owned = async (id: string, account: string): Promise<BitcoinTransferRecord> => {
    const record = await load(id);
    // Account isolation: a run is visible and actionable only for the FloFi account that created it.
    if (record.account !== accountCheck(account)) fail(`${X}_NOT_FOUND`);
    return record;
  };
  const locked = <T,>(key: string, action: () => Promise<T>) => leases.hold(key, action);

  /**
   * The account's transfer runs (newest last): append-only index segments in the same storage, each holding at most MAX_ACCOUNT_INDEX_ENTRIES ids
   * (`<account>.btc-transfers`, then `.1`, `.2`…), so a long history never stops new transfers. Reads cover the last two segments (the list is bounded).
   */
  const segmentName = (account: string, n: number) => n === 0 ? indexName(account) : `${indexName(account)}.${n}`;
  async function lastSegment(account: string): Promise<number> {
    let n = 0;
    while (await log.read(segmentName(account, n + 1))) n++;
    return n;
  }
  const segmentIds = (bytes: Uint8Array | null) => bytes ? utf8(bytes).trimEnd().split('\n').filter(Boolean) : [];
  async function indexRuns(account: string): Promise<readonly string[]> {
    const last = await lastSegment(account);
    const segments = await Promise.all((last > 0 ? [last - 1, last] : [0]).map(n => log.read(segmentName(account, n))));
    return segments.flatMap(segmentIds);
  }
  async function addToIndex(account: string, id: string): Promise<void> {
    const line = new TextEncoder().encode(id + '\n');
    await locked(`index-${account}`, async () => {
      const n = await lastSegment(account), name = segmentName(account, n), bytes = await log.read(name), ids = segmentIds(bytes);
      if (ids.includes(id)) return;
      if (!bytes || ids.length >= MAX_ACCOUNT_INDEX_ENTRIES) {
        if (!await log.create(bytes ? segmentName(account, n + 1) : name, line)) fail(`${X}_BUSY`);
        return;
      }
      await log.extend(name, new TextEncoder().encode(utf8(bytes) + id + '\n'), next => {
        if (!utf8(next).split('\n').filter(Boolean).every(entry => BITCOIN_TRANSFER_ID.test(entry))) fail(`${X}_STORE_CORRUPT`);
      });
    });
  }

  /** A holder no longer needs its outpoints when FloFi never accepted (and so never broadcast) signed bytes for it. Read-only. */
  const holderReleased = (holder: BitcoinTransferRecord, at: number) =>
    !holder.attempt?.rawHex && (!holder.attempt || holder.attempt.state === 'CANCELLED' || (holder.attempt.state === 'PREPARED' && at > Date.parse(holder.review.expiresAt)));
  async function currentHolder(utxo: BitcoinTransferUtxo): Promise<string | null> {
    const bytes = await log.read(outpointName(utxo));
    return bytes ? utf8(bytes).trimEnd().split('\n').at(-1) ?? null : null;
  }
  /** Outpoints reserved by another unreleased run (excluded from planning and MAX). */
  async function reservedBy(utxos: readonly BitcoinTransferUtxo[], self: string | null): Promise<ReadonlySet<string>> {
    const at = now(), reserved = new Set<string>();
    await Promise.all(utxos.map(async utxo => {
      const holder = await currentHolder(utxo);
      if (!holder || holder === self) return;
      const record = await load(holder).catch(() => null);
      if (!record || !holderReleased(record, at)) reserved.add(`${utxo.txid}:${utxo.vout}`);
    }));
    return reserved;
  }
  /**
   * Exclusive claim of one outpoint for run `id`. Creation is atomic in the storage (a unique row in PostgreSQL, an exclusive file locally), so two
   * tabs, devices or API replicas can never both hold it. Taking over from a previous holder happens under that holder's own run lease, so its
   * submit cannot race the takeover: an expired, unsigned PREPARED holder is cancelled first and only then loses the outpoint.
   */
  const claimOutpoint = (utxo: BitcoinTransferUtxo, id: string) => claim(outpointName(utxo), id, `${X}_OUTPOINT_RESERVED`);
  async function claim(name: string, id: string, taken: string, yields: (holder: BitcoinTransferRecord) => Promise<boolean> = async () => false): Promise<void> {
    const line = new TextEncoder().encode(id + '\n');
    if (await log.create(name, line)) return;
    await locked(`claim-${name}`, async () => {
      const text = utf8(await log.read(name)), holder = text.trimEnd().split('\n').at(-1);
      if (holder === id) return;
      if (!holder || !BITCOIN_TRANSFER_ID.test(holder)) fail(`${X}_STORE_CORRUPT`);
      await locked(holder!, async () => {
        const previous = await load(holder!);
        if (!holderReleased(previous, now()) && !await yields(previous)) fail(taken);
        if (previous.attempt?.state === 'PREPARED')
          await save({ ...transition(previous, 'CANCELLED', {}, iso(now())), authorization: null, error: `${X}_REVIEW_EXPIRED` });
      });
      await log.extend(name, new TextEncoder().encode(text + id + '\n'), bytes => { if (!utf8(bytes).endsWith('\n')) fail(`${X}_STORE_CORRUPT`); });
    });
  }

  /** The proven source: its script and, where the address alone does not say it, the key its owner proved. */
  const ownerScript = (owner: unknown, publicKey?: unknown): BitcoinOwnerScript => bitcoinOwnerScript(owner, publicKey) ?? fail('BITCOIN_WALLET_ADDRESS_UNSUPPORTED');
  async function spendableSet(owner: string, self: string | null) {
    if (!input.classifier) fail('BITCOIN_UTXO_CLASSIFIER_NOT_CONFIGURED');
    // Bound the corroborated tip by reading it inside the spendable read (indexers and classifier agree on the same block).
    let tip: { height: number; blockHash: string } | null = null;
    const classify = input.classifier!(owner);
    const outputs = await readSpendableBitcoinOutputs(reader, owner, async request => { tip = { ...request.tip }; return classify(request); });
    if (outputs.length && !tip) fail('BITCOIN_WALLET_UTXO_CLASSIFICATION_INVALID');
    const reserved = await reservedBy(outputs, self);
    const free = outputs.filter(utxo => !reserved.has(`${utxo.txid}:${utxo.vout}`));
    const sum = (list: readonly BitcoinTransferUtxo[]) => list.reduce((total, utxo) => total + BigInt(utxo.valueSats), 0n);
    const resolvedTip = tip ?? await currentTip();
    return { outputs: free, tip: resolvedTip, spendableSats: sum(free), reservedSats: sum(outputs) - sum(free) };
  }
  async function currentTip(): Promise<{ height: number; blockHash: string }> {
    const heights = await Promise.all(reader.indexers.map(async indexer => Number((await indexer.get('/blocks/tip/height'))?.trim())));
    const height = Math.min(...heights);
    if (!Number.isSafeInteger(height) || height < 1) fail('UNIVERSAL_RPC_BITCOIN_INVALID');
    const hash = (await reader.indexers[0]!.get(`/block-height/${height}`))?.trim() ?? '';
    return BITCOIN_TXID.test(hash) ? { height, blockHash: hash } : fail('UNIVERSAL_RPC_BITCOIN_INVALID');
  }
  function plan(request: Omit<BitcoinTransferPlanInput, 'maximumFeeSats'>, total: bigint) {
    try {
      // The planner folds at most a sub-dust remainder into the fee; the ceiling never limits the amount (no product cap exists).
      return planBitcoinTransfer({ ...request, maximumFeeSats: (total > 0n ? (total < MAX_BITCOIN_SATS ? total : MAX_BITCOIN_SATS) : 1n).toString() });
    } catch (cause) {
      const code = errorCode(cause, `${X}_PLAN_FAILED`);
      if (code === 'BITCOIN_TRANSFER_FUNDS_OR_FEE_LIMIT') fail(`${X}_INSUFFICIENT_SPENDABLE`);
      return fail(code);
    }
  }
  const feeChoice = (choice: unknown): BitcoinFeeChoice => choice === undefined ? STANDARD_FEE : isBitcoinFeeChoice(choice) ? choice : fail(`${X}_FEE_RATE_INVALID`);
  /** A new run, Reviewed by nobody yet: what `simulate` and `bump` both end in. Nothing is reserved. */
  async function propose(account: string, id: string, at: number, body: Omit<BitcoinTransferReview, 'commitment'>): Promise<BitcoinTransferRecord> {
    const review: BitcoinTransferReview = { ...body, commitment: reviewCommitment(body) };
    let journal = createJournal({ journalId: id, workflowId: id, executionPlanHash: '0x' + review.plan.commitment, manifestHash: '0x' + review.commitment });
    const names = journalStep(id);
    for (const [level, entityId, toState, stepId] of [['workflow', id, 'DRAFT', null], ['segment', names.segment, 'PLANNED', null], ['step', names.step, 'PLANNED', names.step],
      ['workflow', id, 'REVIEWED', null], ['workflow', id, 'SIMULATED', null]] as const) {
      journal = appendJournalState(journal, { level, entityId, segmentId: level === 'workflow' ? null : names.segment, stepId, executionAttemptId: null,
        toState, recordedAt: iso(at) }).journal;
    }
    return save({ format: 'flofi.bitcoin-transfer-run.v1', id, account, provenance: input.provenance, createdAt: iso(at), review, authorization: null, attempt: null,
      progress: null, journal, verdict: 'PENDING', evidence: null, error: null });
  }

  // ── P06: helping a pending transfer ─────────────────────────────────────────────────────────────────────────────────────────────────────
  /**
   * The other versions of this payment: what it replaced, back to the first, and whatever was prepared to replace any of them. Each is known by the txid
   * its owner reviewed, also when FloFi never received its signature: a wallet may publish what it signed by itself.
   */
  async function versions(record: BitcoinTransferRecord): Promise<readonly BitcoinTransferRecord[]> {
    const found = new Map([[record.id, record]]);
    for (const at of found.values()) {
      const bytes = await log.read(successorName(at.id)), next = bytes ? utf8(bytes).trimEnd().split('\n') : [];
      for (const id of [...at.review.recovery?.kind === 'RBF' ? [at.review.recovery.of] : [], ...next]) {
        const run = found.has(id) ? null : await load(id);
        if (run && (run.review.recovery?.kind === 'RBF' || id === at.review.recovery?.of)) found.set(id, run);
      }
    }
    return [...found.values()].filter(version => version.id !== record.id);
  }
  type Pending = { readonly observation: BitcoinTransferObservation; /** The version of the payment an indexer holds unconfirmed now. */ readonly live: BitcoinTransferRecord | null };
  /**
   * The chain's own answer that this payment has not confirmed in any version: it, or another version of it, is in a mempool, or none is known while
   * every input is still unspent. Anything else is refused with its reason. "Not seen" is never read as "not sent": a replacement spends the same inputs.
   */
  async function pendingEvidence(record: BitcoinTransferRecord): Promise<Pending> {
    if (record.review.bridge) fail('BITCOIN_FEE_BUMP_BRIDGE_UNSUPPORTED');
    if (record.verdict !== 'PENDING' || !record.attempt?.rawHex) fail('BITCOIN_FEE_BUMP_NOT_PENDING');
    const observation = await observeBitcoinTransfer(reader, record.attempt!.txid!, record.review.plan.inputs);
    if (observation.status === 'CONFIRMED') fail('BITCOIN_FEE_BUMP_CONFIRMED');
    if (observation.status === 'CONFLICTED') {
      const live = observation.confirmations === 0 && !observation.final ? (await versions(record)).find(version => version.review.plan.txid === observation.conflictingTxid) : undefined;
      // The version the network holds may itself have confirmed at this depth or another: only an unconfirmed one of ours leaves the payment open.
      return live && (await observeBitcoinTransfer(reader, live.review.plan.txid, live.review.plan.inputs)).status === 'MEMPOOL' ? { observation, live } : fail('BITCOIN_FEE_BUMP_CONFLICTED');
    }
    return { observation, live: observation.status === 'MEMPOOL' ? record : null };
  }
  /** The run that holds a place only one run may take (`claim`), or null when none does or its holder let go. */
  async function holderOf(name: string, yields: (holder: BitcoinTransferRecord) => Promise<boolean> = async () => false): Promise<string | null> {
    const bytes = await log.read(name), holder = bytes ? utf8(bytes).trimEnd().split('\n').at(-1) ?? null : null;
    if (!holder) return null;
    const run = await load(holder);
    return holderReleased(run, now()) || await yields(run) ? null : holder;
  }
  /** A run of the account's index. Null only when there is none by that name: one that cannot be read is never taken for one that paid nothing. */
  const indexed = async (id: string): Promise<BitcoinTransferRecord | null> => await log.read(path(id)) ? load(id) : null;
  /**
   * The run that already pays an approval. One signed before approvals had a place (an earlier release, or a replica still on it beside this one) is found among the account's own runs,
   * also when the place was taken since by a run that let go of it.
   */
  async function approvalHolder(handoffId: string, account: string, self: string | null): Promise<string | null> {
    const holder = await holderOf(approvalName(handoffId), paidNobody);
    if (holder) return holder === self ? null : holder;
    for (const id of (await indexRuns(account)).slice(-100).reverse()) {
      const run = id === self ? null : await indexed(id);
      if (run && approvalOf(run.review) === handoffId && !run.review.recovery && !holderReleased(run, now()) && !await paidNobody(run)) return id;
    }
    return null;
  }
  /** An approval's first transaction gives its place to another only when it provably paid nobody: its inputs went to a transaction that pays none of its recipients. */
  const paidNobody = async (holder: BitcoinTransferRecord) => holder.verdict === 'NOT_EXECUTED' && !mayHavePaid(holder.error);
  /**
   * A child no indexer took gives its place to a replacement of its parent: the child cannot exist without the parent, and the replacement spends the
   * parent's own inputs, so of the three only one payment can ever land.
   */
  const refusedChild = async (holder: BitcoinTransferRecord) => holder.review.recovery?.kind === 'CPFP' && Boolean(holder.attempt?.txid) && await bitcoinMempoolBytes(reader, holder.attempt!.txid!) === null;
  async function rbfEvidence(record: BitcoinTransferRecord, self: string | null): Promise<{ readonly minimumFeeRate: number; /** The most any version of it pays: what a node compares a new one with. */ readonly paidFeeSats: string }> {
    if (record.review.plan.replaceable !== true) fail('BITCOIN_FEE_BUMP_NOT_REPLACEABLE');
    const { live } = await pendingEvidence(record), holder = await holderOf(successorName(record.id), refusedChild);
    if (holder && holder !== self) fail('BITCOIN_FEE_BUMP_IN_PROGRESS');
    if (record.review.changeSats === '0') fail('BITCOIN_FEE_BUMP_NO_CHANGE');
    // Someone already built on an output of the version the network holds: replacing it would evict their transaction too.
    if (live && (await bitcoinOutputsSpent(reader, live.review.plan.txid, live.review.plan.outputs.length)).some(Boolean)) fail('BITCOIN_FEE_BUMP_HAS_DESCENDANTS');
    const size = record.review.plan.virtualSizeUpperBound, paidFeeSats = live && BigInt(live.review.feeSats) > BigInt(record.review.feeSats) ? live.review.feeSats : record.review.feeSats;
    return { minimumFeeRate: Math.ceil((Number(paidFeeSats) + size * INCREMENTAL_RELAY_RATE) / size), paidFeeSats };
  }
  /** The transfer's own change, still unspent and unconfirmed: plain BTC, because every input it comes from was verified as such and nothing in it carries data. */
  async function cpfpEvidence(record: BitcoinTransferRecord, self: string | null): Promise<{ readonly change: BitcoinTransferUtxo; readonly minimumFeeRate: number }> {
    const { plan: sent, recovery } = record.review;
    const { observation, live } = await pendingEvidence(record), holder = await holderOf(successorName(record.id));
    if (holder && holder !== self) fail('BITCOIN_FEE_BUMP_IN_PROGRESS');
    if (recovery?.kind === 'CPFP' || sent.memo !== undefined) fail('BITCOIN_FEE_BUMP_NOT_PENDING');
    if (observation.status !== 'MEMPOOL' || live !== record) fail('BITCOIN_FEE_BUMP_NOT_IN_MEMPOOL');
    if (sent.changeSats === '0') fail('BITCOIN_FEE_BUMP_NO_CHANGE');
    const vout = sent.outputs.length - 1, output = sent.outputs[vout]!, owner = ownerScript(sent.owner, sent.publicKey);
    if (output.scriptPubKey !== owner.scriptPubKey || output.valueSats !== sent.changeSats) fail('BITCOIN_FEE_BUMP_NO_CHANGE');
    // The bytes an indexer holds are the bytes the owner signed: the change exists as reviewed.
    if (await bitcoinMempoolBytes(reader, record.attempt!.txid!) !== record.attempt!.rawHex) fail('BITCOIN_FEE_BUMP_NOT_IN_MEMPOOL');
    if ((await bitcoinOutputsSpent(reader, record.attempt!.txid!, sent.outputs.length))[vout]) fail('BITCOIN_FEE_BUMP_HAS_DESCENDANTS');
    return { change: { txid: record.attempt!.txid!, vout, valueSats: sent.changeSats, scriptPubKey: owner.scriptPubKey, confirmations: 0, coinbase: false },
      minimumFeeRate: Math.floor(Number(record.review.feeSats) / sent.virtualSizeUpperBound) + 1 };
  }
  const unaffordable = <T,>(work: () => T): T => { try { return work(); } catch (cause) {
    return fail([`${X}_INSUFFICIENT_SPENDABLE`, `${X}_OUTPUT_DUST`].includes(errorCode(cause, '')) ? 'BITCOIN_FEE_BUMP_CHANGE_INSUFFICIENT' : errorCode(cause, `${X}_PLAN_FAILED`)); } };
  const sourceOf = (sent: BitcoinTransferPlan) => ({ owner: sent.owner, ...sent.publicKey ? { publicKey: sent.publicKey } : {} });
  /** The same payment from the same inputs at another rate: only the change is less. */
  const replacementOf = ({ review: { plan: sent } }: BitcoinTransferRecord, feeRateSatPerVbyte: number) => unaffordable(() => plan({ ...sourceOf(sent), recipient: sent.recipient, amountSats: sent.amountSats,
    ...sent.payments ? { payments: sent.payments } : {}, feeRateSatPerVbyte, utxos: sent.inputs, everyInput: true, replaceable: true }, sent.inputs.reduce((sum, utxo) => sum + BigInt(utxo.valueSats), 0n)));
  /** The child that lifts a transfer and itself to `rate` together, and the child's own rate. */
  function childOf({ review: { plan: sent, feeSats } }: BitcoinTransferRecord, change: BitcoinTransferUtxo, rate: number): BitcoinTransferPlan {
    const child = (feeRateSatPerVbyte: number) => unaffordable(() => plan({ ...sourceOf(sent), recipient: sent.owner, amountSats: 'MAX', feeRateSatPerVbyte, utxos: [change], childOfPending: true }, BigInt(change.valueSats)));
    const size = child(1).virtualSizeUpperBound, missing = bitcoinFeeAt(sent.virtualSizeUpperBound + size, rate) - BigInt(feeSats), childRate = Math.max(1, Math.ceil(Number(missing) / size));
    // A node's own guard against a mistyped fee looks at the child alone.
    if (childRate > MAX_BITCOIN_FEE_RATE) fail('BITCOIN_FEE_BUMP_RATE_TOO_HIGH');
    return child(childRate);
  }
  /** The lowest rate each kind accepts, only when the transfer's own money can pay it. */
  const rbfOption = async (record: BitcoinTransferRecord) => { const evidence = await rbfEvidence(record, null); replacementOf(record, evidence.minimumFeeRate); return evidence; };
  const cpfpOption = async (record: BitcoinTransferRecord) => { const evidence = await cpfpEvidence(record, null); childOf(record, evidence.change, evidence.minimumFeeRate); return evidence; };
  const option = (work: Promise<{ readonly minimumFeeRate: number }>): Promise<BitcoinFeeBump> => work.then(({ minimumFeeRate }) => ({ eligible: true as const, minimumFeeRate }), (cause: unknown) => {
    const code = errorCode(cause, 'UNIVERSAL_RPC_BITCOIN_UNAVAILABLE');
    return { eligible: false as const, code };
  });
  /** The helped run's evidence again, for a run about to be signed or sent. */
  async function recheckRecovery(record: BitcoinTransferRecord): Promise<void> {
    const recovery = record.review.recovery!, helped = await owned(recovery.of, record.account);
    if (helped.attempt?.txid !== recovery.txid) fail('BITCOIN_FEE_BUMP_NOT_PENDING');
    // The exact transaction the owner reviewed is already out (their wallet published it): nothing is left to prevent, only to record and follow.
    if (['MEMPOOL', 'CONFIRMED'].includes((await observeBitcoinTransfer(reader, record.review.plan.txid, record.review.plan.inputs)).status)) return;
    if (recovery.kind === 'RBF') await rbfEvidence(helped, record.id);
    else await cpfpEvidence(helped, record.id);
  }

  return {
    load: (id: string) => load(idCheck(id)),
    status: (id: string, account: string) => owned(idCheck(id), account),
    executionEnabled: input.executionEnabled,
    info: () => ({ executionEnabled: input.executionEnabled, classifierConfigured: input.classifier !== null, network: BITCOIN_MAINNET,
      finalConfirmations: reader.finalConfirmations }),
    /** The account's transfers, newest first (bounded), each re-validated from its own log. */
    async list(account: string, limit = 20): Promise<readonly BitcoinTransferRecord[]> {
      const ids = (await indexRuns(accountCheck(account))).slice(-Math.min(Math.max(1, limit), 100)).reverse();
      const records = await Promise.all(ids.map(id => owned(id, account).catch(() => null)));
      return records.filter((record): record is BitcoinTransferRecord => record !== null);
    },
    /**
     * Read-only: verified spendable balance, live fee rates and the maximum sendable amount to an address of the owner's own type, at the rate the
     * owner chose. BUILD-BITCOIN-CROSSCHAIN-004: a Bitcoin-origin deposit's MAX also pays for its OP_RETURN marker (`memo`).
     */
    async spendable(owner: string, recipient?: string, options: { readonly memo?: string | undefined; readonly publicKey?: string | undefined; readonly fee?: BitcoinFeeChoice | undefined } = {}): Promise<BitcoinSpendable> {
      const source = ownerScript(owner, options.publicKey), choice = feeChoice(options.fee);
      const [set, feeRates] = await Promise.all([spendableSet(source.address, null), bitcoinFeeRates(reader)]), feeRate = bitcoinRateOf(choice, feeRates);
      let maxSendableSats: string | null = null, maxFeeSats: string | null = null;
      if (set.outputs.length) {
        try {
          const max = plan({ owner: source.address, ...source.publicKey ? { publicKey: source.publicKey } : {}, recipient: recipient && parseBitcoinAddress(recipient) ? recipient : source.address, amountSats: 'MAX',
            feeRateSatPerVbyte: feeRate, utxos: set.outputs, ...options.memo !== undefined ? { memo: options.memo } : {} }, set.spendableSats);
          maxSendableSats = max.amountSats; maxFeeSats = max.feeSats;
        } catch { /* Nothing sendable above dust at this fee rate. */ }
      }
      return { owner: source.address, tip: set.tip, spendableSats: set.spendableSats.toString(), reservedSats: set.reservedSats.toString(), outputs: set.outputs.length,
        feeRateSatPerVbyte: feeRate, feeRates, maxSendableSats, maxFeeSats, finalConfirmations: reader.finalConfirmations };
    },
    /** Whether an approval has its transaction: one that may pay, is on its way or did. A bridge asks before it asks for a quote. */
    async approvalUsed(handoffId: string, account: string): Promise<boolean> { return await approvalHolder(handoffId, accountCheck(account), null) !== null; },
    /** The bridges whose deposit an earlier release began without saying which approval it pays, and that may still pay or did. Quotes nobody signed are not among them. */
    async unnamedDeposits(account: string): Promise<readonly string[]> {
      const runs = await Promise.all((await indexRuns(accountCheck(account))).slice(-100).map(indexed));
      const held = await Promise.all(runs.map(async run => run?.review.bridge && !approvalOf(run.review) && !holderReleased(run, now()) && !await paidNobody(run) ? run.review.bridge.bridgeRunId : null));
      return held.filter(id => id !== null);
    },
    /** Prepare + Validate (read-only on the chain): a new run holding the exact unsigned transaction and its Review. Nothing is reserved yet. */
    async simulate(account: string, request: { readonly owner: unknown; readonly recipient: unknown; readonly amount: unknown; readonly wallet: unknown; readonly handoffId?: string;
      /** The key the owner proved: needed by a `3…` or `bc1p…` source. */ readonly publicKey?: string;
      /** P04: two or more payments, each an exact amount; `recipient` is the first and `amount` their sum. */ readonly payments?: readonly BitcoinPayment[];
      /** P05: absent, the standard rate. */ readonly fee?: BitcoinFeeChoice;
      /** BUILD-BITCOIN-CROSSCHAIN-004: the cross-chain order this transfer deposits for (recipient = its depository; the plan carries its marker). */
      readonly bridge?: BitcoinBridgeBinding }): Promise<BitcoinTransferRecord> {
      accountCheck(account);
      if (request.handoffId !== undefined && !APPROVAL_ID.test(request.handoffId)) fail('HANDOFF_NOT_FOUND');
      const approval = approvalOf(request);
      if (approval !== undefined && await approvalHolder(approval, account, null)) fail(`${X}_APPROVAL_ALREADY_USED`);
      // For the FloFi (Privy) embedded Bitcoin wallet the provider signs only an opaque 32-byte hash: it neither decodes the transaction nor shows its
      // recipient, amount and fee, and its PSBT method refuses TEE wallets, which these are (checked with @privy-io/react-auth 3.54.0 and js-sdk-core
      // 0.83.0 on 2026-12-22). Spending from it would be blind signing, so it stays unavailable rather than being simulated as if it could execute.
      if (request.wallet === 'FLOFI_EMBEDDED') fail('BITCOIN_WALLET_SIGNING_UNAVAILABLE');
      const wallet = BITCOIN_SIGNING_WALLETS.find(name => name === request.wallet) ?? fail(`${X}_WALLET_UNSUPPORTED`);
      const source = ownerScript(request.owner, request.publicKey), owner = source.address, choice = feeChoice(request.fee);
      const recipient = parseBitcoinAddress(request.recipient) ?? fail('BITCOIN_ADDRESS_INVALID');
      if (recipient.address === owner) fail(`${X}_RECIPIENT_IS_SOURCE`);
      if (!isBitcoinTransferAmount(request.amount)) fail(`${X}_AMOUNT_INVALID`);
      const amount = request.amount as BitcoinTransferAmount, payments = request.payments;
      if (payments) {
        if (!Array.isArray(payments) || payments.length < BATCH_PAYMENT_MIN_RECIPIENTS || payments.length > BATCH_PAYMENT_MAX_RECIPIENTS || amount.kind !== 'SATS' || request.bridge) fail(`${X}_PAYMENTS_INVALID`);
        const to = payments.map(payment => parseBitcoinAddress(payment?.recipient)?.address ?? fail('BITCOIN_ADDRESS_INVALID'));
        if (to.includes(owner)) fail(`${X}_RECIPIENT_IS_SOURCE`);
        // The same address twice reads as a mistake in a list, as in every other Batch Payment.
        if (new Set(to).size !== to.length) fail(`${X}_RECIPIENT_REPEATED`);
      }
      const [set, rates] = await Promise.all([spendableSet(owner, null), bitcoinFeeRates(reader)]), feeRate = bitcoinRateOf(choice, rates);
      if (!set.outputs.length) fail(`${X}_NO_SPENDABLE_BITCOIN`);
      const amountSats = amount.kind === 'SATS' ? amount.sats : amount.percent === 100 ? 'MAX' : percentOfSats(set.spendableSats.toString(), amount.percent);
      if (amountSats !== 'MAX' && BigInt(amountSats) <= 0n) fail(`${X}_AMOUNT_INVALID`);
      if (amountSats !== 'MAX' && BigInt(amountSats) > set.spendableSats) fail(`${X}_INSUFFICIENT_SPENDABLE`);
      const bridge = request.bridge === undefined ? null : bitcoinBridgeBinding(request.bridge, recipient.address);
      // A deposit pays exactly the order's amount: never MAX or a share computed here (the bridge computed it before quoting), never a remainder.
      if (bridge && amount.kind !== 'SATS') fail(`${X}_AMOUNT_INVALID`);
      const transfer = plan({ owner, ...source.publicKey ? { publicKey: source.publicKey } : {}, recipient: recipient.address, amountSats, feeRateSatPerVbyte: feeRate, utxos: set.outputs,
        // A deposit's order is bound to one transaction, so it never signals that another may take its place.
        ...bridge ? { memo: bridge.memo } : { replaceable: true as const }, ...payments ? { payments } : {} }, set.spendableSats);
      if (bridge && transfer.amountSats !== amountSats) fail(`${X}_AMOUNT_INVALID`);
      const debit = BigInt(transfer.amountSats) + BigInt(transfer.feeSats), at = now();
      if (bridge && Date.parse(bridge.quoteExpiresAt) <= at) fail('BITCOIN_BRIDGE_QUOTE_EXPIRED');
      return propose(account, 'btctx-' + randomBytes(16).toString('hex'), at, {
        format: 'flofi.bitcoin-transfer-review.v1', ...request.handoffId ? { handoffId: request.handoffId } : {}, network: BITCOIN_MAINNET, wallet, owner, recipient: recipient.address, recipientType: recipient.type,
        requested: amount, tip: set.tip, spendableSats: set.spendableSats.toString(), reservedSats: set.reservedSats.toString(), feeRateSatPerVbyte: feeRate,
        amountSats: transfer.amountSats, feeSats: transfer.feeSats, changeSats: transfer.changeSats, debitSats: debit.toString(),
        remainingSpendableSats: (set.spendableSats - debit).toString(),
        platformFee: { status: 'NOT_COLLECTED', code: 'PLATFORM_FEE_NETWORK_NOT_COLLECTABLE' }, plan: transfer,
        expiresAt: iso(bridge ? Math.min(at + BITCOIN_REVIEW_TTL_MS, Date.parse(bridge.quoteExpiresAt)) : at + BITCOIN_REVIEW_TTL_MS), ...bridge ? { bridge } : {},
        ...transfer.payments ? { payments: transfer.payments } : {}, fee: { choice, rates, targetBlocks: bitcoinFeeTarget(feeRate, rates) } });
    },
    /** P06, read-only: whether a pending transfer can be replaced or paid for by a child now, and the lowest rate each accepts. */
    async feeOptions(id: string, account: string): Promise<BitcoinFeeOptions> {
      const record = await owned(idCheck(id), account);
      const [rates, rbf, cpfp] = await Promise.all([bitcoinFeeRates(reader), option(rbfOption(record)), option(cpfpOption(record))]);
      return { id: record.id, currentFeeRate: record.review.feeRateSatPerVbyte, rates, rbf, cpfp };
    },
    /**
     * P06: a new run that helps a pending transfer, with its own Review, reservation, signature and single broadcast. RBF: `fee` is the replacement's
     * rate. CPFP: the rate the two transactions reach together. Nothing is reserved here and nothing about the pending transfer changes.
     */
    async bump(account: string, request: { readonly id: string; readonly kind: 'RBF' | 'CPFP'; readonly fee: BitcoinFeeChoice; readonly wallet: unknown }): Promise<BitcoinTransferRecord> {
      const helped = await owned(idCheck(request.id), account), choice = feeChoice(request.fee), { review } = helped, sent = review.plan;
      const wallet = BITCOIN_SIGNING_WALLETS.find(name => name === request.wallet) ?? fail(`${X}_WALLET_UNSUPPORTED`);
      const rates = await bitcoinFeeRates(reader), rate = bitcoinRateOf(choice, rates);
      let transfer: BitcoinTransferPlan, additional: bigint, effective = rate, original = review.feeSats;
      if (request.kind === 'RBF') {
        const { minimumFeeRate, paidFeeSats } = await rbfEvidence(helped, null);
        if (rate < minimumFeeRate) fail('BITCOIN_FEE_BUMP_RATE_TOO_LOW');
        original = paidFeeSats; transfer = replacementOf(helped, rate);
        additional = BigInt(transfer.feeSats) - BigInt(original);
        // Relay policy: more than everything it replaces, by at least its own size.
        if (additional < BigInt(transfer.virtualSizeUpperBound * INCREMENTAL_RELAY_RATE)) fail('BITCOIN_FEE_BUMP_RATE_TOO_LOW');
      } else if (request.kind === 'CPFP') {
        const { change, minimumFeeRate } = await cpfpEvidence(helped, null);
        if (rate < minimumFeeRate) fail('BITCOIN_FEE_BUMP_RATE_TOO_LOW');
        transfer = childOf(helped, change, rate);
        additional = BigInt(transfer.feeSats);
        effective = Number(BigInt(review.feeSats) + additional) / (sent.virtualSizeUpperBound + transfer.virtualSizeUpperBound);
        effective = Math.floor(effective * 1_000) / 1_000;
      } else return fail('BITCOIN_FEE_BUMP_KIND_INVALID');
      const at = now(), tip = await currentTip();
      return propose(account, 'btctx-' + randomBytes(16).toString('hex'), at, {
        format: 'flofi.bitcoin-transfer-review.v1', ...review.handoffId && request.kind === 'RBF' ? { handoffId: review.handoffId } : {}, network: BITCOIN_MAINNET, wallet, owner: sent.owner, recipient: transfer.recipient,
        recipientType: parseBitcoinAddress(transfer.recipient)!.type, requested: { kind: 'SATS', sats: transfer.amountSats }, tip,
        // No other coin is read or touched: the Review is about this payment's own inputs or change.
        spendableSats: '0', reservedSats: '0', remainingSpendableSats: '0', feeRateSatPerVbyte: transfer.feeRateSatPerVbyte, amountSats: transfer.amountSats, feeSats: transfer.feeSats, changeSats: transfer.changeSats,
        // A replacement debits the payment once, with its whole fee; a child pays its own fee and returns the rest to the owner.
        debitSats: (request.kind === 'RBF' ? BigInt(transfer.amountSats) + BigInt(transfer.feeSats) : additional).toString(),
        platformFee: { status: 'NOT_COLLECTED', code: 'PLATFORM_FEE_NETWORK_NOT_COLLECTABLE' }, plan: transfer, expiresAt: iso(at + BITCOIN_REVIEW_TTL_MS),
        ...transfer.payments ? { payments: transfer.payments } : {}, fee: { choice, rates, targetBlocks: bitcoinFeeTarget(effective, rates) },
        recovery: { kind: request.kind, of: helped.id, txid: helped.attempt!.txid!, originalFeeSats: original, additionalFeeSats: additional.toString(), effectiveFeeRate: effective } });
    },
    /** Review: the owner accepts exactly this commitment (recipient, amount, fee, inputs, outputs) before its expiry. */
    async review(id: string, account: string, commitment: string): Promise<BitcoinTransferRecord> { return locked(idCheck(id), async () => {
      const record = await owned(id, account);
      if (record.attempt || record.review.commitment !== commitment || record.error === `${X}_REVIEW_WITHDRAWN`) fail(`${X}_AUTHORIZATION_REPLACED`);
      if (now() >= Date.parse(record.review.expiresAt)) fail(`${X}_REVIEW_EXPIRED`);
      return save({ ...record, authorization: commitment, error: null });
    }); },
    /** The owner changed something: this Review is over for good, authorized or not, in this tab or another. One already handed to the wallet is not undone here. */
    async invalidate(id: string, account: string): Promise<BitcoinTransferRecord> { return locked(idCheck(id), async () => {
      const record = await owned(id, account);
      return record.attempt || record.error === `${X}_REVIEW_WITHDRAWN` ? record : save({ ...record, authorization: null, error: `${X}_REVIEW_WITHDRAWN` });
    }); },
    /**
     * Authorize: fresh verification of every reviewed input (still unspent, still classified plain BTC at a new corroborated tip), the exclusive
     * outpoint reservations, then a durable PREPARED attempt — all before the wallet is asked to sign.
     */
    async begin(id: string, account: string, owner: string, /** The approval a bridge's deposit pays, when the deposit does not say it itself. */ approvalId?: string): Promise<BitcoinTransferBegin> { return locked(idCheck(id), async () => {
      if (!input.executionEnabled) fail(input.provenance === 'PUBLIC_MAINNET' ? `${X}_MAINNET_EXECUTION_NOT_ENABLED` : `${X}_EXECUTION_NOT_ENABLED`);
      const record = await owned(id, account);
      if (record.authorization !== record.review.commitment) fail(`${X}_REVIEW_REQUIRED`);
      if (record.attempt) fail(`${X}_EXISTING_ATTEMPT_OBSERVE_ONLY`);
      if (parseBitcoinAddress(owner)?.address !== record.review.owner) fail(`${X}_WALLET_CHANGED`);
      if (now() >= Date.parse(record.review.expiresAt)) fail(`${X}_REVIEW_EXPIRED`);
      if (approvalId !== undefined && !APPROVAL_ID.test(approvalId)) fail('HANDOFF_NOT_FOUND');
      const recovery = record.review.recovery, approval = approvalOf(record.review) ?? approvalId;
      if (recovery) await recheckRecovery(record);
      else {
        const fresh = await spendableSet(record.review.owner, id);
        const available = new Set(fresh.outputs.map(utxo => `${utxo.txid}:${utxo.vout}:${utxo.valueSats}`));
        if (record.review.plan.inputs.some(utxo => !available.has(`${utxo.txid}:${utxo.vout}:${utxo.valueSats}`))) fail(`${X}_INPUTS_CHANGED_SIMULATE_AGAIN`);
      }
      // Sorted claims: two runs competing for overlapping inputs meet at the same first outpoint.
      const inputs = [...record.review.plan.inputs].sort((a, b) => a.txid === b.txid ? a.vout - b.vout : a.txid < b.txid ? -1 : 1);
      // P06: a run that helps another first takes the one place there is for it. A replacement's inputs stay reserved by the transfer it replaces.
      try {
        if (recovery) await claim(successorName(recovery.of), id, 'BITCOIN_FEE_BUMP_IN_PROGRESS', recovery.kind === 'RBF' ? refusedChild : undefined);
        // An approval is one payment. A second transaction for it, from other coins or another tab, is refused here, before any wallet is asked.
        else if (approval && await approvalHolder(approval, account, id)) fail(`${X}_APPROVAL_ALREADY_USED`);
        else if (approval) await claim(approvalName(approval), id, `${X}_APPROVAL_ALREADY_USED`, paidNobody);
        if (recovery?.kind !== 'RBF') for (const utxo of inputs) await claimOutpoint(utxo, id);
      }
      catch (cause) {
        // Any outpoints already claimed by this run are released by recording that nothing was ever signed.
        const code = errorCode(cause, `${X}_OUTPOINT_RESERVED`);
        // Lease contention is transient: nothing was handed to a wallet and an attempt-less holder never blocks another run. Try again.
        if (code.endsWith('_BUSY')) throw cause;
        const at = iso(now()), prepared = { ...record, attempt: { state: 'PREPARED' as const, preparedAt: at, rawHex: null, txid: null, broadcasts: 0, reconciled: false } };
        const names = journalStep(id);
        const journal = appendJournalState(record.journal, { level: 'attempt', entityId: names.attempt, segmentId: names.segment, stepId: names.step,
          executionAttemptId: names.attempt, toState: 'PREPARED', recordedAt: at }).journal;
        await save({ ...transition({ ...prepared, journal }, 'CANCELLED', {}, at), authorization: null, error: code });
        return fail(code);
      }
      // Indexed before PREPARED: if indexing fails, the run has no attempt and its claims release themselves (`holderReleased`).
      await addToIndex(account, id);
      const at = iso(now()), names = journalStep(id);
      const journal = appendJournalState(record.journal, { level: 'attempt', entityId: names.attempt, segmentId: names.segment, stepId: names.step,
        executionAttemptId: names.attempt, toState: 'PREPARED', recordedAt: at }).journal;
      const prepared = await save({ ...record, journal, error: null,
        attempt: { state: 'PREPARED', preparedAt: at, rawHex: null, txid: null, broadcasts: 0, reconciled: false } });
      return { record: prepared, psbtHex: Buffer.from(record.review.plan.psbt, 'base64').toString('hex'),
        toSignInputs: record.review.plan.inputs.map((_, index) => ({ index, address: record.review.owner })) };
    }); },
    /** The wallet returned nothing usable (rejected, closed, switched account or network): no transaction exists; the outpoints are released. */
    async walletFailure(id: string, account: string, code: string): Promise<BitcoinTransferRecord> { return locked(idCheck(id), async () => {
      const record = await owned(id, account);
      if (typeof code !== 'string' || !/^BITCOIN_[A-Z0-9_]{2,70}$/.test(code)) fail(`${X}_DIAGNOSTIC_INVALID`);
      if (!record.attempt || record.attempt.state === 'CANCELLED') return record;
      if (record.attempt.state !== 'PREPARED') fail(`${X}_DIAGNOSTIC_NOT_PRE_SUBMISSION`);
      return save({ ...transition(record, 'CANCELLED', {}, iso(now())), authorization: null, walletFailure: code, error: code });
    }); },
    /**
     * Verify the wallet's signed artifact against the reviewed plan (same inputs, outputs, values, sighash, signatures from the owner key, fee
     * not below the reviewed rate), persist the signed bytes and txid, then broadcast once.
     */
    async submit(id: string, account: string, signed: unknown): Promise<BitcoinTransferRecord> { return locked(idCheck(id), async () => {
      if (!input.executionEnabled) fail(`${X}_MAINNET_EXECUTION_NOT_ENABLED`);
      // The deployment's execution pause stops a broadcast even for an attempt already handed to the wallet.
      assertExecutionEnabled();
      const record = await owned(id, account);
      if (record.attempt?.state !== 'PREPARED' || record.authorization !== record.review.commitment) fail(`${X}_WALLET_HANDOFF_NOT_AUTHORIZED`);
      const cancel = (code: string) => save({ ...transition(record, 'CANCELLED', {}, iso(now())), authorization: null, error: code });
      // An expired Review never reaches the network: its outpoints may already belong to a newer run.
      if (now() >= Date.parse(record.review.expiresAt)) return cancel(`${X}_REVIEW_EXPIRED`);
      let verified: ReturnType<typeof verifySignedBitcoinTransfer>;
      try { verified = verifySignedBitcoinTransfer(record.review.plan, signed); }
      catch { return cancel(`${X}_TRANSACTION_CHANGED`); }
      if (verified.txid !== record.review.plan.txid) return cancel(`${X}_TRANSACTION_CHANGED`);
      // P06: the helped transfer may have confirmed while the owner was signing: then nothing is sent. Unreadable evidence sends nothing either, and leaves the attempt as it was.
      if (record.review.recovery) {
        try { await recheckRecovery(record); }
        catch (cause) {
          const code = errorCode(cause, 'UNIVERSAL_RPC_BITCOIN_UNAVAILABLE');
          if (code.startsWith('BITCOIN_FEE_BUMP_')) return cancel(code);
          throw cause;
        }
      }
      // Durable BEFORE any broadcast: the exact signed bytes and the transaction identity.
      const submitting = await save({ ...transition(record, 'SUBMITTING', { rawHex: verified.rawHex, txid: verified.txid }, iso(now())), error: null });
      return broadcastOnce(submitting);
    }); },
    /** Observe + Confirm + Reconcile: read-only, idempotent, resumable after any restart (also run by the worker with the browser closed). */
    async observe(id: string): Promise<BitcoinTransferRecord> { return locked(idCheck(id), async () => observeRecord(await load(id))); },
    /**
     * The owner asks to send the SAME verified signed bytes again (same txid, same inputs and outputs): never a new transaction, never a fee bump.
     * Only while the transaction is unconfirmed and no conflicting spend is known.
     */
    async rebroadcast(id: string, account: string): Promise<BitcoinTransferRecord> { return locked(idCheck(id), async () => {
      if (!input.executionEnabled) fail(`${X}_MAINNET_EXECUTION_NOT_ENABLED`);
      assertExecutionEnabled();
      const record = await observeRecord(await owned(id, account));
      const attempt = record.attempt;
      if (record.verdict !== 'PENDING' || !attempt?.rawHex || !['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'].includes(attempt.state) ||
          record.progress?.status === 'CONFIRMED' ||
          // P06: a replacement the network has not taken yet may be sent again while the version it replaces is still unconfirmed.
          record.progress?.status === 'CONFLICTED' && !(record.review.recovery?.kind === 'RBF' && record.progress.conflictingRunId && record.progress.confirmations === 0)) fail(`${X}_REBROADCAST_NOT_APPLICABLE`);
      return broadcastOnce(record);
    }); },
  };

  async function broadcastOnce(record: BitcoinTransferRecord): Promise<BitcoinTransferRecord> {
    const attempt = record.attempt!;
    const counted = { ...record, attempt: { ...attempt, broadcasts: attempt.broadcasts + 1 } };
    if (!input.broadcaster) return save({ ...attempt.state === 'PENDING' ? counted : transition(counted, 'SUBMISSION_RESULT_UNKNOWN', {}, iso(now())),
      error: 'BITCOIN_BROADCAST_NOT_CONFIGURED' });
    let outcome: Awaited<ReturnType<BitcoinBroadcaster>>;
    try { outcome = await input.broadcaster(attempt.rawHex!, attempt.txid!); }
    catch (cause) { outcome = { kind: 'UNKNOWN', code: errorCode(cause, 'BITCOIN_BROADCAST_UNAVAILABLE') }; }
    // A refusal is not proof the transaction cannot land (another node may hold it): only observation of the chain resolves the attempt.
    if (outcome.kind === 'ACCEPTED') return save({ ...transition(counted, 'PENDING', {}, iso(now())), error: null });
    // A transaction already seen pending stays PENDING (a failed resend changes nothing about what the network has seen).
    if (attempt.state === 'PENDING') return save({ ...counted, error: outcome.code });
    return save({ ...transition(counted, 'SUBMISSION_RESULT_UNKNOWN', {}, iso(now())), error: outcome.code });
  }

  async function observeRecord(record: BitcoinTransferRecord): Promise<BitcoinTransferRecord> {
    const attempt = record.attempt;
    if (!attempt || record.verdict !== 'PENDING' || attempt.state === 'CANCELLED') return record;
    if (attempt.state === 'PREPARED') {
      // Recovery never cancels a handoff that may still be in the owner's wallet; an expired one never reached the network (submit refuses it).
      if (now() < Date.parse(record.review.expiresAt)) return record;
      return save({ ...transition(record, 'CANCELLED', {}, iso(now())), authorization: null, error: `${X}_WALLET_NOT_SUBMITTED` });
    }
    // P06: a child spends an output of the transfer it helps: once that transfer provably never lands, neither does the child.
    if (record.review.recovery?.kind === 'CPFP' && (await load(record.review.recovery.of)).verdict === 'NOT_EXECUTED') {
      const at = iso(now()), unknown = attempt.state === 'SUBMITTING' ? transition(record, 'SUBMISSION_RESULT_UNKNOWN', {}, at) : record;
      return save({ ...transition(unknown, unknown.attempt!.state === 'PENDING' ? 'EXPIRED' : 'NOT_FOUND', {}, at), verdict: 'NOT_EXECUTED', error: 'BITCOIN_FEE_BUMP_PARENT_NOT_EXECUTED' });
    }
    let observation: BitcoinTransferObservation;
    try { observation = await observeBitcoinTransfer(reader, attempt.txid!, record.review.plan.inputs); }
    catch (cause) {
      const code = errorCode(cause, 'UNIVERSAL_RPC_BITCOIN_UNAVAILABLE');
      return record.error === code ? record : save({ ...record, error: code });
    }
    const at = iso(now()), prior = record.progress;
    const blockHeight = observation.status === 'CONFIRMED' ? observation.blockHeight : null, blockHash = observation.status === 'CONFIRMED' ? observation.blockHash : null;
    const reorganized = Boolean(prior?.blockHash && prior.blockHash !== blockHash) || Boolean(prior?.reorganized);
    // P06: the spender may be this payment's own other version: the recipient is paid by it, once, and nobody should pay again.
    const version = observation.status === 'CONFLICTED' ? (await versions(record)).find(other => other.review.plan.txid === observation.conflictingTxid) : undefined;
    const progress: BitcoinTransferProgress = { status: observation.status, at, tipHeight: observation.tipHeight,
      confirmations: observation.status === 'CONFIRMED' || observation.status === 'CONFLICTED' ? observation.confirmations : 0, blockHeight, blockHash,
      conflictingTxid: observation.status === 'CONFLICTED' ? observation.conflictingTxid : null, reorganized, ...version ? { conflictingRunId: version.id } : {} };
    let next: BitcoinTransferRecord = { ...record, progress, error: null };
    if (observation.status === 'CONFIRMED') {
      if (attempt.state !== 'PENDING') next = transition(next, 'PENDING', {}, at);
      if (observation.final) {
        const bundle = { environment: record.provenance === 'PUBLIC_MAINNET' ? 'MAINNET_EXECUTED' as const : 'MOCKED' as const, outcome: 'RECONCILED' as const, network: BITCOIN_MAINNET, txid: attempt.txid!,
          recipient: record.review.recipient, amountSats: record.review.amountSats, feeSats: record.review.feeSats, blockHeight: observation.blockHeight,
          blockHash: observation.blockHash, confirmations: observation.confirmations, contentHash: observation.contentHash, observedAt: at,
          ...record.review.payments ? { payments: record.review.payments } : {},
          ...record.review.recovery ? { recovery: { kind: record.review.recovery.kind, of: record.review.recovery.of, txid: record.review.recovery.txid } } : {} };
        next = { ...transition(next, 'CONFIRMED', { reconciled: true }, at), verdict: 'RECONCILED',
          evidence: { bundleHash: '0x' + sha256(JSON.stringify(bundle)), bundle } };
      }
    } else if (observation.status === 'MEMPOOL') {
      if (attempt.state !== 'PENDING') next = transition(next, 'PENDING', {}, at);
    } else if (observation.status === 'CONFLICTED') {
      // Another transaction spent a reviewed input. Only once that spend is final can this transfer provably never land.
      if (observation.final) {
        // The journal's attempt lifecycle: a transfer seen pending ends EXPIRED; one never seen ends NOT_FOUND (via an unknown submission).
        const unknown = attempt.state === 'SUBMITTING' ? transition(next, 'SUBMISSION_RESULT_UNKNOWN', {}, at) : next;
        next = { ...transition(unknown, unknown.attempt!.state === 'PENDING' ? 'EXPIRED' : 'NOT_FOUND', {}, at), verdict: 'NOT_EXECUTED',
          error: version ? `${X}_PAID_BY_OTHER_VERSION` : paysAll(record.review, observation.outputs ?? []) ? `${X}_PAID_BY_OTHER_TRANSACTION`
            : paysAny(record.review, observation.outputs ?? []) ? `${X}_RECIPIENT_PAID_DIFFERENTLY` : `${X}_CONFLICTED_NOT_EXECUTED` };
      } else next = { ...next, error: version ? `${X}_OTHER_VERSION_PENDING` : `${X}_CONFLICT_PENDING` };
    } else {
      next = { ...next, error: attempt.state === 'SUBMISSION_RESULT_UNKNOWN' ? record.error ?? `${X}_NOT_OBSERVED` : `${X}_NOT_OBSERVED` };
    }
    // Only a changed fact is written, so a long wait never grows the run log with identical observations.
    const same = JSON.stringify({ ...next, progress: next.progress && { ...next.progress, at: '', tipHeight: 0 } }) ===
      JSON.stringify({ ...record, progress: record.progress && { ...record.progress, at: '', tipHeight: 0 } });
    return same ? record : save(next);
  }
}
export type BitcoinTransferService = ReturnType<typeof createBitcoinTransferService>;

/** Whether a durable run still needs background observation (never a PREPARED handoff that may still be in the owner's wallet). */
export function bitcoinTransferNeedsObservation(value: unknown): boolean {
  const record = value as BitcoinTransferRecord;
  return record?.verdict === 'PENDING' && !!record.attempt && ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'].includes(record.attempt.state);
}
export const bitcoinAttemptTerminal = (state: BitcoinAttemptState) => TERMINAL_ATTEMPTS.includes(state);
