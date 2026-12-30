// SPDX-License-Identifier: AGPL-3.0-only
'use server';
import { currentPrivacyScope } from '../privacy/session';
import { assertExecutionEnabled, cloakExecutionRefusal } from '../server/execution-guard';
/**
 * The product origin's server actions for the person's FloFi wallets (BUILD-FLOFI-AUTH-WALLETS-001; Privy since BUILD-FLOFI-PRIVY-UX-001).
 * Each one derives the account from the verified HttpOnly account session, never from an argument.
 *
 * - `floFiWalletInfo`: the public addresses of the account's Privy-managed wallets (the only managed wallets FloFi signs with), and the
 *   legacy FloFi Wallet origin when this deployment still offers the export of wallets created there (Turnkey) before Privy.
 * - `floFiSigningGate`: before Privy is asked to show a transaction, FloFi's server resolves the reviewed attempt it belongs to
 *   (`{flow, runId}`, server/managed-signing.ts): its PREPARED/SUBMITTING attempt must belong to one of this account's Privy wallets and
 *   carry exactly these bytes; then it claims the attempt's single signature and returns the summary built from its own Review.
 * - `floFiMessageGate`: Privy is asked to sign a message only when it is FloFi's own sign-in message for this host and that wallet.
 * - `floFiWalletHandoff`: a sealed, single-use handoff for the legacy FloFi Wallet window (export of pre-Privy wallets only).
 * - `floFiEvmPendingNonce` / `floFiEvmFees`: the reads the EVM provider needs, for the account's own Privy wallets on the four mainnets.
 * - `floFiEvmBroadcast`: FloFi broadcasts an owner-signed transaction only after re-resolving the reviewed attempt it is bound to: the
 *   signed bytes are decoded here, their sender must be that attempt's owner and a Privy wallet of this account, every field must equal
 *   the attempt's, and each attempt is broadcast at most once. An unclear outcome is UNKNOWN, never a refusal.
 * - `floFiEvmAtomic` / `floFiEvmBatchReceipt` (MASTER-002, P01): what FloFi Wallet answers EIP-5792 with, for the account's own addresses only.
 * None of these actions signs anything or holds a key: signatures happen in Privy's frame, after the person confirms there.
 */
import { accountHost, currentAccountSession, type AccountHost } from '../accounts/account-host';
import type { AccountSessionToken } from '../accounts/account-session';
import { erc4337 } from '@defi-workflow-engine/reference-compiler';
import { sealWalletHandoff } from '../accounts/wallet-session';
import { managedWalletsAvailable, walletOrigin } from '../accounts/wallet-origin';
import { canonicalAddress } from '../accounts/account-model';
import { floFiSignInMessage } from '../accounts/wallet-relay';
import { cloakHandoffOrigin } from '../server/deployment';
import { decodeSignedEip1559, parseSigningRequest, resolveManagedSigning } from '../server/managed-signing';
import { expectedBroadcast, managedEvmNetwork, type ManagedEvmBroadcast, type ManagedEvmFees } from '../server/managed-wallet-evm';
import type { PublicRun } from '../server/public-testnet-service';
import { requestOrigin } from '../server/session-principal';
import { isSigningFlow, parseSigningContext, type SigningContext, type SigningSummary } from '../wallet/flofi-signing';
import { claimAttempt, groupTransport, managedEvmAccountCode, managedEvmBroadcast, managedEvmBroadcastRefusal, managedEvmFees, managedEvmPendingNonce, managedOwnerDeliveryRefusal, managedWallets,
  recordManagedBatch, signingDeps, signingGate } from './flofi-wallet-signing';

type Result<T> = { ok: true; value: T } | { ok: false; code: string };
export type FloFiManagedWallet = { readonly ecosystem: 'evm' | 'solana'; readonly address: string; readonly label: string };
/** `null` when no FloFi account session exists in this browser. `walletOrigin`: the legacy FloFi Wallet (export only), or null. */
export type FloFiWalletInfo = { readonly walletOrigin: string | null; readonly wallets: readonly FloFiManagedWallet[] } | null;
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const failure = (cause: unknown, fallback: string): { ok: false; code: string } =>
  ({ ok: false, code: cause instanceof Error && CODE.test(cause.message) ? cause.message : fallback });
const fail = (code: string): never => { throw new Error(code); };
async function signedIn(): Promise<{ host: AccountHost; session: AccountSessionToken }> {
  let host: AccountHost | null;
  try { host = await accountHost(); } catch { host = null; }
  const session = await currentAccountSession(host);
  return host && session ? { host, session } : fail('FLOFI_WALLET_ACCOUNT_REQUIRED');
}
/**
 * The account's Privy-managed wallets (legacy Turnkey wallets never sign). BUILD-FLOFI-EXECUTION-PERFORMANCE-001: one wallet query on the signing
 * path instead of the account record's three (account, identities, wallets); only an account with no wallet at all is checked for existence, so
 * a removed account still answers FLOFI_WALLET_ACCOUNT_REQUIRED exactly as before.
 */
async function accountManagedWallets(host: AccountHost, session: AccountSessionToken) {
  const wallets = await host.store.wallets(session.accountId);
  if (!wallets.length && !await host.store.account(session.accountId)) fail('FLOFI_WALLET_ACCOUNT_REQUIRED');
  return managedWallets(wallets);
}
const legacyOrigin = () => { const origin = walletOrigin(process.env); return origin && managedWalletsAvailable(process.env) ? origin : null; };

export async function floFiWalletInfo(): Promise<Result<FloFiWalletInfo>> {
  try {
    // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): an account or a session that could not be read is an error, never "signed out": that answer retires the page's
    // FloFi wallets, disconnects the person and locks their private account. A sign-out, a revoked session and a deployment without accounts still answer null.
    const host = await accountHost();
    const session = await currentAccountSession(host, process.env, 'throw');
    if (!host || !session) return { ok: true, value: null };
    const wallets = host.privy ? (await accountManagedWallets(host, session)).map(wallet => ({ ecosystem: wallet.ecosystem, address: wallet.address, label: wallet.label })) : [];
    return { ok: true, value: { walletOrigin: legacyOrigin()?.origin ?? null, wallets } };
  } catch (cause) { return failure(cause, 'FLOFI_WALLET_UNAVAILABLE'); }
}

/**
 * Resolves and claims the reviewed attempt a Privy signing request belongs to. `request` is the operation exactly as the wallet provider
 * built it (`{op, address, signing, tx}` or `{op, address, chain, transaction, signing}`). Every refusal precedes any signature.
 */
export async function floFiSigningGate(request: unknown): Promise<Result<SigningSummary>> {
  assertExecutionEnabled();
  try {
    const parsed = parseSigningRequest(request) ?? fail('FLOFI_WALLET_REQUEST_INVALID');
    if (!isSigningFlow(parsed!.context.flow)) fail('FLOFI_WALLET_FLOW_NOT_SUPPORTED');
    const { host, session } = await signedIn();
    if (!host.privy) fail('FLOFI_WALLET_UNAVAILABLE');
    const resolved = await signingGate(host.store, await accountManagedWallets(host, session), { claim: true })(parsed!.context, parsed!.request);
    return resolved.ok ? { ok: true, value: resolved.value.summary } : { ok: false, code: resolved.code };
  } catch (cause) { return failure(cause, 'FLOFI_WALLET_REVIEW_UNAVAILABLE'); }
}

/** Whether Privy may sign this message: only FloFi's own sign-in message for this host, naming one of this account's Privy wallets. */
export async function floFiMessageGate(ecosystem: unknown, address: unknown, message: unknown): Promise<Result<null>> {
  try {
    if ((ecosystem !== 'evm' && ecosystem !== 'solana') || typeof message !== 'string' || message.length > 4_000) fail('FLOFI_WALLET_MESSAGE_UNSUPPORTED');
    const eco = ecosystem as 'evm' | 'solana', owner = canonicalAddress(eco, address) ?? fail('FLOFI_WALLET_ACCOUNT_MISMATCH');
    const { host, session } = await signedIn();
    if (!(await accountManagedWallets(host, session)).some(wallet => wallet.ecosystem === eco && wallet.address === owner)) fail('FLOFI_WALLET_ACCOUNT_MISMATCH');
    const origin = await requestOrigin();
    // BUILD-PRIVACY-008 P06: where Cloak is offered, a Solana FloFi Wallet may also sign Cloak's pinned account message and
    // its relay authentication preimages. Privy confirms each signature with the person; the signature never reaches this server.
    const cloak = eco === 'solana' && process.env.FLOFI_CLOAK_REVISION && cloakHandoffOrigin(process.env) === origin.uri
      && (message === 'CLOAK_VIEWING_KEY_REGISTER' || (await import('../domain/cloak-wallet-messages')).isCloakWalletMessage(message as string))
      && (!(message as string).startsWith('CLOAK_RELAY_REQUEST_AUTH_V1') || !cloakExecutionRefusal()) && await currentPrivacyScope();
    if (!cloak && !floFiSignInMessage(message as string, eco, owner!, { host: origin.domain, origin: origin.uri })) fail('FLOFI_WALLET_MESSAGE_UNSUPPORTED');
    return { ok: true, value: null };
  } catch (cause) { return failure(cause, 'FLOFI_WALLET_MESSAGE_UNSUPPORTED'); }
}

/** A single-use handoff for the legacy FloFi Wallet window (export of wallets created there before Privy). */
export async function floFiWalletHandoff(): Promise<Result<{ readonly token: string; readonly walletOrigin: string }>> {
  try {
    const origin = legacyOrigin() ?? fail('FLOFI_WALLET_UNAVAILABLE');
    const { session } = await signedIn();
    return { ok: true, value: { token: sealWalletHandoff(process.env, session, origin!.host, new Date()), walletOrigin: origin!.origin } };
  } catch (cause) { return failure(cause, 'FLOFI_WALLET_UNAVAILABLE'); }
}

export async function floFiEvmPendingNonce(chainId: string, address: string): Promise<Result<string>> {
  try {
    const network = managedEvmNetwork(chainId) ?? fail('FLOFI_WALLET_NETWORK_UNSUPPORTED');
    const owner = canonicalAddress('evm', address) ?? fail('FLOFI_WALLET_REQUEST_INVALID');
    const { host, session } = await signedIn();
    if (!(await accountManagedWallets(host, session)).some(wallet => wallet.ecosystem === 'evm' && wallet.address === owner)) fail('FLOFI_WALLET_ACCOUNT_MISMATCH');
    return { ok: true, value: await managedEvmPendingNonce(network!.chainId, owner!) };
  } catch (cause) { return failure(cause, 'FLOFI_WALLET_NETWORK_READ_FAILED'); }
}

export async function floFiEvmFees(chainId: string): Promise<Result<ManagedEvmFees>> {
  try {
    const network = managedEvmNetwork(chainId) ?? fail('FLOFI_WALLET_NETWORK_UNSUPPORTED');
    const { host, session } = await signedIn();
    if (!(await accountManagedWallets(host, session)).some(wallet => wallet.ecosystem === 'evm')) fail('FLOFI_WALLET_ACCOUNT_MISMATCH');
    return { ok: true, value: await managedEvmFees(network!.chainId) };
  } catch (cause) { return failure(cause, 'FLOFI_WALLET_NETWORK_READ_FAILED'); }
}

/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01): whether this account's own address can run several calls as one transaction on each of these chains, as FloFi
 * Wallet answers `wallet_getCapabilities`: `supported` only for an address delegated now to a smart account FloFi reviewed and can encode for. A chain
 * that cannot be read, or where workflow groups are off, is left out: unknown, never "no".
 */
export async function floFiEvmAtomic(address: string, chainIds: readonly string[]): Promise<Result<Readonly<Record<string, 'supported' | 'unsupported'>>>> {
  try {
    const owner = canonicalAddress('evm', address) ?? fail('FLOFI_WALLET_REQUEST_INVALID');
    const networks = Array.isArray(chainIds) && chainIds.length <= 8 ? chainIds.flatMap(id => managedEvmNetwork(id) ?? []) : fail('FLOFI_WALLET_REQUEST_INVALID');
    const { host, session } = await signedIn();
    if (!(await accountManagedWallets(host, session)).some(wallet => wallet.ecosystem === 'evm' && wallet.address === owner)) fail('FLOFI_WALLET_ACCOUNT_MISMATCH');
    const read = await Promise.all(networks!.map(async network => {
      const code = await managedEvmAccountCode(network.chainId, owner!).catch(() => null);
      return code === null ? [] : [[`0x${network.chainId.toString(16)}`, erc4337.ownerAccountKindOfCode(code) ? 'supported' as const : 'unsupported' as const] as const];
    }));
    return { ok: true, value: Object.fromEntries(read.flat()) };
  } catch (cause) { return failure(cause, 'FLOFI_WALLET_NETWORK_READ_FAILED'); }
}
/** The receipt of a batch FloFi Wallet sent, for `wallet_getCallsStatus`: public chain facts, or null while the chain has none. */
export type BatchReceipt = { readonly transactionHash: string; readonly status: string; readonly blockNumber: string; readonly blockHash: string; readonly gasUsed: string };
export async function floFiEvmBatchReceipt(chainId: string, hash: string): Promise<Result<BatchReceipt | null>> {
  try {
    const network = managedEvmNetwork(chainId) ?? fail('FLOFI_WALLET_NETWORK_UNSUPPORTED');
    if (typeof hash !== 'string' || !/^0x[0-9a-f]{64}$/.test(hash)) fail('FLOFI_WALLET_REQUEST_INVALID');
    await signedIn();
    const r = await (await groupTransport(network!.chainId) ?? fail('FLOFI_WALLET_NETWORK_UNSUPPORTED'))!.rpc('eth_getTransactionReceipt', [hash]) as Record<string, unknown> | null;
    if (!r) return { ok: true, value: null };
    return { ok: true, value: { transactionHash: hash, status: String(r.status), blockNumber: String(r.blockNumber), blockHash: String(r.blockHash), gasUsed: String(r.gasUsed) } };
  } catch (cause) { return failure(cause, 'FLOFI_WALLET_NETWORK_READ_FAILED'); }
}

/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): FloFi sent this swap for FloFi Wallet, so FloFi records its hash itself, as the page's own report does right
 * after (the run accepts the same hash twice). A page that loses this action's answer (a suspended tab, a dropped connection) knew no hash, and a swap on
 * Base or Robinhood Chain binds no nonce to find it by: it executed, and its run stayed unresolved. Every other flow is observed by its reviewed nonce.
 * A recording that fails changes nothing for the caller.
 */
const SWAP_FLOWS: readonly string[] = ['base-swap', 'arbitrum-swap', 'ethereum-swap', 'robinhood-swap'];
async function recordSwapHash(context: SigningContext, record: unknown, hash: string): Promise<void> {
  if (!SWAP_FLOWS.includes(context.flow)) return;
  try {
    const { publicReport } = await import('./public-testnet-action');
    await publicReport(context.runId, (record as PublicRun).attempts.at(-1)!.attemptId, { kind: 'HASH', txHash: hash });
  } catch { /* the page still reports it */ }
}
/**
 * Broadcasts the owner-signed transaction of one reviewed attempt. Any refusal here happens after FloFi Wallet signed, so the caller must
 * report the attempt UNKNOWN and discard the bytes; a HASH may still be pending.
 */
export async function floFiEvmBroadcast(signing: unknown, raw: unknown): Promise<Result<ManagedEvmBroadcast>> {
  try {
    const context = parseSigningContext(signing) ?? fail('FLOFI_WALLET_SIGNING_CONTEXT_REQUIRED');
    const decoded = typeof raw === 'string' ? decodeSignedEip1559(raw) : null;
    if (!decoded) fail('FLOFI_WALLET_SIGNED_TRANSACTION_INVALID');
    const { host, session } = await signedIn(), wallets = await accountManagedWallets(host, session);
    // The same resolution FloFi Wallet's relay applied before signing, now on the signed bytes and their recovered sender.
    const deps = signingDeps(wallets);
    let record: unknown;
    const resolved = await resolveManagedSigning(context!, { ecosystem: 'evm', tx: decoded!.tx }, {
      ...deps, filledBoundedAtSigning: true, load: async (flow, runId) => { record = await deps.load(flow, runId); return record; },
    });
    if (!resolved.ok) fail(resolved.code);
    const match = (resolved as Extract<typeof resolved, { ok: true }>).value;
    if (!match.evm || match.owner !== decoded!.tx.from) fail('FLOFI_WALLET_SIGNER_MISMATCH');
    const refusal = await managedOwnerDeliveryRefusal(context!, match.owner, record);
    if (refusal) fail(refusal);
    // MASTER-002 (P01): a closed network is found before the batch is recorded as sent, never after.
    const closed = match.batch ? await managedEvmBroadcastRefusal(match.evm!.chainId) : null;
    if (closed) fail(closed);
    if (!await claimAttempt(host.store, 'broadcast', match.attempt, match.expiresAtMs)) fail('FLOFI_WALLET_ALREADY_SIGNED');
    // MASTER-002 (P01): FloFi is the only sender of FloFi Wallet's batch, so its run records the transaction BEFORE it is sent. Not recorded (prepared
    // again, stopped, ended): nothing is sent. Recorded: whatever happens to this answer, the run follows that exact transaction to its end.
    if (match.batch) {
      if (!await recordManagedBatch(context!.runId, match.batch, decoded!.hash)) fail(Date.now() >= match.expiresAtMs ? 'FLOFI_WALLET_REVIEW_EXPIRED' : 'FLOFI_WALLET_BATCH_NOT_RECORDED');
      const sent = await managedEvmBroadcast(match.evm!.chainId, (raw as string).toLowerCase(), expectedBroadcast(decoded!.tx, decoded!.hash))
        .catch((): ManagedEvmBroadcast => ({ kind: 'UNKNOWN', code: 'FLOFI_WALLET_BROADCAST_UNCONFIRMED' }));
      return { ok: true, value: sent };
    }
    const value = await managedEvmBroadcast(match.evm!.chainId, (raw as string).toLowerCase(), expectedBroadcast(decoded!.tx, decoded!.hash));
    if (value.kind === 'HASH') await recordSwapHash(context!, record, value.hash);
    return { ok: true, value };
  } catch (cause) { return failure(cause, 'FLOFI_WALLET_SUBMISSION_UNKNOWN'); }
}

/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): before Privy shows one transaction of a scheduled Solana payment plan. The wallet is this account's own, this browser proved it, and the transaction is byte for byte one
 * its plan is waiting for (`scheduled-payments/service.ts`). What Privy's screen says is written there, from the plan. Signing the same bytes twice gives the same signature, so there is nothing to claim.
 */
export async function floFiScheduledPaymentGate(address: string, planId: string, wire: string): Promise<Result<import('../scheduled-payments/views').SigningView>> {
  try {
    assertExecutionEnabled();
    const { host, session } = await signedIn();
    if (!host.privy || !(await accountManagedWallets(host, session)).some(wallet => wallet.ecosystem === 'solana' && wallet.address === address)) fail('FLOFI_WALLET_ACCOUNT_MISMATCH');
    const { scheduledPaymentOperation } = await import('../server/scheduled-payment-operation');
    return await scheduledPaymentOperation('signing', [planId, wire], { namespace: 'solana', address });
  } catch (cause) { return failure(cause, 'FLOFI_WALLET_REVIEW_UNAVAILABLE'); }
}

/** Managed deposits have a public on-chain amount and output commitment. Only those public fields and an
 * operation identifier enter the server review. Never send note salts, the viewing key or the account signature. */
type Deposit = import('../server/cloak-deposit').ManagedDeposit;
/** What Privy's screen states about one transaction of a reviewed deposit, with the Review's own deadline. */
type DepositSummary = { readonly title: string; readonly action: string; readonly description: string; readonly expiresAt: string };
async function managedDepositContext(review: Deposit) {
  assertExecutionEnabled();
  const origin = await requestOrigin(), paused = cloakExecutionRefusal();
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): every refusal of a managed deposit keeps its own fixed code, so the person reads why, as with any other wallet.
  if (!process.env.FLOFI_CLOAK_REVISION || paused || !await currentPrivacyScope() ||
    cloakHandoffOrigin(process.env) !== origin.uri) fail(paused ?? 'CLOAK_UNAVAILABLE');
  const { host, session } = await signedIn();
  if (!host.privy || !(await accountManagedWallets(host, session)).some(wallet => wallet.ecosystem === 'solana' && wallet.address === review.wallet))
    fail('FLOFI_WALLET_ACCOUNT_MISMATCH');
  // The same per-account budget as the Cloak RPC route: a review reads Solana and simulates on the deployment's RPC.
  const { withinBudget } = await import('../server/cloak-rpc');
  if (!withinBudget('managed-deposit/' + session.accountId)) fail('FLOFI_WALLET_RATE_LIMITED');
  return { host, session, scope: [origin.uri, session.accountId, session.sessionId] };
}

export async function floFiDepositReview(review: Deposit): Promise<string | null> {
  try {
    const { scope } = await managedDepositContext(review);
    const { depositReceipt } = await import('../server/cloak-deposit');
    return depositReceipt(review, scope, process.env);
  } catch { return null; }
}

/** The operator's pause and the Review's deadline, before and after its single claim. */
function assertDepositOpen(review: Deposit) {
  assertExecutionEnabled();
  const paused = cloakExecutionRefusal();
  if (paused) fail(paused);
  if (review.expiresAt <= Date.now()) fail('CLOAK_REVIEW_EXPIRED');
}
/** Simulation can take seconds. Recheck ownership, session, operator pause and deadline before consuming the single claim `name` of this Review. */
async function claimDeposit(host: AccountHost, session: AccountSessionToken, review: Deposit, name: 'cloak-deposit' | 'cloak-deposit-table') {
  if (!await host.store.verifySession(session) || !(await accountManagedWallets(host, session))
    .some(wallet => wallet.ecosystem === 'solana' && wallet.address === review.wallet)) fail('CLOAK_SESSION_CHANGED');
  assertDepositOpen(review);
  if (!await claimAttempt(host.store, 'signature', [name, session.accountId, review.wallet, review.id].join('/'), review.expiresAt)) fail('CLOAK_OPERATION_DUPLICATE');
  if (!await host.store.verifySession(session)) fail('CLOAK_SESSION_CHANGED');
  assertDepositOpen(review);
}
function depositAmount(review: Deposit) {
  const decimals = review.asset === 'SOL' ? 9 : 6, digits = review.amount.padStart(decimals + 1, '0');
  return digits.slice(0, -decimals) + '.' + digits.slice(-decimals) + ' ' + review.asset;
}
/** Less than one SOL, exactly. */
const inSol = (lamports: bigint) => '0.' + String(lamports).padStart(9, '0').replace(/0+$/, '') + ' SOL';

/** One reviewed SDK deposit only. No signing authority, broadcast, or fallback to a generic Solana flow. */
export async function floFiDepositSigningGate(review: Deposit, receipt: string, wire: string): Promise<Result<DepositSummary>> {
  try {
    const { host, session, scope } = await managedDepositContext(review);
    const { matchesDepositReceipt, validateCloakDeposit, depositFeeLimit, createsVault, VAULT_RENT } = await import('../server/cloak-deposit');
    if (!matchesDepositReceipt(receipt, review, scope, process.env)) fail('CLOAK_REVIEW_CHANGED');
    let refusal = 'CLOAK_WALLET_DEPOSIT_UNSUPPORTED';
    // The pool's token account may be created only by a Review that counted its rent.
    if (!await validateCloakDeposit(wire, review.wallet, review, undefined, review.setup === true, code => { refusal = code; })) fail(refusal);
    const fees = depositFeeLimit(review) + (createsVault(wire) ? VAULT_RENT : 0n);
    await claimDeposit(host, session, review, 'cloak-deposit');
    return { ok: true, value: { title: 'FloFi reviewed deposit', action: 'Deposit ' + depositAmount(review),
      description: 'Solana Mainnet (real funds) · Public deposit to private balance · ' + review.wallet +
        ' · Fees and rent up to ' + inSol(fees) + ' · Review ' + review.id,
      expiresAt: new Date(review.expiresAt).toISOString() } };
  } catch (cause) { return failure(cause, 'CLOAK_WALLET_DEPOSIT_UNSUPPORTED'); }
}

/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): the one lookup table a token deposit needs when Cloak's relay cannot supply it. The pinned SDK builds it as a legacy
 * transaction that any other wallet signs first. Only for a Review that counted its cost, never for SOL, once per Review under a claim of its own, and bound to the
 * same receipt as the deposit. `presignCloakTransaction` pins its layout, owner and size, and so its cost: nothing else can be signed here.
 */
export async function floFiDepositSetupGate(review: Deposit, receipt: string, wire: string): Promise<Result<DepositSummary>> {
  try {
    const { host, session, scope } = await managedDepositContext(review);
    if (review.setup !== true || review.asset === 'SOL') fail('CLOAK_LOOKUP_TABLE_REQUIRED');
    const [{ matchesDepositReceipt, LOOKUP_TABLE_COST }, { presignCloakTransaction }] = await Promise.all([import('../server/cloak-deposit'), import('../server/cloak-rpc')]);
    if (!matchesDepositReceipt(receipt, review, scope, process.env)) fail('CLOAK_REVIEW_CHANGED');
    if (!await presignCloakTransaction(wire, review, true)) fail('CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
    await claimDeposit(host, session, review, 'cloak-deposit-table');
    return { ok: true, value: { title: 'FloFi reviewed deposit', action: 'Prepare an address table',
      description: 'Solana Mainnet (real funds) · Setup for your deposit of ' + depositAmount(review) + ' · ' + review.wallet +
        ' · Rent and fee up to ' + inSol(LOOKUP_TABLE_COST) + ' · Review ' + review.id,
      expiresAt: new Date(review.expiresAt).toISOString() } };
  } catch (cause) { return failure(cause, 'CLOAK_WALLET_DEPOSIT_UNSUPPORTED'); }
}
