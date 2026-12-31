// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004: native BTC from an owner-proven UniSat wallet to Ethereum, Base, Arbitrum One, Solana and Robinhood Chain, through
 * the Universal Router's Relay route. No second transfer engine: the deposit is an ordinary BUILD-BITCOIN-WALLET-003 transfer run (`btctx-`) that
 * carries the order binding, so outpoint classification, reservations, PSBT planning, signature verification, the single broadcast and the
 * journal are that engine's. This coordinator (`btcx-` runs, the same storage and account binding) adds the route and its settlement:
 *
 *   Intent → Quote (Relay `/quote/v3` for the proven address; Relay's PSBT is checked against the order, never signed) → Prepare + Validate (FloFi's
 *   own PSBT: the exact order amount to Relay's pinned depository, the order marker, change to the owner) → Review (one commitment over the route
 *   and the deposit's Review) → Authorize (the deposit's outpoint reservations) → Sign (the owner's wallet) → Verify → Broadcast (once) → Source
 *   observation (the deposit's depth, final at six confirmations) → Destination observation (each provider hash verified on the destination chain:
 *   recipient, asset, minimum and order binding) → Reconcile; or a refund, recorded only as the verified Bitcoin transaction paying the owner with
 *   the order's marker.
 *
 * Never: an automatic rebroadcast, rebuild or replacement after an ambiguous outcome; a wrapped or synthetic BTC; a provider's word as settlement.
 */
import { createHash, randomBytes } from 'node:crypto';
import { UNIVERSAL_ROUTER_DEPLOYMENT, type UniversalRouterDeployment } from '@defi-workflow-engine/action-registry';
import { type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { bitcoinOriginOutput, BITCOIN_MAINNET, canonicalUniversalAddress, isUniversalQuoteSubject, RELAY_BITCOIN_DEPOSITORY, relayBitcoinOrderMemo,
  UNIVERSAL_NETWORKS, universalNetworkOfChain, universalRouteCommitment, type UniversalRoute, type UniversalToken } from '@defi-workflow-engine/workflow-contracts';
import { utf8, type ExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { creditFollows, creditOf, type DeliveryCredit } from '../../domain/delivery-credit.ts';
import { evmDeepEnough, evmDeliveryCredit } from '../delivery-credit.ts';
import { isBitcoinTransferAmount, percentOfSats, type BitcoinTransferAmount } from '../../domain/bitcoin-amount.ts';
import type { Rpc } from '../public-testnet-service.ts';
import { solanaTransactionClaim } from '../solana-transaction-claim.ts';
import { verifyBitcoinCredit, type BitcoinReader } from '../universal-router/bitcoin-chain.ts';
import * as evm from '../universal-router/evm-chain.ts';
import { feeObligationFor, type FeeObligation } from '../universal-router/fee-obligation.ts';
import { retainSettlementHint, settlementHashes } from '../universal-router/service.ts';
import type { ProviderStatusHint, UniversalProviderAdapter } from '../universal-router/relay-provider.ts';
import * as sol from '../universal-router/solana-chain.ts';
import type { BitcoinFeeChoice } from '../../domain/bitcoin-fee.ts';
import type { BitcoinSigningWallet, BitcoinTransferRecord, BitcoinTransferService } from './transfer-service.ts';

export const BITCOIN_BRIDGE_ID = /^btcx-[a-f0-9]{32}$/;
const ACCOUNT = /^acct_[a-f0-9]{32}$/;
const MAX_RECORD_BYTES = 4 * 1024 * 1024;
/** The marker's size is fixed (`0x` + 64 hex digits): sizing a MAX deposit before the order exists uses any well-formed order id. */
const SIZING_MEMO = relayBitcoinOrderMemo('0x' + '0'.repeat(64));
const fail = (code: string): never => { throw new Error(code); };
const iso = (ms: number) => new Date(ms).toISOString();
const sha256 = (text: string) => '0x' + createHash('sha256').update(text).digest('hex');
const errorCode = (cause: unknown, fallback: string) => cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : fallback;

/** What the owner and every surface see (BUILD-BITCOIN-CROSSCHAIN-004 §reconciliation). Derived from durable facts on every save; never an input. */
export type BitcoinBridgeStatus = 'REVIEW_READY' | 'AUTHORIZED' | 'AWAITING_SIGNATURE' | 'SUBMITTED' | 'SOURCE_OBSERVED' | 'CONFIRMATIONS_PENDING' | 'SOURCE_VERIFIED'
  | 'PROVIDER_PROCESSING' | 'DESTINATION_OBSERVED' | 'DESTINATION_VERIFIED' | 'COMPLETED' | 'REFUND_EXPECTED' | 'REFUND_REPORTED'
  | 'REFUND_AWAITING_VERIFICATION' | 'REFUNDED' | 'FAILED' | 'NOT_EXECUTED' | 'DIVERGENT' | 'UNKNOWN';
export type BitcoinBridgeVerdict = 'PENDING' | 'RECONCILED' | 'REFUNDED' | 'NOT_EXECUTED' | 'DIVERGENT';
export type BitcoinBridgeRequest = { readonly owner: string; readonly destinationChain: string; readonly outputAsset: { readonly kind: 'NATIVE' | 'TOKEN'; readonly address?: string | null };
  readonly amount: BitcoinTransferAmount; readonly recipient: string; readonly slippageBps?: number; readonly handoffId?: string;
  /** BUILD-BITCOIN-WALLET-005: the wallet that will sign, the key a `3…` or `bc1p…` source needs, and the owner's network fee for the deposit. */
  readonly wallet?: BitcoinSigningWallet; readonly publicKey?: string; readonly fee?: BitcoinFeeChoice };
export type BitcoinBridgeReview = {
  readonly format: 'flofi.bitcoin-bridge-review.v1'; readonly handoffId?: string; readonly owner: string; readonly network: typeof BITCOIN_MAINNET;
  readonly destination: { readonly chainId: string; readonly key: string; readonly name: string }; readonly recipient: string; readonly refundTo: string;
  readonly requested: BitcoinTransferAmount; readonly amountSats: string; readonly output: UniversalToken; readonly expectedOutput: string; readonly minimumOutput: string;
  readonly slippageBps: number; readonly estimatedDurationSeconds: number; readonly providerFees: UniversalRoute['fees'];
  readonly route: UniversalRoute; readonly routeCommitment: string;
  /** The deposit: a BUILD-BITCOIN-WALLET-003 transfer run bound to this order (its own Review commitment, network fee and total debit). */
  readonly deposit: { readonly transferId: string; readonly commitment: string; readonly depository: string; readonly memo: string; readonly orderId: string;
    readonly txid: string; readonly networkFeeSats: string; readonly feeRateSatPerVbyte: number; readonly debitSats: string; readonly remainingSpendableSats: string };
  readonly flofiFee: { readonly rateBps: number; readonly basis: 'COMPLETED_WORKFLOW_INPUT'; readonly collection: 'OBLIGATION_RECORDED' };
  readonly expiresAt: string; readonly commitment: string };
export type BitcoinBridgeSource = { readonly txid: string; readonly confirmations: number; readonly blockHeight: number | null; readonly blockHash: string | null;
  readonly final: boolean; readonly observedAt: string };
export type BitcoinBridgeDelivery = { readonly chainId: string; readonly transactionHash: string; readonly recipient: string; readonly token: string;
  readonly amount: string; readonly blockHeight: number; readonly blockHash: string | null; readonly orderBound: boolean; readonly final: boolean;
  readonly contentHash: string; readonly observedAt: string };
export type BitcoinBridgeRefund = { readonly txid: string; readonly amount: string; readonly confirmations: number; readonly blockHeight: number | null;
  readonly final: boolean; readonly orderBound: boolean; readonly observedAt: string };
export type BitcoinBridgeEvidence = { readonly bundleHash: string; readonly bundle: { readonly environment: 'MAINNET_EXECUTED' | 'MOCKED';
  readonly outcome: 'RECONCILED' | 'REFUNDED'; readonly provider: 'relay'; readonly orderId: string; readonly routeCommitment: string; readonly sourceTxid: string;
  readonly amountSats: string; readonly destination: BitcoinBridgeDelivery | null; readonly refund: BitcoinBridgeRefund | null; readonly observedAt: string } };
export type BitcoinBridgeRecord = {
  readonly format: 'flofi.bitcoin-bridge-run.v1'; readonly id: string; readonly account: string; readonly provenance: 'PUBLIC_MAINNET' | 'MOCKED';
  readonly createdAt: string; readonly review: BitcoinBridgeReview; readonly authorization: string | null; readonly submittedAt: string | null;
  readonly source: BitcoinBridgeSource | null; readonly lastHint: ProviderStatusHint | null; readonly destination: BitcoinBridgeDelivery | null;
  readonly refund: BitcoinBridgeRefund | null; readonly status: BitcoinBridgeStatus; readonly verdict: BitcoinBridgeVerdict;
  readonly feeObligation: FeeObligation | null; readonly evidence: BitcoinBridgeEvidence | null; readonly attention: boolean; readonly error: string | null;
  /** What the next step may count on before the run reconciles (`domain/delivery-credit.ts`): the delivery, verified and claimed, while the deposit still gains confirmations. */
  readonly credit?: DeliveryCredit };
export type BitcoinBridgeBegin = { readonly record: BitcoinBridgeRecord; readonly psbtHex: string; readonly toSignInputs: readonly { index: number; address: string }[] };

export type BitcoinBridgeServiceInput = {
  readonly storage: ExecutionStorage;
  /** The BUILD-BITCOIN-WALLET-003 transfer service on the SAME storage (shared outpoint reservations). */ readonly transfers: BitcoinTransferService;
  readonly relay: UniversalProviderAdapter;
  readonly evmRpcs: Readonly<Record<string, Rpc>>; readonly solanaRpc: SolanaRpc | null; readonly bitcoin: BitcoinReader;
  readonly provenance: 'PUBLIC_MAINNET' | 'MOCKED';
  /** `GRYLOO_BITCOIN_ORIGIN_BRIDGE=enabled`: the deployment's Bitcoin-origin activation switch (default off). */ readonly enabled: boolean;
  readonly now?: () => number; readonly deployment?: UniversalRouterDeployment;
};

export function createBitcoinBridgeService(input: BitcoinBridgeServiceInput) {
  const { storage, transfers, relay } = input, { log, leases } = storage;
  const now = input.now ?? Date.now, D = input.deployment ?? UNIVERSAL_ROUTER_DEPLOYMENT;
  if (input.provenance === 'PUBLIC_MAINNET' && (input.bitcoin.proofOfWork !== 'MAINNET' || input.deployment)) fail('BITCOIN_BRIDGE_PROVENANCE_INVALID');
  const idCheck = (id: unknown): string => typeof id === 'string' && BITCOIN_BRIDGE_ID.test(id) ? id : fail('BITCOIN_BRIDGE_ID_INVALID');
  const accountCheck = (account: unknown): string => typeof account === 'string' && ACCOUNT.test(account) ? account : fail('ACCOUNT_SESSION_REQUIRED');
  const path = (id: string) => idCheck(id) + '.jsonl';
  const indexName = (account: string) => `${account}.btc-bridges`;
  const enabled = () => { if (!input.enabled) fail('BITCOIN_ORIGIN_BRIDGE_NOT_ENABLED'); };

  const validate = (bytes: Uint8Array) => {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!text.endsWith('\n') || bytes.length > MAX_RECORD_BYTES) fail('BITCOIN_BRIDGE_STORE_CORRUPT');
    let prior: BitcoinBridgeRecord | null = null;
    for (const line of text.trimEnd().split('\n')) {
      const record = JSON.parse(line) as BitcoinBridgeRecord;
      const { commitment, ...rest } = record.review;
      if (record.format !== 'flofi.bitcoin-bridge-run.v1' || !BITCOIN_BRIDGE_ID.test(record.id) || !ACCOUNT.test(record.account) || reviewCommitment(rest) !== commitment
          || record.provenance !== input.provenance || record.review.deposit.depository !== RELAY_BITCOIN_DEPOSITORY
          || record.review.deposit.memo !== relayBitcoinOrderMemo(record.review.deposit.orderId)
          || record.review.routeCommitment !== universalRouteCommitment(record.review.route)) fail('BITCOIN_BRIDGE_STORE_CORRUPT');
      if (prior && (record.id !== prior.id || record.account !== prior.account || record.review.commitment !== prior.review.commitment
          || (prior.verdict !== 'PENDING' && record.verdict !== prior.verdict) || (prior.submittedAt && record.submittedAt !== prior.submittedAt)
          || record.credit !== undefined && (!creditOf(record.credit) || record.credit.level !== 'LOST' && !record.destination) || prior.credit && !creditFollows(prior.credit, creditOf(record.credit))
          || (prior.evidence && JSON.stringify(prior.evidence) !== JSON.stringify(record.evidence)))) fail('BITCOIN_BRIDGE_STORE_CORRUPT');
      prior = record;
    }
  };
  const load = async (id: string): Promise<BitcoinBridgeRecord> => {
    const bytes = await log.read(path(id));
    if (!bytes) fail('BITCOIN_BRIDGE_NOT_FOUND');
    validate(bytes!);
    return JSON.parse(utf8(bytes!).trimEnd().split('\n').at(-1)!) as BitcoinBridgeRecord;
  };
  const save = async (record: BitcoinBridgeRecord): Promise<BitcoinBridgeRecord> => {
    const prior = await log.read(path(record.id));
    if (prior && JSON.stringify(JSON.parse(utf8(prior).trimEnd().split('\n').at(-1)!)) === JSON.stringify(record)) return record;
    const next = new TextEncoder().encode((prior ? utf8(prior) : '') + JSON.stringify(record) + '\n');
    if (prior) await log.extend(path(record.id), next, validate);
    else { validate(next); if (!await log.create(path(record.id), next)) fail('BITCOIN_BRIDGE_ID_COLLISION'); }
    return record;
  };
  const owned = async (id: string, account: string): Promise<BitcoinBridgeRecord> => {
    const record = await load(id);
    if (record.account !== accountCheck(account)) fail('BITCOIN_BRIDGE_NOT_FOUND');
    return record;
  };
  const locked = <T,>(id: string, action: () => Promise<T>) => leases.hold(idCheck(id), action);
  async function addToIndex(account: string, id: string): Promise<void> {
    await leases.hold(`index-${indexName(account)}`, async () => {
      const name = indexName(account), bytes = await log.read(name), ids = bytes ? utf8(bytes).trimEnd().split('\n').filter(Boolean) : [];
      if (ids.includes(id)) return;
      const line = new TextEncoder().encode((bytes ? utf8(bytes) : '') + id + '\n');
      if (!bytes) { if (!await log.create(name, line)) fail('BITCOIN_BRIDGE_BUSY'); return; }
      await log.extend(name, line, next => { if (!utf8(next).split('\n').filter(Boolean).every(entry => BITCOIN_BRIDGE_ID.test(entry))) fail('BITCOIN_BRIDGE_STORE_CORRUPT'); });
    });
  }
  /** One verified settlement transaction proves at most one run (as the universal router's claim; the opposite kind is checked too). */
  const claim = (kind: 'delivery' | 'refund', hash: string, id: string) => {
    const name = hash.replace(/^0x/, '') + '.btcx-settlement';
    return leases.hold('settlement-' + name, async () => {
      if (await log.read(`${kind === 'delivery' ? 'refund' : 'delivery'}-${name}`) !== null) fail('BITCOIN_BRIDGE_SETTLEMENT_CLAIMED_BY_ANOTHER_RUN');
      return solanaTransactionClaim(storage, `${kind}-${name}`, id, 'BITCOIN_BRIDGE_SETTLEMENT_CLAIMED_BY_ANOTHER_RUN');
    });
  };

  /** The status every surface shows, from the run's facts and its deposit's. */
  function statusOf(record: Omit<BitcoinBridgeRecord, 'status'>, deposit: BitcoinTransferRecord | null): BitcoinBridgeStatus {
    if (record.verdict === 'RECONCILED') return 'COMPLETED';
    if (record.verdict === 'REFUNDED') return 'REFUNDED';
    if (record.verdict === 'DIVERGENT') return 'DIVERGENT';
    if (record.verdict === 'NOT_EXECUTED') return record.submittedAt ? 'FAILED' : 'NOT_EXECUTED';
    if (record.refund) return 'REFUND_AWAITING_VERIFICATION';
    if (record.lastHint?.status === 'REFUNDED') return 'REFUND_REPORTED';
    if (record.lastHint?.status === 'FAILED') return 'REFUND_EXPECTED';
    if (record.destination) return record.destination.final ? 'DESTINATION_VERIFIED' : 'DESTINATION_OBSERVED';
    if (record.source?.final) return record.lastHint && ['PENDING', 'WAITING', 'DELAYED', 'FILLED'].includes(record.lastHint.status) ? 'PROVIDER_PROCESSING' : 'SOURCE_VERIFIED';
    if (record.source) return record.source.confirmations > 0 ? 'CONFIRMATIONS_PENDING' : 'SOURCE_OBSERVED';
    if (record.submittedAt) return deposit?.attempt?.state === 'SUBMISSION_RESULT_UNKNOWN' ? 'UNKNOWN' : 'SUBMITTED';
    if (deposit?.attempt?.state === 'PREPARED') return 'AWAITING_SIGNATURE';
    return record.authorization ? 'AUTHORIZED' : 'REVIEW_READY';
  }
  const withStatus = (record: BitcoinBridgeRecord, deposit: BitcoinTransferRecord | null): BitcoinBridgeRecord =>
    ({ ...record, status: statusOf(record, deposit) });

  /**
   * BUILD-FLOFI-FINANCIAL-RELIABILITY-001 (P01): an approval is one deposit, whatever became of its order. The transfer engine holds the approval's place from before the wallet is asked, for
   * every tab, account and replica; a deposit an earlier release began never said which approval it pays, so it is found among the account's own. A proven refund does not give the
   * place back: converting again is a new request, with its own Review and signature.
   */
  async function assertApprovalFree(handoffId: string, account: string, self: string | null): Promise<void> {
    const used = () => fail('BITCOIN_TRANSFER_APPROVAL_ALREADY_USED');
    if (self === null && await transfers.approvalUsed(handoffId, account)) used();
    for (const id of await transfers.unnamedDeposits(account)) if (id !== self && (await load(id)).review.handoffId === handoffId) used();
  }

  /** The amount in sats: exact, a share of the verified spendable balance, or the maximum after the deposit's fee and marker. */
  async function amountOf(owner: string, amount: BitcoinTransferAmount, source: Pick<BitcoinBridgeRequest, 'publicKey' | 'fee'>): Promise<string> {
    if (amount.kind === 'SATS') return amount.sats;
    const spendable = await transfers.spendable(owner, RELAY_BITCOIN_DEPOSITORY, { ...source, memo: SIZING_MEMO });
    const max = spendable.maxSendableSats ?? fail('BITCOIN_TRANSFER_NO_SPENDABLE_BITCOIN');
    if (amount.percent === 100) return max;
    const share = percentOfSats(spendable.spendableSats, amount.percent);
    if (BigInt(share) > BigInt(max)) fail('BITCOIN_TRANSFER_INSUFFICIENT_SPENDABLE');
    return share;
  }

  return {
    get enabled() { return input.enabled; },
    load,
    async status(id: string, account: string) { return owned(id, account); },
    /** The account's Bitcoin-origin runs, newest first (at most 50). */
    async list(account: string): Promise<readonly BitcoinBridgeRecord[]> {
      const bytes = await log.read(indexName(accountCheck(account)));
      const ids = bytes ? utf8(bytes).trimEnd().split('\n').filter(Boolean).slice(-50).reverse() : [];
      return Promise.all(ids.map(load));
    },
    /**
     * Quote + Prepare + Validate: Relay's route for the proven address (its PSBT checked against the order), then the deposit's transfer run with the
     * order binding. Nothing is reserved or signed.
     */
    async simulate(account: string, request: BitcoinBridgeRequest): Promise<BitcoinBridgeRecord> {
      enabled(); accountCheck(account);
      if (!request || typeof request !== 'object') fail('BITCOIN_BRIDGE_REQUEST_INVALID');
      const network = universalNetworkOfChain(request.destinationChain);
      if (!network || network.ecosystem === 'BITCOIN') fail('BITCOIN_BRIDGE_DESTINATION_UNSUPPORTED');
      const output = bitcoinOriginOutput(network!.key, request.outputAsset ?? { kind: 'NATIVE' }) ?? fail('BITCOIN_BRIDGE_ROUTE_UNSUPPORTED');
      if (!isBitcoinTransferAmount(request.amount)) fail('BITCOIN_TRANSFER_AMOUNT_INVALID');
      if (isUniversalQuoteSubject(request.recipient)) fail('UNIVERSAL_RECIPIENT_INVALID');
      const recipient = canonicalUniversalAddress(network!, request.recipient, 'UNIVERSAL_RECIPIENT_INVALID');
      const slippageBps = request.slippageBps ?? D.defaultSlippageBps;
      if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > D.maximumSlippageBps) fail('UNIVERSAL_SLIPPAGE_INVALID');
      if (request.handoffId !== undefined && !/^apr_[a-z2-7]{26}$/.test(request.handoffId)) fail('HANDOFF_NOT_FOUND');
      if (request.handoffId !== undefined) await assertApprovalFree(request.handoffId, account, null);
      const source = { ...request.publicKey ? { publicKey: request.publicKey } : {}, ...request.fee ? { fee: request.fee } : {} };
      const owner = (await transfers.spendable(request.owner, undefined, source)).owner;
      const amountSats = await amountOf(owner, request.amount as BitcoinTransferAmount, source);
      if (!/^[1-9][0-9]{0,15}$/.test(amountSats)) fail('BITCOIN_TRANSFER_AMOUNT_INVALID');
      const bitcoin = UNIVERSAL_NETWORKS.bitcoin;
      const outputToken: UniversalToken = { chainId: network!.chain, kind: output.kind, address: output.address, decimals: output.decimals, symbol: output.symbol };
      const route = await relay.quote({ source: bitcoin, destination: network!, inputToken: { chainId: BITCOIN_MAINNET, kind: 'NATIVE', address: null, decimals: 8, symbol: 'BTC' },
        outputToken, amount: amountSats, owner, recipient, slippageBps, nowMs: now(), reviewTtlSeconds: D.reviewTtlSeconds });
      if (route.source.ecosystem !== 'BITCOIN' || route.provider !== 'relay' || route.inputAmount !== amountSats || route.depositor !== owner || route.recipient !== recipient
          || route.order.kind !== 'RELAY_V2' || route.source.deposit.depository !== RELAY_BITCOIN_DEPOSITORY) fail('RELAY_TRANSACTION_MISMATCH');
      const deposit = route.source.ecosystem === 'BITCOIN' ? route.source.deposit : fail('RELAY_TRANSACTION_MISMATCH');
      const routeCommitment = universalRouteCommitment(route);
      const id = 'btcx-' + randomBytes(16).toString('hex');
      const transfer = await transfers.simulate(account, { owner, recipient: RELAY_BITCOIN_DEPOSITORY, amount: { kind: 'SATS', sats: amountSats }, wallet: request.wallet ?? 'UNISAT', ...source,
        bridge: { provider: 'relay', orderId: route.order.orderId, memo: deposit.memo, routeCommitment, quoteExpiresAt: route.quote.expiresAt, bridgeRunId: id,
          ...request.handoffId ? { approvalId: request.handoffId } : {} } });
      const t = transfer.review, at = now();
      const body: Omit<BitcoinBridgeReview, 'commitment'> = { format: 'flofi.bitcoin-bridge-review.v1', ...request.handoffId ? { handoffId: request.handoffId } : {},
        owner, network: BITCOIN_MAINNET, destination: { chainId: network!.chain, key: network!.key, name: network!.name }, recipient, refundTo: owner,
        requested: request.amount, amountSats, output: outputToken, expectedOutput: route.expectedOutput, minimumOutput: route.minimumOutput, slippageBps,
        estimatedDurationSeconds: route.quote.estimatedDurationSeconds, providerFees: route.fees, route, routeCommitment,
        deposit: { transferId: transfer.id, commitment: t.commitment, depository: RELAY_BITCOIN_DEPOSITORY, memo: deposit.memo, orderId: route.order.orderId,
          txid: t.plan.txid, networkFeeSats: t.feeSats, feeRateSatPerVbyte: t.feeRateSatPerVbyte, debitSats: t.debitSats, remainingSpendableSats: t.remainingSpendableSats },
        flofiFee: { rateBps: feeObligationFor(route, 'RECONCILED').rateBps, basis: 'COMPLETED_WORKFLOW_INPUT', collection: 'OBLIGATION_RECORDED' },
        expiresAt: t.expiresAt };
      const record = await save(withStatus({ format: 'flofi.bitcoin-bridge-run.v1', id, account, provenance: input.provenance, createdAt: iso(at),
        review: { ...body, commitment: reviewCommitment(body) }, authorization: null, submittedAt: null, source: null, lastHint: null, destination: null, refund: null,
        status: 'REVIEW_READY', verdict: 'PENDING', feeObligation: null, evidence: null, attention: false, error: null }, transfer));
      await addToIndex(account, id);
      return record;
    },
    /** Review: the owner accepts exactly this commitment (route and deposit) before the earlier of the quote's and the deposit's expiry. */
    async review(id: string, account: string, commitment: string): Promise<BitcoinBridgeRecord> { return locked(id, async () => {
      const record = await owned(id, account);
      if (record.submittedAt || record.review.commitment !== commitment) fail('BITCOIN_BRIDGE_AUTHORIZATION_REPLACED');
      if (now() >= Date.parse(record.review.expiresAt)) fail('BITCOIN_BRIDGE_QUOTE_EXPIRED');
      const deposit = await transfers.review(record.review.deposit.transferId, account, record.review.deposit.commitment);
      return save(withStatus({ ...record, authorization: commitment, error: null }, deposit));
    }); },
    /** Authorize: the deposit's fresh outpoint verification and reservations, then the PSBT for the owner's wallet. */
    async begin(id: string, account: string, owner: string): Promise<BitcoinBridgeBegin> { return locked(id, async () => {
      enabled();
      const record = await owned(id, account);
      if (record.authorization !== record.review.commitment) fail('BITCOIN_BRIDGE_REVIEW_REQUIRED');
      if (now() >= Date.parse(record.review.expiresAt)) fail('BITCOIN_BRIDGE_QUOTE_EXPIRED');
      if (record.review.handoffId) await assertApprovalFree(record.review.handoffId, account, id);
      const begun = await transfers.begin(record.review.deposit.transferId, account, owner, record.review.handoffId);
      return { ...begun, record: await save(withStatus({ ...record, error: null }, begun.record)) };
    }); },
    async walletFailure(id: string, account: string, code: string): Promise<BitcoinBridgeRecord> { return locked(id, async () => {
      const record = await owned(id, account);
      const deposit = await transfers.walletFailure(record.review.deposit.transferId, account, code);
      return save(withStatus({ ...record, authorization: null, error: deposit.error }, deposit));
    }); },
    /** Verify the signed deposit against its Review and broadcast it once (the transfer engine's submit); then observe. */
    async submit(id: string, account: string, signed: unknown): Promise<BitcoinBridgeRecord> { return locked(id, async () => {
      enabled();
      const record = await owned(id, account);
      if (record.authorization !== record.review.commitment || record.submittedAt) fail('BITCOIN_BRIDGE_WALLET_HANDOFF_NOT_AUTHORIZED');
      const deposit = await transfers.submit(record.review.deposit.transferId, account, signed);
      const accepted = deposit.attempt?.rawHex !== null && deposit.attempt?.rawHex !== undefined;
      return save(withStatus({ ...record, ...accepted ? { submittedAt: iso(now()) } : { authorization: null }, error: deposit.error }, deposit));
    }); },
    /** Observe + Reconcile: read-only, idempotent and resumable (the worker runs it with the browser closed). */
    async observe(id: string): Promise<BitcoinBridgeRecord> { return locked(id, async () => observeRecord(await load(id))); },
  };

  async function observeRecord(record0: BitcoinBridgeRecord): Promise<BitcoinBridgeRecord> {
    let record = record0;
    if (record.verdict !== 'PENDING') return record;
    let deposit: BitcoinTransferRecord;
    try { deposit = await transfers.observe(record.review.deposit.transferId); }
    catch (cause) { return save({ ...record, error: errorCode(cause, 'UNIVERSAL_RPC_BITCOIN_UNAVAILABLE') }); }
    const attempt = deposit.attempt;
    // The transfer engine accepted signed bytes but this run's own save was lost (a crash between the two writes): the deposit is authoritative.
    if (!record.submittedAt && attempt?.rawHex) record = { ...record, submittedAt: iso(now()) };
    // Nothing reached the network: the order was never funded.
    if (!record.submittedAt) {
      // Cancelled in the wallet, expired, or withdrawn because the owner changed something: this quote can never be signed.
      const ended = attempt?.state === 'CANCELLED' || (!attempt && (deposit.error === 'BITCOIN_TRANSFER_REVIEW_WITHDRAWN' || now() >= Date.parse(record.review.expiresAt)));
      return save(withStatus(ended ? { ...record, verdict: 'NOT_EXECUTED', authorization: null, error: deposit.error ?? 'BITCOIN_BRIDGE_QUOTE_EXPIRED',
        feeObligation: feeObligationFor(record.review.route, 'FAILED') } : record, deposit));
    }
    if (deposit.verdict === 'NOT_EXECUTED') return save(withStatus({ ...record, verdict: 'NOT_EXECUTED', error: deposit.error,
      feeObligation: feeObligationFor(record.review.route, 'FAILED') }, deposit));
    const progress = deposit.progress, at = iso(now());
    if (progress && (progress.status === 'MEMPOOL' || progress.status === 'CONFIRMED')) {
      record = { ...record, source: { txid: attempt!.txid!, confirmations: progress.confirmations, blockHeight: progress.blockHeight, blockHash: progress.blockHash,
        final: deposit.verdict === 'RECONCILED', observedAt: record.source?.confirmations === progress.confirmations && record.source.blockHash === progress.blockHash
          ? record.source.observedAt : at } };
    }
    if (!record.source) return save(withStatus({ ...record, error: deposit.error }, deposit));
    // The provider is asked only once the deposit is visible; its answer is a hint (every hash is verified on chain).
    const fresh: ProviderStatusHint | null = await relay.status(record.review.route).catch(() => null);
    const hint = retainSettlementHint(record.lastHint, fresh);
    record = { ...record, lastHint: hint };
    const current = new Set(settlementHashes(fresh));
    if (hint?.status === 'FILLED' && !record.destination) {
      const found = await findDelivery(record, hint, current);
      if ('divergent' in found) return save(withStatus({ ...record, verdict: 'DIVERGENT', error: found.divergent, feeObligation: feeObligationFor(record.review.route, 'DIVERGENT') }, deposit));
      if ('delivery' in found) record = { ...record, destination: found.delivery, error: null };
      else record = { ...record, error: found.waiting };
    } else if (hint?.status === 'REFUNDED' && !record.destination) {
      const refund = await findRefund(record, hint, current);
      if (refund) record = { ...record, refund, error: refund.final && refund.orderBound ? null : refund.orderBound ? 'BITCOIN_BRIDGE_REFUND_AWAITING_CONFIRMATIONS'
        : 'BITCOIN_BRIDGE_REFUND_NOT_ORDER_BOUND' };
      else record = { ...record, error: 'UNIVERSAL_REFUND_NOT_OBSERVED' };
      if (refund?.final && refund.orderBound && record.source!.final) {
        try { await claim('refund', refund.txid, record.id); }
        catch (cause) { if (errorCode(cause, '') !== 'BITCOIN_BRIDGE_SETTLEMENT_CLAIMED_BY_ANOTHER_RUN') throw cause; return save(withStatus({ ...record, error: errorCode(cause, '') }, deposit)); }
        return save(withStatus(finish({ ...record, verdict: 'REFUNDED', feeObligation: feeObligationFor(record.review.route, 'REFUNDED') }), deposit));
      }
    } else if (hint?.status === 'FAILED') {
      record = { ...record, error: hint.refundFailReason || hint.failReason === 'AMOUNT_TOO_LOW_TO_REFUND' || hint.failReason === 'REFUND_RECIPIENT_IS_VASP'
        ? 'UNIVERSAL_PROVIDER_REPORTED_FAILURE_NO_AUTOMATIC_REFUND' : 'UNIVERSAL_PROVIDER_REPORTED_FAILURE_REFUND_EXPECTED' };
    } else if (!record.destination) {
      record = { ...record, error: hint?.status === 'DELAYED' ? 'UNIVERSAL_DELIVERY_DELAYED' : record.source!.final ? 'UNIVERSAL_PROVIDER_PROCESSING' : 'BITCOIN_BRIDGE_AWAITING_CONFIRMATIONS' };
    }
    // A delivery observed but not yet final on its chain is checked again until it is (or diverges).
    if (record.destination && !record.destination.final) {
      const again = await verifyDestination(record, record.destination.transactionHash);
      // The same transaction in another block: what was counted on is gone with the first one.
      if (again.ok && again.delivery.amount === record.destination.amount) record = { ...record, destination: again.delivery,
        ...record.credit && again.delivery.blockHash !== record.destination.blockHash ? { credit: { ...record.credit, level: 'LOST' as const, at } } : {} };
      else if (!again.ok && (again.reason === 'BELOW_MINIMUM' || again.reason === 'NO_CREDIT')) return save(withStatus({ ...record, verdict: 'DIVERGENT',
        error: 'UNIVERSAL_DESTINATION_REORGANIZED', feeObligation: feeObligationFor(record.review.route, 'DIVERGENT') }, deposit));
      // No longer in the chain: nothing may count on it any more, and the order's delivery or refund is looked for again.
      else if (!again.ok && ['NOT_CANONICAL', 'REVERTED'].includes(again.reason) && await gone(record.destination)) record = { ...record, destination: null,
        ...record.credit ? { credit: { ...record.credit, level: 'LOST' as const, at } } : {} };
    }
    if (record.destination?.final && record.source!.final) {
      try { await claim('delivery', record.destination.transactionHash, record.id); }
      catch (cause) {
        if (errorCode(cause, '') !== 'BITCOIN_BRIDGE_SETTLEMENT_CLAIMED_BY_ANOTHER_RUN') throw cause;
        return save(withStatus({ ...record, verdict: 'DIVERGENT', error: 'UNIVERSAL_DELIVERY_CLAIMED_BY_ANOTHER_RUN', feeObligation: feeObligationFor(record.review.route, 'DIVERGENT') }, deposit));
      }
      return save(withStatus(finish({ ...record, verdict: 'RECONCILED', error: null, feeObligation: feeObligationFor(record.review.route, 'RECONCILED') }), deposit));
    }
    record = await withCredit(record);
    // Past the attention window after the deposit's first confirmation, the run needs attention; it keeps observing (a late fill or a refund).
    const firstSeen = record.source!.blockHeight !== null ? Date.parse(record.source!.observedAt) : null;
    const attention = !record.destination && !record.refund && firstSeen !== null && now() - firstSeen > D.bitcoin.deliveryAttentionSeconds * 1000;
    return save(withStatus({ ...record, attention: record.attention || attention }, deposit));
  }

  /**
   * BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: the next step uses what was delivered, not the deposit, so it does not wait for the deposit's six confirmations: they are still
   * required before this run reconciles. The delivery is claimed by this run first, as it is at the end. A read that fails changes nothing.
   */
  async function withCredit(record: BitcoinBridgeRecord): Promise<BitcoinBridgeRecord> {
    const d = record.destination, prior = creditOf(record.credit);
    if (!d?.orderBound || prior?.level === 'FINAL' || prior?.level === 'LOST') return record;
    const at = new Date(now()), rpc = input.evmRpcs[d.chainId];
    const credit = d.blockHash !== null && rpc ? await evmDeliveryCredit(rpc, { chain: d.chainId, recipient: d.recipient, token: d.token === 'native' ? null : d.token, amount: d.amount,
      blockNumber: d.blockHeight, blockHash: d.blockHash }, prior, d.final, at).catch(() => prior) : d.final ? { level: 'FINAL' as const, others: prior?.others ?? null, at: at.toISOString() } : prior;
    if (!credit || credit === prior) return record;
    try { await claim('delivery', d.transactionHash, record.id); } catch { return record; }
    return { ...record, credit };
  }

  function finish(record: BitcoinBridgeRecord): BitcoinBridgeRecord {
    const bundle = { environment: record.provenance === 'PUBLIC_MAINNET' ? 'MAINNET_EXECUTED' as const : 'MOCKED' as const,
      outcome: record.verdict === 'REFUNDED' ? 'REFUNDED' as const : 'RECONCILED' as const, provider: 'relay' as const, orderId: record.review.deposit.orderId,
      routeCommitment: record.review.routeCommitment, sourceTxid: record.source!.txid, amountSats: record.review.amountSats,
      destination: record.verdict === 'RECONCILED' ? record.destination : null, refund: record.verdict === 'REFUNDED' ? record.refund : null, observedAt: iso(now()) };
    return { ...record, authorization: null, attention: false, evidence: { bundleHash: sha256(JSON.stringify(bundle)), bundle } };
  }

  /** Whether another block stands where this delivery's was: a node that does not answer, or is behind, says nothing. */
  async function gone(delivery: BitcoinBridgeDelivery): Promise<boolean> {
    const rpc = input.evmRpcs[delivery.chainId];
    if (delivery.blockHash === null || !rpc) return false;
    const block = await rpc('eth_getBlockByNumber', [evm.tag(delivery.blockHeight), false]).catch(() => null) as { readonly hash?: unknown } | null;
    return typeof block?.hash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(block.hash) && block.hash.toLowerCase() !== delivery.blockHash;
  }

  type Verified = { ok: true; delivery: BitcoinBridgeDelivery } | { ok: false; reason: string };
  /** One provider hash on the destination chain: the reviewed recipient credited at least the minimum of the reviewed asset, bound to the order. */
  async function verifyDestination(record: BitcoinBridgeRecord, hash: string): Promise<Verified> {
    const route = record.review.route, chain = route.destinationChain, network = universalNetworkOfChain(chain)!, token = route.outputToken, at = iso(now());
    if (network.ecosystem === 'EVM') {
      if (!/^0x[0-9a-f]{64}$/.test(hash)) return { ok: false, reason: 'INVALID_HASH' };
      const d = D.evm[chain], rpc = input.evmRpcs[chain];
      if (!d || !rpc) return { ok: false, reason: 'UNIVERSAL_NETWORK_NOT_ENABLED' };
      const check = await evm.verifyEvmCredit(rpc, { hash, chainId: d.chainId, recipient: route.recipient, token: token.address, minimum: BigInt(route.minimumOutput),
        orderId: route.order.orderId, requireTokenBinding: true, nativeAuthority: { solver: route.order.solver, ...d.relaySettlement ? { settlement: d.relaySettlement } : {} } });
      if (!check.ok) return check;
      const safe = await evm.evmSafeHead(rpc);
      if (check.blockNumber > safe && !await evmDeepEnough(rpc, chain, check.blockNumber)) return { ok: false, reason: 'SHALLOW' };
      return { ok: true, delivery: { chainId: chain, transactionHash: hash, recipient: route.recipient, token: token.address ?? 'native', amount: check.amount.toString(),
        blockHeight: check.blockNumber, blockHash: check.blockHash, orderBound: check.orderBound, final: check.blockNumber <= safe, contentHash: check.contentHash, observedAt: at } };
    }
    if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(hash)) return { ok: false, reason: 'INVALID_HASH' };
    if (!input.solanaRpc) return { ok: false, reason: 'UNIVERSAL_NETWORK_NOT_ENABLED' };
    const check = await sol.verifySolanaCredit(input.solanaRpc, { signature: hash, recipient: route.recipient, mint: token.address, minimum: BigInt(route.minimumOutput),
      orderId: route.order.orderId });
    if (!check.ok) return check;
    return { ok: true, delivery: { chainId: chain, transactionHash: hash, recipient: route.recipient, token: token.address ?? 'native', amount: check.amount.toString(),
      blockHeight: check.slot, blockHash: null, orderBound: check.orderBound, final: true, contentHash: check.contentHash, observedAt: at } };
  }
  async function findDelivery(record: BitcoinBridgeRecord, hint: ProviderStatusHint, current: ReadonlySet<string>):
    Promise<{ delivery: BitcoinBridgeDelivery } | { divergent: string } | { waiting: string }> {
    let waiting: string | null = null, divergent: string | null = null, unreadable: { cause: unknown } | undefined;
    for (const hash of hint.destinationTxHashes) {
      const check = await verifyDestination(record, hash).catch(cause => { if (current.has(hash)) unreadable ??= { cause }; return null; });
      if (!check || (!check.ok && !current.has(hash))) continue;
      if (check.ok) {
        // A native credit without the order's binding is never settlement; a token credit must be bound to the order (`requireTokenBinding`).
        if (!check.delivery.orderBound) { waiting ??= 'UNIVERSAL_DELIVERY_ORDER_NOT_BOUND'; continue; }
        return { delivery: check.delivery };
      }
      if (check.reason === 'BELOW_MINIMUM') divergent ??= 'UNIVERSAL_DELIVERY_BELOW_MINIMUM';
      else if (check.reason === 'NO_CREDIT') divergent ??= 'UNIVERSAL_DELIVERY_RECIPIENT_MISMATCH';
      else if (check.reason === 'UNVERIFIABLE_NATIVE') waiting = 'UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE';
      else if (check.reason === 'UNBOUND_NATIVE' || check.reason === 'UNBOUND_TOKEN') waiting ??= 'UNIVERSAL_DELIVERY_ORDER_NOT_BOUND';
      else waiting ??= 'UNIVERSAL_DESTINATION_PENDING';
    }
    if (unreadable) throw unreadable.cause;
    if (waiting) return { waiting };
    return divergent ? { divergent } : { waiting: 'UNIVERSAL_DESTINATION_PENDING' };
  }
  /** A refund is the verified Bitcoin transaction paying the owner with the order's marker; its depth decides when it is final. */
  async function findRefund(record: BitcoinBridgeRecord, hint: ProviderStatusHint, current: ReadonlySet<string>): Promise<BitcoinBridgeRefund | null> {
    let best: BitcoinBridgeRefund | null = null;
    for (const txid of hint.refundTxHashes) {
      const check = await verifyBitcoinCredit(input.bitcoin, { txid, recipient: record.review.owner, minimum: 1n, orderId: record.review.deposit.orderId })
        .catch(cause => { if (current.has(txid)) throw cause; return null; });
      if (!check) continue;
      const at = iso(now());
      if (check.ok) return { txid, amount: check.amount.toString(), confirmations: check.confirmations, blockHeight: check.blockHeight, final: true, orderBound: true, observedAt: at };
      if (check.reason === 'UNCONFIRMED' || check.reason === 'AWAITING_CONFIRMATIONS')
        best ??= { txid, amount: check.amount.toString(), confirmations: check.confirmations, blockHeight: null, final: false, orderBound: true, observedAt: at };
      else if (check.reason === 'UNBOUND') best ??= { txid, amount: '0', confirmations: check.confirmations, blockHeight: null, final: false, orderBound: false, observedAt: at };
    }
    return best;
  }
}
export type BitcoinBridgeService = ReturnType<typeof createBitcoinBridgeService>;

function reviewCommitment(review: Omit<BitcoinBridgeReview, 'commitment'>): string {
  return createHash('sha256').update('flofi/bitcoin-bridge-review/v1\n' + JSON.stringify(review)).digest('hex');
}
/**
 * Whether a durable Bitcoin-origin run still needs background observation: its deposit reached the network and nothing is final yet, or its deposit
 * was handed to the wallet (observation then records a submission whose response was lost, or ends the run when the handoff expires unsigned).
 */
export function bitcoinBridgeNeedsObservation(value: unknown): boolean {
  const record = value as BitcoinBridgeRecord;
  return record?.format === 'flofi.bitcoin-bridge-run.v1' && record.verdict === 'PENDING' && (record.submittedAt !== null || record.status === 'AWAITING_SIGNATURE');
}
