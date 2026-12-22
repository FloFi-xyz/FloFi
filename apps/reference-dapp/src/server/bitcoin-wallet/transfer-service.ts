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
 */
import { createHash, randomBytes } from 'node:crypto';
import { parseBitcoinAddress, BITCOIN_MAINNET, hashJournalBytes, RELAY_BITCOIN_DEPOSITORY, relayBitcoinOrderMemo, type ExecutionJournal } from '@defi-workflow-engine/workflow-contracts';
import { appendJournalState, createJournal, logMissing, utf8, type ExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { BITCOIN_TXID } from '@defi-workflow-engine/reference-compiler';
import { isBitcoinTransferAmount, MAX_BITCOIN_SATS, percentOfSats, type BitcoinTransferAmount } from '../../domain/bitcoin-amount.ts';
import type { BitcoinReader } from '../universal-router/bitcoin-chain.ts';
import { readSpendableBitcoinOutputs, type ClassifyBitcoinUtxos } from './spendable.ts';
import { planBitcoinTransfer, type BitcoinTransferPlan, type BitcoinTransferUtxo } from './transfer-plan.ts';
import { verifySignedBitcoinTransfer } from './signed-transfer.ts';
import { bitcoinFeeRate, observeBitcoinTransfer, type BitcoinBroadcaster, type BitcoinTransferObservation } from './network.ts';
import { assertExecutionEnabled } from '../execution-guard.ts';

const X = 'BITCOIN_TRANSFER';
export const BITCOIN_TRANSFER_FLOW = 'bitcoin-transfer';
export const BITCOIN_TRANSFER_ID = /^btctx-[a-f0-9]{32}$/;
const ACCOUNT = /^acct_[0-9a-f]{32}$/;
/** How long an accepted Review may be handed to the wallet; after it, the reserved outpoints are released only if nothing was signed. */
export const BITCOIN_REVIEW_TTL_MS = 10 * 60_000;
const MAX_RECORD_BYTES = 16_777_216;
const MAX_ACCOUNT_INDEX_ENTRIES = 5_000;

export type BitcoinTransferWallet = 'UNISAT' | 'FLOFI_EMBEDDED';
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
  readonly commitment: string;
};
export type BitcoinBridgeBinding = { readonly provider: 'relay'; readonly orderId: string; readonly memo: string; readonly routeCommitment: string;
  readonly quoteExpiresAt: string; readonly bridgeRunId: string };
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
};
export type BitcoinTransferEvidence = { readonly bundleHash: string; readonly bundle: {
  /** The evidence class (the `evidence_objects` domain): never stronger than the run's provenance. */
  readonly environment: 'MAINNET_EXECUTED' | 'MOCKED'; readonly outcome: 'RECONCILED'; readonly network: string; readonly txid: string;
  readonly recipient: string; readonly amountSats: string; readonly feeSats: string; readonly blockHeight: number; readonly blockHash: string;
  readonly confirmations: number; readonly contentHash: string; readonly observedAt: string } };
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
export type BitcoinSpendable = { readonly owner: string; readonly tip: { readonly height: number; readonly blockHash: string }; readonly spendableSats: string;
  readonly reservedSats: string; readonly outputs: number; readonly feeRateSatPerVbyte: number; readonly maxSendableSats: string | null;
  readonly maxFeeSats: string | null; readonly finalConfirmations: number };

const fail = (code: string): never => { throw new Error(code); };
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const iso = (ms: number) => new Date(ms).toISOString();
const outpointName = (utxo: { readonly txid: string; readonly vout: number }) => `${utxo.txid}.${utxo.vout}.btc-outpoint`;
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
      || !/^btcx-[a-f0-9]{32}$/.test(value.bridgeRunId)) return invalid();
  return { provider: 'relay', orderId: value.orderId, memo: value.memo, routeCommitment: value.routeCommitment, quoteExpiresAt: value.quoteExpiresAt, bridgeRunId: value.bridgeRunId };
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
  async function claimOutpoint(utxo: BitcoinTransferUtxo, id: string): Promise<void> {
    const name = outpointName(utxo), line = new TextEncoder().encode(id + '\n');
    if (await log.create(name, line)) return;
    await locked(`claim-${name}`, async () => {
      const text = utf8(await log.read(name)), holder = text.trimEnd().split('\n').at(-1);
      if (holder === id) return;
      if (!holder || !BITCOIN_TRANSFER_ID.test(holder)) fail(`${X}_STORE_CORRUPT`);
      await locked(holder!, async () => {
        const previous = await load(holder!);
        if (!holderReleased(previous, now())) fail(`${X}_OUTPOINT_RESERVED`);
        if (previous.attempt?.state === 'PREPARED')
          await save({ ...transition(previous, 'CANCELLED', {}, iso(now())), authorization: null, error: `${X}_REVIEW_EXPIRED` });
      });
      await log.extend(name, new TextEncoder().encode(text + id + '\n'), bytes => { if (!utf8(bytes).endsWith('\n')) fail(`${X}_STORE_CORRUPT`); });
    });
  }

  function ownerAddress(owner: unknown): string {
    const parsed = parseBitcoinAddress(owner);
    // Source script support follows the verified signing path: Native SegWit (P2WPKH) payment addresses only.
    return parsed?.type === 'P2WPKH' ? parsed.address : fail('BITCOIN_WALLET_ADDRESS_UNSUPPORTED');
  }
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
  function plan(owner: string, recipient: string, amountSats: string, feeRate: number, utxos: readonly BitcoinTransferUtxo[], total: bigint, memo?: string) {
    try {
      return planBitcoinTransfer({ owner, recipient, amountSats, feeRateSatPerVbyte: feeRate, ...memo !== undefined ? { memo } : {},
        // The planner folds at most a sub-dust remainder into the fee; the ceiling never limits the amount (no product cap exists).
        maximumFeeSats: (total > 0n ? (total < MAX_BITCOIN_SATS ? total : MAX_BITCOIN_SATS) : 1n).toString(), utxos });
    } catch (cause) {
      const code = errorCode(cause, `${X}_PLAN_FAILED`);
      if (code === 'BITCOIN_TRANSFER_FUNDS_OR_FEE_LIMIT') fail(`${X}_INSUFFICIENT_SPENDABLE`);
      return fail(code);
    }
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
    /** Read-only: verified spendable balance, live fee rate and the maximum sendable amount to an address of the owner's own type. */
    async spendable(owner: string, recipient?: string, memo?: string): Promise<BitcoinSpendable> {
      const address = ownerAddress(owner);
      const [set, feeRate] = await Promise.all([spendableSet(address, null), bitcoinFeeRate(reader)]);
      let maxSendableSats: string | null = null, maxFeeSats: string | null = null;
      if (set.outputs.length) {
        try {
          // BUILD-BITCOIN-CROSSCHAIN-004: a Bitcoin-origin deposit's MAX also pays for its OP_RETURN marker (`memo`).
          const max = plan(address, recipient && parseBitcoinAddress(recipient) ? recipient : address, 'MAX', feeRate, set.outputs, set.spendableSats, memo);
          maxSendableSats = max.amountSats; maxFeeSats = max.feeSats;
        } catch { /* Nothing sendable above dust at this fee rate. */ }
      }
      return { owner: address, tip: set.tip, spendableSats: set.spendableSats.toString(), reservedSats: set.reservedSats.toString(), outputs: set.outputs.length,
        feeRateSatPerVbyte: feeRate, maxSendableSats, maxFeeSats, finalConfirmations: reader.finalConfirmations };
    },
    /** Prepare + Validate (read-only on the chain): a new run holding the exact unsigned transaction and its Review. Nothing is reserved yet. */
    async simulate(account: string, request: { readonly owner: unknown; readonly recipient: unknown; readonly amount: unknown; readonly wallet: unknown; readonly handoffId?: string;
      /** BUILD-BITCOIN-CROSSCHAIN-004: the cross-chain order this transfer deposits for (recipient = its depository; the plan carries its marker). */
      readonly bridge?: BitcoinBridgeBinding }): Promise<BitcoinTransferRecord> {
      accountCheck(account);
      if (request.handoffId !== undefined && !/^apr_[a-z2-7]{26}$/.test(request.handoffId)) fail('HANDOFF_NOT_FOUND');
      if (request.wallet !== 'UNISAT' && request.wallet !== 'FLOFI_EMBEDDED') fail(`${X}_WALLET_UNSUPPORTED`);
      // For the FloFi (Privy) embedded Bitcoin wallet the provider signs only an opaque 32-byte hash: it neither decodes the transaction nor shows its
      // recipient, amount and fee, and its PSBT method refuses TEE wallets, which these are (checked with @privy-io/react-auth 3.54.0 and js-sdk-core
      // 0.83.0 on 2026-12-22). Spending from it would be blind signing, so it stays unavailable rather than being simulated as if it could execute.
      if (request.wallet === 'FLOFI_EMBEDDED') fail('BITCOIN_WALLET_SIGNING_UNAVAILABLE');
      const owner = ownerAddress(request.owner);
      const recipient = parseBitcoinAddress(request.recipient) ?? fail('BITCOIN_ADDRESS_INVALID');
      if (recipient.address === owner) fail(`${X}_RECIPIENT_IS_SOURCE`);
      if (!isBitcoinTransferAmount(request.amount)) fail(`${X}_AMOUNT_INVALID`);
      const amount = request.amount as BitcoinTransferAmount;
      const [set, feeRate] = await Promise.all([spendableSet(owner, null), bitcoinFeeRate(reader)]);
      if (!set.outputs.length) fail(`${X}_NO_SPENDABLE_BITCOIN`);
      const amountSats = amount.kind === 'SATS' ? amount.sats : amount.percent === 100 ? 'MAX' : percentOfSats(set.spendableSats.toString(), amount.percent);
      if (amountSats !== 'MAX' && BigInt(amountSats) <= 0n) fail(`${X}_AMOUNT_INVALID`);
      if (amountSats !== 'MAX' && BigInt(amountSats) > set.spendableSats) fail(`${X}_INSUFFICIENT_SPENDABLE`);
      const bridge = request.bridge === undefined ? null : bitcoinBridgeBinding(request.bridge, recipient.address);
      // A deposit pays exactly the order's amount: never MAX or a share computed here (the bridge computed it before quoting), never a remainder.
      if (bridge && amount.kind !== 'SATS') fail(`${X}_AMOUNT_INVALID`);
      const transfer = plan(owner, recipient.address, amountSats, feeRate, set.outputs, set.spendableSats, bridge?.memo);
      if (bridge && transfer.amountSats !== amountSats) fail(`${X}_AMOUNT_INVALID`);
      const debit = BigInt(transfer.amountSats) + BigInt(transfer.feeSats), at = now();
      if (bridge && Date.parse(bridge.quoteExpiresAt) <= at) fail('BITCOIN_BRIDGE_QUOTE_EXPIRED');
      const id = 'btctx-' + randomBytes(16).toString('hex');
      const body: Omit<BitcoinTransferReview, 'commitment'> = {
        format: 'flofi.bitcoin-transfer-review.v1', ...request.handoffId ? { handoffId: request.handoffId } : {}, network: BITCOIN_MAINNET, wallet: 'UNISAT', owner, recipient: recipient.address, recipientType: recipient.type,
        requested: amount, tip: set.tip, spendableSats: set.spendableSats.toString(), reservedSats: set.reservedSats.toString(), feeRateSatPerVbyte: feeRate,
        amountSats: transfer.amountSats, feeSats: transfer.feeSats, changeSats: transfer.changeSats, debitSats: debit.toString(),
        remainingSpendableSats: (set.spendableSats - debit).toString(),
        platformFee: { status: 'NOT_COLLECTED', code: 'PLATFORM_FEE_NETWORK_NOT_COLLECTABLE' }, plan: transfer,
        expiresAt: iso(bridge ? Math.min(at + BITCOIN_REVIEW_TTL_MS, Date.parse(bridge.quoteExpiresAt)) : at + BITCOIN_REVIEW_TTL_MS), ...bridge ? { bridge } : {} };
      const review: BitcoinTransferReview = { ...body, commitment: reviewCommitment(body) };
      let journal = createJournal({ journalId: id, workflowId: id, executionPlanHash: '0x' + transfer.commitment, manifestHash: '0x' + review.commitment });
      const names = journalStep(id);
      for (const [level, entityId, toState, stepId] of [['workflow', id, 'DRAFT', null], ['segment', names.segment, 'PLANNED', null], ['step', names.step, 'PLANNED', names.step],
        ['workflow', id, 'REVIEWED', null], ['workflow', id, 'SIMULATED', null]] as const) {
        journal = appendJournalState(journal, { level, entityId, segmentId: level === 'workflow' ? null : names.segment, stepId, executionAttemptId: null,
          toState, recordedAt: iso(at) }).journal;
      }
      return save({ format: 'flofi.bitcoin-transfer-run.v1', id, account, provenance: input.provenance, createdAt: iso(at), review, authorization: null, attempt: null,
        progress: null, journal, verdict: 'PENDING', evidence: null, error: null });
    },
    /** Review: the owner accepts exactly this commitment (recipient, amount, fee, inputs, outputs) before its expiry. */
    async review(id: string, account: string, commitment: string): Promise<BitcoinTransferRecord> { return locked(idCheck(id), async () => {
      const record = await owned(id, account);
      if (record.attempt || record.review.commitment !== commitment) fail(`${X}_AUTHORIZATION_REPLACED`);
      if (now() >= Date.parse(record.review.expiresAt)) fail(`${X}_REVIEW_EXPIRED`);
      return save({ ...record, authorization: commitment, error: null });
    }); },
    async invalidate(id: string, account: string): Promise<BitcoinTransferRecord> { return locked(idCheck(id), async () => {
      const record = await owned(id, account);
      return record.authorization && !record.attempt ? save({ ...record, authorization: null }) : record;
    }); },
    /**
     * Authorize: fresh verification of every reviewed input (still unspent, still classified plain BTC at a new corroborated tip), the exclusive
     * outpoint reservations, then a durable PREPARED attempt — all before the wallet is asked to sign.
     */
    async begin(id: string, account: string, owner: string): Promise<BitcoinTransferBegin> { return locked(idCheck(id), async () => {
      if (!input.executionEnabled) fail(input.provenance === 'PUBLIC_MAINNET' ? `${X}_MAINNET_EXECUTION_NOT_ENABLED` : `${X}_EXECUTION_NOT_ENABLED`);
      const record = await owned(id, account);
      if (record.authorization !== record.review.commitment) fail(`${X}_REVIEW_REQUIRED`);
      if (record.attempt) fail(`${X}_EXISTING_ATTEMPT_OBSERVE_ONLY`);
      if (ownerAddress(owner) !== record.review.owner) fail(`${X}_WALLET_CHANGED`);
      if (now() >= Date.parse(record.review.expiresAt)) fail(`${X}_REVIEW_EXPIRED`);
      const fresh = await spendableSet(record.review.owner, id);
      const available = new Set(fresh.outputs.map(utxo => `${utxo.txid}:${utxo.vout}:${utxo.valueSats}`));
      if (record.review.plan.inputs.some(utxo => !available.has(`${utxo.txid}:${utxo.vout}:${utxo.valueSats}`))) fail(`${X}_INPUTS_CHANGED_SIMULATE_AGAIN`);
      // Sorted claims: two runs competing for overlapping inputs meet at the same first outpoint.
      const inputs = [...record.review.plan.inputs].sort((a, b) => a.txid === b.txid ? a.vout - b.vout : a.txid < b.txid ? -1 : 1);
      try { for (const utxo of inputs) await claimOutpoint(utxo, id); }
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
          record.progress?.status === 'CONFIRMED' || record.progress?.status === 'CONFLICTED') fail(`${X}_REBROADCAST_NOT_APPLICABLE`);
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
    let observation: BitcoinTransferObservation;
    try { observation = await observeBitcoinTransfer(reader, attempt.txid!, record.review.plan.inputs); }
    catch (cause) {
      const code = errorCode(cause, 'UNIVERSAL_RPC_BITCOIN_UNAVAILABLE');
      return record.error === code ? record : save({ ...record, error: code });
    }
    const at = iso(now()), prior = record.progress;
    const blockHeight = observation.status === 'CONFIRMED' ? observation.blockHeight : null, blockHash = observation.status === 'CONFIRMED' ? observation.blockHash : null;
    const reorganized = Boolean(prior?.blockHash && prior.blockHash !== blockHash) || Boolean(prior?.reorganized);
    const progress: BitcoinTransferProgress = { status: observation.status, at, tipHeight: observation.tipHeight,
      confirmations: observation.status === 'CONFIRMED' || observation.status === 'CONFLICTED' ? observation.confirmations : 0, blockHeight, blockHash,
      conflictingTxid: observation.status === 'CONFLICTED' ? observation.conflictingTxid : null, reorganized };
    let next: BitcoinTransferRecord = { ...record, progress, error: null };
    if (observation.status === 'CONFIRMED') {
      if (attempt.state !== 'PENDING') next = transition(next, 'PENDING', {}, at);
      if (observation.final) {
        const bundle = { environment: record.provenance === 'PUBLIC_MAINNET' ? 'MAINNET_EXECUTED' as const : 'MOCKED' as const, outcome: 'RECONCILED' as const, network: BITCOIN_MAINNET, txid: attempt.txid!,
          recipient: record.review.recipient, amountSats: record.review.amountSats, feeSats: record.review.feeSats, blockHeight: observation.blockHeight,
          blockHash: observation.blockHash, confirmations: observation.confirmations, contentHash: observation.contentHash, observedAt: at };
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
          error: `${X}_CONFLICTED_NOT_EXECUTED` };
      } else next = { ...next, error: `${X}_CONFLICT_PENDING` };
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
