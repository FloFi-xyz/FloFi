// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { provenWallet, resolveWallet, walletContext } from '../domain/wallet-context';
import { cookies } from 'next/headers';
import { remoteApproval, remoteAutomationRecovery } from '../server/automation-operation';
import type { ClaimedProposal } from '../platform/index';
import { approvalSurface } from '../server/approval-surface';
import { currentWalletPrincipals } from '../server/session-principal';
import { resumeApproval } from '../platform/approve';
import { validateBitcoinBatchPaymentWorkflow, validateBitcoinTransferWorkflow } from '@defi-workflow-engine/reference-linter';
import { BITCOIN_MAINNET, isBitcoinBatchPaymentNode, isBitcoinOriginBridgeNode, readBitcoinOriginBridge, type BitcoinOriginBridgeFields, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
/**
 * BUILD-BITCOIN-WALLET-003: native BTC transfers from a proven Bitcoin wallet (`bitcoin-transfer`). Every action derives the FloFi account from the
 * verified HttpOnly session and proves the source address belongs to it (the UniSat proof cookie, or a Privy wallet of this account) before any
 * run is created or advanced; a run is then bound to that account. Spendable reads, Simulate and Review are read-only on the chain. FloFi never signs:
 * the owner signs the reviewed PSBT in their own wallet, and the server verifies the signed bytes before its single broadcast.
 *
 * Runs in the cloud flow runtime (the FloFi API or the embedded PostgreSQL runtime) so the worker reconciles with the browser closed; in local
 * development, against the file journal named by GRYLOO_BITCOIN_TRANSFER_JOURNAL.
 */
import { UNIVERSAL_ROUTER_DEPLOYMENT } from '@defi-workflow-engine/action-registry';
import { createFileExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { provenBitcoinWallet, signedInAccount } from '../server/bitcoin-wallet/ownership';
import { BITCOIN_SIGNING_WALLETS, createBitcoinTransferService, type BitcoinFeeOptions, type BitcoinSpendable, type BitcoinTransferBegin, type BitcoinTransferRecord,
  type BitcoinTransferService } from '../server/bitcoin-wallet/transfer-service';
import { bitcoinClassifierFrom } from '../server/bitcoin-wallet/classifier';
import { createEsploraBroadcaster } from '../server/bitcoin-wallet/network';
import { bitcoinIndexerUrls, createBitcoinReader } from '../server/universal-router/bitcoin-chain';
import type { BitcoinTransferAmount } from '../domain/bitcoin-amount';
import { isBitcoinFeeChoice, type BitcoinFeeChoice } from '../domain/bitcoin-fee';
import type { BitcoinPayment } from '../server/bitcoin-wallet/transfer-plan';
import { cloudFlow } from './cloud-flow';
import { createBitcoinBridgeService, type BitcoinBridgeBegin, type BitcoinBridgeRecord, type BitcoinBridgeRequest,
  type BitcoinBridgeService } from '../server/bitcoin-wallet/bridge-service';
import { bitcoinOriginBridgeEnabled } from '../server/bitcoin-wallet/availability';
import { createRelayProvider } from '../server/universal-router/relay-provider';
import { universalRouterRuntime } from '../server/universal-router/runtime';
import { readMarketOverview } from '../server/market-overview';

type Result<T> = { ok: true; value: T } | { ok: false; code: string };
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const classified = (cause: unknown, fallback: string) => cause instanceof Error && CODE.test(cause.message) ? cause.message : fallback;
const HARNESS = 'http://127.0.0.1:8552';
let local: BitcoinTransferService | null = null;
let localBridge: BitcoinBridgeService | null = null;

function localService(): BitcoinTransferService {
  if (local) return local;
  const env = process.env, harness = env.GRYLOO_BITCOIN_TRANSFER_HARNESS === 'MOCKED_LOOPBACK_ONLY';
  if (!harness && env.GRYLOO_BITCOIN_TRANSFER !== 'live') throw new Error('BITCOIN_TRANSFER_NOT_ENABLED');
  const journalDir = env.GRYLOO_BITCOIN_TRANSFER_JOURNAL;
  if (!journalDir) throw new Error('BITCOIN_TRANSFER_STORAGE_NOT_CONFIGURED');
  const urls = harness ? [`${HARNESS}/bitcoin`, `${HARNESS}/bitcoin-secondary`] : bitcoinIndexerUrls(env.GRYLOO_BITCOIN_ESPLORA_URLS);
  // The local file journal: the same storage port and semantics as the cloud runtime's PostgreSQL stores.
  return local = createBitcoinTransferService({
    storage: createFileExecutionStorage(journalDir, 'BITCOIN_TRANSFER_BUSY'),
    reader: createBitcoinReader(urls, { finalConfirmations: UNIVERSAL_ROUTER_DEPLOYMENT.bitcoin.finalConfirmations, proofOfWork: harness ? 'MOCKED' : 'MAINNET' }),
    broadcaster: createEsploraBroadcaster(urls), provenance: harness ? 'MOCKED' : 'PUBLIC_MAINNET',
    classifier: bitcoinClassifierFrom(harness ? { ...env, GRYLOO_BITCOIN_UNISAT_API_URL: `${HARNESS}/unisat` } : env),
    executionEnabled: harness || env.GRYLOO_BITCOIN_TRANSFER_OWNER_EXECUTION === 'MAINNET_OWNER_APPROVED' });
}

/** BUILD-BITCOIN-CROSSCHAIN-004: local development's Bitcoin-origin coordinator, over the same local transfer service and journal. */
function localBridgeService(): BitcoinBridgeService {
  if (localBridge) return localBridge;
  const env = process.env, harness = env.GRYLOO_BITCOIN_TRANSFER_HARNESS === 'MOCKED_LOOPBACK_ONLY';
  if (!bitcoinOriginBridgeEnabled(env) || harness) throw new Error('BITCOIN_ORIGIN_BRIDGE_NOT_ENABLED');
  const transfers = localService(), runtime = universalRouterRuntime('live', env);
  const urls = bitcoinIndexerUrls(env.GRYLOO_BITCOIN_ESPLORA_URLS);
  return localBridge = createBitcoinBridgeService({ storage: createFileExecutionStorage(env.GRYLOO_BITCOIN_TRANSFER_JOURNAL!, 'BITCOIN_TRANSFER_BUSY'), transfers,
    relay: createRelayProvider({ http: runtime.http, ...runtime.keys.relay ? { apiKey: runtime.keys.relay } : {} }), evmRpcs: runtime.evmRpcs, solanaRpc: runtime.solanaRpc,
    bitcoin: createBitcoinReader(urls, { finalConfirmations: UNIVERSAL_ROUTER_DEPLOYMENT.bitcoin.finalConfirmations, proofOfWork: 'MAINNET' }),
    provenance: 'PUBLIC_MAINNET', enabled: true });
}
async function runBridge<T>(method: string, args: readonly unknown[], action: (service: BitcoinBridgeService) => Promise<T>): Promise<Result<T>> {
  const cloud = await cloudFlow<T>('bitcoin-transfer', method, args);
  if (cloud) return cloud;
  try { return { ok: true, value: await action(localBridgeService()) }; }
  catch (cause) { return { ok: false, code: classified(cause, 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE') }; }
}
async function run<T>(method: string, args: readonly unknown[], action: (service: BitcoinTransferService) => Promise<T>): Promise<Result<T>> {
  const cloud = await cloudFlow<T>('bitcoin-transfer', method, args);
  if (cloud) return cloud;
  try { return { ok: true, value: await action(localService()) }; }
  catch (cause) { return { ok: false, code: classified(cause, 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE') }; }
}
/** The signed-in account (never an argument). */
async function account(): Promise<string> { return (await signedInAccount()).session.accountId; }
async function guarded<T>(work: () => Promise<Result<T>>, fallback: string): Promise<Result<T>> {
  try { return await work(); } catch (cause) { return { ok: false, code: classified(cause, fallback) }; }
}

export type BitcoinTransferInfo = { readonly executionEnabled: boolean; readonly classifierConfigured: boolean; readonly network: string; readonly finalConfirmations: number };
export async function bitcoinTransferInfo(): Promise<Result<BitcoinTransferInfo>> {
  return guarded(() => run('info', [], async service => service.info()), 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
/** Read-only: the proven wallet's verified spendable (plain, unreserved) balance, the live fee rate and the maximum sendable amount. */
export async function bitcoinTransferSpendable(accessToken: string | null, owner: string, recipient?: string, fee?: BitcoinFeeChoice): Promise<Result<BitcoinSpendable>> {
  return guarded(async () => {
    const proven = await provenBitcoinWallet(accessToken, owner), options = { ...proven.publicKey ? { publicKey: proven.publicKey } : {}, ...fee ? { fee } : {} };
    // Nothing optional is sent when nothing optional is asked, so a flow runtime one release behind still answers.
    const args = Object.keys(options).length ? [proven.accountId, proven.address, recipient ?? null, options] : recipient ? [proven.accountId, proven.address, recipient] : [proven.accountId, proven.address];
    return run('spendable', args, service => service.spendable(proven.address, recipient, options));
  }, 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
/** Every payment of a handed-off native BTC step, in its order: one for Send, two to eight for Batch Payment (BUILD-BITCOIN-WALLET-005). */
const handoffPayments = (workflow: SemanticWorkflow): readonly BitcoinPayment[] => workflow.nodes.some(isBitcoinBatchPaymentNode)
  ? validateBitcoinBatchPaymentWorkflow(workflow).payments.map(p => ({ recipient: p.recipient, amountSats: p.amount })) : [validateBitcoinTransferWorkflow(workflow)];
/** Whether a run pays exactly what the handoff names: every recipient, every amount, nobody else, in the same order. */
const paysExactly = (exact: readonly BitcoinPayment[], payments: readonly BitcoinPayment[]) => exact.length === payments.length
  && exact.every((payment, index) => payment.recipient === payments[index]?.recipient && payment.amountSats === payments[index]?.amountSats);
/** Prepare + Validate: a new run with the exact unsigned transaction and its Review. Nothing is reserved or signed. */
export async function bitcoinTransferSimulate(accessToken: string | null, request: { readonly owner: string; readonly recipient: string;
  readonly amount: BitcoinTransferAmount; readonly payments?: readonly BitcoinPayment[]; readonly fee?: BitcoinFeeChoice }, handoffId?: string): Promise<Result<BitcoinTransferRecord>> {
  return guarded(async () => {
    const proven = await provenBitcoinWallet(accessToken, request?.owner);
    if (request.fee !== undefined && !isBitcoinFeeChoice(request.fee)) throw new Error('BITCOIN_TRANSFER_FEE_RATE_INVALID');
    const body = { ...handoffId ? { handoffId } : {}, owner: proven.address, recipient: request.recipient, amount: request.amount, wallet: proven.wallet,
      ...proven.publicKey ? { publicKey: proven.publicKey } : {}, ...request.payments ? { payments: request.payments } : {}, ...request.fee ? { fee: request.fee } : {} };
    const simulate = () => run('simulate', [proven.accountId, body], service => service.simulate(proven.accountId, body));
    if (handoffId === undefined) return simulate();
    // The existing proposal claimant identifies the browser session. Only the independently proven Bitcoin wallet can sign.
    const jar = await cookies(), surface = await approvalSurface(process.env, name => jar.get(name)?.value);
    const proposal = await resumeApproval(surface, handoffId, await currentWalletPrincipals());
    if (!proposal.workflow || proposal.view.workflowRun) throw new Error('HANDOFF_WORKFLOW_MISMATCH');
    // The service refuses a list whose first recipient or total is not `recipient` and `amount`, so comparing the payments compares everything sent.
    if (body.amount.kind !== 'SATS' || !paysExactly(handoffPayments(proposal.workflow as SemanticWorkflow), body.payments ?? [{ recipient: body.recipient, amountSats: body.amount.sats }]))
      throw new Error('HANDOFF_WORKFLOW_MISMATCH');
    return simulate();
  }, 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
export async function bitcoinTransferReview(id: string, commitment: string): Promise<Result<BitcoinTransferRecord>> {
  return guarded(async () => { const a = await account(); return run('review', [id, a, commitment], service => service.review(id, a, commitment)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
export async function bitcoinTransferInvalidate(id: string): Promise<Result<BitcoinTransferRecord>> {
  return guarded(async () => { const a = await account(); return run('invalidate', [id, a], service => service.invalidate(id, a)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
/** Authorize: reserves the reviewed outpoints and returns the PSBT for the owner's wallet. The wallet must still be the reviewed, proven one. */
export async function bitcoinTransferBegin(accessToken: string | null, id: string, owner: string): Promise<Result<BitcoinTransferBegin>> {
  return guarded(async () => {
    const proven = await provenBitcoinWallet(accessToken, owner);
    const current = await run('status', [id, proven.accountId], service => service.status(id, proven.accountId));
    if (!current.ok) return current;
    const review = current.value.review;
    // A fresh proof for the same address in a different connector cannot
    // replace the reviewed PSBT signer. The service still checks execution
    // availability, account, commitment and the exclusive outpoint claims.
    const context = walletContext([{ namespace: 'bip122', address: proven.address, origin: 'CONNECTED', provider: proven.wallet,
      verified: true, session: { chain: BITCOIN_MAINNET, canSign: BITCOIN_SIGNING_WALLETS.some(name => name === proven.wallet) } }]);
    const signer = resolveWallet(context, { chain: review.network, use: 'BITCOIN_PSBT', bound: review.owner, provider: review.wallet,
      enabled: review.wallet !== 'FLOFI_EMBEDDED' });
    if (signer.kind !== 'RESOLVED') throw new Error('BITCOIN_TRANSFER_WALLET_CHANGED');
    if (review.handoffId && review.recovery) {
      // P06: it pays exactly what the run it helps pays, which was compared with the approval when that run was signed. Its status is shared once it is handed to the
      // wallet, never when that is refused; an approval that can hold no more runs never stops the owner from helping their own payment.
      const begun = await run<BitcoinTransferBegin>('begin', [id, proven.accountId, proven.address], service => service.begin(id, proven.accountId, proven.address));
      if (begun.ok) await (async () => {
        const jar = await cookies(), surface = await approvalSurface(process.env, name => jar.get(name)?.value);
        await surface.handoffs.bindRuns(review.handoffId!, [id]);
      })().catch(() => undefined);
      return begun;
    } else if (review.handoffId) {
      const jar = await cookies(), surface = await approvalSurface(process.env, name => jar.get(name)?.value);
      const wallets = await currentWalletPrincipals();
      const proposal = await resumeApproval(surface, review.handoffId, wallets);
      if (!proposal.workflow || !paysExactly(handoffPayments(proposal.workflow as SemanticWorkflow), review.payments ?? [{ recipient: review.recipient, amountSats: review.amountSats }]))
        throw new Error('HANDOFF_WORKFLOW_MISMATCH');
      // BUILD-BITCOIN-WALLET-005: the approval's run is the one its owner signs, not every estimate they looked at (each fee is one).
      await surface.handoffs.bindRuns(review.handoffId, [id]);
      if (!(await Promise.all(wallets.map(w => surface.handoffs.forClaimant(review.handoffId!, w)))).some(h => h?.runIds.includes(id)))
        throw new Error('HANDOFF_WORKFLOW_MISMATCH');
    }
    return run('begin', [id, proven.accountId, proven.address], service => service.begin(id, proven.accountId, proven.address));
  }, 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
/** BUILD-BITCOIN-WALLET-005 (P06), read-only: whether one of the account's pending transfers can be helped now, and from which fee rate. */
export async function bitcoinTransferFeeOptions(id: string): Promise<Result<BitcoinFeeOptions>> {
  return guarded(async () => { const a = await account(); return run('feeOptions', [id, a], service => service.feeOptions(id, a)); }, 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
/**
 * P06: Prepare + Validate of a run that helps a pending transfer (a replacement with a higher fee, or a child that pays for it). It needs the same proven
 * wallet, and then its own Review, signature and single broadcast, exactly as a new transfer does. A replacement belongs to the approval of what it
 * replaces (bound when it is signed), so a shared status follows whichever version confirms.
 */
export async function bitcoinTransferBump(accessToken: string | null, request: { readonly id: string; readonly kind: 'RBF' | 'CPFP'; readonly fee: BitcoinFeeChoice }): Promise<Result<BitcoinTransferRecord>> {
  return guarded(async () => {
    const a = await account(), current = await run('status', [request?.id, a], service => service.status(request.id, a));
    if (!current.ok) return current;
    const proven = await provenBitcoinWallet(accessToken, current.value.review.owner);
    if (proven.wallet === 'FLOFI_EMBEDDED') throw new Error('BITCOIN_WALLET_SIGNING_UNAVAILABLE');
    if (!isBitcoinFeeChoice(request.fee) || !['RBF', 'CPFP'].includes(request.kind)) throw new Error('BITCOIN_TRANSFER_FEE_RATE_INVALID');
    const body = { id: request.id, kind: request.kind, fee: request.fee, wallet: proven.wallet };
    return run('bump', [proven.accountId, body], service => service.bump(proven.accountId, body));
  }, 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
export async function bitcoinTransferWalletFailure(id: string, code: string): Promise<Result<BitcoinTransferRecord>> {
  return guarded(async () => { const a = await account(); return run('walletFailure', [id, a, code], service => service.walletFailure(id, a, code)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
export async function bitcoinTransferSubmit(id: string, signed: string): Promise<Result<BitcoinTransferRecord>> {
  return guarded(async () => { const a = await account(); return run('submit', [id, a, signed], service => service.submit(id, a, signed)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
export async function bitcoinTransferRebroadcast(id: string): Promise<Result<BitcoinTransferRecord>> {
  return guarded(async () => { const a = await account(); return run('rebroadcast', [id, a], service => service.rebroadcast(id, a)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
export async function bitcoinTransferObserve(id: string): Promise<Result<BitcoinTransferRecord>> {
  return guarded(async () => { const a = await account();
    return run('observe', [id, a], async service => { await service.status(id, a); return service.observe(id); }); }, 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
export async function bitcoinTransferStatus(id: string): Promise<Result<BitcoinTransferRecord>> {
  return guarded(async () => { const a = await account(); return run('status', [id, a], service => service.status(id, a)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
/** The account's recent Bitcoin transfers, newest first. */
export async function bitcoinTransferList(): Promise<Result<readonly BitcoinTransferRecord[]>> {
  return guarded(async () => { const a = await account(); return run('list', [a], service => service.list(a)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}

/**
 * Native BTC valuation for display: CoinGecko's canonical `bitcoin` asset from the existing market read (`server/market-overview.ts`, the same
 * cached `/simple/price` request as the market cards; never a wrapped-BTC price). Informational only: no estimate, Review, signature or execution
 * reads it.
 */
export type BitcoinUsdPrice = { readonly usd: number; readonly assetId: 'bitcoin'; readonly source: 'COINGECKO' };
export async function bitcoinUsdPrice(): Promise<Result<BitcoinUsdPrice>> {
  try {
    const price = (await readMarketOverview())?.prices?.find(entry => entry.symbol === 'BTC');
    return price && Number.isFinite(price.usd) && price.usd > 0 ? { ok: true, value: { usd: price.usd, assetId: 'bitcoin', source: 'COINGECKO' } }
      : { ok: false, code: 'BITCOIN_PRICE_UNAVAILABLE' };
  } catch { return { ok: false, code: 'BITCOIN_PRICE_UNAVAILABLE' }; }
}

/**
 * BUILD-BITCOIN-CROSSCHAIN-004: native BTC → Ethereum, Base, Arbitrum One, Solana or Robinhood Chain through the Universal Router's Relay route. The
 * same account binding and wallet proof as a native BTC transfer; the deposit is that transfer engine's run (reservations, PSBT, verification, one
 * broadcast). Offered only when the deployment's Bitcoin-origin switch is on (`GRYLOO_BITCOIN_ORIGIN_BRIDGE=enabled`).
 */
export type BitcoinBridgeInfo = { readonly enabled: boolean; readonly executionEnabled: boolean };
export async function bitcoinBridgeInfo(): Promise<Result<BitcoinBridgeInfo>> {
  return guarded(() => runBridge('bridgeInfo', [], async service => ({ enabled: service.enabled,
    executionEnabled: process.env.GRYLOO_BITCOIN_TRANSFER_OWNER_EXECUTION === 'MAINNET_OWNER_APPROVED' })), 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
/** Quote + Prepare + Validate from the proven wallet: Relay's route and the deposit's exact unsigned transaction. Nothing is reserved or signed. */
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: the reviewed workflow of an approval handoff (chat, Canvas, MCP, Telegram or the Developer API), when it is
 * one Bitcoin-origin bridge node. The run must match it exactly (destination, asset, amount, slippage; an explicit recipient, or the connected
 * destination wallet the owner chose), and is then bound to the handoff (shared status and receipts).
 */
/** Of the 16 runs an approval holds, what quotes may fill: each takes two places, and the signed one needs two. */
const MAX_BOUND_QUOTES = 10;
async function handoffBridge(handoffId: string, bitcoinSource: string, bitcoinAccount: string) {
  const jar = await cookies(), surface = await approvalSurface(process.env, name => jar.get(name)?.value);
  const wallets = await currentWalletPrincipals();
  const claim = (await Promise.all(wallets.map(w => surface.handoffs.forClaimant(handoffId, w)))).find(Boolean);
  const proposal = claim?.requesterKind === 'AUTOMATION_RULE' && remoteAutomationRecovery()
    ? await remoteApproval<ClaimedProposal>('resume', [handoffId]) : await resumeApproval(surface, handoffId, wallets);
  const workflow = proposal.workflow as SemanticWorkflow | undefined;
  if (!workflow || workflow.nodes.length !== 1 || !isBitcoinOriginBridgeNode(workflow.nodes[0]!)) throw new Error('HANDOFF_WORKFLOW_MISMATCH');
  if (!claim || (claim.requesterKind === 'AUTOMATION_RULE' && (claim.requesterContext.bitcoinSource !== bitcoinSource || claim.requesterContext.bitcoinAccount !== bitcoinAccount))) throw new Error('HANDOFF_WORKFLOW_MISMATCH');
  const exact = readBitcoinOriginBridge(workflow.nodes[0]!);
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P06): a sequential workflow run's CURRENT step (`resumeApproval` returns the step the run loaded for its
  // owner, and only while it waits for them). A Bitcoin-origin step is only ever the first step, and its delivery funds the next one: it must reach
  // the run's own wallet of the destination network (the connected wallet that signs the next step), never another address.
  // A connected destination wallet is the owner's own: the wallet of that network signed in to this session (Sign-In With Ethereum / Solana), or a
  // sequential run's own wallet below. Never an arbitrary address the browser sends.
  const namespace = exact.destinationChain.startsWith('solana:') ? 'solana' : 'eip155';
  let connected: string | null = provenWallet(wallets, namespace)?.address ?? null;
  if (proposal.view.workflowRun) {
    if (proposal.view.workflowRun.step?.index !== 0) throw new Error('HANDOFF_WORKFLOW_MISMATCH');
    const run = await surface.workflowRuns?.store.byHandoff(handoffId);
    if (!run) throw new Error('HANDOFF_WORKFLOW_MISMATCH');
    const bound = run.wallets[namespace];
    connected = bound ? provenWallet(wallets, namespace, bound)?.address ?? null : null;
    if (!connected) throw new Error(namespace === 'solana' ? 'SOLANA_WALLET_PROOF_REQUIRED' : 'EVM_WALLET_PROOF_REQUIRED');
  }
  return { surface, wallets, exact, connected, automation: claim.requesterKind === 'AUTOMATION_RULE', held: claim.runIds?.length ?? 0 };
}
function matchesHandoff(exact: BitcoinOriginBridgeFields, body: { destinationChain: string; outputAsset: BitcoinBridgeRequest['outputAsset']; amount: unknown;
  recipient: string; slippageBps?: number | undefined }, connected: string | null = null): boolean {
  const asset = body.outputAsset, sameAsset = exact.outputAsset.kind === 'NATIVE' ? asset?.kind === 'NATIVE'
    : asset?.kind === 'TOKEN' && typeof asset.address === 'string' && asset.address.toLowerCase() === exact.outputAsset.address.toLowerCase();
  const amount = body.amount as BitcoinTransferAmount;
  const sameAddress = (a: string, b: string) => exact.destinationChain.startsWith('eip155:') ? a.toLowerCase() === b.toLowerCase() : a === b;
  const toConnected = exact.recipient === 'CONNECTED_DESTINATION_WALLET' || exact.recipient === 'CONNECTED_OWNER';
  return body.destinationChain === exact.destinationChain && sameAsset && amount?.kind === 'SATS' && amount.sats === exact.amountSats
    && (body.slippageBps ?? exact.slippageBps) === exact.slippageBps
    && (toConnected ? connected !== null && sameAddress(body.recipient, connected) : sameAddress(exact.recipient, body.recipient));
}
export async function bitcoinBridgeSimulate(accessToken: string | null, request: Omit<BitcoinBridgeRequest, 'handoffId' | 'wallet' | 'publicKey'>, handoffId?: string): Promise<Result<BitcoinBridgeRecord>> {
  return guarded(async () => {
    const proven = await provenBitcoinWallet(accessToken, request?.owner);
    if (proven.wallet === 'FLOFI_EMBEDDED') throw new Error('BITCOIN_WALLET_SIGNING_UNAVAILABLE');
    if (request.fee !== undefined && !isBitcoinFeeChoice(request.fee)) throw new Error('BITCOIN_TRANSFER_FEE_RATE_INVALID');
    const bound = handoffId === undefined ? null : await handoffBridge(handoffId, proven.address, proven.accountId);
    const body: BitcoinBridgeRequest = { owner: proven.address, destinationChain: request.destinationChain, outputAsset: request.outputAsset, amount: request.amount,
      recipient: request.recipient, ...request.slippageBps !== undefined ? { slippageBps: request.slippageBps } : bound ? { slippageBps: bound.exact.slippageBps } : {},
      // UniSat's is what a flow runtime one release behind assumes, so it is named only when it is another wallet.
      ...proven.wallet !== 'UNISAT' ? { wallet: proven.wallet } : {}, ...proven.publicKey ? { publicKey: proven.publicKey } : {}, ...request.fee ? { fee: request.fee } : {},
      ...handoffId !== undefined ? { handoffId } : {} };
    if (bound && !matchesHandoff(bound.exact, body, bound.connected)) throw new Error('HANDOFF_WORKFLOW_MISMATCH');
    const result = await runBridge('bridgeSimulate', [proven.accountId, body], service => service.simulate(proven.accountId, body));
    // Whoever asked sees that a quote is ready. An approval holds a limited number of runs, and quotes never take the place of the one its owner signs.
    if (result.ok && bound && !bound.automation && handoffId && bound.held <= MAX_BOUND_QUOTES) await bound.surface.handoffs.bindRuns(handoffId, [result.value.id, result.value.review.deposit.transferId]);
    return result;
  }, 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
export async function bitcoinBridgeReview(id: string, commitment: string): Promise<Result<BitcoinBridgeRecord>> {
  return guarded(async () => { const a = await account(); return runBridge('bridgeReview', [id, a, commitment], service => service.review(id, a, commitment)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
/** Authorize: the deposit's outpoint reservations, then the PSBT for the owner's wallet (still the reviewed, proven one). */
export async function bitcoinBridgeBegin(accessToken: string | null, id: string, owner: string): Promise<Result<BitcoinBridgeBegin>> {
  return guarded(async () => {
    const proven = await provenBitcoinWallet(accessToken, owner);
    const current = await runBridge('bridgeStatus', [id, proven.accountId], service => service.status(id, proven.accountId));
    if (!current.ok) return current;
    const review = current.value.review;
    if (review.handoffId) {
      // The handoff must still be this owner's and still name exactly this run (as a native BTC transfer's Authorize re-checks it).
      const { surface, wallets, exact, connected, automation } = await handoffBridge(review.handoffId, proven.address, proven.accountId);
      // Reserve exactly one reviewed run before the wallet can receive a PSBT. Expired simulations
      // without a wallet request do not consume the occurrence.
      if (automation && (current.value.authorization !== review.commitment || Date.now() >= Date.parse(review.expiresAt))) throw new Error('BITCOIN_BRIDGE_REVIEW_REQUIRED');
      if (!matchesHandoff(exact, { destinationChain: review.destination.chainId, outputAsset: review.output.kind === 'NATIVE' ? { kind: 'NATIVE' }
        : { kind: 'TOKEN', address: review.output.address! }, amount: { kind: 'SATS', sats: review.amountSats }, recipient: review.recipient, slippageBps: review.slippageBps }, connected))
        throw new Error('HANDOFF_WORKFLOW_MISMATCH');
      await surface.handoffs.bindRuns(review.handoffId, [id, review.deposit.transferId]);
      if (!(await Promise.all(wallets.map(w => surface.handoffs.forClaimant(review.handoffId!, w)))).some(h => h?.runIds.includes(id))) throw new Error('HANDOFF_WORKFLOW_MISMATCH');
    }
    return runBridge('bridgeBegin', [id, proven.accountId, proven.address], service => service.begin(id, proven.accountId, proven.address));
  }, 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
export async function bitcoinBridgeWalletFailure(id: string, code: string): Promise<Result<BitcoinBridgeRecord>> {
  return guarded(async () => { const a = await account(); return runBridge('bridgeWalletFailure', [id, a, code], service => service.walletFailure(id, a, code)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
export async function bitcoinBridgeSubmit(id: string, signed: string): Promise<Result<BitcoinBridgeRecord>> {
  return guarded(async () => { const a = await account(); return runBridge('bridgeSubmit', [id, a, signed], service => service.submit(id, a, signed)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
export async function bitcoinBridgeObserve(id: string): Promise<Result<BitcoinBridgeRecord>> {
  return guarded(async () => { const a = await account();
    return runBridge('bridgeObserve', [id, a], async service => { await service.status(id, a); return service.observe(id); }); }, 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
export async function bitcoinBridgeStatus(id: string): Promise<Result<BitcoinBridgeRecord>> {
  return guarded(async () => { const a = await account(); return runBridge('bridgeStatus', [id, a], service => service.status(id, a)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
/** The account's Bitcoin-origin bridges, newest first. */
export async function bitcoinBridgeList(): Promise<Result<readonly BitcoinBridgeRecord[]>> {
  return guarded(async () => { const a = await account(); return runBridge('bridgeList', [a], service => service.list(a)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE');
}
