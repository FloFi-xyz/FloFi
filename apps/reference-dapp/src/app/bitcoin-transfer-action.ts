// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { cookies } from 'next/headers';
import { approvalSurface } from '../server/approval-surface';
import { currentWalletPrincipals } from '../server/session-principal';
import { flightProposalWallets } from '../server/flight-access';
import { resumeApproval } from '../platform/approve';
import { validateBitcoinTransferWorkflow } from '@defi-workflow-engine/reference-linter';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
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
import { withFlightAccess, withFlightOwner } from '../server/flight-access';
import { provenBitcoinWallet, signedInAccount } from '../server/bitcoin-wallet/ownership';
import { createBitcoinTransferService, type BitcoinSpendable, type BitcoinTransferBegin, type BitcoinTransferRecord,
  type BitcoinTransferService } from '../server/bitcoin-wallet/transfer-service';
import { bitcoinClassifierFrom } from '../server/bitcoin-wallet/classifier';
import { createEsploraBroadcaster } from '../server/bitcoin-wallet/network';
import { bitcoinIndexerUrls, createBitcoinReader } from '../server/universal-router/bitcoin-chain';
import type { BitcoinTransferAmount } from '../domain/bitcoin-amount';
import { cloudFlow } from './cloud-flow';
import { readMarketOverview } from '../server/market-overview';

type Result<T> = { ok: true; value: T } | { ok: false; code: string };
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const classified = (cause: unknown, fallback: string) => cause instanceof Error && CODE.test(cause.message) ? cause.message : fallback;
const HARNESS = 'http://127.0.0.1:8552';
let local: BitcoinTransferService | null = null;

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
  return withFlightAccess(() => guarded(() => run('info', [], async service => service.info()), 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE'));
}
/** Read-only: the proven wallet's verified spendable (plain, unreserved) balance, the live fee rate and the maximum sendable amount. */
export async function bitcoinTransferSpendable(accessToken: string | null, owner: string, recipient?: string): Promise<Result<BitcoinSpendable>> {
  return withFlightAccess(() => guarded(async () => {
    const proven = await provenBitcoinWallet(accessToken, owner);
    const args = recipient ? [proven.accountId, proven.address, recipient] : [proven.accountId, proven.address];
    return run('spendable', args, service => service.spendable(proven.address, recipient));
  }, 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE'));
}
/** Prepare + Validate: a new run with the exact unsigned transaction and its Review. Nothing is reserved or signed. */
export async function bitcoinTransferSimulate(accessToken: string | null, request: { readonly owner: string; readonly recipient: string;
  readonly amount: BitcoinTransferAmount }, handoffId?: string): Promise<Result<BitcoinTransferRecord>> {
  return withFlightAccess(() => guarded(async () => {
    const proven = await provenBitcoinWallet(accessToken, request?.owner);
    const body = { ...handoffId ? { handoffId } : {}, owner: proven.address, recipient: request.recipient, amount: request.amount, wallet: proven.wallet };
    const simulate = () => run('simulate', [proven.accountId, body], service => service.simulate(proven.accountId, body));
    if (handoffId === undefined) return simulate();
    // The existing proposal claimant identifies the browser session. Only the independently proven Bitcoin wallet can sign.
    const jar = await cookies(), surface = await approvalSurface(process.env, name => jar.get(name)?.value);
    const proposal = await resumeApproval(surface, handoffId, await flightProposalWallets(await currentWalletPrincipals()));
    if (!proposal.workflow || proposal.view.workflowRun) throw new Error('HANDOFF_WORKFLOW_MISMATCH');
    const exact = validateBitcoinTransferWorkflow(proposal.workflow as SemanticWorkflow);
    if (body.amount.kind !== 'SATS' || body.amount.sats !== exact.amountSats || body.recipient !== exact.recipient)
      throw new Error('HANDOFF_WORKFLOW_MISMATCH');
    const result = await simulate();
    if (result.ok) await surface.handoffs.bindRuns(handoffId, [result.value.id]);
    return result;
  }, 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE'));
}
export async function bitcoinTransferReview(id: string, commitment: string): Promise<Result<BitcoinTransferRecord>> {
  return withFlightAccess(() => guarded(async () => { const a = await account(); return run('review', [id, a, commitment], service => service.review(id, a, commitment)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE'));
}
export async function bitcoinTransferInvalidate(id: string): Promise<Result<BitcoinTransferRecord>> {
  return withFlightOwner(() => guarded(async () => { const a = await account(); return run('invalidate', [id, a], service => service.invalidate(id, a)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE'));
}
/** Authorize: reserves the reviewed outpoints and returns the PSBT for the owner's wallet. The wallet must still be the reviewed, proven one. */
export async function bitcoinTransferBegin(accessToken: string | null, id: string, owner: string): Promise<Result<BitcoinTransferBegin>> {
  return withFlightAccess(() => guarded(async () => {
    const proven = await provenBitcoinWallet(accessToken, owner);
    const current = await run('status', [id, proven.accountId], service => service.status(id, proven.accountId));
    if (!current.ok) return current;
    const review = current.value.review;
    if (review.handoffId) {
      const jar = await cookies(), surface = await approvalSurface(process.env, name => jar.get(name)?.value);
      const wallets = await flightProposalWallets(await currentWalletPrincipals());
      const proposal = await resumeApproval(surface, review.handoffId, wallets);
      const exact = proposal.workflow && validateBitcoinTransferWorkflow(proposal.workflow as SemanticWorkflow);
      if (!exact || exact.amountSats !== review.amountSats || exact.recipient !== review.recipient ||
          !(await Promise.all(wallets.map(w => surface.handoffs.forClaimant(review.handoffId!, w)))).some(h => h?.runIds.includes(id)))
        throw new Error('HANDOFF_WORKFLOW_MISMATCH');
    }
    return run('begin', [id, proven.accountId, proven.address], service => service.begin(id, proven.accountId, proven.address));
  }, 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE'));
}
export async function bitcoinTransferWalletFailure(id: string, code: string): Promise<Result<BitcoinTransferRecord>> {
  return withFlightOwner(() => guarded(async () => { const a = await account(); return run('walletFailure', [id, a, code], service => service.walletFailure(id, a, code)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE'));
}
export async function bitcoinTransferSubmit(id: string, signed: string): Promise<Result<BitcoinTransferRecord>> {
  return withFlightAccess(() => guarded(async () => { const a = await account(); return run('submit', [id, a, signed], service => service.submit(id, a, signed)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE'));
}
export async function bitcoinTransferRebroadcast(id: string): Promise<Result<BitcoinTransferRecord>> {
  return withFlightAccess(() => guarded(async () => { const a = await account(); return run('rebroadcast', [id, a], service => service.rebroadcast(id, a)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE'));
}
export async function bitcoinTransferObserve(id: string): Promise<Result<BitcoinTransferRecord>> {
  return withFlightOwner(() => guarded(async () => { const a = await account();
    return run('observe', [id, a], async service => { await service.status(id, a); return service.observe(id); }); }, 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE'));
}
export async function bitcoinTransferStatus(id: string): Promise<Result<BitcoinTransferRecord>> {
  return withFlightOwner(() => guarded(async () => { const a = await account(); return run('status', [id, a], service => service.status(id, a)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE'));
}
/** The account's recent Bitcoin transfers, newest first. */
export async function bitcoinTransferList(): Promise<Result<readonly BitcoinTransferRecord[]>> {
  return withFlightOwner(() => guarded(async () => { const a = await account(); return run('list', [a], service => service.list(a)); },
    'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE'));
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
