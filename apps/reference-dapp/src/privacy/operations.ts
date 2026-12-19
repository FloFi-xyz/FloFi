// SPDX-License-Identifier: AGPL-3.0-only
import * as sdk from '@cloak.dev/sdk';
import { getAddressEncoder, getProgramDerivedAddress, address as kitAddress } from '@solana/kit';
import { JUPITER_SOLANA_MAINNET } from '@defi-workflow-engine/action-registry';
import type { CloakAccount } from './account';
import type { AccountScan } from './recovery';
import type { OperationKind, OperationRecord } from './journal';
import { privacyMint } from './provider';
import { privacyWalletMode } from './vault';
import { cloakSwapQuote } from '../app/cloak-quote-action';
import { cloakRpc, retryRead } from './rpc';
import { cloakExecutionGate } from '../app/cloak-execution-action';

/**
 * BUILD-PRIVACY-003: Cloak operations on Solana Mainnet for SOL, USDC and USDT, following FloFi's lifecycle:
 * intent → preparation (fresh scan, live fees, balances, note selection) → Review (a digest over every reviewed
 * field) → authorization (the person's click) → wallet signature and proof → submission → finalized reconciliation.
 * Every protocol rule comes from the SDK or the chain: no FloFi ceiling, no assumed fee, no silent public fallback.
 */
export type PrivacyAsset = 'SOL' | 'USDC' | 'USDT';
export type SwapOutput = 'USDC' | 'USDT';
export type OperationIntent =
  | { readonly kind: 'deposit'; readonly asset: PrivacyAsset; readonly amount: bigint }
  | { readonly kind: 'transfer'; readonly asset: PrivacyAsset; readonly amount: bigint; readonly recipient: string }
  | { readonly kind: 'withdraw'; readonly asset: PrivacyAsset; readonly amount: bigint | 'max'; readonly recipient: string }
  | { readonly kind: 'swap'; readonly amount: bigint; readonly output: SwapOutput; readonly slippageBps: number };

export type SwapQuote = { readonly outAmount: string; readonly minOutAmount: string; readonly priceImpactPct: string; readonly route: readonly string[]; readonly slippageBps: number };
export type OperationPlan = {
  readonly id: string;
  readonly kind: OperationKind;
  readonly asset: PrivacyAsset;
  readonly outputAsset?: SwapOutput;
  /** What the person asked for: deposited, sent, received at the destination, or SOL sold. Base units. */
  readonly amount: bigint;
  /** Leaves the pool (withdraw, swap) or the wallet (deposit). */
  readonly gross: bigint;
  /** Cloak's on-chain fee from the pool's live PoolConfig. Deposits and private sends have none. */
  readonly protocolFee: bigint;
  /** Solana fees the wallet pays (deposit only; spends are submitted and paid by Cloak's relay). Lamports, upper estimate. */
  readonly networkFee: bigint;
  readonly change: bigint;
  readonly inputs: readonly sdk.Utxo[];
  readonly recipient: string | null;
  readonly quote?: SwapQuote;
  readonly publicBalance?: bigint;
  readonly wallet: string;
  readonly expiresAt: number;
  readonly digest: string;
};

/** Review is valid for this long: fees, balances and swap quotes are read again after it. */
export const REVIEW_TTL_MS = 120_000;
// Solana's base fee per signature. A deposit is one signature, or two when the SPL path creates its own lookup table.
const SIGNATURE_LAMPORTS = 5_000n;
// SDK README: an SPL deposit without the relay's shared lookup table creates a reclaimable table (about 0.0056 SOL rent).
const SPL_TABLE_RENT_LAMPORTS = 5_600_000n;
// Protocol minimums (SDK README, "Fees and limits"): DepositTooSmall below these.
const MINIMUM_DEPOSIT: Readonly<Record<PrivacyAsset, bigint>> = { SOL: 10_000_000n, USDC: 1_000_000n, USDT: 1_000_000n };
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export class CloakOperationError extends Error {}
const refuse = (code: string): never => { throw new CloakOperationError(code); };
const hex = (data: ArrayBuffer) => [...new Uint8Array(data)].map(b => b.toString(16).padStart(2, '0')).join('');
const randomId = () => hex(crypto.getRandomValues(new Uint8Array(16)).buffer);

/** The canonical bytes a Review binds: every economic and routing field, the wallet, the inputs and the deadline. */
export async function planDigest(plan: Omit<OperationPlan, 'digest'>): Promise<string> {
  const canonical = JSON.stringify([
    'flofi/cloak/operation/v1', JUPITER_SOLANA_MAINNET.chain, sdk.CLOAK_PROGRAM_ID, plan.id, plan.kind, plan.asset, plan.outputAsset ?? null,
    plan.amount.toString(), plan.gross.toString(), plan.protocolFee.toString(), plan.networkFee.toString(), plan.change.toString(),
    plan.inputs.map(input => [input.mintAddress, String(input.index), input.commitment!.toString(), input.amount.toString()]),
    plan.recipient, plan.quote ? [plan.quote.outAmount, plan.quote.minOutAmount, plan.quote.slippageBps] : null,
    plan.publicBalance?.toString() ?? null, plan.wallet, plan.expiresAt,
  ]);
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)));
}

/** At most two inputs (Cloak's 2-in/2-out circuit): one smallest covering note, else the two largest if they cover. */
export function selectInputs(notes: readonly sdk.Utxo[], asset: PrivacyAsset, needed: bigint): sdk.Utxo[] | null {
  const mint = privacyMint(asset);
  const pool = notes.filter(note => note.mintAddress === mint && note.amount > 0n).sort((a, b) => a.amount < b.amount ? -1 : a.amount > b.amount ? 1 : 0);
  const single = pool.find(note => note.amount >= needed);
  if (single) return [single];
  const pair = pool.slice(-2);
  return pair.length === 2 && pair[0]!.amount + pair[1]!.amount >= needed ? pair : null;
}
/** The most one operation can spend: the two largest notes. More needs a consolidating private send first. */
export function spendableInOne(notes: readonly sdk.Utxo[], asset: PrivacyAsset) {
  const mint = privacyMint(asset);
  return notes.filter(note => note.mintAddress === mint).map(note => note.amount).sort((a, b) => a < b ? 1 : a > b ? -1 : 0).slice(0, 2).reduce((a, b) => a + b, 0n);
}

async function associatedTokenAccount(owner: string, mint: string) {
  const encode = getAddressEncoder();
  const [ata] = await getProgramDerivedAddress({ programAddress: kitAddress(ATA_PROGRAM),
    seeds: [encode.encode(kitAddress(owner)), encode.encode(kitAddress(TOKEN_PROGRAM)), encode.encode(kitAddress(mint))] });
  return ata as string;
}

async function publicBalance(rpc: sdk.CloakRpc, owner: string, asset: PrivacyAsset, signal: AbortSignal) {
  const lamports = (await rpc.getBalance(sdk.toAddress(owner), { commitment: 'confirmed' }).send({ abortSignal: signal })).value;
  if (asset === 'SOL') return { asset: BigInt(lamports), lamports: BigInt(lamports) };
  const { value } = await rpc.getTokenAccountsByOwner(sdk.toAddress(owner), { mint: sdk.toAddress(privacyMint(asset)) },
    { commitment: 'confirmed', encoding: 'jsonParsed' }).send({ abortSignal: signal });
  let total = 0n;
  for (const entry of value as readonly { account: { data: { parsed?: { info?: { tokenAmount?: { amount?: string } } } } } }[]) {
    const amount = entry.account.data.parsed?.info?.tokenAmount?.amount;
    if (typeof amount !== 'string' || !/^\d+$/.test(amount)) return refuse('CLOAK_PUBLIC_BALANCE_UNAVAILABLE');
    total += BigInt(amount);
  }
  return { asset: total, lamports: BigInt(lamports) };
}

/** Preparation: everything the Review shows, read now. Nothing is signed or reserved here. */
export async function prepareOperation(account: CloakAccount, scan: AccountScan, intent: OperationIntent): Promise<OperationPlan> {
  account.check();
  // BUILD-PRIVACY-009: FloFi's same-origin RPC route; the public endpoint refuses browser origins.
  let client: sdk.CloakRpc | undefined;
  const rpc = () => client ??= cloakRpc(), signal = AbortSignal.any([account.expired, AbortSignal.timeout(20_000)]);
  const base = { id: randomId(), wallet: account.address, expiresAt: Date.now() + REVIEW_TTL_MS };
  if (intent.kind !== 'swap' && !['SOL', 'USDC', 'USDT'].includes(intent.asset)) refuse('CLOAK_ASSET_UNSUPPORTED');
  let plan: Omit<OperationPlan, 'digest'>;
  switch (intent.kind) {
    case 'deposit': {
      if (privacyWalletMode(account.session) !== 'full') refuse('CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
      if (intent.amount < MINIMUM_DEPOSIT[intent.asset]) refuse('CLOAK_DEPOSIT_BELOW_MINIMUM');
      const balance = await retryRead(() => publicBalance(rpc(), account.address, intent.asset, signal), signal)
        .catch(cause => cause instanceof CloakOperationError ? Promise.reject(cause) : refuse('CLOAK_PUBLIC_BALANCE_UNAVAILABLE'));
      const networkFee = intent.asset === 'SOL' ? SIGNATURE_LAMPORTS : 2n * SIGNATURE_LAMPORTS + SPL_TABLE_RENT_LAMPORTS;
      if (balance.asset < intent.amount) refuse('CLOAK_PUBLIC_BALANCE_INSUFFICIENT');
      if (balance.lamports < networkFee + (intent.asset === 'SOL' ? intent.amount : 0n)) refuse('CLOAK_NETWORK_FEE_UNAVAILABLE');
      plan = { ...base, kind: 'deposit', asset: intent.asset, amount: intent.amount, gross: intent.amount, protocolFee: 0n, networkFee, change: 0n,
        inputs: [], recipient: null, publicBalance: balance.asset };
      break;
    }
    case 'transfer': {
      let cloak: ReturnType<typeof sdk.assertSendableCloakAddress>;
      try { cloak = sdk.assertSendableCloakAddress(intent.recipient.trim()); } catch { return refuse('CLOAK_RECIPIENT_INVALID'); }
      if (intent.amount <= 0n) refuse('CLOAK_AMOUNT_INVALID');
      if (cloak.utxoPubkey === account.keys().owner.publicKey) refuse('CLOAK_RECIPIENT_SELF');
      const inputs = selectInputs(scan.notes, intent.asset, intent.amount) ?? refuse(spendableInOne(scan.notes, intent.asset) < (scan.amounts[intent.asset] ?? 0n)
        ? 'CLOAK_CONSOLIDATION_REQUIRED' : 'CLOAK_PRIVATE_BALANCE_INSUFFICIENT');
      const total = inputs.reduce((sum, note) => sum + note.amount, 0n);
      plan = { ...base, kind: 'transfer', asset: intent.asset, amount: intent.amount, gross: intent.amount, protocolFee: 0n, networkFee: 0n,
        change: total - intent.amount, inputs, recipient: sdk.encodeCloakAddress(cloak) };
      break;
    }
    case 'withdraw': {
      if (!BASE58.test(intent.recipient.trim())) refuse('CLOAK_RECIPIENT_INVALID');
      const fee = await retryRead(() => sdk.readPoolFeeConfig(rpc(), sdk.toAddress(privacyMint(intent.asset)), sdk.CLOAK_PROGRAM_ID), signal).catch(() => refuse('CLOAK_FEE_UNAVAILABLE'));
      let inputs: sdk.Utxo[] | null, gross: bigint;
      if (intent.amount === 'max') {
        // "All" in one operation: the two largest notes, entirely; nothing private is left behind from them.
        gross = spendableInOne(scan.notes, intent.asset);
        inputs = selectInputs(scan.notes, intent.asset, gross);
      } else {
        if (intent.amount <= 0n) refuse('CLOAK_AMOUNT_INVALID');
        gross = sdk.withdrawalGrossFor(intent.amount, fee);
        inputs = selectInputs(scan.notes, intent.asset, gross);
      }
      if (!inputs || gross <= 0n) return refuse(spendableInOne(scan.notes, intent.asset) < (scan.amounts[intent.asset] ?? 0n) ? 'CLOAK_CONSOLIDATION_REQUIRED' : 'CLOAK_PRIVATE_BALANCE_INSUFFICIENT');
      const net = sdk.withdrawalNetFor(gross, fee);
      if (net <= 0n) refuse('CLOAK_AMOUNT_BELOW_FEE');
      const total = inputs.reduce((sum, note) => sum + note.amount, 0n);
      plan = { ...base, kind: 'withdraw', asset: intent.asset, amount: net, gross, protocolFee: gross - net, networkFee: 0n,
        change: total - gross, inputs, recipient: intent.recipient.trim() };
      break;
    }
    case 'swap': {
      // SDK: swap input is SOL only (the pool is wSOL-locked); the output goes to the wallet's public token account.
      if (!['USDC', 'USDT'].includes(intent.output)) refuse('CLOAK_SWAP_PAIR_UNSUPPORTED');
      if (intent.amount <= 0n || !Number.isInteger(intent.slippageBps) || intent.slippageBps < 1 || intent.slippageBps > 1_000) refuse('CLOAK_AMOUNT_INVALID');
      const fee = await retryRead(() => sdk.readPoolFeeConfig(rpc(), sdk.toAddress(privacyMint('SOL')), sdk.CLOAK_PROGRAM_ID), signal).catch(() => refuse('CLOAK_FEE_UNAVAILABLE'));
      const net = sdk.withdrawalNetFor(intent.amount, fee);
      if (net <= 0n) refuse('CLOAK_AMOUNT_BELOW_FEE');
      const inputs = selectInputs(scan.notes, 'SOL', intent.amount) ?? refuse(spendableInOne(scan.notes, 'SOL') < scan.amounts.SOL ? 'CLOAK_CONSOLIDATION_REQUIRED' : 'CLOAK_PRIVATE_BALANCE_INSUFFICIENT');
      const quoted = await cloakSwapQuote({ amount: net.toString(), output: intent.output, taker: account.address, slippageBps: intent.slippageBps });
      if (!quoted.ok) return refuse(quoted.code);
      const total = inputs.reduce((sum, note) => sum + note.amount, 0n);
      plan = { ...base, kind: 'swap', asset: 'SOL', outputAsset: intent.output, amount: intent.amount, gross: intent.amount, protocolFee: intent.amount - net,
        networkFee: 0n, change: total - intent.amount, inputs, recipient: account.address, quote: quoted.value };
      break;
    }
  }
  account.check();
  return { ...plan, digest: await planDigest(plan) };
}

/** What the record keeps: no notes, keys or blindings; a private recipient is shortened. */
function recordOf(plan: OperationPlan, expectedCommitment?: bigint): Omit<OperationRecord, 'state' | 'createdAt' | 'updatedAt'> {
  return { id: plan.id, kind: plan.kind, asset: plan.asset, ...plan.outputAsset ? { outputAsset: plan.outputAsset } : {},
    amount: plan.amount.toString(), fee: plan.protocolFee.toString(),
    counterparty: plan.recipient === null ? null : plan.recipient.startsWith('cloak_') ? plan.recipient.slice(0, 14) + '…' + plan.recipient.slice(-6) : plan.recipient,
    digest: plan.digest, inputs: plan.inputs.map(input => input.commitment!.toString()),
    ...expectedCommitment !== undefined ? { expectedCommitment: expectedCommitment.toString() } : {} };
}

type WalletFeatures = {
  'solana:signTransaction': { signTransaction(...inputs: { account: unknown; transaction: Uint8Array; chain: string }[]): Promise<readonly { signedTransaction: Uint8Array }[]> };
  'solana:signMessage': { signMessage(...inputs: { account: unknown; message: Uint8Array }[]): Promise<readonly { signedMessage?: Uint8Array; signature: Uint8Array }[]> };
};
/**
 * Cloak's own bridge to the connected Wallet Standard wallet: the wire bytes go to `solana:signTransaction` and a relay
 * preimage to `solana:signMessage`. FloFi's ordinary signing helpers are untouched. Each prompt first re-checks the session.
 */
function walletSigner(account: CloakAccount, expiresAt: number) {
  const checkPrompt = () => {
    account.check();
    if (Date.now() > expiresAt) refuse('CLOAK_REVIEW_EXPIRED');
  };
  const { session } = account, features = session.wallet.features as unknown as WalletFeatures;
  async function signMessage(message: Uint8Array): Promise<Uint8Array> {
    checkPrompt();
    const [result] = await features['solana:signMessage'].signMessage({ account: session.account, message });
    checkPrompt();
    const signature = result?.signature;
    if (!(signature instanceof Uint8Array) || signature.byteLength !== 64) return refuse('CLOAK_WALLET_RESPONSE_INVALID');
    if (result!.signedMessage instanceof Uint8Array &&
        (result!.signedMessage.length !== message.length || result!.signedMessage.some((b, i) => b !== message[i]))) return refuse('CLOAK_WALLET_RESPONSE_INVALID');
    return signature.slice();
  }
  const signer = sdk.signerFromTransactionBytes({
    address: sdk.toAddress(account.address),
    async signTransaction(transaction) {
      checkPrompt();
      const [result] = await features['solana:signTransaction'].signTransaction({ account: session.account, transaction, chain: session.chain });
      checkPrompt();
      if (!result || !(result.signedTransaction instanceof Uint8Array)) return refuse('CLOAK_WALLET_RESPONSE_INVALID');
      return result.signedTransaction;
    },
    signMessage,
  });
  return { signer, signMessage };
}

export type ExecutionProgress = (stage: 'claimed' | 'proving' | 'signing' | 'submitted' | 'settling', detail?: string) => void;

/**
 * Executes exactly the reviewed plan, once. The digest is recomputed and the journal claims it before any prompt; a
 * second tab or a repeated click is refused. An outcome the SDK cannot confirm becomes UNCERTAIN and is reconciled
 * from chain and the note index, never resubmitted.
 */
export async function executeOperation(account: CloakAccount, plan: OperationPlan, progress: ExecutionProgress = () => {},
  batchId?: string): Promise<OperationRecord> {
  account.check();
  if (Date.now() > plan.expiresAt) refuse('CLOAK_REVIEW_EXPIRED');
  if (plan.wallet !== account.address) refuse('CLOAK_WALLET_CHANGED');
  const { digest, ...fields } = plan;
  if (await planDigest(fields) !== digest) refuse('CLOAK_REVIEW_CHANGED');
  const open = await account.journal.open(), same = recordOf(plan);
  for (const record of open) if (record.inputs.some(input => plan.inputs.some(note => note.commitment!.toString() === input))) refuse('CLOAK_INPUT_RESERVED');
  // BUILD-PRIVACY-008 P07: the same payment still unsettled, from this or another device of this wallet (the journal is shared when the account
  // journal exists). Two Reviews of one deposit carry different digests, so this compares what the payment is, and waits for reconciliation.
  if (open.some(record => record.kind === same.kind && record.asset === same.asset && record.amount === same.amount && record.counterparty === same.counterparty))
    refuse('CLOAK_SIMILAR_OPERATION_OPEN');
  // BUILD-PRIVACY-009: the operator's emergency pause and the staging session, checked before anything is recorded or any wallet prompt.
  // Private sends, withdrawals and swaps are submitted by Cloak's relay, not through FloFi's route, so the route alone cannot pause them.
  const gate = await cloakExecutionGate().catch(() => ({ ok: false as const, code: 'CLOAK_UNAVAILABLE' }));
  if (!gate.ok) refuse(gate.code);
  const { owner, nk } = account.keys();
  const connection = cloakRpc();
  const { signer, signMessage } = walletSigner(account, plan.expiresAt);
  const common = { connection, programId: sdk.CLOAK_PROGRAM_ID, relayUrl: sdk.CLOAK_PRODUCTION_RELAY_URL, walletPublicKey: sdk.toAddress(account.address), signMessage,
    chainNoteViewingKeyNk: nk, ownerUtxoKeypair: owner, onProgress: () => progress('proving') };

  let deposit: Awaited<ReturnType<typeof sdk.createRecoverableDepositUtxo>> | undefined, expected: bigint | undefined;
  if (plan.kind === 'deposit') {
    deposit = await sdk.createRecoverableDepositUtxo({ amount: plan.amount, viewingKeyNk: nk, ownerUtxoKeypair: owner, mintAddress: sdk.toAddress(privacyMint(plan.asset)) });
    expected = await sdk.computeUtxoCommitment(deposit.utxo);
  }
  const record = await account.journal.prepare({ ...recordOf(plan, expected), ...batchId ? { batchId } : {} });
  progress('claimed');
  await account.journal.transition(record.id, 'AUTHORIZED');
  let signature: string | undefined;
  try {
    progress('signing');
    switch (plan.kind) {
      case 'deposit': {
        const mint = sdk.toAddress(privacyMint(plan.asset));
        const result = await sdk.transact({ inputUtxos: [await sdk.createZeroUtxo(mint)], outputUtxos: [deposit!.utxo], externalAmount: plan.amount,
          depositor: sdk.toAddress(account.address) },
        { ...common, signer, depositorPublicKey: sdk.toAddress(account.address), chainNoteSalt: deposit!.noteSalt, relaySupplementalAlt: true });
        signature = result.signature;
        break;
      }
      case 'transfer': {
        const cloak = sdk.assertSendableCloakAddress(plan.recipient!);
        signature = (await sdk.transfer([...plan.inputs], cloak.utxoPubkey, plan.amount, { ...common, recipientViewingPublicKey: cloak.viewingPubkey })).signature;
        break;
      }
      case 'withdraw': {
        const all = plan.change === 0n;
        signature = (all ? await sdk.fullWithdraw([...plan.inputs], sdk.toAddress(plan.recipient!), common)
          : await sdk.partialWithdraw([...plan.inputs], sdk.toAddress(plan.recipient!), plan.gross, common)).signature;
        break;
      }
      case 'swap': {
        const mint = privacyMint(plan.outputAsset!), ata = await associatedTokenAccount(account.address, mint);
        signature = (await sdk.swapWithChange([...plan.inputs], plan.gross, sdk.toAddress(mint), sdk.toAddress(ata), BigInt(plan.quote!.minOutAmount),
          { ...common, swapSlippageBps: plan.quote!.slippageBps }, sdk.toAddress(account.address))).signature;
        break;
      }
    }
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '';
    // Refused before anything was sent (rejected prompt, preflight, validation): safe to release. Anything else may have moved funds.
    const before = /^(?:User rejected|User denied|FLOFI_WALLET_REJECTED|InvalidCloakAddress|DepositTooSmall)\b/i.test(message);
    const swapRefunded = plan.kind === 'swap' && /^Swap refunded:/i.test(message);
    return account.journal.transition(record.id, swapRefunded ? 'REFUNDED' : before ? 'FAILED' : 'UNCERTAIN',
      { code: cause instanceof CloakOperationError ? cause.message : swapRefunded ? 'CLOAK_SWAP_REFUNDED' : before ? 'CLOAK_OPERATION_REFUSED' : 'CLOAK_OUTCOME_UNKNOWN' });
  }
  progress('submitted', signature);
  const submitted = await account.journal.transition(record.id, 'SUBMITTED', /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(signature ?? '') ? { signature } : {});
  progress('settling');
  return reconcileOperation(account, submitted);
}

/**
 * Finalized reconciliation, from public chain state only: the transaction's finalized status, else whether the inputs'
 * nullifiers exist on chain (spends) or the expected note appears in the index (deposits). Without either, an
 * operation stays UNCERTAIN without matching settlement evidence.
 */
export async function reconcileOperation(account: CloakAccount, record: OperationRecord, scan?: AccountScan, attempts = 30): Promise<OperationRecord> {
  account.check();
  if (!['SUBMITTED', 'UNCERTAIN', 'AUTHORIZED'].includes(record.state)) return record;
  // BUILD-PRIVACY-009: another reconciler (a Refresh, another tab or device) may have moved the record first. Its stored state wins; a
  // stale transition must not turn a submitted operation into an error the person might "retry".
  const move = async (state: OperationRecord['state'], patch?: Parameters<CloakAccount['journal']['transition']>[2]) => {
    if (record.state === state) return record;
    try { return await account.journal.transition(record.id, state, patch); }
    catch (cause) {
      if (!(cause instanceof Error) || cause.message !== 'CLOAK_OPERATION_STATE_INVALID') throw cause;
      const stored = (await account.journal.list()).find(entry => entry.id === record.id);
      if (!stored) throw cause;
      return stored;
    }
  };
  const rpc = cloakRpc(), signal = AbortSignal.any([account.expired, AbortSignal.timeout(Math.max(20_000, attempts * 3_000))]);
  if (record.signature) {
    for (let attempt = 0; attempt < attempts; attempt++) {
      // A read that keeps failing leaves the record as it is (reconciled again later); it never decides an outcome.
      let status;
      try { [status] = (await retryRead(() => rpc.getSignatureStatuses([record.signature as never], { searchTransactionHistory: true }).send({ abortSignal: signal }), signal)).value; }
      catch { break; }
      if (status?.confirmationStatus === 'finalized' && status.err) return move('FAILED', { code: 'CLOAK_TRANSACTION_FAILED' });
      if (status?.confirmationStatus === 'finalized') return move('FINALIZED');
      if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, 2_000));
      account.check();
    }
    return move('UNCERTAIN', { code: 'CLOAK_FINALITY_PENDING' });
  }
  // A concurrent device may still be waiting for its wallet. Never overwrite its in-flight authorization.
  if (record.state === 'AUTHORIZED' && !(record.expectedCommitment && scan?.unspent.has(record.expectedCommitment))) return record;
  // Without a signature, compare with a fresh index scan: no per-user lookup ever reaches an RPC.
  if (!scan) return move('UNCERTAIN', { code: 'CLOAK_OUTCOME_UNKNOWN' });
  // An absent input could have been consumed by a different spend. Index lag and elapsed time prove neither failure nor settlement.
  if (record.kind === 'deposit' && record.expectedCommitment && scan.unspent.has(record.expectedCommitment)) return move('FINALIZED');
  return move('UNCERTAIN', { code: 'CLOAK_OUTCOME_UNKNOWN' });
}

/** Reconcile everything this account left open (after a reload, a crash or another tab). Called after each unlock. */
export async function reconcileOpen(account: CloakAccount, scan: AccountScan) {
  const results: OperationRecord[] = [];
  // BUILD-PRIVACY-009: one status pass per record at unlock and refresh, so an operation that never finalizes cannot hold the balance for a
  // minute on every read. The long finality wait belongs to the operation just executed (executeOperation).
  for (const record of await account.journal.open()) results.push(await reconcileOperation(account, record, scan, 1));
  // Never authorized: a Review that was left alone. Its reservations are released.
  for (const record of await account.journal.list()) {
    if (record.state === 'PREPARED' && Date.now() - record.createdAt > REVIEW_TTL_MS) results.push(await account.journal.transition(record.id, 'CANCELLED'));
  }
  return results;
}

/** BUILD-PRIVACY-005: one payee of a private batch: a cloak_ address (private payment) or a public Solana address (payout from the private balance). */
export type BatchItem = { readonly recipient: string; readonly amount: bigint };
export type BatchPlan = { readonly batchId: string; readonly asset: PrivacyAsset; readonly plans: readonly OperationPlan[];
  readonly principal: bigint; readonly fees: bigint; readonly expiresAt: number };

/**
 * Plans every payment of a batch up front, each with its own inputs: no note funds two payments, so the batch never depends on change that
 * has not settled yet. Each payment is its own Cloak operation with its own Review digest and its own outcome; nothing is atomic.
 */
export async function prepareBatch(account: CloakAccount, scan: AccountScan, asset: PrivacyAsset, items: readonly BatchItem[]): Promise<BatchPlan> {
  if (!items.length || items.length > 50) refuse('CLOAK_BATCH_SIZE_INVALID');
  const seen = new Set<string>();
  for (const item of items) {
    const key = item.recipient.trim();
    if (seen.has(key)) refuse('CLOAK_BATCH_DUPLICATE_RECIPIENT');
    seen.add(key);
  }
  let remaining = [...scan.notes];
  const plans: OperationPlan[] = [];
  for (const item of items) {
    const recipient = item.recipient.trim(), intent: OperationIntent = recipient.startsWith('cloak_')
      ? { kind: 'transfer', asset, amount: item.amount, recipient } : { kind: 'withdraw', asset, amount: item.amount, recipient };
    const plan = await prepareOperation(account, { ...scan, notes: remaining }, intent);
    const used = new Set(plan.inputs.map(note => note.commitment!.toString()));
    remaining = remaining.filter(note => !used.has(note.commitment!.toString()));
    plans.push(plan);
  }
  return { batchId: randomId(), asset, plans, principal: plans.reduce((sum, plan) => sum + plan.amount, 0n),
    fees: plans.reduce((sum, plan) => sum + plan.protocolFee, 0n), expiresAt: Math.min(...plans.map(plan => plan.expiresAt)) };
}

/**
 * Runs the payments in order, each once. It stops at the first payment that is not finalized: an uncertain or failed payment is
 * reconciled before anything else spends, and the rest stay "not started" for the person to run again. Never retried blindly.
 */
export async function executeBatch(account: CloakAccount, batch: BatchPlan, progress: (index: number, record: OperationRecord | null) => void = () => {}) {
  account.check();
  if (Date.now() > batch.expiresAt) refuse('CLOAK_REVIEW_EXPIRED');
  await account.journal.saveBatch({ batchId: batch.batchId, asset: batch.asset, expiresAt: batch.expiresAt,
    items: batch.plans.map(plan => ({ id: plan.id, recipient: plan.recipient!, amount: plan.amount.toString() })) });
  const outcomes: (OperationRecord | null)[] = batch.plans.map(() => null);
  for (const [index, plan] of batch.plans.entries()) {
    const record = await executeOperation(account, plan, () => progress(index, null), batch.batchId);
    outcomes[index] = record;
    progress(index, record);
    if (record.state !== 'FINALIZED') break;
  }
  return outcomes;
}
