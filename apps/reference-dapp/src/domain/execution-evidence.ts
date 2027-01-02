// SPDX-License-Identifier: AGPL-3.0-only
/** Presentation of recorded evidence only. No runtime calls or state changes. */
import { aaveReceipt } from './aave-receipt';
import { supersededUnsent } from './execution-lifecycle';
import { universalRefundAsset, financialObservationMessage, relayRejectionMessage, type AllowanceObservation } from './financial-observation';
import { type EvidenceBundle } from '@defi-workflow-engine/workflow-contracts';
import { baseAssetRegistry } from '@defi-workflow-engine/action-registry';
import { executionExplorer, universalDeliveryVerified, type ExecutionLifecycle, type ExecutionLifecycleSource } from './execution-lifecycle';
import type { EvidenceComparison } from './execution-step-evidence';
import { isUniswapPositionRecord, simulationAmount } from './simulation-presentation';
import { quoteDecimals } from './public-testnet-swap';
import { resolveNetworkAsset } from './asset-catalogs';
import { shellChainLabel } from './product-shell';
import { refusedUnsent } from './financial-run-status';
import { solanaNotSubmittedReason } from './solana-refusal';
import { orcaLiquidityFeeAuthorization, type SolanaFeeAuthorization, type SolanaWalletChange } from '@defi-workflow-engine/reference-compiler';
import { JUPITER_PERPS_MAINNET } from '@defi-workflow-engine/action-registry';
import { solanaLendingRepayOutcome, type SolanaLendingObservedFacts } from './solana-lending-review';
import { bridgeFeeAuthorization } from './bridge-fee-authorization';
import { nativeUnitOf } from './network-registry';

export type EvidenceIdentifier = { label: string; value: string; kind: 'transaction' | 'order' | 'reference'; chain?: string; explorer?: string | null; status?: string;
  /** P0 hotfix: `{0}` of a status worded by its phase (a network name). */ statusArgs?: readonly string[] };
export type EvidenceValue = { label: string; value: string };
export type OperationResultEvidence = { identifiers: EvidenceIdentifier[]; values: EvidenceValue[]; comparisons: EvidenceComparison[]; fees: EvidenceValue[]; failure?: 'reverted' | 'declined' | 'failed'; note?: string;
  /** Values of `note` when it is a catalog message with placeholders. */ noteArgs?: string[] };
export type ExecutionEvidence = { operations: Record<string, OperationResultEvidence>; wallet: string | null; knownCosts: EvidenceValue[]; details: (EvidenceValue & { copy?: boolean })[]; limitations: string[]; attention: string[] };
const validUnits = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value);

/** The amount a verified delivery brought while its final confirmation is pending (`execution-receipt.ts` shows it on the live card). */
export const DELIVERED_AMOUNT = 'Delivered (confirming)';
export function projectExecutionEvidence(source: ExecutionLifecycleSource, progress: ExecutionLifecycle): ExecutionEvidence {
  const evidence: ExecutionEvidence = { operations: {}, wallet: null, knownCosts: [], details: [], limitations: [], attention: [] };
  const costs = new Map<string, { operation: string; chain: string; units: string; decimals: number; symbol: string }>();
  const op = (id: string) => evidence.operations[id] ??= { identifiers: [], values: [], comparisons: [], fees: [] };
  const detail = (label: string, value: string | null | undefined, copy = false) => { if (value) evidence.details.push({ label, value, copy }); };
  const identifier = (id: string, label: string, value: string | null | undefined, kind: EvidenceIdentifier['kind'] = 'reference', chain?: string, status?: string, statusArgs?: readonly string[]) => {
    if (!value) return;
    const existing = op(id).identifiers.find(item => item.value === value && item.kind === kind);
    if (existing) {
      if (existing.label === 'Action transaction' && label === 'Approval transaction') existing.label = label;
      if (status) { existing.status = status; if (statusArgs?.length) existing.statusArgs = statusArgs; else delete existing.statusArgs; }
      return;
    }
    op(id).identifiers.push({ label, value, kind, ...(chain ? { chain } : {}), ...(status ? { status } : {}), ...(status && statusArgs?.length ? { statusArgs } : {}), explorer: kind === 'transaction' && chain ? executionExplorer(chain, value, progress.local) : null });
  };
  const amount = (id: string, label: string, units: string | null | undefined, decimals: number, symbol: string, planned?: string | null) => {
    const value = simulationAmount(units, decimals, symbol);
    if (value === null) return;
    op(id).values.push({ label, value });
    const expected = simulationAmount(planned, decimals, symbol);
    if (expected !== null) op(id).comparisons.push({ label, planned: expected, actual: value });
  };
  const fee = (id: string, chain: string, hash: string | null | undefined, units: string | null | undefined, decimals = nativeUnitOf(chain).decimals, symbol = nativeUnitOf(chain).symbol) => {
    // One cost per chain/transaction. L1 cost is already included in gasCostWei.
    if (hash && validUnits(units)) costs.set(`${chain}/${hash}`, { operation: id, chain, units, decimals, symbol });
  };
  const failure = (id: string, state: string, hash: string | null | undefined, refusalCode?: string) => {
    if (evidence.operations[id]) { delete evidence.operations[id]!.failure; delete evidence.operations[id]!.note; }
    if (state === 'REVERTED') op(id).failure = 'reverted';
    else if (!hash && (state === 'REJECTED' || ['CANCELLED', 'NOT_FOUND'].includes(state) && /_(REJECTED|WALLET_REQUEST_REFUSED|WALLET_REJECTED)$/.test(refusalCode ?? ''))) op(id).failure = 'declined';
    else if (state === 'FAILED') op(id).failure = 'failed';
    if (refusalCode) {
      detail('Recorded request reason', refusalCode);
      const note = /_(REJECTED|WALLET_REJECTED)$/.test(refusalCode) ? 'You rejected this wallet request. Earlier confirmed transactions and costs remain recorded.'
        : /WALLET_UNAUTHORIZED$/.test(refusalCode) ? 'The wallet did not authorize this account or method. This request was not submitted.'
        : /WALLET_METHOD_UNSUPPORTED$/.test(refusalCode) ? 'The wallet does not support this request. This request was not submitted.'
        : /WALLET_NOT_SUBMITTED$/.test(refusalCode) ? 'The wallet request was never handed off. This request was not submitted.'
        : /NONCE_CONSUMED_BY_DIFFERENT_TRANSACTION$/.test(refusalCode) ? 'Another transaction used this request’s nonce. Review its evidence before authorizing a new request.'
        : /REVIEW_EXPIRED|REVIEW_REQUIRED|SEMANTIC_REVISION_CHANGED|WRONG_OWNER|WRONG_CHAIN/.test(refusalCode) ? 'The reviewed wallet context changed before submission. Review the remaining operation again.'
        : /UNKNOWN|NOT_OBSERVED|TIMEOUT_UNPROVEN/.test(refusalCode) ? 'The wallet response did not establish whether this transaction was sent. Check its status; no transaction is repeated.' : undefined;
      if (note) op(id).note = note; else delete op(id).note;
    }

  };
  const allowanceFacts = (observation: AllowanceObservation | undefined, decimals: number, symbol: string) => {
    if (!observation || observation.status !== 'VERIFIED' || observation.amount === null) {
      op('APPROVAL').values.push({ label: 'Current allowance', value: 'Unknown · no current on-chain observation' });
      return;
    }
    amount('APPROVAL', 'Observed allowance', observation.amount, decimals, symbol);
    detail('Allowance token', observation.token, true); detail('Allowance spender', observation.spender, true);
    detail('Allowance network', shellChainLabel(observation.chain)); detail('Allowance observed at', observation.observedAt);
    detail('Allowance block', String(observation.blockNumber)); detail('Allowance block hash', observation.blockHash, true);
    if (BigInt(observation.amount) > 0n) evidence.attention.push('An observed token allowance remains. Its value can change after this observation.');
  };
  const bundle = (value: EvidenceBundle | null | undefined, hash?: string | null) => {
    if (!value) return;
    detail('Evidence bundle', value.evidenceBundleId, true); detail('Evidence content hash', hash, true);
    detail('Manifest reference', value.manifestHash, true); detail('Workflow reference', value.semanticWorkflowHash, true);
    detail('Reconciliation outcome', value.outcome); detail('Evidence observed at', value.observedAt); detail('Evidence environment', value.environment);
    evidence.limitations.push(...(value.reconciliation?.limitations ?? []));
    for (const receipt of value.receipts ?? []) detail('Receipt content hash', receipt.contentHash, true);
  };
  // A Solana request refused before any broadcast: the owner-facing reason, plus what the wallet changed for technical details.
  const refused = (id: string, run: { attempt: { signature: string | null } | null; notSubmitted?: boolean; walletDiagnostic?: { code: string; change?: SolanaWalletChange } } | null | undefined, authorized: SolanaFeeAuthorization | null = null) => {
    if (!run?.attempt || !run.notSubmitted || run.attempt.signature) return;
    const reason = solanaNotSubmittedReason(run.walletDiagnostic?.code, run.walletDiagnostic?.change, authorized);
    if (reason) { op(id).note = reason.text; op(id).noteArgs = reason.args; }
    detail('Wallet result', run.walletDiagnostic?.code);
    const change = run.walletDiagnostic?.change;
    if (change?.parseable && !change.sameMessage) {
      detail('Instructions added by the wallet', change.added.map(ix => ix.programId).join(', ') || 'none');
      if (change.missing.length) detail('Reviewed instructions changed or missing', change.missing.map(ix => `#${ix.index} ${ix.programId}`).join(', '));
      detail('Reviewed message hash', change.reviewedMessageHash, true); detail('Wallet message hash', change.returnedMessageHash, true);
    }
  };
  const allowance = (units: unknown) => { if (validUnits(units) && BigInt(units) > 0n && !evidence.attention.length) evidence.attention.push('A token allowance remains in the execution record. Review it before authorizing another workflow.'); };
  detail('Run ID', progress.runKey, true);
  for (const step of progress.steps) for (const operation of step.operations) {
    identifier(operation.id, operation.approval ? 'Approval transaction' : operation.state === 'refunded' ? 'Refund transaction'
      : operation.id === 'destination' ? 'Destination transaction' : operation.id === 'DEPOSIT' ? 'Source transaction' : 'Action transaction', operation.hash, 'transaction', operation.chain, operation.label, operation.labelArgs);
  }
  switch (source.kind) {
    case 'public': {
      const run = source.state.run; if (!run) break;
      evidence.wallet = run.attempts.find(attempt => attempt.account)?.account ?? run.gasless?.findLast(attempt => attempt.state === 'CONFIRMED' && attempt.final === true)?.account ?? null;
      for (const attempt of run.attempts) {
        identifier(attempt.step, attempt.step === 'approval' ? 'Approval transaction' : 'Action transaction', attempt.txHash, 'transaction', `eip155:${run.quote.chainId}`, attempt.state);
        // Gas that a relayer paid (a Smart Account's redemption) is not a cost of the owner's.
        if (!attempt.receipt?.gasPayer || attempt.receipt.gasPayer.toLowerCase() === attempt.account.toLowerCase()) fee(attempt.step, `eip155:${run.quote.chainId}`, attempt.receipt?.transactionHash, attempt.receipt?.gasCostWei);
        failure(attempt.step, attempt.state, attempt.txHash); detail(`${attempt.step} recorded at`, attempt.createdAt);
        detail('Network fee payer', attempt.receipt?.gasPayer);
      }
      // BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: a 0x Gasless swap's settlement (sent by 0x's relayer) and the fee the owner paid in a token.
      for (const attempt of run.gasless ?? []) {
        identifier('swap', 'Action transaction', attempt.txHash, 'transaction', `eip155:${run.quote.chainId}`, attempt.state);
        detail('Network fee payer', attempt.receipt?.gasPayer);
        detail('0x trade hash', attempt.tradeHash);
      }
      const paid = run.outcome?.gasPaid?.paidInToken;
      if (paid) amount('swap', 'Network fee paid from the swap', paid.amount, paid.decimals, paid.symbol);
      const actual = run.outcome;
      bundle(actual?.evidence, actual?.evidenceBundleHash);
      if (actual?.evidence.outcome === 'RECONCILED') {
        amount('swap', 'Executed input', actual.inputSpent, quoteDecimals(run.quote, 'input'), run.quote.inputSymbol);
        amount('swap', 'Actual received', actual.outputReceived, quoteDecimals(run.quote, 'output'), run.quote.outputSymbol);
        allowance(actual.allowanceAfter);
      } break;
    }
    case 'supply': {
      const record = source.state.record; if (!record) break;
      evidence.wallet = record.review.account; bundle(record.evidence?.bundle, record.evidence?.bundleHash);
      for (const attempt of record.attempts) {
        const id = attempt.step === 'APPROVAL' ? 'approval' : attempt.step;
        identifier(id, attempt.step === 'APPROVAL' ? 'Approval transaction' : 'Action transaction', attempt.transactionHash, 'transaction', record.review.chain, attempt.state);
        failure(id, attempt.state, attempt.transactionHash, record.notSubmitted ? record.walletDiagnostic?.code : undefined);
        const observed = record.observations?.findLast(item => item.receipt?.transactionHash === attempt.transactionHash);
        fee(id, record.review.chain, attempt.transactionHash, observed?.cost);
        detail('Network fee payer', observed?.walletEnvelope?.feePayer);
        // delta describes the protocol position, not a transferred token amount.
        if (attempt.reconciled && observed?.verdict === 'RECONCILED' && attempt.step !== 'APPROVAL') {
          const receipt = attempt.transactionHash && aaveReceipt(record, attempt.transactionHash);
          if (!receipt) continue;
          const { position, actual, decimals, symbol } = receipt;
          amount(id, 'Position change', position, decimals, symbol);
          const label = attempt.step === 'SUPPLY' ? 'Actual supplied' : attempt.step === 'BORROW' ? 'Actual borrowed' : attempt.step === 'REPAY' ? 'Actual repaid' : 'Actual withdrawn';
          amount(id, label, actual, decimals, symbol, record.review.amount);
        }
      }
      if (record.approvalProof) identifier('approval', 'Approval transaction', record.approvalProof.hash, 'transaction', record.review.chain);
      break;
    }
    case 'lending': {
      const record = source.state.record; if (!record) break;
      evidence.wallet = record.reviews.at(-1)?.fields.owner ?? null; bundle(record.evidence?.bundle, record.evidence?.bundleHash);
      for (const attempt of record.attempts) {
        const review = record.reviews.find(item => item.commitment === attempt.reviewCommitment), observed = record.observations?.findLast(item => item.attemptId === attempt.id);
        const chain = review?.manifest.owner.chainId ?? progress.steps.flatMap(step => step.operations).find(item => item.id === attempt.step)?.chain ?? '';
        identifier(attempt.step, attempt.step.includes('APPROVAL') ? 'Approval transaction' : 'Action transaction', attempt.hash, 'transaction', chain, attempt.state);
        fee(attempt.step, chain, attempt.hash, observed?.cost); failure(attempt.step, attempt.state, attempt.hash);
        if (attempt.reconciled && observed?.verdict === 'RECONCILED') {
          amount(attempt.step, 'Actual received', observed.output, 18, 'WETH', review?.route.expectedOut);
          // Reconciler validates these balance deltas against the actual transfers.
          if (observed.pre && observed.post && ['SUPPLY', 'BORROW', 'SWAP'].includes(attempt.step)) {
            const delta = BigInt(observed.post.aave.balance) - BigInt(observed.pre.aave.balance);
            amount(attempt.step, attempt.step === 'BORROW' ? 'Actual borrowed' : attempt.step === 'SUPPLY' ? 'Actual supplied' : 'Executed input', (delta < 0n ? -delta : delta).toString(), 6, 'USDC');
          }
        }
      } break;
    }
    case 'router': {
      const record = source.state.record; if (!record) break;
      evidence.wallet = record.owner; bundle(record.evidence?.bundle, record.evidence?.bundleHash);
      const review = record.review;
      for (const attempt of record.attempts) {
        identifier(attempt.step, attempt.step === 'APPROVAL' ? 'Approval transaction' : 'Source transaction', attempt.transactionHash, 'transaction', review.intent.sourceChain, attempt.state);
        identifier(attempt.step, 'Replacement transaction', attempt.replacementHash, 'transaction', review.intent.sourceChain, attempt.state);
        fee(attempt.step, review.intent.sourceChain, attempt.receipt?.transactionHash, attempt.receipt?.gasCostWei);
        // Review round 3: a never-sent request of an earlier Review stays recorded, but never as the failure of the fresh request of its step.
        if (supersededUnsent(attempt, review.commitment)) detail('Earlier request not sent (re-quoted)', `${attempt.step} · ${attempt.note ?? 'CANCELLED'}`);
        else failure(attempt.step, attempt.state, attempt.transactionHash, attempt.note ?? undefined);
      }
      identifier('DEPOSIT', 'Source transaction', record.source?.transactionHash, 'transaction', review.intent.sourceChain);
      identifier('DEPOSIT', 'Provider reference · Deposit ID', record.source?.depositId);
      identifier('destination', 'Destination transaction', record.destination?.transactionHash, 'transaction', review.intent.destinationChain);
      identifier('destination', 'Refund transaction', record.refund?.transactionHash, 'transaction', review.intent.sourceChain);
      if (record.source?.safe) amount('DEPOSIT', 'Executed input', record.source.ownerDebit ?? record.source.inputAmount, review.route.inputToken.decimals, review.route.inputToken.symbol, review.intent.amount);
      if (record.verdict === 'RECONCILED' && record.destination?.safe) amount('destination', 'Actual received', record.destination.transferAmount, review.route.outputToken.decimals, review.route.outputToken.symbol, review.quote.expectedOutput);
      // BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P03): the fill is verified on the destination and waits only for finality: its amount is shown as delivered, never as final.
      if (record.verdict === 'PENDING' && record.phase === 'DESTINATION_OBSERVED' && record.destination) amount('destination', DELIVERED_AMOUNT, record.destination.transferAmount, review.route.outputToken.decimals, review.route.outputToken.symbol);
      allowanceFacts(record.allowanceObservation, review.route.inputToken.decimals, review.route.inputToken.symbol);
      if (record.observation) {
        detail('Last execution check', record.observation.checkedAt); detail('Observation reason', record.observation.reason);
        op(record.source ? 'destination' : record.attempts.filter(a => !supersededUnsent(a, review.commitment)).at(-1)?.step ?? 'DEPOSIT').note ??= financialObservationMessage(record.observation);
      }
      if (record.refund) {
        const { decimals, symbol } = review.route.inputToken;
        amount('destination', 'Verified refund', record.refund.amount, decimals, symbol);
        if (validUnits(record.source?.ownerDebit) && validUnits(record.refund.amount)) {
          const difference = BigInt(record.source.ownerDebit) - BigInt(record.refund.amount);
          if (difference >= 0n) amount('destination', 'Difference between sent and refunded', String(difference), decimals, symbol);
        }
      }
      detail('Source network', shellChainLabel(review.intent.sourceChain)); detail('Destination network', shellChainLabel(review.intent.destinationChain));
      // Route/provider quoted fees are deliberately not reported as actual costs.
      break;
    }
    case 'universal': {
      const record = source.state.record; if (!record) break;
      evidence.wallet = record.owner; bundle(record.evidence?.bundle, record.evidence?.bundleHash);
      const review = record.review, route = review.route;
      for (const attempt of record.attempts) {
        identifier(attempt.step, attempt.step === 'APPROVAL' ? 'Approval transaction' : attempt.step === 'UNWRAP' ? 'Unwrap transaction' : 'Source transaction', attempt.transactionHash, 'transaction', route.sourceChain, attempt.state);
        if (attempt.ecosystem === 'EVM') {
          identifier(attempt.step, 'Replacement transaction', attempt.replacementHash, 'transaction', route.sourceChain, attempt.state);
          fee(attempt.step, route.sourceChain, attempt.receipt?.transactionHash, attempt.receipt?.gasCostWei);
          detail('Network fee payer', attempt.receipt?.from);
        } else { fee(attempt.step, route.sourceChain, attempt.transactionHash, attempt.feeLamports, 9, 'SOL'); }
        if (supersededUnsent(attempt, review.commitment)) detail('Earlier request not sent (re-quoted)', `${attempt.step} · ${attempt.note ?? 'CANCELLED'}`);
        else failure(attempt.step, attempt.state, attempt.transactionHash, attempt.note ?? undefined);
        // KAN-158: why a Solana deposit was not sent, as every other Solana request says it.
        if (attempt.ecosystem === 'SOLANA' && attempt === record.attempts.at(-1) && refusedUnsent(attempt) && !op(attempt.step).note) {
          const reason = solanaNotSubmittedReason(attempt.note, attempt.walletChange, bridgeFeeAuthorization(review.source));
          if (reason) { op(attempt.step).note = reason.text; op(attempt.step).noteArgs = reason.args; }
        }
      }
      identifier('DEPOSIT', 'Provider reference · Order ID', route.order.orderId);
      identifier('destination', 'Destination transaction', record.destination?.transactionHash, 'transaction', route.destinationChain);
      identifier('destination', 'Refund transaction', record.refund?.transactionHash, 'transaction', record.refund?.chainId ?? route.sourceChain);
      if (record.source) amount('DEPOSIT', record.source.final ? 'Executed input' : 'Source debit confirmed · awaiting finality', record.source.ownerDebit, route.inputToken.decimals, route.inputToken.symbol, route.inputAmount);
      if (record.verdict === 'RECONCILED' && record.destination?.final) amount('destination', 'Actual received', record.destination.amount, route.outputToken.decimals, route.outputToken.symbol, route.expectedOutput);
      if (record.destination && record.verdict !== 'RECONCILED') amount('destination', record.verdict === 'PENDING' && record.phase === 'DESTINATION_OBSERVED' && universalDeliveryVerified(record) ? DELIVERED_AMOUNT : 'Destination amount observed · awaiting reconciliation', record.destination.amount, route.outputToken.decimals, route.outputToken.symbol);
      if (!record.destination && record.verdict === 'PENDING' && record.error === 'UNIVERSAL_BITCOIN_AWAITING_CONFIRMATIONS' && record.bitcoinDelivery)
        amount('destination', 'Destination amount observed · awaiting reconciliation', record.bitcoinDelivery.amount, route.outputToken.decimals, route.outputToken.symbol);
      if (record.refund && record.verdict === 'REFUNDED') {
        const refund = record.refund;
        const asset = universalRefundAsset(route, refund);
        if (asset) amount('destination', 'Verified refund', refund.amount, asset.decimals, asset.symbol);
        const returnedInInput = refund.chainId === route.sourceChain && refund.token === (route.inputToken.address ?? 'native');
        if (returnedInInput && validUnits(record.source?.ownerDebit) && validUnits(refund.amount)) {
          const difference = BigInt(record.source.ownerDebit) - BigInt(refund.amount);
          if (difference >= 0n) amount('destination', 'Difference between sent and refunded', String(difference), route.inputToken.decimals, route.inputToken.symbol);
        }
        op('destination').values.push({ label: 'Refund network', value: shellChainLabel(refund.chainId) },
          { label: 'Intended destination network', value: shellChainLabel(route.destinationChain) },
          { label: 'Intended destination asset', value: route.outputToken.symbol });
        if (record.feeObligation?.status === 'WAIVED') op('destination').values.push({ label: 'FloFi fee', value: 'Waived' });
        const reason = relayRejectionMessage(record.lastHint?.failReason);
        if (reason) op('destination').values.push({ label: 'Provider rejection reason', value: reason });
      }
      // BUILD-FLOFI-MAINNET-EXEC-002 review round 2: an unwrapping route (its source calls unwrap WETH to ETH and approve nothing) grants no token
      // allowance, so it shows no allowance facts and its pending-deposit note speaks of the unwrap, never of an approval or an open allowance.
      // Review round 3: after a confirmed unwrap a re-quote in place plans only the deposit; the route's own unwrap still marks it as unwrapping.
      // A run that ever requested an approval keeps its allowance facts (an earlier Review's approval may still be open).
      const unwrapping = review.source.ecosystem === 'EVM' && !review.source.calls.some(call => call.purpose === 'APPROVAL')
        && (review.source.calls.some(call => call.purpose === 'UNWRAP') || (route.source?.ecosystem === 'EVM' && route.source.unwrap !== undefined));
      const approvedBefore = record.attempts.some(attempt => attempt.step === 'APPROVAL');
      // BUILD-NORA-002: a LayerZero send burns from its caller and grants no allowance: no allowance facts and no allowance warning.
      const layerZero = route.provider === 'layerzero';
      if (review.source.ecosystem === 'EVM' && route.inputToken.kind === 'TOKEN' && !layerZero && (!unwrapping || approvedBefore)) allowanceFacts(record.allowanceObservation, route.inputToken.decimals, route.inputToken.symbol);
      if (!record.attempts.some(a => a.step === 'DEPOSIT' && !supersededUnsent(a, review.commitment))) op('DEPOSIT').note = layerZero
        ? 'The source send has not been requested. A LayerZero send needs no token approval; nothing has left your wallet.'
        : unwrapping && !approvedBefore
        ? 'The source deposit has not been requested. A confirmed unwrap can still have network costs; its ETH stays in your wallet.'
        : 'The source deposit has not been requested. A confirmed approval can still have network costs and an open allowance.';
      // BUILD-NORA-002: the LayerZero messaging fee actually paid (the value sent minus the endpoint's same-transaction refund), when the owner's native
      // balance across the send's block isolates it; otherwise only the maximum sent is known.
      if (layerZero && record.source?.messagingFee) {
        const m = record.source.messagingFee, native = route.fees.find(f => f.kind === 'MESSAGING_FEE');
        if (m.paid !== null) amount('DEPOSIT', 'LayerZero messaging fee paid (derived from your balance)', m.paid, native?.decimals ?? 18, native?.symbol ?? 'ETH', m.quoted);
        else op('DEPOSIT').values.push({ label: 'LayerZero messaging fee paid (derived from your balance)', value: 'Not derived: the wallet had other activity in that block, or the network could not return its earlier balance. At most the amount sent with the transaction.' });
        amount('DEPOSIT', 'Maximum LayerZero messaging fee sent', m.sent, native?.decimals ?? 18, native?.symbol ?? 'ETH');
      }
      if (record.observation) {
        detail('Last execution check', record.observation.checkedAt); detail('Observation reason', record.observation.reason);
        op(record.source ? 'destination' : record.attempts.filter(a => !supersededUnsent(a, review.commitment)).at(-1)?.step ?? 'DEPOSIT').note ??= financialObservationMessage(record.observation);
      }
      evidence.limitations.push('Only receipt-backed network costs are included. Unobserved transaction costs remain unknown.');
      detail('Source network', shellChainLabel(route.sourceChain)); detail('Destination network', shellChainLabel(route.destinationChain));
      break;
    }
    case 'uniswap-pool': {
      const record = source.state.record; if (!record) break;
      if (isUniswapPositionRecord(record)) {
        // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: what the confirmed position operation did, read from its receipt events (never a deposit).
        const chain = `eip155:${record.review.chainId}`, q = record.review, id = q.operation, result = record.result;
        evidence.wallet = record.owner; bundle(record.evidence?.bundle, record.evidence?.bundleHash);
        for (const attempt of record.attempts) {
          identifier(attempt.step, 'Action transaction', attempt.transactionHash, 'transaction', chain, attempt.state);
          identifier(attempt.step, 'Replacement transaction', attempt.replacementHash, 'transaction', chain, attempt.state);
          fee(attempt.step, chain, attempt.receipt?.transactionHash, attempt.receipt?.gasCostWei); failure(attempt.step, attempt.state, attempt.transactionHash, attempt.note ?? undefined);
        }
        identifier(id, 'Position ID', q.position.tokenId);
        if (record.verdict === 'RECONCILED' && result) {
          if (result.liquidityRemoved !== '0') {
            op(id).values.push({ label: 'Liquidity removed', value: result.liquidityRemoved }, { label: 'Liquidity remaining', value: result.liquidityAfter ?? '0' });
            amount(id, 'Principal returned · Token 1', result.principal0, q.token0.decimals, q.token0.symbol, q.expected.principal0);
            amount(id, 'Principal returned · Token 2', result.principal1, q.token1.decimals, q.token1.symbol, q.expected.principal1);
          }
          // Collect pays everything owed at execution: at least the Review's amount (fees accrued meanwhile are included).
          amount(id, 'Collected (owed tokens and fees included) · Token 1', result.collected0, q.token0.decimals, q.token0.symbol, q.expected.collect0);
          amount(id, 'Collected (owed tokens and fees included) · Token 2', result.collected1, q.token1.decimals, q.token1.symbol, q.expected.collect1);
          op(id).values.push({ label: 'Position NFT', value: result.burned ? 'Burned (closed)' : 'Stays in your wallet' });
        }
        detail('Position Manager', q.contracts.positionManager, true); detail('Pool', q.contracts.pool, true);
        break;
      }
      const chain = `eip155:${record.review.chainId}`;
      evidence.wallet = record.owner; bundle(record.evidence?.bundle, record.evidence?.bundleHash);
      for (const attempt of record.attempts) {
        identifier(attempt.step, attempt.step === 'MINT' ? 'Action transaction' : 'Approval transaction', attempt.transactionHash, 'transaction', chain, attempt.state);
        identifier(attempt.step, 'Replacement transaction', attempt.replacementHash, 'transaction', chain, attempt.state);
        fee(attempt.step, chain, attempt.receipt?.transactionHash, attempt.receipt?.gasCostWei); failure(attempt.step, attempt.state, attempt.transactionHash, attempt.note ?? undefined);
      }
      if (record.verdict === 'RECONCILED' && record.position) {
        amount('MINT', 'Actual liquidity deposited · Token 1', record.position.amount0, record.review.token0.decimals, record.review.token0.symbol, record.review.expected?.amount0);
        amount('MINT', 'Actual liquidity deposited · Token 2', record.position.amount1, record.review.token1.decimals, record.review.token1.symbol, record.review.expected?.amount1);
        identifier('MINT', 'Position ID', record.position.tokenId);
      }
      allowance(record.evidence?.residualAllowances.token0); allowance(record.evidence?.residualAllowances.token1); break;
    }
    case 'solana-swap': {
      const record = source.state.record; if (!record) break;
      evidence.wallet = record.review.owner; bundle(record.evidence?.bundle, record.evidence?.bundleHash);
      if (record.attempt) failure('transaction', record.attempt.state, record.attempt.signature, record.notSubmitted ? record.walletDiagnostic?.code : undefined);
      refused('transaction', record);
      const observed = record.observations?.findLast(item => item.signature === record.attempt?.signature);
      // ADR-0010 §4: with Pimlico's Kora fee payer the owner's network cost is its token repayment, never Kora's SOL fee.
      if (observed?.tokenFee) fee('transaction', record.review.chain, observed.signature, observed.tokenFee.amount, observed.tokenFee.token.decimals, observed.tokenFee.token.symbol);
      else fee('transaction', record.review.chain, observed?.signature, observed?.feeLamports, 9, 'SOL');
      if (record.attempt?.reconciled && observed?.verdict === 'RECONCILED') {
        amount('transaction', 'Executed input', observed.inputSpent, record.review.input.decimals, record.review.input.symbol, record.review.amount);
        amount('transaction', 'Actual received', observed.outputReceived, record.review.output.decimals, record.review.output.symbol, record.review.quote.outAmount);
        amount('transaction', 'Account creation cost', observed.accountCreationLamports, 9, 'SOL');
      } break;
    }
    case 'solana-transfer': {
      const record = source.state.record; if (!record) break;
      evidence.wallet = record.review.owner; bundle(record.evidence?.bundle, record.evidence?.bundleHash);
      if (record.attempt) failure('transaction', record.attempt.state, record.attempt.signature, record.notSubmitted ? record.walletDiagnostic?.code : undefined);
      refused('transaction', record);
      const observed = record.observations?.findLast(item => item.signature === record.attempt?.signature);
      if (observed?.tokenFee) fee('transaction', record.review.chain, observed.signature, observed.tokenFee.amount, observed.tokenFee.token.decimals, observed.tokenFee.token.symbol);
      else fee('transaction', record.review.chain, observed?.signature, observed?.feeLamports, 9, 'SOL');
      if (record.attempt?.reconciled && observed?.verdict === 'RECONCILED') {
        const symbol = record.review.asset.mint === null ? 'SOL' : record.review.asset.symbol;
        amount('transaction', 'Sent', observed.amountSent, record.review.asset.decimals, symbol, record.review.amount);
        amount('transaction', 'Recipient received', observed.amountReceived, record.review.asset.decimals, symbol, record.review.amount);
        amount('transaction', 'Account creation cost', observed.accountCreationLamports, 9, 'SOL');
      } break;
    }
    case 'solana-lending': {
      // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: what the owner's wallet actually moved of the operation asset (reconciled, against the simulated
      // amount), the SOL fee and account rent, and a repay's outcome exactly as the position read proves it (never inferred from Repay all).
      const record = source.state.record; if (!record) break;
      evidence.wallet = record.review.owner; bundle(record.evidence?.bundle, record.evidence?.bundleHash);
      if (record.attempt) failure('transaction', record.attempt.state, record.attempt.signature, record.notSubmitted ? record.walletDiagnostic?.code : undefined);
      refused('transaction', record);
      const observed = (record.observations as readonly (SolanaLendingObservedFacts & { readonly signature?: string | null; readonly accountCreationLamports?: string | null })[])
        ?.findLast(item => item.signature === record.attempt?.signature);
      fee('transaction', record.review.chain, observed?.signature, observed?.feeLamports, 9, 'SOL');
      if (record.attempt?.reconciled && observed?.verdict === 'RECONCILED') {
        const q = record.review, spent = q.operation === 'supply' || q.operation === 'repay';
        amount('transaction', spent ? 'Actually spent' : 'Actually received', observed.assetMoved, q.asset.decimals, q.asset.symbol, q.simulatedAmount);
        amount('transaction', 'Account creation cost', observed.accountCreationLamports, 9, 'SOL');
        const outcome = solanaLendingRepayOutcome(q, observed, 'EN');
        if (outcome) { op('transaction').note = outcome.key; op('transaction').noteArgs = [...outcome.params]; }
        if (observed.repayOutcome === 'RESIDUAL_DEBT') evidence.attention.push('Debt is still owed after this repayment. Check the position before preparing another repayment.');
        if (observed.positionEffect === 'NOT_ISOLATED') evidence.limitations.push('The position changed after the transaction landed (interest or another operation), so only the transaction and the balances it moved are proven.');
      }
      detail('Protocol', record.review.providerLabel); detail('Market', record.review.marketLabel); detail('Market account', record.review.market, true);
      if (record.review.position.address) detail('Position account', record.review.position.address, true);
      break;
    }
    case 'solana-perps': {
      // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the USDC the owner's wallet actually paid (an open) or received (a close), as the finalized
      // transaction's own token balances prove it, the SOL fee, and the position account. Position figures are never inferred here.
      const record = source.state.record; if (!record) break;
      evidence.wallet = record.review.owner; bundle(record.evidence?.bundle, record.evidence?.bundleHash);
      if (record.attempt) failure('transaction', record.attempt.state, record.attempt.signature, record.notSubmitted ? record.walletDiagnostic?.code : undefined);
      refused('transaction', record);
      const observed = (record.observations as readonly ((typeof record.observations)[number] & { readonly feeLamports?: string | null; readonly positionEffect?: string | null })[])
        .findLast(item => item.signature === record.attempt?.signature);
      fee('transaction', record.review.chain, observed?.signature, observed?.feeLamports, 9, 'SOL');
      if (record.attempt?.reconciled && observed?.verdict === 'RECONCILED') {
        const q = record.review, usdc = JUPITER_PERPS_MAINNET.collateral;
        if (q.operation === 'open') amount('transaction', 'Collateral paid', record.spentAmounts?.[0]?.amount, usdc.decimals, usdc.symbol, q.open?.input.amount);
        else amount('transaction', 'Actual received', record.receivedAmounts?.[0]?.amount, usdc.decimals, usdc.symbol, q.close?.estimatedReceive);
        if (observed.positionEffect === 'NOT_ISOLATED') evidence.limitations.push('The position changed after the transaction landed (another operation or a liquidation), so only the transaction and the balances it moved are proven.');
      }
      detail('Protocol', record.review.providerLabel); detail('Perp market', record.review.marketLabel); detail('Position account', record.review.position, true);
      break;
    }
    case 'solana-pool': {
      const record = source.state.record; if (!record) break;
      evidence.wallet = record.review.owner; bundle(record.evidence?.bundle, record.evidence?.bundleHash);
      if (record.attempt) failure('transaction', record.attempt.state, record.attempt.signature, record.notSubmitted ? record.walletDiagnostic?.code : undefined);
      refused('transaction', record, orcaLiquidityFeeAuthorization(record.review));
      const observed = record.observations?.findLast(item => item.signature === record.attempt?.signature);
      fee('transaction', record.review.chain, observed?.signature, observed?.feeLamports, 9, 'SOL');
      if (record.attempt?.reconciled && observed?.verdict === 'RECONCILED' && observed.effects) {
        const effects = observed.effects;
        for (const [key, label] of [['deposited', 'Actual liquidity deposited'], ['withdrawnPrincipal', 'Actual withdrawn'], ['collectedFees', 'Fees collected']] as const) {
          amount('transaction', `${label} · Token 1`, effects[`${key}A`], record.review.token0.decimals, record.review.token0.symbol);
          amount('transaction', `${label} · Token 2`, effects[`${key}B`], record.review.token1.decimals, record.review.token1.symbol);
        }
        amount('transaction', 'Account rent paid', effects.rentPaidLamports, 9, 'SOL');
        amount('transaction', 'Account rent refunded', effects.rentRefundedLamports, 9, 'SOL');
      } break;
    }
    case 'solana-composition': {
      const v = source.state.record; if (!v) break;
      const q = v.record.review, chain = q.chain, symbol = (s: string) => s === 'USDC' ? 'devUSDC' : s;
      evidence.wallet = q.owner; bundle(v.record.evidence?.bundle, v.record.evidence?.bundleHash);
      const swapObserved = v.swap.observations?.findLast(item => item.signature === v.swap.attempt?.signature);
      if (v.swap.attempt) failure('swap', v.swap.attempt.state, v.swap.attempt.signature, v.swap.notSubmitted ? v.swap.walletDiagnostic?.code : undefined);
      refused('swap', v.swap);
      fee('swap', chain, swapObserved?.signature, swapObserved?.feeLamports, 9, 'SOL');
      if (v.swap.attempt?.reconciled && swapObserved?.verdict === 'RECONCILED') {
        amount('swap', 'Executed input', swapObserved.inputSpent, q.swap.input.decimals, symbol(q.swap.input.symbol), q.swap.amount);
        amount('swap', 'Actual received', swapObserved.outputReceived, q.swap.output.decimals, symbol(q.swap.output.symbol), q.swap.expectedOutput);
      }
      if (v.record.binding) amount('position', 'Bound from the swap', v.record.binding.bound, q.liquidity.boundToken === 0 ? 9 : 6, q.liquidity.boundToken === 0 ? 'SOL' : 'devUSDC');
      const lp = v.liquidity, lpObserved = lp?.observations?.findLast(item => item.signature === lp.attempt?.signature);
      if (lp?.attempt && v.phase !== 'BOUND') { failure('position', lp.attempt.state, lp.attempt.signature, lp.notSubmitted ? lp.walletDiagnostic?.code : undefined); refused('position', lp, orcaLiquidityFeeAuthorization(lp.review)); }
      fee('position', chain, lpObserved?.signature, lpObserved?.feeLamports, 9, 'SOL');
      if (lp?.attempt?.reconciled && lpObserved?.verdict === 'RECONCILED' && lpObserved.effects) {
        amount('position', 'Actual liquidity deposited · Token 1', lpObserved.effects.depositedA, lp.review.token0.decimals, lp.review.token0.symbol);
        amount('position', 'Actual liquidity deposited · Token 2', lpObserved.effects.depositedB, lp.review.token1.decimals, symbol(lp.review.token1.symbol));
        amount('position', 'Account rent paid', lpObserved.effects.rentPaidLamports, 9, 'SOL');
      }
      if (v.phase === 'PARTIAL') evidence.attention.push('The run ended after the swap. The swapped tokens stayed in your wallet; no position was opened by this run.');
      break;
    }
    case 'transfer': {
      const record = source.state.record; if (!record) break;
      evidence.wallet = record.review.account; bundle(record.evidence?.bundle, record.evidence?.bundleHash);
      if (record.attempt) failure('transfer', record.attempt.state, record.attempt.transactionHash, record.notSubmitted ? record.walletDiagnostic?.code : undefined);
      const observed = record.observations?.findLast(item => item.receipt?.transactionHash === record.attempt?.transactionHash);
      fee('transfer', record.review.chain, record.attempt?.transactionHash, observed?.facts?.fee);
      if (record.attempt?.reconciled && observed?.verdict === 'RECONCILED' && record.review.asset) {
        // BUILD-RH-002: the reconciled token movement (the owner's token balance delta, or the recipient's for a self-transfer).
        // Without balances of its own (another transaction of the owner in the same block), its single Transfer log proved exactly the reviewed amount.
        const before = observed.facts?.tokenBalanceBefore, after = observed.facts?.tokenBalanceAfter;
        const moved = record.review.recipient === record.review.account || before === undefined || after === undefined ? record.review.value : (BigInt(before) - BigInt(after)).toString();
        amount('transfer', 'Actual transferred', moved, record.review.asset.decimals, resolveNetworkAsset(record.review.chain, { address: record.review.asset.token })?.symbol ?? 'Token', record.review.value);
      } else if (record.attempt?.reconciled && observed?.verdict === 'RECONCILED' && typeof observed.transaction?.value === 'string' && /^0x[0-9a-f]+$/i.test(observed.transaction.value)) {
        amount('transfer', 'Actual transferred', BigInt(observed.transaction.value).toString(), nativeUnitOf(record.review.chain).decimals, nativeUnitOf(record.review.chain).symbol, record.review.value);
      } break;
    }
    case 'fork-swap': {
      const record = source.state.execution, prepared = source.state.prepared, actual = record?.evidence.at(-1); if (!prepared) break;
      evidence.wallet = prepared.owner; bundle(actual?.bundle, actual?.evidenceBundleHash);
      for (const attempt of record?.attempts ?? []) {
        identifier(attempt.stepId, attempt.stepId === 'step-approve' ? 'Approval transaction' : 'Action transaction', attempt.transactionHash, 'transaction', 'eip155:31337', attempt.state);
        failure(attempt.stepId, attempt.state, attempt.transactionHash);
      }
      if (actual?.outcome === 'RECONCILED') amount('step-swap', 'Actual received', actual.observedOut, prepared.decimalsOut, prepared.symbolOut);
      // totalFee is a run aggregate; never add it again to receipt-level fees.
      fee('', 'eip155:31337', progress.runKey, actual?.totalFee, 18, 'ETH');
      allowance(actual?.residualAllowance); break;
    }
    case 'fork-pool': {
      const status = source.state.status, actual = status?.reconciliation;
      evidence.wallet = source.state.prepared?.owner ?? null; bundle(status?.evidence?.bundle, status?.evidence?.evidenceBundleHash);
      for (const attempt of status?.journal?.attempts ?? []) {
        identifier('liquidity', attempt.stepId?.startsWith('approve-') ? 'Approval transaction' : 'Action transaction', attempt.transactionHash, 'transaction', 'eip155:31337', attempt.state);
        failure('liquidity', attempt.state, attempt.transactionHash);
      }
      fee('', 'eip155:31337', progress.runKey, actual?.totalEthFee, 18, 'ETH');
      if (actual?.outcome === 'RECONCILED') {
        for (const [units, decimals, symbol] of [[actual.amountWeth, 18, 'WETH'], [actual.amountUsdc, 6, 'USDC']] as const) {
          if (typeof units === 'string' && /^-?(0|[1-9][0-9]*)$/.test(units)) amount('liquidity', units.startsWith('-') ? 'Actual liquidity deposited' : 'Actual received', units.replace(/^-/, ''), decimals, symbol);
        }
        identifier('liquidity', 'Position ID', actual.positionTokenId);
      }
      allowance(actual?.remainingWethAllowance); allowance(actual?.remainingUsdcAllowance); break;
    }
    case 'delegated-swap': {
      const prepared = source.state.status?.prepared; if (!prepared) break;
      detail('Workflow reference', prepared.workflowHash, true); detail('Prepared at', prepared.preparedAt);
      allowance(prepared.reconciliation?.residualTokenAllowance); break;
    }
    case 'composition': {
      const status = source.state.status; if (!status) break;
      for (const event of status.events.filter(item => item.level === 'ATTEMPT')) {
        if (!event.step) continue;
        identifier(event.step, 'Action transaction', event.transactionHash, 'transaction', 'eip155:31337', event.state);
        failure(event.step, event.state, event.transactionHash);
        detail(`${event.step} · ${event.state}`, event.at);
      }
      const swap = status.events.findLast(item => item.level === 'ATTEMPT' && item.step === 'SWAP');
      if (swap?.state === 'RECONCILED') amount('SWAP', 'Actual received', swap.actualWETH, 18, 'WETH');
      const mint = status.events.findLast(item => item.level === 'ATTEMPT' && item.step === 'MINT');
      if (mint?.state === 'RECONCILED') identifier('MINT', 'Position ID', mint.tokenId);
      break;
    }
    case 'cow': {
      const execution = source.state.execution, record = execution?.record; if (!record) break;
      evidence.wallet = record.quote.owner; bundle(execution.evidence?.bundle, execution.evidence?.hash);
      identifier('order', 'Order ID', record.observed?.uid ?? record.compiled?.orderUid, 'order');
      identifier('order', 'Provider reference · Quote ID', record.quote.quoteId);
      detail('Orderbook observed at', record.observed?.observedAt);
      for (const entry of record.history ?? []) detail(`Order · ${entry.state}`, entry.at);
      const sell = Object.values(baseAssetRegistry).find(asset => asset.asset.chainId === record.quote.chainId && 'address' in asset.asset && asset.asset.address === record.quote.sellToken);
      const buy = Object.values(baseAssetRegistry).find(asset => asset.asset.chainId === record.quote.chainId && 'address' in asset.asset && asset.asset.address === record.quote.buyToken);
      if (record.state === 'RECONCILED' && execution.evidence?.bundle.outcome === 'RECONCILED') {
        if (sell) amount('order', 'Scripted executed input', record.observed?.executedSellAmount, sell.asset.decimals, sell.symbol, record.quote.sellAmount);
        if (buy) amount('order', 'Scripted received', record.observed?.executedBuyAmount, buy.asset.decimals, buy.symbol, record.quote.buyAmount);
      } else if (record.observed && (validUnits(record.observed.executedSellAmount) && BigInt(record.observed.executedSellAmount) > 0n || validUnits(record.observed.executedBuyAmount) && BigInt(record.observed.executedBuyAmount) > 0n)) {
        if (sell) amount('order', 'Orderbook reports sold', record.observed.executedSellAmount, sell.asset.decimals, sell.symbol);
        if (buy) amount('order', 'Orderbook reports bought', record.observed.executedBuyAmount, buy.asset.decimals, buy.symbol);
        op('order').note = 'Reported fills await settlement verification. These are orderbook observations.';
      }
      // This adapter exposes no settlement transaction. Never substitute a UID
      // or the scripted receipt's content hash for an on-chain transaction.
      evidence.limitations.push('CoW orderbook and settlement are scripted in this runtime; no public CoW settlement or funds are observed.');
      break;
    }
    case 'unavailable': break;
  }
  const groups = new Map<string, { units: bigint; decimals: number; symbol: string }>();
  for (const cost of costs.values()) {
    const value = simulationAmount(cost.units, cost.decimals, cost.symbol)!;
    if (cost.operation) op(cost.operation).fees.push({ label: `Known network cost · ${shellChainLabel(cost.chain)}`, value });
    const key = cost.chain, group = groups.get(key);
    groups.set(key, { units: (group?.units ?? 0n) + BigInt(cost.units), decimals: cost.decimals, symbol: cost.symbol });
  }
  evidence.knownCosts = [...groups].map(([chain, total]) => ({ label: `Known network cost · ${shellChainLabel(chain)}`, value: simulationAmount(total.units.toString(), total.decimals, total.symbol)! }));
  evidence.limitations = [...new Set(evidence.limitations)];
  return evidence;
}
